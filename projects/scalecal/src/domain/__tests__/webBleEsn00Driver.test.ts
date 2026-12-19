import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeMockEsn00Packet } from '../esn00Parser';
import { WebBleEsn00Driver, clearCachedTareVariants } from '../webBleEsn00Driver';

function createMockBleDevice(
  options: {
    initialFailCount?: number;
    name?: string;
    withWatchAds?: boolean;
    requireScanStoppedOnConnect?: boolean;
    watchAdsError?: Error;
  } = {},
) {
  const listeners = new Map<string, Set<EventListener>>();
  const onceListeners = new WeakSet<EventListener>();
  const charListeners = new Map<string, Set<EventListener>>();
  let remainingFailures = options.initialFailCount ?? 0;
  let activeWatchSignal: AbortSignal | null = null;
  let watchCount = 0;
  let scanWasActiveDuringConnect = false;

  const mockCharacteristic = {
    value: null as DataView | null,
    properties: { writeWithoutResponse: true, write: true },
    addEventListener: vi.fn((type: string, cb: EventListener) => {
      if (!charListeners.has(type)) charListeners.set(type, new Set());
      charListeners.get(type)?.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: EventListener) => {
      charListeners.get(type)?.delete(cb);
    }),
    startNotifications: vi.fn(async () => undefined),
    stopNotifications: vi.fn(async () => undefined),
    writeValueWithResponse: vi.fn(async (_buf: ArrayBuffer) => undefined),
    writeValueWithoutResponse: vi.fn(async (_buf: ArrayBuffer) => undefined),
  };

  function emitNotification(bytes: Uint8Array | number[]) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    mockCharacteristic.value = new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
    const evt = { target: mockCharacteristic } as unknown as Event;
    for (const cb of charListeners.get('characteristicvaluechanged') ?? []) {
      cb(evt);
    }
  }

  const mockService = {
    getCharacteristic: vi.fn(async () => mockCharacteristic),
  };

  const gatt = {
    connected: false,
    connect: vi.fn(async () => {
      if (activeWatchSignal && !activeWatchSignal.aborted) {
        scanWasActiveDuringConnect = true;
        if (options.requireScanStoppedOnConnect) {
          throw new Error('BLE advertisement scan still active during GATT connect');
        }
      }
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw new Error('Scale is turned off');
      }
      gatt.connected = true;
      return gatt;
    }),
    disconnect: vi.fn(() => {
      gatt.connected = false;
    }),
    getPrimaryService: vi.fn(async () => mockService),
  };

  const device = {
    id: 'esn00-test-1',
    name: options.name !== undefined ? options.name : 'Etekcity Nutrition Scale',
    gatt,
    addEventListener: vi.fn(
      (type: string, cb: EventListener, opts?: boolean | AddEventListenerOptions) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(cb);
        if (typeof opts === 'object' && opts?.once) {
          onceListeners.add(cb);
        }
      },
    ),
    removeEventListener: vi.fn((type: string, cb: EventListener) => {
      listeners.get(type)?.delete(cb);
    }),
    ...(options.withWatchAds
      ? {
          watchAdvertisements: vi.fn(async (watchOpts?: { signal?: AbortSignal }) => {
            if (options.watchAdsError) {
              throw options.watchAdsError;
            }
            watchCount += 1;
            activeWatchSignal = watchOpts?.signal ?? null;
          }),
        }
      : {}),
    setRemainingFailures(n: number) {
      remainingFailures = n;
    },
    simulateAutoShutoff(emitEvent = true) {
      gatt.connected = false;
      if (emitEvent) {
        const set = listeners.get('gattserverdisconnected');
        if (set) {
          const evt = new Event('gattserverdisconnected');
          for (const cb of [...set]) {
            if (onceListeners.has(cb)) set.delete(cb);
            cb(evt);
          }
        }
      }
    },
    simulateAdvertisement() {
      const set = listeners.get('advertisementreceived');
      if (set) {
        const evt = new Event('advertisementreceived');
        for (const cb of [...set]) {
          if (onceListeners.has(cb)) set.delete(cb);
          cb(evt);
        }
      }
    },
    getWatchState() {
      return {
        watchCount,
        activeWatchAborted: activeWatchSignal?.aborted ?? null,
        scanWasActiveDuringConnect,
      };
    },
  };

  return {
    device: device as unknown as BluetoothDevice,
    helpers: device,
    charHelpers: mockCharacteristic,
    emitNotification,
    getCharListener(type: string) {
      return charListeners.get(type);
    },
    gatt,
  };
}

describe('WebBleEsn00Driver', () => {
  const createdDrivers: WebBleEsn00Driver[] = [];

  afterEach(async () => {
    for (const d of createdDrivers) {
      await d.disconnect();
    }
    createdDrivers.length = 0;
    clearCachedTareVariants();
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('updates state on auto-shutoff and automatically reconnects when powered back on', async () => {
    vi.useFakeTimers();
    const { device, helpers } = createMockBleDevice();
    const driver = WebBleEsn00Driver.fromDevice(device);
    createdDrivers.push(driver);

    const connEvents: boolean[] = [];
    const disconnectIds: string[] = [];
    const sampleDiscontinuities: boolean[] = [];
    driver.onConnectionChange((c) => connEvents.push(c));
    driver.onDisconnect((id) => disconnectIds.push(id));
    driver.onSample((s) => sampleDiscontinuities.push(Boolean(s.isDiscontinuity)));

    await driver.connect();
    expect(driver.info.connected).toBe(true);
    expect(connEvents).toEqual([true]);

    // Scale turns off due to auto-shutoff (and fails first reconnect retry while still off)
    helpers.setRemainingFailures(1);
    helpers.simulateAutoShutoff(true);

    expect(driver.info.connected).toBe(false);
    expect(disconnectIds).toEqual(['esn00-test-1']);
    expect(sampleDiscontinuities).toEqual([true]);
    expect(connEvents).toEqual([true, false]);

    // First retry at 2500ms fails while scale is still off
    await vi.advanceTimersByTimeAsync(2600);
    expect(driver.info.connected).toBe(false);

    // User turns scale back on -> next retry at +3500ms reconnects automatically
    await vi.advanceTimersByTimeAsync(3600);
    expect(driver.info.connected).toBe(true);
    expect(connEvents).toEqual([true, false, true]);
  });

  it('detects silent GATT disconnect via health check and reconnects automatically', async () => {
    vi.useFakeTimers();
    const { device, helpers } = createMockBleDevice();
    const driver = WebBleEsn00Driver.fromDevice(device);
    createdDrivers.push(driver);

    const connEvents: boolean[] = [];
    driver.onConnectionChange((c) => connEvents.push(c));

    await driver.connect();
    expect(driver.info.connected).toBe(true);

    // GATT drops without firing gattserverdisconnected
    helpers.simulateAutoShutoff(false);
    expect(driver.info.connected).toBe(true);

    // 2s health check detects lost GATT connection
    await vi.advanceTimersByTimeAsync(2100);
    expect(driver.info.connected).toBe(false);
    expect(connEvents).toEqual([true, false]);

    // Reconnect watcher restores connection once scale powers back on
    await vi.advanceTimersByTimeAsync(2600);
    expect(driver.info.connected).toBe(true);
    expect(connEvents).toEqual([true, false, true]);
  });

  it('does not auto-reconnect after manual disconnect()', async () => {
    vi.useFakeTimers();
    const { device, gatt } = createMockBleDevice();
    const driver = WebBleEsn00Driver.fromDevice(device);
    createdDrivers.push(driver);

    await driver.connect();
    expect(gatt.connect).toHaveBeenCalledTimes(1);

    await driver.disconnect();
    expect(driver.info.connected).toBe(false);

    await vi.advanceTimersByTimeAsync(10000);
    expect(driver.info.connected).toBe(false);
    expect(gatt.connect).toHaveBeenCalledTimes(1);
  });

  it('parses TARE_STATE (0xD3 0x00) as isTareEvent, sends 0xC1 0x00 withResponse on setTare(), and scales SET_NUTRITION withoutResponse by weight', async () => {
    const { device, charHelpers, emitNotification } = createMockBleDevice();
    const driver = WebBleEsn00Driver.fromDevice(device);
    createdDrivers.push(driver);

    const samples: Array<{ weightGrams: number; isTareEvent?: boolean }> = [];
    driver.onSample((s) => samples.push({ weightGrams: s.weightGrams, isTareEvent: s.isTareEvent }));

    await driver.connect();

    // Send TARE_STATE = ON (fe ef c0 a2 d3 01 00 d4)
    emitNotification([0xfe, 0xef, 0xc0, 0xa2, 0xd3, 0x01, 0x00, 0xd4]);
    expect(samples).toEqual([{ weightGrams: 0, isTareEvent: true }]);

    // setTare() prefers writeValueWithResponse with fe ef c0 a2 c1 01 00 c2
    const tareRes = await driver.setTare();
    expect(tareRes.confirmed).toBe(true);
    expect(charHelpers.writeValueWithResponse).toHaveBeenCalledTimes(1);
    expect(charHelpers.writeValueWithoutResponse).not.toHaveBeenCalled();
    const firstWrite = new Uint8Array(
      charHelpers.writeValueWithResponse.mock.calls[0][0] as ArrayBuffer,
    );
    expect(Array.from(firstWrite)).toEqual([0xfe, 0xef, 0xc0, 0xa2, 0xc1, 0x01, 0x00, 0xc2]);

    // setNutritionDisplay(chicken, 200g) sends 330 kcal (0x00 0x0c 0xe4) via writeValueWithoutResponse
    charHelpers.writeValueWithResponse.mockClear();
    charHelpers.writeValueWithoutResponse.mockClear();
    await driver.setNutritionDisplay(
      {
        id: 'c1',
        name: 'Chicken Breast',
        category: 'Meat',
        kcalPer100g: 165,
        protein100g: 31,
        carbs100g: 0,
        fat100g: 3.6,
        source: 'usda',
      },
      200,
    );
    expect(charHelpers.writeValueWithResponse).not.toHaveBeenCalled();
    const chunks = charHelpers.writeValueWithoutResponse.mock.calls.map((c) =>
      Array.from(new Uint8Array(c[0] as ArrayBuffer)),
    );
    const full = chunks.flat();
    expect(full.length).toBe(43);
    expect(full[4]).toBe(0xc2);
    expect([full[6], full[7], full[8]]).toEqual([0x00, 0x0c, 0xe4]);
  });

  it('probes tare variants on non-zero weight, confirms on 0x01 + withResponse, and caches the working variant', async () => {
    vi.useFakeTimers();
    const { device, charHelpers, emitNotification } = createMockBleDevice();
    const driver = WebBleEsn00Driver.fromDevice(device);
    createdDrivers.push(driver);

    charHelpers.writeValueWithResponse.mockImplementation(async (buf: ArrayBuffer) => {
      const bytes = new Uint8Array(buf);
      if (bytes[4] === 0xc1 && bytes[6] === 0x01) {
        setTimeout(() => {
          emitNotification([0xfe, 0xef, 0xc0, 0xa2, 0xd3, 0x01, 0x00, 0xd4]);
          const zero = encodeMockEsn00Packet(0, 'g', true);
          emitNotification(new Uint8Array(zero.buffer, zero.byteOffset, zero.byteLength));
        }, 20);
      }
    });

    await driver.connect();
    const w200 = encodeMockEsn00Packet(200, 'g', true);
    emitNotification(new Uint8Array(w200.buffer, w200.byteOffset, w200.byteLength));

    const firstTarePromise = driver.setTare(true);
    await vi.advanceTimersByTimeAsync(700);
    const firstRes = await firstTarePromise;

    expect(firstRes).toEqual({ confirmed: true, variant: '0x01:withResponse' });
    expect(charHelpers.writeValueWithResponse).toHaveBeenCalledTimes(2);
    expect(
      Array.from(new Uint8Array(charHelpers.writeValueWithResponse.mock.calls[0][0] as ArrayBuffer)),
    ).toEqual([0xfe, 0xef, 0xc0, 0xa2, 0xc1, 0x01, 0x00, 0xc2]);
    expect(
      Array.from(new Uint8Array(charHelpers.writeValueWithResponse.mock.calls[1][0] as ArrayBuffer)),
    ).toEqual([0xfe, 0xef, 0xc0, 0xa2, 0xc1, 0x01, 0x01, 0xc3]);

    // Subsequent tare should try cached 0x01:withResponse FIRST in 1 write
    charHelpers.writeValueWithResponse.mockClear();
    const w150 = encodeMockEsn00Packet(150, 'g', true);
    emitNotification(new Uint8Array(w150.buffer, w150.byteOffset, w150.byteLength));

    const secondTarePromise = driver.setTare(true);
    await vi.advanceTimersByTimeAsync(200);
    const secondRes = await secondTarePromise;

    expect(secondRes).toEqual({ confirmed: true, variant: '0x01:withResponse' });
    expect(charHelpers.writeValueWithResponse).toHaveBeenCalledTimes(1);
    expect(
      Array.from(new Uint8Array(charHelpers.writeValueWithResponse.mock.calls[0][0] as ArrayBuffer)),
    ).toEqual([0xfe, 0xef, 0xc0, 0xa2, 0xc1, 0x01, 0x01, 0xc3]);
  });

  it('returns confirmed: false when the scale stays non-zero across all tare variants', async () => {
    vi.useFakeTimers();
    const { device, charHelpers, emitNotification } = createMockBleDevice();
    const driver = WebBleEsn00Driver.fromDevice(device);
    createdDrivers.push(driver);

    await driver.connect();
    const w200 = encodeMockEsn00Packet(200, 'g', true);
    emitNotification(new Uint8Array(w200.buffer, w200.byteOffset, w200.byteLength));

    const tarePromise = driver.setTare(true);
    await vi.advanceTimersByTimeAsync(2500);
    const res = await tarePromise;

    expect(res.confirmed).toBe(false);
    expect(charHelpers.writeValueWithResponse).toHaveBeenCalledTimes(2);
    expect(charHelpers.writeValueWithoutResponse).toHaveBeenCalledTimes(2);
  });

  it('startAutoReconnect watches advertisements first, aborts scan before gatt.connect(), and connects hands-free', async () => {
    vi.useFakeTimers();
    const { device, helpers, gatt } = createMockBleDevice({
      withWatchAds: true,
      requireScanStoppedOnConnect: true,
    });
    vi.stubGlobal('navigator', {
      bluetooth: {
        getDevices: vi.fn(async () => [device]),
      },
    });

    const readyDrivers: WebBleEsn00Driver[] = [];
    const stop = await WebBleEsn00Driver.startAutoReconnect((d) => {
      readyDrivers.push(d);
      createdDrivers.push(d);
    });

    // Should be watching advertisements WITHOUT calling gatt.connect() first
    expect(helpers.getWatchState().watchCount).toBe(1);
    expect(helpers.getWatchState().activeWatchAborted).toBe(false);
    expect(gatt.connect).not.toHaveBeenCalled();
    expect(WebBleEsn00Driver.getAutoConnectStatus().phase).toBe('watching_ads');

    // Advertisement arrives -> aborts watchAdvertisements signal, waits 40ms, then connects
    helpers.simulateAdvertisement();
    expect(helpers.getWatchState().activeWatchAborted).toBe(true);

    await vi.advanceTimersByTimeAsync(100);
    expect(gatt.connect).toHaveBeenCalledTimes(1);
    expect(helpers.getWatchState().scanWasActiveDuringConnect).toBe(false);
    expect(readyDrivers).toHaveLength(1);
    expect(readyDrivers[0].info.connected).toBe(true);
    expect(WebBleEsn00Driver.getAutoConnectStatus().phase).toBe('connected');

    stop();
  });

  it('startAutoReconnect matches unnamed permitted device and falls back when watchAdvertisements is unsupported', async () => {
    const { device, gatt } = createMockBleDevice({
      name: '',
      withWatchAds: true,
      watchAdsError: new DOMException('Not supported', 'NotSupportedError'),
    });
    vi.stubGlobal('navigator', {
      bluetooth: {
        getDevices: vi.fn(async () => [device]),
      },
    });

    const readyDrivers: WebBleEsn00Driver[] = [];
    const stop = await WebBleEsn00Driver.startAutoReconnect((d) => {
      readyDrivers.push(d);
      createdDrivers.push(d);
    });

    expect(gatt.connect).toHaveBeenCalledTimes(1);
    expect(readyDrivers).toHaveLength(1);
    expect(readyDrivers[0].info.connected).toBe(true);
    stop();
  });

  it('startPassiveReconnectWatcher aborts watchAdvertisements before calling gatt.connect() on wake advertisement', async () => {
    vi.useFakeTimers();
    const { device, helpers, gatt } = createMockBleDevice({
      withWatchAds: true,
      requireScanStoppedOnConnect: true,
    });
    const driver = WebBleEsn00Driver.fromDevice(device);
    createdDrivers.push(driver);

    await driver.connect();
    expect(driver.info.connected).toBe(true);

    helpers.simulateAutoShutoff(true);
    await Promise.resolve();
    expect(driver.info.connected).toBe(false);
    expect(helpers.getWatchState().watchCount).toBe(1);
    expect(helpers.getWatchState().activeWatchAborted).toBe(false);

    helpers.simulateAdvertisement();
    expect(helpers.getWatchState().activeWatchAborted).toBe(true);

    await vi.advanceTimersByTimeAsync(100);
    expect(gatt.connect).toHaveBeenCalledTimes(2);
    expect(helpers.getWatchState().scanWasActiveDuringConnect).toBe(false);
    expect(driver.info.connected).toBe(true);
  });

  it('dispose() stops timers and listeners without calling gatt.disconnect(), and incoming notifications self-heal connected state', async () => {
    vi.useFakeTimers();
    const { device, emitNotification, gatt } = createMockBleDevice();
    const driver = WebBleEsn00Driver.fromDevice(device);
    createdDrivers.push(driver);

    const connEvents: boolean[] = [];
    driver.onConnectionChange((c) => connEvents.push(c));

    await driver.connect();
    expect(driver.info.connected).toBe(true);

    // Simulate stale info.connected=false while gatt.connected is true -> incoming packet self-heals
    driver.info = { ...driver.info, connected: false };
    expect(driver.info.connected).toBe(false);

    const w85 = encodeMockEsn00Packet(85, 'g', true);
    emitNotification(new Uint8Array(w85.buffer, w85.byteOffset, w85.byteLength));
    expect(driver.info.connected).toBe(true);
    expect(connEvents).toEqual([true, true]);

    // dispose() cleans up without closing the shared GATT connection
    driver.dispose();
    expect(gatt.disconnect).not.toHaveBeenCalled();
  });
});
