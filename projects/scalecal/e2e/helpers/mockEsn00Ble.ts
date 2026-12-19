import type { Page } from '@playwright/test';

export type VirtualTareBehavior = '0x00' | '0x01' | 'ignore';

export interface VirtualEsn00Options {
  prePaired?: boolean;
  requireWatchAdsBeforeConnect?: boolean;
  persistPairing?: boolean;
}

export interface VirtualWriteEvent {
  bytes: number[];
  method: 'withResponse' | 'withoutResponse' | 'legacy';
  timestampMs: number;
}

export interface VirtualEsn00Controller {
  emitWeight(grams: number, isStable?: boolean): Promise<void>;
  emitPlateau(grams: number, steps?: number, intervalMs?: number, isStable?: boolean): Promise<void>;
  emitTare(isTared?: boolean): Promise<void>;
  emitItemState(hasItem: boolean): Promise<void>;
  setTareBehavior(behavior: VirtualTareBehavior): Promise<void>;
  emitAdvertisement(): Promise<void>;
  autoShutoff(emitEvent?: boolean): Promise<void>;
  powerOn(): Promise<void>;
  getWrites(): Promise<number[][]>;
  getWriteEvents(): Promise<VirtualWriteEvent[]>;
  clearWrites(): Promise<void>;
}

/**
 * Installs a virtual Web Bluetooth Etekcity ESN00 scale in `navigator.bluetooth`
 * emitting real 12-byte `0xFE 0xEF 0xC0 0xA2 0xD0 0x05 ...` binary packets so
 * E2E tests exercise the actual `WebBleEsn00Driver`, `parseEsn00Packet`, and `DeltaEngine`.
 */
export async function installVirtualEsn00(
  page: Page,
  options: VirtualEsn00Options = {},
): Promise<VirtualEsn00Controller> {
  await page.addInitScript((initOpts: VirtualEsn00Options) => {
    const ESN00_SERVICE_UUID = '00001910-0000-1000-8000-00805f9b34fb';
    const ESN00_NOTIFY_CHAR_UUID = '00002c12-0000-1000-8000-00805f9b34fb';
    const ESN00_WRITE_CHAR_UUID = '00002c11-0000-1000-8000-00805f9b34fb';
    const PAIR_STORAGE_KEY = '__e2e_esn00_paired';

    const deviceListeners = new Map<string, Set<(ev: Event) => void>>();
    const onceDeviceListeners = new WeakSet<(ev: Event) => void>();
    const charListeners = new Map<string, Set<(ev: Event) => void>>();
    const writes: number[][] = [];
    const writeEvents: Array<{
      bytes: number[];
      method: 'withResponse' | 'withoutResponse' | 'legacy';
      timestampMs: number;
    }> = [];

    const requireWatch = Boolean(initOpts?.requireWatchAdsBeforeConnect);
    const persistPairing = Boolean(initOpts?.persistPairing);
    let poweredOn = true;
    let gattConnected = false;
    let tareBehavior: '0x00' | '0x01' | 'ignore' = '0x00';
    let activeWatchSignal: AbortSignal | null = null;
    let heardAdvertisementSinceWatch = !requireWatch;

    function buildEsn00Measurement(grams: number, isStable: boolean): DataView {
      const packet = new Uint8Array(12);
      packet[0] = 0xfe;
      packet[1] = 0xef;
      packet[2] = 0xc0;
      packet[3] = 0xa2;
      packet[4] = 0xd0;
      packet[5] = 0x05;
      packet[6] = grams < 0 ? 0x01 : 0x00;
      const mag = Math.min(0xffff, Math.round(Math.abs(grams) * 10));
      packet[7] = (mag >> 8) & 0xff;
      packet[8] = mag & 0xff;
      packet[9] = 0x00; // grams
      packet[10] = isStable ? 0x01 : 0x00;
      let sum = 0;
      for (let i = 4; i <= 10; i++) {
        sum += packet[i];
      }
      packet[11] = sum & 0xff;
      return new DataView(packet.buffer);
    }

    function buildControlPacket(type: number, byteVal: number): DataView {
      const packet = new Uint8Array(8);
      packet[0] = 0xfe;
      packet[1] = 0xef;
      packet[2] = 0xc0;
      packet[3] = 0xa2;
      packet[4] = type & 0xff;
      packet[5] = 0x01;
      packet[6] = byteVal & 0xff;
      packet[7] = (type + 1 + byteVal) & 0xff;
      return new DataView(packet.buffer);
    }

    function emitRaw(dv: DataView) {
      if (!gattConnected) return;
      notifyChar.value = dv;
      const set = charListeners.get('characteristicvaluechanged');
      if (!set) return;
      const evt = { target: notifyChar } as unknown as Event;
      for (const cb of [...set]) {
        cb(evt);
      }
    }

    function handleIncomingWrite(
      buf: ArrayBuffer,
      method: 'withResponse' | 'withoutResponse' | 'legacy',
    ) {
      const bytes = Array.from(new Uint8Array(buf));
      writes.push(bytes);
      writeEvents.push({ bytes, method, timestampMs: Date.now() });
      if (bytes.length >= 7 && bytes[4] === 0xc1) {
        const matched =
          (tareBehavior === '0x00' && bytes[6] === 0x00) ||
          (tareBehavior === '0x01' && bytes[6] === 0x01);
        if (matched) {
          setTimeout(() => {
            emitRaw(buildControlPacket(0xd3, 0x00));
            emitRaw(buildEsn00Measurement(0, true));
          }, 30);
        }
      }
    }

    function dispatchDeviceEvent(type: string) {
      const set = deviceListeners.get(type);
      if (!set) return;
      const evt = new Event(type);
      for (const cb of [...set]) {
        if (onceDeviceListeners.has(cb)) set.delete(cb);
        cb(evt);
      }
    }

    const notifyChar = {
      uuid: ESN00_NOTIFY_CHAR_UUID,
      value: null as DataView | null,
      properties: { notify: true },
      addEventListener(type: string, cb: (ev: Event) => void) {
        if (!charListeners.has(type)) charListeners.set(type, new Set());
        charListeners.get(type)!.add(cb);
      },
      removeEventListener(type: string, cb: (ev: Event) => void) {
        charListeners.get(type)?.delete(cb);
      },
      async startNotifications() {
        return notifyChar;
      },
      async stopNotifications() {
        return notifyChar;
      },
    };

    const writeChar = {
      uuid: ESN00_WRITE_CHAR_UUID,
      properties: { writeWithoutResponse: true, write: true },
      async writeValueWithoutResponse(buf: ArrayBuffer) {
        handleIncomingWrite(buf, 'withoutResponse');
      },
      async writeValueWithResponse(buf: ArrayBuffer) {
        handleIncomingWrite(buf, 'withResponse');
      },
      async writeValue(buf: ArrayBuffer) {
        handleIncomingWrite(buf, 'legacy');
      },
    };

    const mockService = {
      async getCharacteristic(uuid: string) {
        if (uuid === ESN00_NOTIFY_CHAR_UUID) return notifyChar;
        if (uuid === ESN00_WRITE_CHAR_UUID) return writeChar;
        throw new Error(`Unknown characteristic: ${uuid}`);
      },
    };

    const mockGatt = {
      get connected() {
        return gattConnected;
      },
      async connect() {
        if (!poweredOn) {
          throw new Error('Virtual ESN00 is powered off');
        }
        if (requireWatch) {
          if (!heardAdvertisementSinceWatch) {
            throw new DOMException('Bluetooth Device is no longer in range.', 'NetworkError');
          }
          if (activeWatchSignal && !activeWatchSignal.aborted) {
            throw new DOMException('BLE scan still active during GATT connect.', 'NetworkError');
          }
        }
        gattConnected = true;
        return mockGatt;
      },
      disconnect() {
        gattConnected = false;
        if (requireWatch) {
          heardAdvertisementSinceWatch = false;
        }
      },
      async getPrimaryService(uuid: string) {
        if (uuid !== ESN00_SERVICE_UUID) {
          throw new Error(`Unknown service: ${uuid}`);
        }
        return mockService;
      },
    };

    const mockDevice = {
      id: 'e2e-esn00-1',
      name: 'Etekcity Nutrition Scale',
      gatt: mockGatt,
      addEventListener(
        type: string,
        cb: (ev: Event) => void,
        opts?: boolean | AddEventListenerOptions,
      ) {
        if (!deviceListeners.has(type)) deviceListeners.set(type, new Set());
        deviceListeners.get(type)!.add(cb);
        if (typeof opts === 'object' && opts?.once) {
          onceDeviceListeners.add(cb);
        }
      },
      removeEventListener(type: string, cb: (ev: Event) => void) {
        deviceListeners.get(type)?.delete(cb);
      },
      async watchAdvertisements(watchOpts?: { signal?: AbortSignal }) {
        activeWatchSignal = watchOpts?.signal ?? null;
        if (requireWatch) {
          heardAdvertisementSinceWatch = false;
        }
      },
    };

    let paired =
      Boolean(initOpts?.prePaired) ||
      (persistPairing && sessionStorage.getItem(PAIR_STORAGE_KEY) === '1');

    Object.defineProperty(navigator, 'bluetooth', {
      configurable: true,
      value: {
        async requestDevice() {
          paired = true;
          if (persistPairing) {
            sessionStorage.setItem(PAIR_STORAGE_KEY, '1');
          }
          // Manual picker discovery counts as in-range so initial connect succeeds immediately
          heardAdvertisementSinceWatch = true;
          return mockDevice;
        },
        async getDevices() {
          return paired ? [mockDevice] : [];
        },
      },
    });

    (window as unknown as Record<string, unknown>).__e2eScale = {
      emitWeight(grams: number, isStable = true) {
        emitRaw(buildEsn00Measurement(grams, isStable));
      },
      emitTare(isTared = true) {
        emitRaw(buildControlPacket(0xd3, isTared ? 0x00 : 0x01));
        if (isTared) {
          emitRaw(buildEsn00Measurement(0, true));
        }
      },
      emitItemState(hasItem: boolean) {
        emitRaw(buildControlPacket(0xe4, hasItem ? 0x00 : 0x01));
      },
      async emitPlateau(grams: number, steps = 10, intervalMs = 110, isStable = true) {
        for (let i = 0; i < steps; i++) {
          (
            window as unknown as {
              __e2eScale: { emitWeight: (g: number, s: boolean) => void };
            }
          ).__e2eScale.emitWeight(grams, isStable);
          if (i < steps - 1) {
            await new Promise((r) => setTimeout(r, intervalMs));
          }
        }
      },
      autoShutoff(emitEvent = true) {
        poweredOn = false;
        gattConnected = false;
        if (requireWatch) {
          heardAdvertisementSinceWatch = false;
        }
        if (emitEvent) {
          dispatchDeviceEvent('gattserverdisconnected');
        }
      },
      powerOn() {
        poweredOn = true;
        heardAdvertisementSinceWatch = true;
        dispatchDeviceEvent('advertisementreceived');
      },
      emitAdvertisement() {
        poweredOn = true;
        heardAdvertisementSinceWatch = true;
        dispatchDeviceEvent('advertisementreceived');
      },
      setTareBehavior(behavior: '0x00' | '0x01' | 'ignore') {
        tareBehavior = behavior;
      },
      getWrites() {
        return writes.slice();
      },
      getWriteEvents() {
        return writeEvents.slice();
      },
      clearWrites() {
        writes.length = 0;
        writeEvents.length = 0;
      },
    };
  }, options);

  return {
    async emitWeight(grams: number, isStable = true) {
      await page.evaluate(
        ([g, s]) =>
          (window as unknown as { __e2eScale: { emitWeight: (g: number, s: boolean) => void } })
            .__e2eScale.emitWeight(g as number, s as boolean),
        [grams, isStable],
      );
    },
    async emitPlateau(grams: number, steps = 10, intervalMs = 110, isStable = true) {
      await page.evaluate(
        ([g, n, ms, s]) =>
          (
            window as unknown as {
              __e2eScale: {
                emitPlateau: (g: number, n: number, ms: number, s: boolean) => Promise<void>;
              };
            }
          ).__e2eScale.emitPlateau(g as number, n as number, ms as number, s as boolean),
        [grams, steps, intervalMs, isStable],
      );
    },
    async autoShutoff(emitEvent = true) {
      await page.evaluate(
        (ev) =>
          (window as unknown as { __e2eScale: { autoShutoff: (ev: boolean) => void } }).__e2eScale
            .autoShutoff(ev),
        emitEvent,
      );
    },
    async powerOn() {
      await page.evaluate(() =>
        (window as unknown as { __e2eScale: { powerOn: () => void } }).__e2eScale.powerOn(),
      );
    },
    async emitAdvertisement() {
      await page.evaluate(() =>
        (window as unknown as { __e2eScale: { emitAdvertisement: () => void } }).__e2eScale.emitAdvertisement(),
      );
    },
    async getWrites() {
      return page.evaluate(() =>
        (window as unknown as { __e2eScale: { getWrites: () => number[][] } }).__e2eScale.getWrites(),
      );
    },
    async getWriteEvents() {
      return page.evaluate(() =>
        (
          window as unknown as { __e2eScale: { getWriteEvents: () => VirtualWriteEvent[] } }
        ).__e2eScale.getWriteEvents(),
      );
    },
    async setTareBehavior(behavior: VirtualTareBehavior) {
      await page.evaluate(
        (b) =>
          (
            window as unknown as {
              __e2eScale: { setTareBehavior: (b: VirtualTareBehavior) => void };
            }
          ).__e2eScale.setTareBehavior(b),
        behavior,
      );
    },
    async clearWrites() {
      await page.evaluate(() =>
        (window as unknown as { __e2eScale: { clearWrites: () => void } }).__e2eScale.clearWrites(),
      );
    },
    async emitTare(isTared = true) {
      await page.evaluate(
        (t) =>
          (window as unknown as { __e2eScale: { emitTare: (t: boolean) => void } }).__e2eScale
            .emitTare(t),
        isTared,
      );
    },
    async emitItemState(hasItem: boolean) {
      await page.evaluate(
        (h) =>
          (window as unknown as { __e2eScale: { emitItemState: (h: boolean) => void } }).__e2eScale
            .emitItemState(h),
        hasItem,
      );
    },
  };
}
