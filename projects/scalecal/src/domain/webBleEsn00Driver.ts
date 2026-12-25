import {
  DIS_SERVICE_UUID,
  ESN00_NOTIFY_CHAR_UUID,
  ESN00_SERVICE_UUID,
  ESN00_WRITE_CHAR_UUID,
  type Esn00NutritionPayload,
  bytesToHex,
  chunkBlePacket,
  dataViewToHex,
  encodeEsn00SetNutritionPacket,
  encodeEsn00SetTarePacket,
  encodeEsn00SetUnitPacket,
  parseEsn00ControlPacket,
  parseEsn00Packet,
} from './esn00Parser';
import type {
  ConnectionListener,
  DisconnectListener,
  SampleListener,
  ScaleDriver,
  ScaleTareResult,
} from './scaleDriver';
import type { FoodItem, ScaleInfo, WeightSample } from './types';

export type BleWriteMode = 'withResponse' | 'withoutResponse';

export interface Esn00TareVariant {
  payloadByte: 0x00 | 0x01;
  writeMode: BleWriteMode;
}

export interface RawBleLogEntry {
  timestampMs: number;
  deviceId: string;
  deviceName: string;
  rawHex: string;
  parsedGrams: number | null;
  unit: string | null;
  isStable: boolean | null;
  direction?: 'rx' | 'tx';
  note?: string;
}

export interface KnownBleScale {
  id: string;
  name: string;
}

interface BluetoothWithGetDevices {
  getDevices?: () => Promise<BluetoothDevice[]>;
}

export interface BleAutoConnectStatus {
  supported: boolean;
  hasGetDevices: boolean;
  hasWatchAdvertisements: boolean;
  permittedCount: number;
  knownScaleNames: string[];
  phase:
    | 'idle'
    | 'unsupported'
    | 'no_permitted_devices'
    | 'watching_ads'
    | 'connecting'
    | 'connected'
    | 'error';
  lastDetail: string;
  updatedAt: number;
}

const KNOWN_SCALES_KEY = 'scalecal_known_ble_scales';
const TARE_VARIANT_KEY_PREFIX = 'scalecal_esn00_tare_variant:';
const INTER_COMMAND_DELAY_MS = 85;
const TARE_CONFIRM_TIMEOUT_MS = 450;
const CONNECT_TIMEOUT_MS = 8000;
const SCAN_STOP_SETTLE_MS = 40;
const memoryTareVariantCache = new Map<string, Esn00TareVariant>();

function hasGetDevicesApi(): boolean {
  if (!isWebBluetoothSupported()) return false;
  const bt = navigator.bluetooth as unknown as BluetoothWithGetDevices;
  return typeof bt.getDevices === 'function';
}

function hasWatchAdvertisementsPrototype(): boolean {
  const ctor = (
    globalThis as { BluetoothDevice?: { prototype?: { watchAdvertisements?: unknown } } }
  ).BluetoothDevice;
  return typeof ctor?.prototype?.watchAdvertisements === 'function';
}

const autoConnectStatusListeners = new Set<(status: BleAutoConnectStatus) => void>();
let autoConnectStatus: BleAutoConnectStatus = {
  supported: isWebBluetoothSupported(),
  hasGetDevices: hasGetDevicesApi(),
  hasWatchAdvertisements: hasWatchAdvertisementsPrototype(),
  permittedCount: 0,
  knownScaleNames: [],
  phase: 'idle',
  lastDetail: 'Waiting to check paired devices',
  updatedAt: Date.now(),
};

function updateAutoConnectStatus(partial: Partial<BleAutoConnectStatus>): BleAutoConnectStatus {
  autoConnectStatus = {
    ...autoConnectStatus,
    ...partial,
    supported: partial.supported ?? isWebBluetoothSupported(),
    hasGetDevices: partial.hasGetDevices ?? hasGetDevicesApi(),
    hasWatchAdvertisements:
      partial.hasWatchAdvertisements ??
      (autoConnectStatus.hasWatchAdvertisements || hasWatchAdvertisementsPrototype()),
    updatedAt: Date.now(),
  };
  for (const listener of [...autoConnectStatusListeners]) {
    listener(autoConnectStatus);
  }
  return autoConnectStatus;
}

async function connectGattWithTimeout(
  gatt: BluetoothRemoteGATTServer,
  timeoutMs: number,
): Promise<BluetoothRemoteGATTServer> {
  const connectPromise = gatt.connect();
  // Prevent unhandled rejection if timeout fires first and connectPromise rejects later
  connectPromise.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('BLE GATT connect timed out.'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([connectPromise, timeoutPromise]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

export function clearCachedTareVariants(): void {
  memoryTareVariantCache.clear();
  if (typeof localStorage === 'undefined') return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(TARE_VARIANT_KEY_PREFIX)) {
        toRemove.push(key);
      }
    }
    for (const key of toRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

function getCachedTareVariant(deviceId: string): Esn00TareVariant | null {
  if (!deviceId) return null;
  const mem = memoryTareVariantCache.get(deviceId);
  if (mem) return mem;
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${TARE_VARIANT_KEY_PREFIX}${deviceId}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const candidate = parsed as Partial<Esn00TareVariant>;
    if (
      (candidate.payloadByte === 0x00 || candidate.payloadByte === 0x01) &&
      (candidate.writeMode === 'withResponse' || candidate.writeMode === 'withoutResponse')
    ) {
      const variant = { payloadByte: candidate.payloadByte, writeMode: candidate.writeMode };
      memoryTareVariantCache.set(deviceId, variant);
      return variant;
    }
  } catch {
    // Ignore storage/JSON errors
  }
  return null;
}

function saveCachedTareVariant(deviceId: string, variant: Esn00TareVariant): void {
  if (!deviceId) return;
  memoryTareVariantCache.set(deviceId, variant);
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${TARE_VARIANT_KEY_PREFIX}${deviceId}`, JSON.stringify(variant));
  } catch {
    // Ignore storage quota errors
  }
}

function getKnownScales(): KnownBleScale[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(KNOWN_SCALES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is KnownBleScale =>
        Boolean(item && typeof item === 'object' && typeof (item as KnownBleScale).id === 'string'),
    );
  } catch {
    return [];
  }
}

function rememberKnownScale(id: string, name: string): void {
  if (typeof localStorage === 'undefined' || !id) return;
  const list = getKnownScales().filter((s) => s.id !== id);
  list.unshift({ id, name: name || 'Etekcity ESN00' });
  try {
    localStorage.setItem(KNOWN_SCALES_KEY, JSON.stringify(list.slice(0, 8)));
  } catch {
    // Ignore storage quota errors
  }
}

export function exportBleScaleConfigs(): {
  knownScales: KnownBleScale[];
  tareVariants: Record<string, Esn00TareVariant>;
} {
  const knownScales = getKnownScales();
  const tareVariants: Record<string, Esn00TareVariant> = {};
  for (const [deviceId, variant] of memoryTareVariantCache.entries()) {
    tareVariants[deviceId] = { ...variant };
  }
  if (typeof localStorage !== 'undefined') {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(TARE_VARIANT_KEY_PREFIX)) continue;
        const deviceId = key.slice(TARE_VARIANT_KEY_PREFIX.length);
        if (!deviceId) continue;
        const variant = getCachedTareVariant(deviceId);
        if (variant) {
          tareVariants[deviceId] = { ...variant };
        }
      }
    } catch {
      // Ignore storage access errors
    }
  }
  return { knownScales, tareVariants };
}

export function importBleScaleConfigs(
  configs: {
    knownScales?: KnownBleScale[];
    tareVariants?: Record<string, Esn00TareVariant>;
  },
  mode: 'merge' | 'replace' = 'merge',
): void {
  if (mode === 'replace') {
    clearCachedTareVariants();
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(KNOWN_SCALES_KEY);
      } catch {
        // Ignore storage errors
      }
    }
  }

  if (Array.isArray(configs.knownScales)) {
    const existing = mode === 'replace' ? [] : getKnownScales();
    const seen = new Set<string>();
    const merged: KnownBleScale[] = [];
    for (const s of [...configs.knownScales, ...existing]) {
      if (!s || typeof s.id !== 'string' || !s.id.trim() || seen.has(s.id)) continue;
      seen.add(s.id);
      merged.push({
        id: s.id.trim(),
        name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : 'Etekcity ESN00',
      });
      if (merged.length >= 8) break;
    }
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(KNOWN_SCALES_KEY, JSON.stringify(merged));
      } catch {
        // Ignore storage quota errors
      }
    }
  }

  if (configs.tareVariants && typeof configs.tareVariants === 'object') {
    for (const [deviceId, variant] of Object.entries(configs.tareVariants)) {
      if (
        deviceId &&
        variant &&
        (variant.payloadByte === 0x00 || variant.payloadByte === 0x01) &&
        (variant.writeMode === 'withResponse' || variant.writeMode === 'withoutResponse')
      ) {
        saveCachedTareVariant(deviceId, {
          payloadByte: variant.payloadByte,
          writeMode: variant.writeMode,
        });
      }
    }
  }
}

function isLikelyEsn00Device(device: BluetoothDevice, knownIds: Set<string>): boolean {
  if (knownIds.has(device.id)) return true;
  const name = device.name ?? '';
  return /etekcity|esn00|vesync|nutrition\s*scale/i.test(name);
}

export function isWebBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

export class WebBleEsn00Driver implements ScaleDriver {
  public info: ScaleInfo;
  private device: BluetoothDevice;
  private notifyChar: BluetoothRemoteGATTCharacteristic | null = null;
  private writeChar: BluetoothRemoteGATTCharacteristic | null = null;
  private sampleListeners = new Set<SampleListener>();
  private disconnectListeners = new Set<DisconnectListener>();
  private connectionListeners = new Set<ConnectionListener>();
  private rawLogListeners = new Set<(entry: RawBleLogEntry) => void>();
  private recentRawLogs: RawBleLogEntry[] = [];
  private writeQueue: Promise<void> = Promise.resolve();
  private lastCommandEndMs = 0;
  private tareInProgress = false;
  private tareConfirmCount = 0;
  private tareProbeStartWeightG: number | null = null;
  private tareWaiters = new Set<() => void>();
  private pendingNutrition: { packet: Uint8Array; note: string } | null = null;
  private nutritionFlushPromise: Promise<void> | null = null;
  private lastItemPresent: boolean | null = null;
  private lastWeightGrams = 0;
  private lastTareEmitMs = 0;
  private connectInFlight: Promise<void> | null = null;
  private manualDisconnect = false;
  private reconnectAbort: AbortController | null = null;
  private healthCheckTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private visibilityHandler: (() => void) | null = null;

  private constructor(device: BluetoothDevice) {
    this.device = device;
    this.info = {
      id: device.id,
      name: device.name || 'Etekcity ESN00',
      kind: 'ble',
      connected: Boolean(device.gatt?.connected),
    };
  }

  public static fromDevice(device: BluetoothDevice): WebBleEsn00Driver {
    return new WebBleEsn00Driver(device);
  }

  public static async requestScale(filterByName = false): Promise<WebBleEsn00Driver> {
    if (!isWebBluetoothSupported()) {
      throw new Error(
        'Web Bluetooth is not available in this browser. Use Android Chrome / TWA or Desktop Chrome.',
      );
    }

    const options: RequestDeviceOptions = filterByName
      ? {
          filters: [{ namePrefix: 'Etekcity' }, { namePrefix: 'ESN00' }],
          optionalServices: [ESN00_SERVICE_UUID, DIS_SERVICE_UUID],
        }
      : {
          acceptAllDevices: true,
          optionalServices: [ESN00_SERVICE_UUID, DIS_SERVICE_UUID],
        };

    const device = await navigator.bluetooth.requestDevice(options);
    return new WebBleEsn00Driver(device);
  }

  /**
   * Returns the latest Web Bluetooth auto-connect status snapshot for diagnostics UI.
   */
  public static getAutoConnectStatus(): BleAutoConnectStatus {
    return {
      ...autoConnectStatus,
      supported: isWebBluetoothSupported(),
      hasGetDevices: hasGetDevicesApi(),
      knownScaleNames:
        autoConnectStatus.knownScaleNames.length > 0
          ? autoConnectStatus.knownScaleNames
          : getKnownScales().map((s) => s.name),
    };
  }

  public static subscribeAutoConnectStatus(
    listener: (status: BleAutoConnectStatus) => void,
  ): () => void {
    autoConnectStatusListeners.add(listener);
    return () => autoConnectStatusListeners.delete(listener);
  }

  /**
   * Automatically reconnects to previously permitted ESN00 scales via `navigator.bluetooth.getDevices()`
   * and watches passive BLE advertisements first, aborting the scan right before calling `gatt.connect()`.
   */
  public static async startAutoReconnect(
    onDriverReady: (driver: WebBleEsn00Driver) => void,
    activeDriverIds: Set<string> = new Set(),
  ): Promise<() => void> {
    const knownScaleNames = getKnownScales().map((s) => s.name);
    if (!isWebBluetoothSupported()) {
      updateAutoConnectStatus({
        supported: false,
        hasGetDevices: false,
        permittedCount: 0,
        knownScaleNames,
        phase: 'unsupported',
        lastDetail: 'Web Bluetooth is not available in this browser.',
      });
      return () => {};
    }
    const bt = navigator.bluetooth as unknown as BluetoothWithGetDevices;
    if (typeof bt.getDevices !== 'function') {
      updateAutoConnectStatus({
        supported: true,
        hasGetDevices: false,
        permittedCount: 0,
        knownScaleNames,
        phase: 'unsupported',
        lastDetail: 'navigator.bluetooth.getDevices() is unsupported in this browser.',
      });
      return () => {};
    }

    const controller = new AbortController();
    const { signal } = controller;

    try {
      const devices = await bt.getDevices();
      if (signal.aborted) return () => {};

      const knownIds = new Set(getKnownScales().map((s) => s.id));
      const anyWatchAds = devices.some((d) => typeof d.watchAdvertisements === 'function');

      if (devices.length === 0) {
        updateAutoConnectStatus({
          supported: true,
          hasGetDevices: true,
          hasWatchAdvertisements: anyWatchAds || hasWatchAdvertisementsPrototype(),
          permittedCount: 0,
          knownScaleNames,
          phase: 'no_permitted_devices',
          lastDetail:
            knownScaleNames.length > 0
              ? `Chrome returned 0 permitted devices (previously paired: ${knownScaleNames.join(', ')}). Tap Bluetooth to re-pair.`
              : 'No previously permitted scale in Chrome yet. Tap Bluetooth to pair once.',
        });
        return () => {};
      }

      const likely = devices.filter((d) => isLikelyEsn00Device(d, knownIds));
      // Broaden fallback when Chrome omits device.name prior to receiving an advertisement
      const matched = likely.length > 0 ? likely : devices;

      updateAutoConnectStatus({
        supported: true,
        hasGetDevices: true,
        hasWatchAdvertisements: anyWatchAds || hasWatchAdvertisementsPrototype(),
        permittedCount: devices.length,
        knownScaleNames,
      });

      for (const dev of matched) {
        if (signal.aborted) break;
        if (activeDriverIds.has(dev.id)) continue;

        const driver = new WebBleEsn00Driver(dev);
        let advController: AbortController | null = null;
        let retryTimer: ReturnType<typeof setTimeout> | null = null;
        let tryPromise: Promise<boolean> | null = null;

        const stopAdv = () => {
          advController?.abort();
          advController = null;
        };

        const clearRetryTimer = () => {
          if (retryTimer !== null) {
            clearTimeout(retryTimer);
            retryTimer = null;
          }
        };

        signal.addEventListener(
          'abort',
          () => {
            stopAdv();
            clearRetryTimer();
          },
          { once: true },
        );

        const tryConnect = (source: string): Promise<boolean> => {
          if (tryPromise) {
            return tryPromise;
          }
          tryPromise = (async () => {
            if (signal.aborted || driver.info.connected) {
              return driver.info.connected;
            }
            const hadAdv = advController !== null;
            // Abort watchAdvertisements BEFORE gatt.connect() to avoid Android BLE scan/connect collision
            stopAdv();
            if (hadAdv) {
              await new Promise((resolve) => setTimeout(resolve, SCAN_STOP_SETTLE_MS));
            }
            if (signal.aborted || driver.info.connected) {
              return driver.info.connected;
            }
            updateAutoConnectStatus({
              phase: 'connecting',
              lastDetail: `Connecting to ${driver.info.name} (${source})...`,
            });
            try {
              await driver.connect();
              if (!signal.aborted) {
                clearRetryTimer();
                updateAutoConnectStatus({
                  phase: 'connected',
                  lastDetail: `Auto-connected to ${driver.info.name}`,
                });
                onDriverReady(driver);
              }
              return true;
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (!signal.aborted) {
                updateAutoConnectStatus({
                  phase: typeof dev.watchAdvertisements === 'function' ? 'watching_ads' : 'error',
                  lastDetail: `Auto-connect (${source}) waiting: ${msg}`,
                });
              }
              return false;
            }
          })().finally(() => {
            tryPromise = null;
          });
          return tryPromise;
        };

        const startAdvWatch = async (): Promise<boolean> => {
          stopAdv();
          if (
            signal.aborted ||
            driver.info.connected ||
            typeof dev.watchAdvertisements !== 'function'
          ) {
            return false;
          }
          const localAdv = new AbortController();
          advController = localAdv;
          const onAdv = () => {
            if (signal.aborted || driver.info.connected) return;
            void tryConnect('advertisement').then((ok) => {
              if (!ok && !signal.aborted && !driver.info.connected) {
                void startAdvWatch();
              }
            });
          };
          dev.addEventListener('advertisementreceived', onAdv, { once: true });
          localAdv.signal.addEventListener(
            'abort',
            () => {
              dev.removeEventListener('advertisementreceived', onAdv);
            },
            { once: true },
          );
          try {
            updateAutoConnectStatus({
              hasWatchAdvertisements: true,
              phase: 'watching_ads',
              lastDetail: `Listening for ${driver.info.name} advertisements...`,
            });
            await dev.watchAdvertisements({ signal: localAdv.signal });
            return true;
          } catch (err) {
            stopAdv();
            const msg = err instanceof Error ? err.message : String(err);
            updateAutoConnectStatus({
              hasWatchAdvertisements: false,
              lastDetail: `watchAdvertisements unavailable: ${msg}`,
            });
            return false;
          }
        };

        if (dev.gatt?.connected) {
          await tryConnect('already-connected');
        } else if (typeof dev.watchAdvertisements === 'function') {
          const watching = await startAdvWatch();
          if (!watching) {
            await tryConnect('direct-fallback');
          }
        } else {
          await tryConnect('direct');
        }

        if (!driver.info.connected && !signal.aborted) {
          const scheduleInitialRetry = (delayMs = 2200) => {
            if (signal.aborted || driver.info.connected) return;
            clearRetryTimer();
            retryTimer = setTimeout(() => {
              retryTimer = null;
              if (signal.aborted || driver.info.connected) return;
              if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                scheduleInitialRetry(3500);
                return;
              }
              void tryConnect('poll').then((ok) => {
                if (!ok && !signal.aborted && !driver.info.connected) {
                  void startAdvWatch();
                  scheduleInitialRetry(3500);
                }
              });
            }, delayMs);
          };
          scheduleInitialRetry(2200);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateAutoConnectStatus({
        phase: 'error',
        lastDetail: `Auto-connect failed: ${msg}`,
      });
    }

    return () => {
      controller.abort();
    };
  }

  public async connect(): Promise<void> {
    if (this.connectInFlight) {
      return this.connectInFlight;
    }

    this.connectInFlight = (async () => {
      if (!this.device.gatt) {
        throw new Error('Selected BLE device has no GATT server.');
      }

      this.manualDisconnect = false;

      this.device.removeEventListener('gattserverdisconnected', this.handleGattDisconnected);
      this.device.addEventListener('gattserverdisconnected', this.handleGattDisconnected);

      const server = this.device.gatt.connected
        ? this.device.gatt
        : await connectGattWithTimeout(this.device.gatt, CONNECT_TIMEOUT_MS);
      const service = await server.getPrimaryService(ESN00_SERVICE_UUID);
      const char = await service.getCharacteristic(ESN00_NOTIFY_CHAR_UUID);

      if (this.notifyChar && this.notifyChar !== char) {
        this.notifyChar.removeEventListener(
          'characteristicvaluechanged',
          this.handleCharacteristicChanged,
        );
      }
      this.notifyChar = char;

      try {
        this.writeChar = await service.getCharacteristic(ESN00_WRITE_CHAR_UUID);
      } catch {
        this.writeChar = null;
      }

      char.removeEventListener('characteristicvaluechanged', this.handleCharacteristicChanged);
      char.addEventListener('characteristicvaluechanged', this.handleCharacteristicChanged);
      await char.startNotifications();

      this.info = {
        ...this.info,
        name: this.device.name || this.info.name,
        connected: true,
      };
      this.lastItemPresent = null;
      this.lastWeightGrams = 0;
      this.pendingNutrition = null;
      this.stopReconnectWatcher();
      rememberKnownScale(this.info.id, this.info.name);
      updateAutoConnectStatus({
        phase: 'connected',
        knownScaleNames: getKnownScales().map((s) => s.name),
        lastDetail: `Connected to ${this.info.name}`,
      });
      this.startHealthCheck();
      this.emitConnectionChange(true);
    })();

    try {
      await this.connectInFlight;
    } finally {
      this.connectInFlight = null;
    }
  }

  public triggerReconnect(): void {
    if (this.manualDisconnect || this.info.connected || this.connectInFlight) {
      return;
    }
    void this.connect().catch(() => {
      this.startPassiveReconnectWatcher();
    });
  }

  /**
   * Releases timers, event listeners, and subscriber sets without closing `device.gatt`,
   * so a replacement driver instance sharing the same `BluetoothDevice` stays connected.
   */
  public dispose(): void {
    this.stopHealthCheck();
    this.stopReconnectWatcher();
    if (this.notifyChar) {
      try {
        this.notifyChar.removeEventListener(
          'characteristicvaluechanged',
          this.handleCharacteristicChanged,
        );
      } catch {
        // Ignore cleanup errors on closed characteristic
      }
      this.notifyChar = null;
    }
    this.device.removeEventListener('gattserverdisconnected', this.handleGattDisconnected);
    this.writeChar = null;
    this.pendingNutrition = null;
    this.sampleListeners.clear();
    this.disconnectListeners.clear();
    this.connectionListeners.clear();
    this.rawLogListeners.clear();
  }

  public async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    this.pendingNutrition = null;
    this.stopHealthCheck();
    this.stopReconnectWatcher();

    if (this.notifyChar) {
      try {
        this.notifyChar.removeEventListener(
          'characteristicvaluechanged',
          this.handleCharacteristicChanged,
        );
        await this.notifyChar.stopNotifications();
      } catch {
        // Ignore errors if already disconnected
      }
      this.notifyChar = null;
    }
    this.writeChar = null;
    this.device.removeEventListener('gattserverdisconnected', this.handleGattDisconnected);
    if (this.device.gatt?.connected) {
      this.device.gatt.disconnect();
    }
    this.info = { ...this.info, connected: false };
    this.emitConnectionChange(false);
  }

  public async setNutritionDisplay(
    input: FoodItem | Esn00NutritionPayload | null,
    weightGrams = 100,
  ): Promise<void> {
    const packet = encodeEsn00SetNutritionPacket(input, weightGrams);
    const note =
      input === null
        ? 'SET_NUTRITION: Clear'
        : 'kcalPer100g' in input
          ? `SET_NUTRITION: ${input.name} @ ${Math.round(weightGrams * 10) / 10}g`
          : `SET_NUTRITION: ${Math.round(input.calories)} kcal`;
    this.pendingNutrition = { packet, note };
    return this.flushPendingNutrition();
  }

  private flushPendingNutrition(): Promise<void> {
    if (this.tareInProgress) {
      return Promise.resolve();
    }
    if (this.nutritionFlushPromise) {
      return this.nutritionFlushPromise;
    }
    this.nutritionFlushPromise = (async () => {
      try {
        while (this.pendingNutrition && !this.tareInProgress) {
          const next = this.pendingNutrition;
          this.pendingNutrition = null;
          await this.enqueueWrite(next.packet, next.note);
        }
      } finally {
        this.nutritionFlushPromise = null;
      }
    })();
    return this.nutritionFlushPromise;
  }

  public getRecentRawLogs(): RawBleLogEntry[] {
    return [...this.recentRawLogs];
  }

  public getWriteCharCapabilities(): {
    hasWriteChar: boolean;
    write: boolean;
    writeWithoutResponse: boolean;
  } {
    if (!this.writeChar) {
      return { hasWriteChar: false, write: false, writeWithoutResponse: false };
    }
    const props = this.writeChar.properties;
    return {
      hasWriteChar: true,
      write: Boolean(props?.write),
      writeWithoutResponse: Boolean(props?.writeWithoutResponse),
    };
  }

  private recordRawLog(entry: RawBleLogEntry): void {
    this.recentRawLogs = [entry, ...this.recentRawLogs].slice(0, 120);
    for (const cb of this.rawLogListeners) {
      cb(entry);
    }
  }

  private notifyTareConfirmed(): void {
    this.tareConfirmCount += 1;
    for (const wake of [...this.tareWaiters]) {
      this.tareWaiters.delete(wake);
      wake();
    }
  }

  private waitForTareConfirmation(beforeCount: number, timeoutMs: number): Promise<boolean> {
    if (this.tareConfirmCount > beforeCount || Math.abs(this.lastWeightGrams) <= 0.5) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.tareWaiters.delete(onSignal);
        resolve(ok);
      };
      const onSignal = () => {
        if (this.tareConfirmCount > beforeCount || Math.abs(this.lastWeightGrams) <= 0.5) {
          finish(true);
        }
      };
      const timer = setTimeout(() => {
        finish(this.tareConfirmCount > beforeCount || Math.abs(this.lastWeightGrams) <= 0.5);
      }, timeoutMs);
      this.tareWaiters.add(onSignal);
    });
  }

  public async setTare(shouldTare = true): Promise<ScaleTareResult> {
    if (!this.device.gatt?.connected) {
      throw new Error('ESN00 scale is not connected.');
    }
    if (!this.writeChar) {
      throw new Error('ESN00 write characteristic (0x2c11) is unavailable on this device.');
    }

    this.pendingNutrition = null;
    if (!shouldTare) {
      const clearPacket = encodeEsn00SetTarePacket(false);
      await this.enqueueWrite(clearPacket, 'SET_TARE: CLEAR (0x01)', 'withResponse');
      return { confirmed: true, variant: 'clear' };
    }

    const baseCandidates: Esn00TareVariant[] = [
      { payloadByte: 0x00, writeMode: 'withResponse' },
      { payloadByte: 0x01, writeMode: 'withResponse' },
      { payloadByte: 0x00, writeMode: 'withoutResponse' },
      { payloadByte: 0x01, writeMode: 'withoutResponse' },
    ];
    const cached = getCachedTareVariant(this.info.id);
    const ordered = cached
      ? [
          cached,
          ...baseCandidates.filter(
            (c) => !(c.payloadByte === cached.payloadByte && c.writeMode === cached.writeMode),
          ),
        ]
      : baseCandidates;

    const caps = this.getWriteCharCapabilities();
    const hasExplicitProps = Boolean(this.writeChar.properties);
    const supported = hasExplicitProps
      ? ordered.filter((c) =>
          c.writeMode === 'withResponse' ? caps.write : caps.writeWithoutResponse,
        )
      : ordered;
    const candidates = supported.length > 0 ? supported : ordered;

    this.tareInProgress = true;
    try {
      // Scale already reads 0.0g: send preferred command without probing zero-transition deltas
      if (Math.abs(this.lastWeightGrams) <= 0.5) {
        const first = candidates[0];
        const hexByte = `0x0${first.payloadByte}`;
        const pkt = encodeEsn00SetTarePacket(first.payloadByte === 0x00);
        await this.enqueueWrite(pkt, `SET_TARE: ${hexByte} (${first.writeMode})`, first.writeMode);
        this.pendingNutrition = null;
        return { confirmed: true, variant: `already-zero:${hexByte}:${first.writeMode}` };
      }

      this.tareProbeStartWeightG = Math.abs(this.lastWeightGrams);
      for (const cand of candidates) {
        const hexByte = `0x0${cand.payloadByte}`;
        const label = `SET_TARE: ${hexByte} (${cand.writeMode})`;
        const packet = encodeEsn00SetTarePacket(cand.payloadByte === 0x00);
        const beforeCount = this.tareConfirmCount;

        try {
          await this.enqueueWrite(packet, label, cand.writeMode);
        } catch (err) {
          if (!this.device.gatt?.connected) {
            throw err;
          }
          this.recordRawLog({
            timestampMs: Date.now(),
            deviceId: this.info.id,
            deviceName: this.info.name,
            rawHex: bytesToHex(packet),
            parsedGrams: null,
            unit: null,
            isStable: null,
            direction: 'tx',
            note: `${label} ERROR: ${err instanceof Error ? err.message : String(err)}`,
          });
          continue;
        }

        const confirmed = await this.waitForTareConfirmation(
          beforeCount,
          TARE_CONFIRM_TIMEOUT_MS,
        );
        if (confirmed) {
          saveCachedTareVariant(this.info.id, cand);
          this.pendingNutrition = null;
          return { confirmed: true, variant: `${hexByte}:${cand.writeMode}` };
        }
      }

      return {
        confirmed: false,
        reason: 'ESN00 did not confirm remote tare (weight stayed non-zero).',
      };
    } finally {
      this.tareInProgress = false;
      this.tareProbeStartWeightG = null;
      if (this.pendingNutrition) {
        void this.flushPendingNutrition();
      }
    }
  }

  public async sendRawCommand(
    packet: Uint8Array,
    note: string,
    writeMode?: BleWriteMode,
  ): Promise<void> {
    await this.enqueueWrite(packet, note, writeMode);
  }

  public async sendUnitCommand(unitCode = 0x00): Promise<void> {
    const unitNames: Record<number, string> = {
      0x00: 'g',
      0x01: 'lb:oz',
      0x02: 'ml',
      0x03: 'fl_oz',
      0x04: 'ml milk',
      0x05: 'fl_oz milk',
      0x06: 'oz',
    };
    const label = unitNames[unitCode] ?? `0x${unitCode.toString(16)}`;
    await this.enqueueWrite(encodeEsn00SetUnitPacket(unitCode), `SET_UNIT: ${label}`, 'withResponse');
  }

  public onSample(listener: SampleListener): () => void {
    this.sampleListeners.add(listener);
    return () => this.sampleListeners.delete(listener);
  }

  public onDisconnect(listener: DisconnectListener): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  public onConnectionChange(listener: ConnectionListener): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  public onRawPacket(listener: (entry: RawBleLogEntry) => void): () => void {
    this.rawLogListeners.add(listener);
    return () => this.rawLogListeners.delete(listener);
  }

  private emitConnectionChange(connected: boolean): void {
    for (const cb of this.connectionListeners) {
      cb(connected);
    }
  }

  private enqueueWrite(
    packet: Uint8Array,
    note: string,
    modeOverride?: BleWriteMode,
  ): Promise<void> {
    const run = this.writeQueue.then(
      () => this.writeCommand(packet, note, modeOverride),
      () => this.writeCommand(packet, note, modeOverride),
    );
    this.writeQueue = run.catch(() => {});
    return run;
  }

  private async writeChunk(
    chunk: Uint8Array,
    preferredMode: BleWriteMode,
  ): Promise<BleWriteMode | 'legacy'> {
    if (!this.writeChar) {
      throw new Error('ESN00 write characteristic (0x2c11) is unavailable on this device.');
    }
    const buffer = chunk.buffer.slice(
      chunk.byteOffset,
      chunk.byteOffset + chunk.byteLength,
    ) as ArrayBuffer;

    const props = this.writeChar.properties;
    const canWithResponse =
      props?.write !== false && typeof this.writeChar.writeValueWithResponse === 'function';
    const canWithoutResponse =
      props?.writeWithoutResponse !== false &&
      typeof this.writeChar.writeValueWithoutResponse === 'function';

    if (preferredMode === 'withResponse') {
      if (canWithResponse) {
        try {
          await this.writeChar.writeValueWithResponse(buffer);
          return 'withResponse';
        } catch (err) {
          if (
            err instanceof DOMException &&
            (err.name === 'NotSupportedError' || err.name === 'InvalidModificationError') &&
            typeof this.writeChar.writeValueWithoutResponse === 'function'
          ) {
            await this.writeChar.writeValueWithoutResponse(buffer);
            return 'withoutResponse';
          }
          throw err;
        }
      }
      if (typeof this.writeChar.writeValueWithoutResponse === 'function') {
        await this.writeChar.writeValueWithoutResponse(buffer);
        return 'withoutResponse';
      }
      if (typeof this.writeChar.writeValue === 'function') {
        await this.writeChar.writeValue(buffer);
        return 'legacy';
      }
    } else {
      if (canWithoutResponse) {
        try {
          await this.writeChar.writeValueWithoutResponse(buffer);
          return 'withoutResponse';
        } catch (err) {
          if (
            err instanceof DOMException &&
            (err.name === 'NotSupportedError' || err.name === 'InvalidModificationError') &&
            typeof this.writeChar.writeValueWithResponse === 'function'
          ) {
            await this.writeChar.writeValueWithResponse(buffer);
            return 'withResponse';
          }
          throw err;
        }
      }
      if (typeof this.writeChar.writeValueWithResponse === 'function') {
        await this.writeChar.writeValueWithResponse(buffer);
        return 'withResponse';
      }
      if (typeof this.writeChar.writeValue === 'function') {
        await this.writeChar.writeValue(buffer);
        return 'legacy';
      }
    }

    await this.writeChar.writeValue(buffer);
    return 'legacy';
  }

  private async writeCommand(
    packet: Uint8Array,
    note: string,
    modeOverride?: BleWriteMode,
  ): Promise<void> {
    if (!this.device.gatt?.connected) {
      throw new Error('ESN00 scale is not connected.');
    }
    if (!this.writeChar) {
      throw new Error('ESN00 write characteristic (0x2c11) is unavailable on this device.');
    }

    if (this.lastCommandEndMs > 0) {
      const elapsed = Date.now() - this.lastCommandEndMs;
      if (elapsed < INTER_COMMAND_DELAY_MS) {
        await new Promise((resolve) => setTimeout(resolve, INTER_COMMAND_DELAY_MS - elapsed));
      }
    }

    const preferredMode: BleWriteMode =
      modeOverride ?? (packet.length <= 20 ? 'withResponse' : 'withoutResponse');
    const chunks = chunkBlePacket(packet, 20);
    let actualMode: BleWriteMode | 'legacy' = preferredMode;

    try {
      for (let i = 0; i < chunks.length; i++) {
        actualMode = await this.writeChunk(chunks[i], preferredMode);
        if (i < chunks.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
    } finally {
      this.lastCommandEndMs = Date.now();
    }

    const chunkSuffix = chunks.length > 1 ? ` (${chunks.length} chunks)` : '';
    const noteHasMode =
      note.includes('(withResponse)') || note.includes('(withoutResponse)');
    const modeNote =
      noteHasMode && actualMode === preferredMode
        ? note
        : noteHasMode
          ? `${note} -> ${actualMode}`
          : `${note} (${actualMode})`;

    this.recordRawLog({
      timestampMs: Date.now(),
      deviceId: this.info.id,
      deviceName: this.info.name,
      rawHex: bytesToHex(packet),
      parsedGrams: null,
      unit: null,
      isStable: null,
      direction: 'tx',
      note: `${modeNote}${chunkSuffix}`,
    });
  }

  private stopHealthCheck(): void {
    if (this.healthCheckTimer !== null) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = null;
    }
  }

  private startHealthCheck(): void {
    this.stopHealthCheck();
    this.healthCheckTimer = setInterval(() => {
      if (this.info.connected && !this.device.gatt?.connected) {
        this.handleGattDisconnected();
      }
    }, 2000);
  }

  private stopReconnectWatcher(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
    this.reconnectAbort?.abort();
    this.reconnectAbort = null;
  }

  private startPassiveReconnectWatcher(): void {
    if (this.manualDisconnect || this.info.connected) {
      return;
    }
    this.stopReconnectWatcher();
    const controller = new AbortController();
    this.reconnectAbort = controller;
    const { signal } = controller;
    let advController: AbortController | null = null;

    const stopAdvWatch = () => {
      advController?.abort();
      advController = null;
    };

    signal.addEventListener('abort', stopAdvWatch, { once: true });

    const startAdvWatch = async (): Promise<boolean> => {
      stopAdvWatch();
      if (
        signal.aborted ||
        this.manualDisconnect ||
        this.info.connected ||
        typeof this.device.watchAdvertisements !== 'function'
      ) {
        return false;
      }

      const localAdv = new AbortController();
      advController = localAdv;

      const onAdv = () => {
        if (signal.aborted || this.manualDisconnect || this.info.connected) return;
        stopAdvWatch();
        if (this.reconnectTimer !== null) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        setTimeout(() => {
          if (signal.aborted || this.manualDisconnect || this.info.connected) return;
          void this.connect().catch(() => {
            if (!signal.aborted && !this.manualDisconnect && !this.info.connected) {
              void startAdvWatch();
              scheduleRetry(3500);
            }
          });
        }, SCAN_STOP_SETTLE_MS);
      };

      this.device.addEventListener('advertisementreceived', onAdv, { once: true });
      localAdv.signal.addEventListener(
        'abort',
        () => {
          this.device.removeEventListener('advertisementreceived', onAdv);
        },
        { once: true },
      );

      try {
        await this.device.watchAdvertisements({ signal: localAdv.signal });
        return true;
      } catch {
        stopAdvWatch();
        return false;
      }
    };

    const scheduleRetry = (delayMs = 3500) => {
      if (signal.aborted || this.manualDisconnect || this.info.connected) return;
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
      }
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (signal.aborted || this.manualDisconnect || this.info.connected) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return;
        }
        if (this.connectInFlight) {
          scheduleRetry(3500);
          return;
        }
        const attemptConnect = () => {
          if (signal.aborted || this.manualDisconnect || this.info.connected) return;
          void this.connect().catch(() => {
            if (!signal.aborted && !this.manualDisconnect && !this.info.connected) {
              void startAdvWatch();
              scheduleRetry(3500);
            }
          });
        };
        const hadAdv = advController !== null;
        stopAdvWatch();
        if (hadAdv) {
          setTimeout(attemptConnect, SCAN_STOP_SETTLE_MS);
        } else {
          attemptConnect();
        }
      }, delayMs);
    };

    if (typeof document !== 'undefined') {
      this.visibilityHandler = () => {
        if (
          document.visibilityState === 'visible' &&
          !signal.aborted &&
          !this.manualDisconnect &&
          !this.info.connected
        ) {
          scheduleRetry(250);
        }
      };
      document.addEventListener('visibilitychange', this.visibilityHandler);
    }

    void startAdvWatch();
    scheduleRetry(2500);
  }

  private handleCharacteristicChanged = (event: Event): void => {
    const target = event.target as BluetoothRemoteGATTCharacteristic;
    const dv = target.value;
    if (!dv) return;

    if (!this.info.connected && !this.manualDisconnect && this.device.gatt?.connected) {
      this.info = {
        ...this.info,
        name: this.device.name || this.info.name,
        connected: true,
      };
      this.stopReconnectWatcher();
      rememberKnownScale(this.info.id, this.info.name);
      updateAutoConnectStatus({
        phase: 'connected',
        knownScaleNames: getKnownScales().map((s) => s.name),
        lastDetail: `Connected to ${this.info.name}`,
      });
      this.startHealthCheck();
      this.emitConnectionChange(true);
    }

    const now = Date.now();
    const rawHex = dataViewToHex(dv);

    const control = parseEsn00ControlPacket(dv);
    if (control) {
      const note =
        control.type === 'tare_state'
          ? control.isTared
            ? 'TARE_STATE: ON'
            : 'TARE_STATE: OFF'
          : control.type === 'item_state'
            ? control.hasItem
              ? 'ITEM_STATE: PRESENT'
              : 'ITEM_STATE: EMPTY'
            : `UNIT_STATE: ${control.unit}`;

      this.recordRawLog({
        timestampMs: now,
        deviceId: this.info.id,
        deviceName: this.info.name,
        rawHex,
        parsedGrams: null,
        unit: control.type === 'unit_state' ? control.unit : null,
        isStable: null,
        direction: 'rx',
        note,
      });

      if (control.type === 'item_state') {
        this.lastItemPresent = control.hasItem;
      } else if (control.type === 'tare_state' && control.isTared) {
        this.lastTareEmitMs = now;
        this.lastWeightGrams = 0;
        const tareSample: WeightSample = {
          scaleId: this.info.id,
          timestampMs: now,
          weightGrams: 0,
          rawUnit: 'g',
          isStable: true,
          isTareEvent: true,
          itemPresent: this.lastItemPresent ?? undefined,
          rawHex,
        };
        for (const cb of this.sampleListeners) {
          cb(tareSample);
        }
        this.notifyTareConfirmed();
      }
      return;
    }

    const parsed = parseEsn00Packet(dv);

    this.recordRawLog({
      timestampMs: now,
      deviceId: this.info.id,
      deviceName: this.info.name,
      rawHex,
      parsedGrams: parsed ? parsed.weightGrams : null,
      unit: parsed ? parsed.rawUnit : null,
      isStable: parsed ? parsed.isStable : null,
      direction: 'rx',
    });

    if (parsed) {
      const isProbeZeroTare =
        this.tareProbeStartWeightG !== null &&
        this.tareProbeStartWeightG > 0.5 &&
        Math.abs(parsed.weightGrams) <= 0.5;
      const isHardwareItemTare =
        this.lastItemPresent === true &&
        this.lastWeightGrams >= 10 &&
        Math.abs(parsed.weightGrams) <= 0.5 &&
        parsed.isStable;

      if ((isProbeZeroTare || isHardwareItemTare) && now - this.lastTareEmitMs > 1000) {
        this.lastTareEmitMs = now;
        const tareSample: WeightSample = {
          scaleId: this.info.id,
          timestampMs: now,
          weightGrams: 0,
          rawUnit: isProbeZeroTare ? parsed.rawUnit : 'g',
          isStable: true,
          isTareEvent: true,
          itemPresent: isProbeZeroTare ? (this.lastItemPresent ?? undefined) : true,
          rawHex,
        };
        for (const cb of this.sampleListeners) {
          cb(tareSample);
        }
      }

      this.lastWeightGrams = parsed.weightGrams;
      if (isProbeZeroTare) {
        this.notifyTareConfirmed();
      }
      const sample: WeightSample = {
        scaleId: this.info.id,
        timestampMs: now,
        weightGrams: parsed.weightGrams,
        rawUnit: parsed.rawUnit,
        isStable: parsed.isStable,
        itemPresent: this.lastItemPresent ?? undefined,
        rawHex,
      };
      for (const cb of this.sampleListeners) {
        cb(sample);
      }
    }
  };

  private handleGattDisconnected = (): void => {
    if (!this.info.connected && this.reconnectAbort) {
      return;
    }
    this.stopHealthCheck();
    if (this.notifyChar) {
      try {
        this.notifyChar.removeEventListener(
          'characteristicvaluechanged',
          this.handleCharacteristicChanged,
        );
      } catch {
        // Ignore cleanup errors on closed characteristic
      }
      this.notifyChar = null;
    }
    this.writeChar = null;
    this.lastItemPresent = null;
    this.lastWeightGrams = 0;
    this.pendingNutrition = null;
    this.info = { ...this.info, connected: false };
    const discontinuity: WeightSample = {
      scaleId: this.info.id,
      timestampMs: Date.now(),
      weightGrams: 0,
      rawUnit: 'g',
      isStable: false,
      isDiscontinuity: true,
    };
    for (const cb of this.sampleListeners) {
      cb(discontinuity);
    }
    this.emitConnectionChange(false);
    for (const cb of this.disconnectListeners) {
      cb(this.info.id);
    }
    this.startPassiveReconnectWatcher();
  };
}
