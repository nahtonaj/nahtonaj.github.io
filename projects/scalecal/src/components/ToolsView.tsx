import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { encodeEsn00SetTarePacket } from '../domain/esn00Parser';
import {
  Activity,
  Bluetooth,
  Database,
  Download,
  Moon,
  Package,
  Plus,
  RefreshCw,
  Save,
  Sun,
  Trash2,
} from 'lucide-react';
import { DEFAULT_GOALS, db } from '../data/db';
import {
  DEFAULT_MEAL_TIME_WINDOWS,
  type MealTimeWindows,
  getStoredMealTimeWindows,
  setStoredMealTimeWindows,
  subscribeMealTimeWindows,
} from '../domain/mealTimeWindows';
import { parseNumericInput, sanitizeNumericInput } from '../domain/numberInput';
import {
  DEFAULT_AUTO_LOCK_MS,
  getStoredAutoLockMs,
  setStoredAutoLockMs,
  subscribeAutoLockMs,
} from '../domain/scaleSettings';
import { useDbSyncRevision } from '../hooks/useDbSyncRevision';
import {
  type BleAutoConnectStatus,
  WebBleEsn00Driver,
  isWebBluetoothSupported,
  type RawBleLogEntry,
} from '../domain/webBleEsn00Driver';
import { detectHealthBridgeMode, flushHealthSyncOutbox } from '../services/healthConnectBridge';
import { getStoredUsdaApiKey, setStoredUsdaApiKey } from '../services/nutritionLookup';
import { checkForAppUpdate, getAppBuildTime } from '../services/pwaAutoUpdate';

interface ToolsViewProps {
  glassTheme: 'obsidian' | 'quartz';
  onSetTheme: (theme: 'obsidian' | 'quartz') => void;
  activeBleDriver?: WebBleEsn00Driver | null;
  onRetryAutoConnect?: () => void;
}

export function ToolsView({
  glassTheme,
  onSetTheme,
  activeBleDriver = null,
  onRetryAutoConnect,
}: ToolsViewProps) {
  const dbSyncRev = useDbSyncRevision();
  const goals = useLiveQuery(() => db.dailyGoals.get('default'), [dbSyncRev]) ?? DEFAULT_GOALS;
  const containers = useLiveQuery(() => db.containers.toArray(), [dbSyncRev]) ?? [];
  const foodItems = useLiveQuery(() => db.foodItems.toArray(), [dbSyncRev]) ?? [];
  const outbox =
    useLiveQuery(() => db.healthSyncOutbox.orderBy('createdAt').reverse().toArray(), [dbSyncRev]) ??
    [];

  // Active tools sub-tab (no outer page scroll)
  const [section, setSection] = useState<'targets' | 'bowls' | 'ble' | 'data'>('targets');

  // USDA API Key state
  const [usdaKeyInput, setUsdaKeyInput] = useState<string>(() => getStoredUsdaApiKey());
  const [usdaKeySaved, setUsdaKeySaved] = useState(false);

  // Targets form state
  const [calInput, setCalInput] = useState<string | null>(null);
  const [pInput, setPInput] = useState<string | null>(null);
  const [cInput, setCInput] = useState<string | null>(null);
  const [fInput, setFInput] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState(false);

  // Scale auto-lock delay state (seconds)
  const [autoLockMs, setAutoLockMs] = useState<number>(() => getStoredAutoLockMs());
  const [autoLockSecInput, setAutoLockSecInput] = useState<string>(() =>
    String(Math.round(getStoredAutoLockMs() / 1000)),
  );
  const [autoLockSaved, setAutoLockSaved] = useState(false);

  // Automatic meal type time windows state (hours 0..23)
  const [mealWindows, setMealWindows] = useState<MealTimeWindows>(() => getStoredMealTimeWindows());
  const [bfStart, setBfStart] = useState(() => String(mealWindows.breakfastStart));
  const [bfEnd, setBfEnd] = useState(() => String(mealWindows.breakfastEnd));
  const [luStart, setLuStart] = useState(() => String(mealWindows.lunchStart));
  const [luEnd, setLuEnd] = useState(() => String(mealWindows.lunchEnd));
  const [diStart, setDiStart] = useState(() => String(mealWindows.dinnerStart));
  const [diEnd, setDiEnd] = useState(() => String(mealWindows.dinnerEnd));
  const [windowsSaved, setWindowsSaved] = useState(false);

  // Container add form
  const [newContainerName, setNewContainerName] = useState('');
  const [newContainerGrams, setNewContainerGrams] = useState('');

  // BLE Packet Inspector state
  const [bleLogs, setBleLogs] = useState<RawBleLogEntry[]>([]);
  const [bleStatus, setBleStatus] = useState<string>('Idle');
  const [bleDriver, setBleDriver] = useState<WebBleEsn00Driver | null>(null);
  const [autoStatus, setAutoStatus] = useState<BleAutoConnectStatus>(() =>
    WebBleEsn00Driver.getAutoConnectStatus(),
  );
  const effectiveBleDriver = bleDriver ?? activeBleDriver ?? null;
  const [syncResult, setSyncResult] = useState<string | null>(null);
  const [updateStatus, setUpdateStatus] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  useEffect(() => {
    setAutoStatus(WebBleEsn00Driver.getAutoConnectStatus());
    return WebBleEsn00Driver.subscribeAutoConnectStatus(setAutoStatus);
  }, []);

  useEffect(() => {
    const unsubLock = subscribeAutoLockMs((ms) => {
      setAutoLockMs(ms);
      setAutoLockSecInput(String(Math.round(ms / 1000)));
    });
    const unsubWin = subscribeMealTimeWindows((w) => {
      setMealWindows(w);
      setBfStart(String(w.breakfastStart));
      setBfEnd(String(w.breakfastEnd));
      setLuStart(String(w.lunchStart));
      setLuEnd(String(w.lunchEnd));
      setDiStart(String(w.dinnerStart));
      setDiEnd(String(w.dinnerEnd));
    });
    return () => {
      unsubLock();
      unsubWin();
    };
  }, []);

  useEffect(() => {
    setUsdaKeyInput(getStoredUsdaApiKey());
  }, [dbSyncRev]);

  useEffect(() => {
    if (!effectiveBleDriver) {
      setBleLogs([]);
      setBleStatus('Idle');
      return;
    }

    const formatAttachedStatus = () => {
      const caps = effectiveBleDriver.getWriteCharCapabilities();
      const capText = caps.hasWriteChar
        ? `0x2c11 write=${caps.write ? 'yes' : 'no'} noResp=${caps.writeWithoutResponse ? 'yes' : 'no'}`
        : '0x2c11 unavailable';
      return effectiveBleDriver.info.connected
        ? `Attached to ${effectiveBleDriver.info.name} (${capText})`
        : `Disconnected (${effectiveBleDriver.info.name})`;
    };

    setBleLogs(effectiveBleDriver.getRecentRawLogs());
    setBleStatus(formatAttachedStatus());

    const unsubRaw = effectiveBleDriver.onRawPacket((entry) => {
      setBleLogs((prev) => [entry, ...prev].slice(0, 120));
    });
    const unsubConn = effectiveBleDriver.onConnectionChange(() => {
      setBleStatus(formatAttachedStatus());
    });

    return () => {
      unsubRaw();
      unsubConn();
    };
  }, [effectiveBleDriver]);

  const bridgeMode = detectHealthBridgeMode();
  const buildTimeRaw = getAppBuildTime();
  const buildTimeLabel =
    buildTimeRaw === 'dev'
      ? 'Development build'
      : new Date(buildTimeRaw).toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        });

  async function handleCheckUpdate() {
    setCheckingUpdate(true);
    setUpdateStatus('Checking for updates...');
    const res = await checkForAppUpdate();
    setCheckingUpdate(false);
    if (res === 'updated') {
      setUpdateStatus('Update found — reloading…');
    } else if (res === 'unsupported') {
      setUpdateStatus('Automatic PWA updates apply in production builds.');
    } else {
      setUpdateStatus('You are on the latest version.');
    }
  }

  function applyAutoLockSeconds(sec: number) {
    const clampedMs = setStoredAutoLockMs(sec * 1000);
    setAutoLockMs(clampedMs);
    setAutoLockSecInput(String(Math.round(clampedMs / 1000)));
    setAutoLockSaved(true);
    setTimeout(() => setAutoLockSaved(false), 1800);
  }

  function applyMealWindows(next: MealTimeWindows) {
    const saved = setStoredMealTimeWindows(next);
    setMealWindows(saved);
    setBfStart(String(saved.breakfastStart));
    setBfEnd(String(saved.breakfastEnd));
    setLuStart(String(saved.lunchStart));
    setLuEnd(String(saved.lunchEnd));
    setDiStart(String(saved.dinnerStart));
    setDiEnd(String(saved.dinnerEnd));
    setWindowsSaved(true);
    setTimeout(() => setWindowsSaved(false), 1800);
  }

  function handleSaveMealWindows(e: React.FormEvent) {
    e.preventDefault();
    applyMealWindows({
      breakfastStart: parseNumericInput(bfStart) ?? mealWindows.breakfastStart,
      breakfastEnd: parseNumericInput(bfEnd) ?? mealWindows.breakfastEnd,
      lunchStart: parseNumericInput(luStart) ?? mealWindows.lunchStart,
      lunchEnd: parseNumericInput(luEnd) ?? mealWindows.lunchEnd,
      dinnerStart: parseNumericInput(diStart) ?? mealWindows.dinnerStart,
      dinnerEnd: parseNumericInput(diEnd) ?? mealWindows.dinnerEnd,
    });
  }

  async function handleSaveGoals(e: React.FormEvent) {
    e.preventDefault();
    await db.dailyGoals.put({
      id: 'default',
      calories: Number(calInput ?? goals.calories) || DEFAULT_GOALS.calories,
      proteinG: Number(pInput ?? goals.proteinG) || DEFAULT_GOALS.proteinG,
      carbsG: Number(cInput ?? goals.carbsG) || DEFAULT_GOALS.carbsG,
      fatG: Number(fInput ?? goals.fatG) || DEFAULT_GOALS.fatG,
    });
    setSavedBanner(true);
    setTimeout(() => setSavedBanner(false), 2000);
  }

  async function handleAddContainer(e: React.FormEvent) {
    e.preventDefault();
    const grams = Number(newContainerGrams);
    if (!newContainerName.trim() || !grams || grams <= 0) return;
    await db.containers.put({
      id: crypto.randomUUID(),
      name: newContainerName.trim(),
      tareGrams: grams,
      toleranceGrams: 4,
      lastUsedAt: Date.now(),
    });
    setNewContainerName('');
    setNewContainerGrams('');
  }

  async function handleInspectEsn00() {
    try {
      setBleStatus('Opening Chrome Bluetooth picker...');
      const driver = await WebBleEsn00Driver.requestScale(false);
      await driver.connect();
      setBleDriver(driver);
    } catch (err) {
      setBleStatus(err instanceof Error ? err.message : 'Failed to connect BLE scale');
    }
  }

  async function handleDisconnectInspector() {
    if (!bleDriver) return;
    await bleDriver.disconnect();
    setBleDriver(null);
    setBleStatus('Disconnected');
  }

  async function handlePushTestNutrition() {
    if (!effectiveBleDriver) return;
    const sampleFood = foodItems[0] ?? {
      id: 'esn00-test-chicken',
      name: 'Chicken Breast (Test)',
      category: 'Test',
      kcalPer100g: 165,
      protein100g: 31,
      carbs100g: 0,
      fat100g: 3.6,
      details: { saturatedFatG: 1, cholesterolMg: 85, sodiumMg: 74, potassiumMg: 256 },
      source: 'custom' as const,
    };
    try {
      await effectiveBleDriver.setNutritionDisplay(sampleFood);
      setBleStatus(`Sent SET_NUTRITION (${sampleFood.name.split(',')[0]}) to 0x2c11`);
    } catch (err) {
      setBleStatus(err instanceof Error ? err.message : 'Failed to send SET_NUTRITION');
    }
  }

  async function handleClearScaleLcd() {
    if (!effectiveBleDriver) return;
    try {
      await effectiveBleDriver.setNutritionDisplay(null);
      setBleStatus('Cleared ESN00 nutrition display (0x2c11)');
    } catch (err) {
      setBleStatus(err instanceof Error ? err.message : 'Failed to clear ESN00 LCD');
    }
  }

  async function handleInspectTareVariant(
    payloadByte: 0x00 | 0x01,
    writeMode: 'withResponse' | 'withoutResponse',
  ) {
    if (!effectiveBleDriver) return;
    const hexLabel = payloadByte === 0x00 ? '0x00' : '0x01';
    try {
      await effectiveBleDriver.sendRawCommand(
        encodeEsn00SetTarePacket(payloadByte === 0x00),
        `INSPECT SET_TARE ${hexLabel} (${writeMode})`,
        writeMode,
      );
      setBleStatus(`Sent SET_TARE ${hexLabel} (${writeMode}) to 0x2c11`);
    } catch (err) {
      setBleStatus(
        err instanceof Error ? err.message : `Failed to send SET_TARE ${hexLabel} (${writeMode})`,
      );
    }
  }

  async function handleInspectUnitGrams() {
    if (!effectiveBleDriver) return;
    try {
      await effectiveBleDriver.sendUnitCommand(0x00);
      setBleStatus('Sent SET_UNIT g (0xC0 0x00) to 0x2c11');
    } catch (err) {
      setBleStatus(err instanceof Error ? err.message : 'Failed to send SET_UNIT g');
    }
  }

  function exportBleJsonl() {
    const content = bleLogs.map((l) => JSON.stringify(l)).join('\n');
    const blob = new Blob([content], { type: 'application/x-ndjson' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `esn00-capture-${Date.now()}.jsonl`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleFlushOutbox() {
    const res = await flushHealthSyncOutbox();
    setSyncResult(
      res.mode === 'twa_host'
        ? `Posted ${res.sent} record(s) to Android TWA Health Connect bridge.`
        : 'Running in standalone browser — records stay queued in IndexedDB until opened inside the Android TWA.',
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5 overflow-hidden">
      {/* Sub-Section Switcher */}
      <div
        className="grid shrink-0 grid-cols-4 rounded-xl p-1 text-xs"
        style={{ background: 'var(--glass-pill-bg)', border: '1px solid var(--glass-divider)' }}
      >
        {(
          [
            ['targets', 'Targets'],
            ['bowls', 'Bowls'],
            ['ble', 'BLE'],
            ['data', 'Data'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSection(id)}
            className="rounded-lg py-2.5 font-medium transition"
            style={
              section === id
                ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                : { color: 'var(--glass-muted)' }
            }
          >
            {label}
          </button>
        ))}
      </div>

      {/* Appearance + Daily Targets */}
      {section === 'targets' && (
        <div className="flex flex-1 min-h-0 flex-col gap-2.5 overflow-y-auto">
          <section className="glass-pane flex items-center justify-between gap-3 rounded-[16px] p-4">
            <div>
              <h2 className="text-sm font-semibold">Appearance</h2>
              <p className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                {glassTheme === 'obsidian' ? 'Smoked Obsidian (Dark)' : 'Frosted Quartz (Light)'}
              </p>
            </div>
            <div
              className="inline-flex rounded-xl p-1 text-xs"
              style={{
                background: 'var(--glass-pill-bg)',
                border: '1px solid var(--glass-divider)',
              }}
            >
              <button
                type="button"
                onClick={() => onSetTheme('obsidian')}
                className="flex items-center gap-1.5 rounded-lg px-3.5 py-2 font-medium transition"
                style={
                  glassTheme === 'obsidian'
                    ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                    : { color: 'var(--glass-muted)' }
                }
              >
                <Moon className="h-4 w-4" />
                Dark
              </button>
              <button
                type="button"
                onClick={() => onSetTheme('quartz')}
                className="flex items-center gap-1.5 rounded-lg px-3.5 py-2 font-medium transition"
                style={
                  glassTheme === 'quartz'
                    ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                    : { color: 'var(--glass-muted)' }
                }
              >
                <Sun className="h-4 w-4" />
                Light
              </button>
            </div>
          </section>

          <form onSubmit={handleSaveGoals} className="glass-pane space-y-3 rounded-[16px] p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Daily Calorie &amp; Macro Targets</h2>
          {savedBanner && (
            <span className="text-xs font-medium" style={{ color: 'var(--ring-cal)' }}>
              Saved!
            </span>
          )}
        </div>
        <div className="grid grid-cols-4 gap-2">
          <div>
            <label className="text-[11px]" style={{ color: 'var(--ring-cal)' }}>
              Calories
            </label>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder={String(goals.calories)}
              value={calInput ?? String(goals.calories)}
              onChange={(e) =>
                setCalInput(sanitizeNumericInput(e.target.value, { allowDecimal: false }))
              }
              className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
            />
          </div>
          <div>
            <label className="text-[11px]" style={{ color: 'var(--ring-pro)' }}>
              Protein (g)
            </label>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder={String(goals.proteinG)}
              value={pInput ?? String(goals.proteinG)}
              onChange={(e) =>
                setPInput(sanitizeNumericInput(e.target.value, { allowDecimal: false }))
              }
              className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
            />
          </div>
          <div>
            <label className="text-[11px]" style={{ color: 'var(--ring-carb)' }}>
              Carbs (g)
            </label>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder={String(goals.carbsG)}
              value={cInput ?? String(goals.carbsG)}
              onChange={(e) =>
                setCInput(sanitizeNumericInput(e.target.value, { allowDecimal: false }))
              }
              className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
            />
          </div>
          <div>
            <label className="text-[11px]" style={{ color: 'var(--ring-fat)' }}>
              Fat (g)
            </label>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder={String(goals.fatG)}
              value={fInput ?? String(goals.fatG)}
              onChange={(e) =>
                setFInput(sanitizeNumericInput(e.target.value, { allowDecimal: false }))
              }
              className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
            />
          </div>
        </div>
        <button
          type="submit"
          className="glass-cta flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-semibold"
        >
          <Save className="h-4 w-4" />
          Save Targets
        </button>
          </form>

          <section className="glass-pane space-y-2.5 rounded-[16px] p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">Scale Auto-Lock Delay</h2>
                <p className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  Wait time before steady weight auto-locks ({Math.round(autoLockMs / 1000)}s · bowl-lifted timeout: 45s)
                </p>
              </div>
              {autoLockSaved && (
                <span className="text-xs font-medium" style={{ color: 'var(--ring-cal)' }}>
                  Saved!
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {[1, 5, 15, 30, 45, 60].map((sec) => {
                const active = Math.round(autoLockMs / 1000) === sec;
                return (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => applyAutoLockSeconds(sec)}
                    className="rounded-xl px-3 py-1.5 font-mono text-xs font-medium transition"
                    style={
                      active
                        ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                        : {
                            background: 'var(--glass-btn-bg)',
                            border: '1px solid var(--glass-divider)',
                            color: 'var(--glass-text)',
                          }
                    }
                  >
                    {sec}s{sec === Math.round(DEFAULT_AUTO_LOCK_MS / 1000) ? ' (Default)' : ''}
                  </button>
                );
              })}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const val = parseNumericInput(autoLockSecInput);
                if (val !== null && val > 0) {
                  applyAutoLockSeconds(val);
                }
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                aria-label="Auto-lock seconds"
                placeholder="30"
                value={autoLockSecInput}
                onChange={(e) => {
                  const clean = sanitizeNumericInput(e.target.value, { allowDecimal: false });
                  setAutoLockSecInput(clean);
                }}
                className="glass-input w-24 rounded-lg px-2.5 py-1.5 font-mono text-xs"
              />
              <span className="text-xs" style={{ color: 'var(--glass-muted)' }}>
                seconds
              </span>
              <button type="submit" className="glass-btn rounded-xl px-3 py-1.5 text-xs font-medium">
                Apply
              </button>
            </form>
          </section>

          <form onSubmit={handleSaveMealWindows} className="glass-pane space-y-3 rounded-[16px] p-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold">Meal Time Windows (24h)</h2>
                <p className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  Auto-selects Breakfast, Lunch, Dinner, or Snack fallback.
                </p>
              </div>
              {windowsSaved && (
                <span className="text-xs font-medium" style={{ color: 'var(--ring-cal)' }}>
                  Saved!
                </span>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ['Breakfast', bfStart, setBfStart, bfEnd, setBfEnd, 'var(--ring-cal)'],
                  ['Lunch', luStart, setLuStart, luEnd, setLuEnd, 'var(--ring-pro)'],
                  ['Dinner', diStart, setDiStart, diEnd, setDiEnd, 'var(--ring-carb)'],
                ] as const
              ).map(([label, startVal, setStart, endVal, setEnd, color]) => (
                <div
                  key={label}
                  className="space-y-1.5 rounded-xl p-2.5"
                  style={{
                    background: 'var(--glass-pill-bg)',
                    border: '1px solid var(--glass-divider)',
                  }}
                >
                  <div className="text-xs font-semibold" style={{ color }}>
                    {label}
                  </div>
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label={`${label} start hour`}
                      value={startVal}
                      onChange={(e) =>
                        setStart(sanitizeNumericInput(e.target.value, { allowDecimal: false }))
                      }
                      className="glass-input w-full rounded-lg px-2 py-1 text-center font-mono text-xs"
                    />
                    <span className="text-xs" style={{ color: 'var(--glass-muted)' }}>
                      –
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label={`${label} end hour`}
                      value={endVal}
                      onChange={(e) =>
                        setEnd(sanitizeNumericInput(e.target.value, { allowDecimal: false }))
                      }
                      className="glass-input w-full rounded-lg px-2 py-1 text-center font-mono text-xs"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => applyMealWindows(DEFAULT_MEAL_TIME_WINDOWS)}
                className="glass-btn rounded-xl px-3 py-1.5 text-xs"
                style={{ color: 'var(--glass-muted)' }}
              >
                Reset Defaults
              </button>
              <button type="submit" className="glass-cta rounded-xl px-4 py-1.5 text-xs font-semibold">
                Save Windows
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Phase 0 Web BLE ESN00 Packet Inspector */}
      {section === 'ble' && (
        <section className="glass-pane flex flex-1 min-h-0 flex-col space-y-3 overflow-hidden rounded-[16px] p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bluetooth className="h-4 w-4" style={{ color: 'var(--ring-pro)' }} />
            <h2 className="text-sm font-semibold">Web BLE ESN00 Packet Inspector</h2>
          </div>
          <span
            className="rounded-md px-2 py-0.5 text-[10px]"
            style={{ background: 'var(--glass-pill-bg)', color: 'var(--glass-muted)' }}
          >
            {isWebBluetoothSupported() ? 'WebBLE Available' : 'WebBLE Unsupported'}
          </span>
        </div>

        <div
          className="shrink-0 space-y-1.5 rounded-xl p-2.5 text-xs"
          style={{
            background: 'var(--glass-pill-bg)',
            border: '1px solid var(--glass-divider)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold">Auto-Connect</span>
              <span
                className="rounded-md px-1.5 py-0.5 font-mono text-[10px]"
                style={{
                  background: 'var(--glass-pane-bg)',
                  color:
                    autoStatus.phase === 'connected'
                      ? 'var(--ring-cal)'
                      : autoStatus.phase === 'watching_ads' || autoStatus.phase === 'connecting'
                        ? 'var(--ring-carb)'
                        : 'var(--glass-muted)',
                }}
              >
                {autoStatus.phase}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onRetryAutoConnect?.()}
              className="glass-btn shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-medium"
            >
              Retry Auto-Connect
            </button>
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px]" style={{ color: 'var(--glass-muted)' }}>
            <span>
              getDevices:{' '}
              {autoStatus.hasGetDevices ? `yes (${autoStatus.permittedCount})` : 'no'}
            </span>
            <span>watchAds: {autoStatus.hasWatchAdvertisements ? 'yes' : 'no'}</span>
          </div>
          <div className="text-[11px] leading-snug" style={{ color: 'var(--glass-text)' }}>
            {autoStatus.lastDetail}
          </div>
          {autoStatus.phase === 'no_permitted_devices' && autoStatus.knownScaleNames.length > 0 && (
            <div className="text-[10px] leading-snug text-amber-300">
              Tip: Chrome returned 0 persisted BLE grants on reload — check Site Settings →
              Bluetooth (or chrome://flags/#enable-experimental-web-platform-features) and tap the
              Bluetooth pill to re-pair once.
            </div>
          )}
        </div>

        <p className="text-xs" style={{ color: 'var(--glass-muted)' }}>
          Inspect raw `0x2c12` frames from your connected scale (or scan anew) and test `0x2c11`{' '}
          `SET_TARE` (`0xC1`), `SET_UNIT` (`0xC0`), and `SET_NUTRITION` (`0xC2`) commands. Status:{' '}
          <span style={{ color: 'var(--glass-text)' }}>{bleStatus}</span>
        </p>

        <div className="flex flex-wrap gap-1.5">
          {!effectiveBleDriver ? (
            <button
              type="button"
              onClick={handleInspectEsn00}
              className="glass-cta rounded-xl px-4 py-2.5 text-xs font-semibold"
            >
              Scan &amp; Inspect ESN00
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void handleInspectTareVariant(0x00, 'withResponse')}
                className="glass-btn rounded-xl px-3 py-2 text-[11px] font-semibold"
              >
                Tare 0x00 (Resp)
              </button>
              <button
                type="button"
                onClick={() => void handleInspectTareVariant(0x01, 'withResponse')}
                className="glass-btn rounded-xl px-3 py-2 text-[11px] font-semibold"
              >
                Tare 0x01 (Resp)
              </button>
              <button
                type="button"
                onClick={() => void handleInspectTareVariant(0x00, 'withoutResponse')}
                className="glass-btn rounded-xl px-3 py-2 text-[11px]"
              >
                Tare 0x00 (NoResp)
              </button>
              <button
                type="button"
                onClick={() => void handleInspectTareVariant(0x01, 'withoutResponse')}
                className="glass-btn rounded-xl px-3 py-2 text-[11px]"
              >
                Tare 0x01 (NoResp)
              </button>
              <button
                type="button"
                onClick={() => void handleInspectUnitGrams()}
                className="glass-btn rounded-xl px-3 py-2 text-[11px]"
              >
                Unit g (0xC0)
              </button>
              <button
                type="button"
                onClick={handlePushTestNutrition}
                className="glass-cta rounded-xl px-3 py-2 text-[11px] font-semibold"
              >
                Push Test Nutrition
              </button>
              <button
                type="button"
                onClick={handleClearScaleLcd}
                className="glass-btn rounded-xl px-3 py-2 text-[11px]"
              >
                Clear Scale LCD
              </button>
              {bleDriver && (
                <button
                  type="button"
                  onClick={handleDisconnectInspector}
                  className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] font-semibold text-rose-400"
                >
                  Disconnect Inspector
                </button>
              )}
            </>
          )}
          {bleLogs.length > 0 && (
            <button
              type="button"
              onClick={exportBleJsonl}
              className="glass-btn flex items-center gap-1.5 rounded-xl px-3 py-2 text-[11px]"
            >
              <Download className="h-3.5 w-3.5" />
              Export .jsonl ({bleLogs.length})
            </button>
          )}
        </div>

        {bleLogs.length > 0 && (
          <div
            className="flex-1 min-h-0 overflow-auto rounded-xl p-2 font-mono text-[10px]"
            style={{
              background: 'var(--glass-pill-bg)',
              border: '1px solid var(--glass-divider)',
            }}
          >
            {bleLogs.map((l, i) => (
              <div
                key={`${l.timestampMs}-${i}`}
                className="py-1"
                style={{ borderBottom: '1px solid var(--glass-divider)' }}
              >
                <span style={{ color: 'var(--glass-muted)' }}>
                  {new Date(l.timestampMs).toISOString().slice(11, 23)}
                </span>{' '}
                {l.direction === 'tx' ? (
                  <>
                    <span style={{ color: 'var(--ring-fat)' }}>[TX]</span>{' '}
                    <span style={{ color: 'var(--ring-pro)' }}>{l.rawHex}</span>{' '}
                    <span style={{ color: 'var(--ring-cal)' }}>
                      {l.note ? `=> ${l.note}` : '=> [tx]'}
                    </span>
                  </>
                ) : (
                  <>
                    <span style={{ color: 'var(--ring-pro)' }}>{l.rawHex}</span>{' '}
                    <span style={{ color: 'var(--ring-cal)' }}>
                      {l.parsedGrams !== null
                        ? `=> ${l.parsedGrams}g (${l.unit})`
                        : l.note
                          ? `=> ${l.note}`
                          : '=> [unknown]'}
                    </span>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
      )}

      {/* My Containers */}
      {section === 'bowls' && (
        <section className="glass-pane flex flex-1 min-h-0 flex-col space-y-3 overflow-hidden rounded-[16px] p-4">
        <div className="flex items-center gap-2">
          <Package className="h-4 w-4" style={{ color: 'var(--ring-cal)' }} />
          <h2 className="text-sm font-semibold">My Container Tare Presets</h2>
        </div>

        <form onSubmit={handleAddContainer} className="flex gap-2">
          <input
            type="text"
            placeholder="Container name (e.g. Blue Bowl)"
            value={newContainerName}
            onChange={(e) => setNewContainerName(e.target.value)}
            className="glass-input flex-1 rounded-xl px-3 py-1.5 text-xs"
          />
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="grams"
            value={newContainerGrams}
            onChange={(e) => setNewContainerGrams(sanitizeNumericInput(e.target.value))}
            className="glass-input w-20 rounded-xl px-2.5 py-1.5 font-mono text-xs"
          />
          <button
            type="submit"
            className="glass-btn flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium"
            style={{ color: 'var(--ring-cal)' }}
          >
            <Plus className="h-4 w-4" />
            Add
          </button>
        </form>

        <div className="flex-1 min-h-0 space-y-1.5 overflow-y-auto pr-0.5">
          {containers.map((c) => (
            <div
              key={c.id}
              className="flex items-center justify-between rounded-xl px-3 py-2 text-xs"
              style={{
                background: 'var(--glass-pill-bg)',
                border: '1px solid var(--glass-divider)',
              }}
            >
              <span>{c.name}</span>
              <div className="flex items-center gap-3">
                <span className="font-mono" style={{ color: 'var(--glass-muted)' }}>
                  {c.tareGrams}g
                </span>
                <button
                  type="button"
                  onClick={() => db.containers.delete(c.id)}
                  className="glass-btn rounded-xl p-2 hover:text-rose-400"
                  style={{ color: 'var(--glass-muted)' }}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
      )}

      {/* Data: Health Connect TWA Outbox + Nutrition DB Cache */}
      {section === 'data' && (
        <div className="flex flex-1 min-h-0 flex-col gap-2.5 overflow-y-auto">
          <section className="glass-pane space-y-2.5 rounded-[16px] p-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4" style={{ color: 'var(--ring-fat)' }} />
            <h2 className="text-sm font-semibold">Health Connect Outbox</h2>
          </div>
          <span
            className="rounded-md px-2 py-0.5 text-[10px]"
            style={{ background: 'var(--glass-pill-bg)', color: 'var(--glass-muted)' }}
          >
            {bridgeMode === 'twa_host' ? 'TWA Bridge Active' : 'Standalone Web'}
          </span>
        </div>

        <div
          className="flex items-center justify-between text-xs"
          style={{ color: 'var(--glass-muted)' }}
        >
          <span>{outbox.filter((o) => o.status === 'pending').length} pending sync operation(s)</span>
          <button
            type="button"
            onClick={handleFlushOutbox}
            className="glass-btn rounded-xl px-3.5 py-2 text-xs font-medium"
          >
            Sync Now
          </button>
        </div>

        {syncResult && (
          <p
            className="rounded-lg p-2 text-[11px]"
            style={{ background: 'var(--glass-pill-bg)', color: 'var(--glass-muted)' }}
          >
            {syncResult}
          </p>
        )}
      </section>

      {/* Nutrition Databases & USDA API Key */}
      <section className="glass-pane space-y-3 rounded-[16px] p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4" style={{ color: 'var(--ring-pro)' }} />
            <h2 className="text-sm font-semibold">Nutrition Databases &amp; Cache</h2>
          </div>
          {usdaKeySaved && (
            <span className="text-xs font-medium" style={{ color: 'var(--ring-cal)' }}>
              Key Saved
            </span>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2 text-center text-xs">
          <div
            className="rounded-xl p-2"
            style={{
              background: 'var(--glass-pill-bg)',
              border: '1px solid var(--glass-divider)',
            }}
          >
            <div className="font-mono text-base font-bold">
              {foodItems.filter((f) => f.source === 'usda').length}
            </div>
            <div className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
              Core USDA
            </div>
          </div>
          <div
            className="rounded-xl p-2"
            style={{
              background: 'var(--glass-pill-bg)',
              border: '1px solid var(--glass-divider)',
            }}
          >
            <div className="font-mono text-base font-bold" style={{ color: 'var(--ring-pro)' }}>
              {
                foodItems.filter(
                  (f) =>
                    f.source === 'usda_fdc' ||
                    f.source === 'openfoodfacts' ||
                    f.source === 'gemini',
                ).length
              }
            </div>
            <div className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
              Cached Online
            </div>
          </div>
          <div
            className="rounded-xl p-2"
            style={{
              background: 'var(--glass-pill-bg)',
              border: '1px solid var(--glass-divider)',
            }}
          >
            <div className="font-mono text-base font-bold" style={{ color: 'var(--ring-cal)' }}>
              {foodItems.filter((f) => f.source === 'custom').length}
            </div>
            <div className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
              Custom
            </div>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setStoredUsdaApiKey(usdaKeyInput);
            setUsdaKeySaved(true);
            setTimeout(() => setUsdaKeySaved(false), 2000);
          }}
          className="space-y-1.5"
        >
          <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
            USDA FoodData Central API Key (defaults to <code>DEMO_KEY</code>;{' '}
            <a
              href="https://fdc.nal.usda.gov/api-key-signup"
              target="_blank"
              rel="noreferrer"
              className="underline"
              style={{ color: 'var(--ring-pro)' }}
            >
              free key
            </a>{' '}
            gives 1,000 req/hr)
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={usdaKeyInput}
              onChange={(e) => setUsdaKeyInput(e.target.value)}
              placeholder="DEMO_KEY"
              className="glass-input flex-1 rounded-xl px-3 py-1.5 font-mono text-xs"
            />
            <button type="submit" className="glass-btn rounded-xl px-4 py-2 text-xs font-medium">
              Save Key
            </button>
          </div>
        </form>
      </section>

      {/* App Version & Automatic PWA Updates */}
      <section className="glass-pane space-y-2.5 rounded-[16px] p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">App Version &amp; Updates</h2>
            <p className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
              Build {buildTimeLabel} · Checks automatically when opened or resumed
            </p>
          </div>
          <button
            type="button"
            disabled={checkingUpdate}
            onClick={handleCheckUpdate}
            className="glass-btn flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium disabled:opacity-50"
            style={{ color: 'var(--ring-cal)' }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
            Check for Update
          </button>
        </div>
        {updateStatus && (
          <p
            className="rounded-lg px-2.5 py-1.5 text-xs"
            style={{ background: 'var(--glass-pill-bg)', color: 'var(--glass-text)' }}
          >
            {updateStatus}
          </p>
        )}
      </section>
        </div>
      )}
    </div>
  );
}
