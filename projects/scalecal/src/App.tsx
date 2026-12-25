import { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertCircle,
  BarChart3,
  Bluetooth,
  CheckCircle2,
  Info,
  Scale,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import type { RingMacros } from './components/ConcentricRings';
import { DataView } from './components/DataView';
import { GeminiEstimatorView } from './components/GeminiEstimatorView';
import { ScaleSessionView } from './components/ScaleSessionView';
import { ToolsView } from './components/ToolsView';
import {
  DEFAULT_GOALS,
  db,
  ensureSeeded,
  getLocalDateKey,
  resetLocalDatabase,
  waitForSeedWork,
} from './data/db';
import type { ScaleDriver } from './domain/scaleDriver';
import type { FoodItem } from './domain/types';
import { type BleAutoConnectStatus, WebBleEsn00Driver } from './domain/webBleEsn00Driver';
import { useDbSyncRevision } from './hooks/useDbSyncRevision';

export type AppToastKind = 'success' | 'info' | 'error';

export interface AppToastState {
  id: number;
  kind: AppToastKind;
  title: string;
  detail?: string;
}

export type AppNotifyFn = (kind: AppToastKind, title: string, detail?: string) => void;

type AppTab = 'scale' | 'data' | 'gemini' | 'tools';
const TAB_ORDER: readonly AppTab[] = ['scale', 'data', 'gemini', 'tools'];
type GlassTheme = 'obsidian' | 'quartz';

function hasHorizontalScrollableAncestor(el: HTMLElement | null, stopAt: HTMLElement | null): boolean {
  let curr = el;
  while (curr && curr !== stopAt) {
    if (curr.scrollWidth > curr.clientWidth + 4) {
      const overflowX = window.getComputedStyle(curr).overflowX;
      if (overflowX === 'auto' || overflowX === 'scroll') return true;
    }
    curr = curr.parentElement;
  }
  return false;
}

const THEME_STORAGE_KEY = 'scalecal_glass_theme';

function getInitialTheme(): GlassTheme {
  if (typeof localStorage === 'undefined') return 'obsidian';
  return localStorage.getItem(THEME_STORAGE_KEY) === 'quartz' ? 'quartz' : 'obsidian';
}

export function App() {
  const [dbReady, setDbReady] = useState(false);
  const [dbNotice, setDbNotice] = useState<{
    kind: 'blocked' | 'timeout' | 'error';
    message: string;
  } | null>(null);
  const [retryCounter, setRetryCounter] = useState(0);
  const [tab, setTab] = useState<AppTab>('scale');
  const [glassTheme, setGlassTheme] = useState<GlassTheme>(getInitialTheme);
  const [drivers, setDrivers] = useState<ScaleDriver[]>([]);
  const driversRef = useRef<ScaleDriver[]>([]);
  driversRef.current = drivers;
  const [activeScaleId, setActiveScaleId] = useState('');
  const activeScaleIdRef = useRef('');
  activeScaleIdRef.current = activeScaleId;
  const [bleConnVersion, setBleConnVersion] = useState(0);
  const [autoConnectStatus, setAutoConnectStatus] = useState<BleAutoConnectStatus>(() =>
    WebBleEsn00Driver.getAutoConnectStatus(),
  );
  const [liveScaleWeightG, setLiveScaleWeightG] = useState<number | null>(null);
  const [pendingScaleFood, setPendingScaleFood] = useState<FoodItem | null>(null);
  const [todayDateKey, setTodayDateKey] = useState(() => getLocalDateKey());
  const [dateKey, setDateKey] = useState(() => todayDateKey);
  const lastTodayKeyRef = useRef(todayDateKey);
  const dbSyncRev = useDbSyncRevision();
  const [toast, setToast] = useState<AppToastState | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoConnectCleanupRef = useRef<(() => void) | null>(null);
  const [swipeOffsetX, setSwipeOffsetX] = useState(0);
  const [isPageSwiping, setIsPageSwiping] = useState(false);
  const pageSwipeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    locked: boolean;
    aborted: boolean;
  } | null>(null);

  const handleMainPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (!e.isPrimary || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest(
        'input, textarea, select, [contenteditable="true"], [role="slider"], [role="dialog"], .fixed.inset-0, [data-no-page-swipe]',
      )
    ) {
      return;
    }
    if (hasHorizontalScrollableAncestor(target, e.currentTarget)) return;
    pageSwipeRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      locked: false,
      aborted: false,
    };
  }, []);

  const handleMainPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const st = pageSwipeRef.current;
      if (!st || st.pointerId !== e.pointerId || st.aborted) return;
      const dx = e.clientX - st.startX;
      const dy = e.clientY - st.startY;
      if (!st.locked) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
          st.aborted = true;
          return;
        }
        if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.35) {
          st.locked = true;
          setIsPageSwiping(true);
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Ignore synthetic pointer capture errors
          }
        } else {
          return;
        }
      }
      const idx = TAB_ORDER.indexOf(tab);
      const atStart = idx === 0 && dx > 0;
      const atEnd = idx === TAB_ORDER.length - 1 && dx < 0;
      const resist = atStart || atEnd ? 0.18 : 0.35;
      setSwipeOffsetX(Math.max(-96, Math.min(96, dx * resist)));
    },
    [tab],
  );

  const finishPageSwipe = useCallback(
    (e: React.PointerEvent<HTMLElement>, cancelled = false) => {
      const st = pageSwipeRef.current;
      if (!st || st.pointerId !== e.pointerId) return;
      const dx = e.clientX - st.startX;
      const dy = e.clientY - st.startY;
      const wasLocked = st.locked;
      pageSwipeRef.current = null;
      setIsPageSwiping(false);
      setSwipeOffsetX(0);

      if (cancelled || !wasLocked) return;
      if (Math.abs(dx) >= 56 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        setTab((curr) => {
          const idx = TAB_ORDER.indexOf(curr);
          if (dx < 0 && idx < TAB_ORDER.length - 1) return TAB_ORDER[idx + 1];
          if (dx > 0 && idx > 0) return TAB_ORDER[idx - 1];
          return curr;
        });
      }
    },
    [],
  );

  useEffect(() => {
    pageSwipeRef.current = null;
    setIsPageSwiping(false);
    setSwipeOffsetX(0);
  }, [tab]);
  const autoConnectRunIdRef = useRef(0);
  const lastAutoNudgeMsRef = useRef(0);

  const showToast = useCallback<AppNotifyFn>((kind, title, detail) => {
    const id = Date.now() + Math.random();
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ id, kind, title, detail });
    toastTimerRef.current = setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 3400);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (db.isOpen() && !dbReady) {
      setDbReady(true);
    }
  }, [dbSyncRev, dbReady]);

  useEffect(() => {
    const syncDateKey = () => {
      const latestToday = getLocalDateKey();
      const prevToday = lastTodayKeyRef.current;
      if (latestToday !== prevToday) {
        lastTodayKeyRef.current = latestToday;
        setTodayDateKey(latestToday);
        setDateKey((curr) => (curr === prevToday ? latestToday : curr));
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') syncDateKey();
    };
    const interval = setInterval(syncDateKey, 60_000);
    window.addEventListener('focus', syncDateKey);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', syncDateKey);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  const goals =
    useLiveQuery(() => (dbReady ? db.dailyGoals.get('default') : undefined), [dbReady, dbSyncRev]) ??
    DEFAULT_GOALS;
  const todayEntries =
    useLiveQuery(
      () => (dbReady ? db.mealEntries.where('dateKey').equals(dateKey).toArray() : []),
      [dbReady, dateKey, dbSyncRev],
    ) ?? [];

  const todayTotals: RingMacros = todayEntries.reduce(
    (acc, e) => ({
      kcal: acc.kcal + e.totalKcal,
      proteinG: acc.proteinG + e.proteinG,
      carbsG: acc.carbsG + e.carbsG,
      fatG: acc.fatG + e.fatG,
    }),
    { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 },
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-glass-theme', glassTheme);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, glassTheme);
    }
  }, [glassTheme]);

  useEffect(() => {
    let cancelled = false;

    ensureSeeded(8000, retryCounter > 0)
      .then((status) => {
        if (cancelled) return;
        if (status === 'ok') {
          setDbReady(true);
          setDbNotice(null);
          return;
        }
        setDbNotice({
          kind: status,
          message:
            status === 'blocked'
              ? 'Database upgrade blocked by another open ScaleCal tab or PWA window. Close other ScaleCal tabs and tap Retry.'
              : 'Local database is taking too long to open. Tap Retry or Reset DB.',
        });
        waitForSeedWork()
          ?.then(() => {
            if (!cancelled) {
              setDbReady(true);
              setDbNotice(null);
            }
          })
          .catch(() => {
            // Handled cleanly if user clicks Retry or Reset DB
          });
      })
      .catch((err) => {
        console.error('ScaleCal initialization failed:', err);
        if (!cancelled) {
          setDbNotice({
            kind: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [retryCounter]);

  // Auto-retry DB open if user switches back after closing another tab
  useEffect(() => {
    if (!dbNotice) return;
    const onResume = () => {
      if (document.visibilityState === 'visible') {
        setRetryCounter((c) => c + 1);
      }
    };
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [dbNotice]);

  // Subscribe to BLE driver connection changes & sample stream
  useEffect(() => {
    const unsubs: Array<() => void> = [];
    for (const d of drivers) {
      if (d.onConnectionChange) {
        unsubs.push(
          d.onConnectionChange((connected) => {
            if (!connected && d.info.id === activeScaleIdRef.current) {
              setLiveScaleWeightG(null);
            }
            setBleConnVersion((v) => v + 1);
          }),
        );
      }
      unsubs.push(
        d.onDisconnect(() => {
          if (d.info.id === activeScaleIdRef.current) {
            setLiveScaleWeightG(null);
          }
          setBleConnVersion((v) => v + 1);
        }),
      );
    }
    return () => {
      for (const u of unsubs) u();
    };
  }, [drivers]);

  const upsertDriver = useCallback((nextDriver: ScaleDriver) => {
    const existing = driversRef.current.find((d) => d.info.id === nextDriver.info.id);
    if (existing && existing !== nextDriver && existing instanceof WebBleEsn00Driver) {
      existing.dispose();
    }
    setDrivers((prev) =>
      prev.some((d) => d.info.id === nextDriver.info.id)
        ? prev.map((d) => (d.info.id === nextDriver.info.id ? nextDriver : d))
        : [...prev, nextDriver],
    );
    setActiveScaleId((curr) => curr || nextDriver.info.id);
    setBleConnVersion((v) => v + 1);
  }, []);

  const attachAutoDriver = useCallback(
    (driver: ScaleDriver) => {
      upsertDriver(driver);
    },
    [upsertDriver],
  );

  const startOrNudgeAutoReconnect = useCallback(
    (forceRestart = false) => {
      for (const d of driversRef.current) {
        if (!d.info.connected && d instanceof WebBleEsn00Driver) {
          d.triggerReconnect();
        }
      }

      const hasConnected = driversRef.current.some((d) => d.info.connected);
      if (hasConnected && !forceRestart) {
        return;
      }

      const now = Date.now();
      if (!forceRestart) {
        if (now - lastAutoNudgeMsRef.current < 1500) {
          return;
        }
        const phase = WebBleEsn00Driver.getAutoConnectStatus().phase;
        if (
          (phase === 'watching_ads' || phase === 'connecting') &&
          autoConnectCleanupRef.current !== null
        ) {
          return;
        }
      }
      lastAutoNudgeMsRef.current = now;

      autoConnectCleanupRef.current?.();
      autoConnectCleanupRef.current = null;
      const runId = ++autoConnectRunIdRef.current;
      const existingIds = new Set(driversRef.current.map((d) => d.info.id));

      void WebBleEsn00Driver.startAutoReconnect(attachAutoDriver, existingIds).then((stop) => {
        if (runId !== autoConnectRunIdRef.current) {
          stop();
        } else {
          autoConnectCleanupRef.current = stop;
        }
      });
    },
    [attachAutoDriver],
  );

  // Auto-pair / auto-reconnect to previously permitted ESN00 scales on load & app resume
  useEffect(() => {
    setAutoConnectStatus(WebBleEsn00Driver.getAutoConnectStatus());
    const unsubStatus = WebBleEsn00Driver.subscribeAutoConnectStatus(setAutoConnectStatus);

    startOrNudgeAutoReconnect(true);

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        startOrNudgeAutoReconnect(false);
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      unsubStatus();
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      autoConnectRunIdRef.current += 1;
      autoConnectCleanupRef.current?.();
      autoConnectCleanupRef.current = null;
    };
  }, [startOrNudgeAutoReconnect]);

  // Track latest active scale reading for AI handoff
  useEffect(() => {
    const active = drivers.find((d) => d.info.id === activeScaleId);
    if (!active) return;
    return active.onSample((s) => {
      if (!s.isDiscontinuity) {
        setLiveScaleWeightG(s.weightGrams);
      }
    });
  }, [drivers, activeScaleId]);

  async function handleConnectBleScale() {
    try {
      const bleDriver = await WebBleEsn00Driver.requestScale(false);
      await bleDriver.connect();
      autoConnectRunIdRef.current += 1;
      autoConnectCleanupRef.current?.();
      autoConnectCleanupRef.current = null;
      upsertDriver(bleDriver);
      setActiveScaleId(bleDriver.info.id);
      setTab('scale');
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Unable to connect BLE scale.');
    }
  }

  function handleWeighFoodOnScale(food: FoodItem) {
    setPendingScaleFood(food);
    setTab('scale');
  }

  async function handleResetDb() {
    const confirmed = window.confirm(
      'Reset local ScaleCal database? This clears locally stored meals and custom foods.',
    );
    if (!confirmed) return;
    try {
      await resetLocalDatabase();
      setDbReady(true);
      setDbNotice(null);
    } catch (err) {
      setDbNotice({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  void bleConnVersion;
  const activeDriver = drivers.find((d) => d.info.id === activeScaleId) ?? drivers[0];
  const isBleConnected = Boolean(activeDriver?.info.connected);
  const isReconnecting = !isBleConnected && drivers.length > 0;
  const isAutoSearching =
    !isBleConnected &&
    !isReconnecting &&
    (autoConnectStatus.phase === 'watching_ads' || autoConnectStatus.phase === 'connecting');
  const activeBleDriver =
    (activeDriver instanceof WebBleEsn00Driver && activeDriver.info.connected
      ? activeDriver
      : (drivers.find(
          (d): d is WebBleEsn00Driver => d instanceof WebBleEsn00Driver && d.info.connected,
        ) ??
        (activeDriver instanceof WebBleEsn00Driver ? activeDriver : undefined))) ?? null;

  async function handleBluetoothPillClick() {
    if (tab !== 'scale' && isBleConnected) {
      setTab('scale');
      return;
    }
    if (isReconnecting && activeDriver instanceof WebBleEsn00Driver) {
      try {
        await activeDriver.connect();
        setBleConnVersion((v) => v + 1);
        setTab('scale');
        return;
      } catch {
        // Fall through to device picker if scale is still off or user wants another scale
      }
    }
    await handleConnectBleScale();
  }

  const bluetoothPill = (
    <button
      type="button"
      onClick={() => void handleBluetoothPillClick()}
      title={
        isBleConnected
          ? 'Scale connected — tap to connect or switch scale'
          : isReconnecting
            ? 'Scale auto-shutoff — waiting to reconnect when turned back on'
            : isAutoSearching
              ? 'Looking for paired ESN00 scale… tap to pair manually'
              : 'Connect Etekcity ESN00 via Bluetooth'
      }
      className="glass-pane flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold shadow-md transition active:scale-95"
    >
      <span
        className={`h-2 w-2 rounded-full ${isReconnecting || isAutoSearching ? 'animate-pulse' : ''}`}
        style={{
          background: isBleConnected
            ? 'var(--ring-cal)'
            : isReconnecting || isAutoSearching
              ? 'var(--ring-carb)'
              : 'var(--glass-muted)',
          boxShadow: isBleConnected ? 'var(--ring-glow)' : undefined,
        }}
      />
      <Bluetooth
        className="h-3.5 w-3.5"
        style={{
          color: isBleConnected
            ? 'var(--ring-pro)'
            : isReconnecting || isAutoSearching
              ? 'var(--ring-carb)'
              : 'var(--glass-muted)',
        }}
      />
      {isBleConnected ? (
        liveScaleWeightG !== null ? (
          <span className="font-mono">{liveScaleWeightG.toFixed(1)}g</span>
        ) : (
          <span>ESN00</span>
        )
      ) : isReconnecting ? (
        <span>Off</span>
      ) : (
        <span>Bluetooth</span>
      )}
    </button>
  );

  return (
    <div className="glass-deck h-[100dvh] w-full overflow-hidden">
      {/* Global Floating Toast Banner (Feedback on Add/Log/Save/Error) */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-3 left-1/2 z-[70] w-[calc(100%-1.5rem)] max-w-md -translate-x-1/2"
        >
          <div
            onClick={() => setToast(null)}
            className="glass-pane flex cursor-pointer items-start gap-2.5 rounded-2xl px-3.5 py-2.5 shadow-2xl"
            style={{
              background: 'var(--glass-modal-bg)',
              border:
                toast.kind === 'error'
                  ? '1px solid rgba(244, 63, 94, 0.55)'
                  : toast.kind === 'success'
                    ? '1px solid rgba(52, 211, 153, 0.45)'
                    : '1px solid var(--glass-divider)',
            }}
          >
            {toast.kind === 'error' ? (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            ) : toast.kind === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--ring-cal)' }} />
            ) : (
              <Info className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--ring-pro)' }} />
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold">{toast.title}</div>
              {toast.detail && (
                <div className="truncate font-mono text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  {toast.detail}
                </div>
              )}
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={(e) => {
                e.stopPropagation();
                setToast(null);
              }}
              className="rounded-lg p-1 opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      <div className="mx-auto flex h-full max-w-lg flex-col overflow-hidden">
        {/* Single Floating Bluetooth Pill on non-Scale tabs */}
        {tab !== 'scale' && (
          <div className="shrink-0 z-20 flex items-center justify-end px-3 pt-2 pb-0.5">
            {bluetoothPill}
          </div>
        )}

        {/* Non-Blocking Database Recovery Banner (only if IndexedDB is blocked/errored) */}
        {dbNotice && (
          <div
            className="mx-3 mt-1 shrink-0 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs"
            style={{ color: 'var(--glass-text)' }}
          >
            <p className="leading-snug text-amber-200">{dbNotice.message}</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setDbNotice(null);
                  setRetryCounter((c) => c + 1);
                }}
                className="glass-cta rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="glass-btn rounded-xl px-3.5 py-2 text-xs"
              >
                Reload
              </button>
              <button
                type="button"
                onClick={handleResetDb}
                className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300"
              >
                Reset DB
              </button>
            </div>
          </div>
        )}

        {/* Main Content (locked to viewport, zero outer scroll; keep ScaleSessionView mounted so tab switching never clears active weighing state) */}
        <main
          className="flex flex-1 min-h-0 flex-col overflow-hidden px-3 py-1 touch-pan-y"
          data-testid="main-swipe-area"
          onPointerDown={handleMainPointerDown}
          onPointerMove={handleMainPointerMove}
          onPointerUp={(e) => finishPageSwipe(e, false)}
          onPointerCancel={(e) => finishPageSwipe(e, true)}
          style={
            swipeOffsetX !== 0 || isPageSwiping
              ? {
                  transform: `translateX(${swipeOffsetX}px)`,
                  transition: isPageSwiping ? 'none' : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
                }
              : undefined
          }
        >
          <div
            className={
              tab === 'scale'
                ? 'flex flex-1 min-h-0 flex-col overflow-hidden'
                : 'hidden'
            }
          >
            <ScaleSessionView
              dbReady={dbReady}
              drivers={drivers}
              activeScaleId={activeScaleId}
              goals={goals}
              todayTotals={todayTotals}
              todayEntries={todayEntries}
              selectedDateKey={dateKey}
              todayDateKey={todayDateKey}
              onSelectDateKey={setDateKey}
              liveScaleWeightG={liveScaleWeightG}
              initialAutoAssignFood={pendingScaleFood}
              bluetoothPill={bluetoothPill}
              onConsumeInitialAutoAssignFood={() => setPendingScaleFood(null)}
              onSendWeightToGemini={(grossG) => {
                setLiveScaleWeightG(grossG);
                setTab('gemini');
              }}
              onNotify={showToast}
              onMealLogged={(loggedDateKey) => {
                if (loggedDateKey) setDateKey(loggedDateKey);
                setTab('scale');
              }}
            />
          </div>
          {tab === 'data' && (
            <DataView
              selectedDateKey={dateKey}
              todayDateKey={todayDateKey}
              liveScaleWeightG={liveScaleWeightG}
              onWeighOnScale={handleWeighFoodOnScale}
              onNotify={showToast}
            />
          )}
          {tab === 'gemini' && (
            <GeminiEstimatorView
              selectedDateKey={dateKey}
              todayDateKey={todayDateKey}
              liveScaleWeightG={liveScaleWeightG}
              goals={goals}
              todayTotals={todayTotals}
              onNotify={showToast}
              onMealLogged={(loggedDateKey) => {
                if (loggedDateKey) setDateKey(loggedDateKey);
                setTab('scale');
              }}
            />
          )}
          {tab === 'tools' && (
            <ToolsView
              glassTheme={glassTheme}
              onSetTheme={setGlassTheme}
              activeBleDriver={activeBleDriver}
              onRetryAutoConnect={() => startOrNudgeAutoReconnect(true)}
              onNotify={showToast}
            />
          )}
        </main>

        {/* Frosted Bottom Navigation */}
        <nav
          className="glass-chrome shrink-0 z-30 pb-[env(safe-area-inset-bottom)]"
          style={{ borderTop: '1px solid var(--glass-divider)' }}
        >
          <div className="mx-auto grid max-w-lg grid-cols-4">
            {(
              [
                ['scale', 'Scale', Scale],
                ['data', 'Data', BarChart3],
                ['gemini', 'AI', Sparkles],
                ['tools', 'Settings', Settings],
              ] as const
            ).map(([id, label, Icon]) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className="flex flex-col items-center gap-1 py-2 text-[11px] font-medium transition active:scale-95"
                  style={{
                    color: active ? 'var(--glass-text)' : 'var(--glass-muted)',
                    boxShadow: active ? 'inset 0 2px 0 var(--ring-cal)' : undefined,
                  }}
                >
                  <Icon
                    className="h-4 w-4"
                    style={{ color: active ? 'var(--ring-cal)' : undefined }}
                  />
                  {label}
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </div>
  );
}

export default App;
