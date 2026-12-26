import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Bookmark,
  Calendar,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  GitMerge,
  Layers,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Utensils,
  X,
} from 'lucide-react';
import {
  db,
  deleteMealEntry,
  logMealEntry,
  markFoodItemUsed,
  mealEntryToSavedMeal,
  safeRandomId,
  saveMealTemplate,
  shiftDateKey,
  updateMealEntry,
} from '../data/db';
import {
  eatenAtForDateKey,
  formatDateKeyShort,
  formatMealsHeading,
  formatRingCenterTitle,
} from '../domain/dateUtils';
import {
  type Esn00NutritionPayload,
  deltaToEsn00Nutrition,
  foodItemToEsn00Nutrition,
} from '../domain/esn00Parser';
import { DeltaEngine, type DeltaStepResult, type EngineState } from '../domain/deltaEngine';
import {
  type MealTimeWindows,
  getMealTypeForTime,
  getStoredMealTimeWindows,
  subscribeMealTimeWindows,
} from '../domain/mealTimeWindows';
import { parseNumericInput, sanitizeNumericInput } from '../domain/numberInput';
import { scaleDetails, sumDetails } from '../domain/nutrients';
import { type RecentManualEntry, extractRecentManualEntries } from '../domain/recentFoods';
import {
  computeLiveActiveDeltaGrams,
  recalculateDeltaForGrams,
} from '../domain/rungUtils';
import { getSavedMealYieldGrams } from '../domain/savedMealPortion';
import type { ScaleDriver } from '../domain/scaleDriver';
import { getStoredAutoLockMs, subscribeAutoLockMs } from '../domain/scaleSettings';
import {
  PORTION_UNITS,
  formatFoodSummaryBasis,
  formatPortion,
  formatUnitLabel,
  getFoodBaseUnit,
  getPresetsForUnit,
  toBaseAmount,
} from '../domain/units';
import { useDbSyncRevision } from '../hooks/useDbSyncRevision';
import type { AppNotifyFn } from '../App';
import type {
  ContainerPreset,
  DailyGoals,
  FoodItem,
  MealEntry,
  MealType,
  PortionUnit,
  SavedMeal,
  SessionMode,
  WeightDeltaEvent,
  WeightSample,
} from '../domain/types';
import { ConcentricRings, type RingMacros } from './ConcentricRings';
import { FoodPicker } from './FoodPicker';
import { MealEditorModal } from './MealEditorModal';
import { SplitSavedMealModal } from './SplitSavedMealModal';
import { StepLadder } from './StepLadder';
import { SwipeActionRow } from './SwipeActionRow';
import { SwipeSheet } from './SwipeSheet';

interface ScaleSessionViewProps {
  dbReady?: boolean;
  drivers: ScaleDriver[];
  activeScaleId: string;
  goals: DailyGoals;
  todayTotals: RingMacros;
  todayEntries?: MealEntry[];
  selectedDateKey: string;
  todayDateKey: string;
  onSelectDateKey: (dateKey: string) => void;
  liveScaleWeightG?: number | null;
  initialAutoAssignFood?: FoodItem | null;
  bluetoothPill?: React.ReactNode;
  onConsumeInitialAutoAssignFood?: () => void;
  onSendWeightToGemini: (grossGrams: number) => void;
  onNotify?: AppNotifyFn;
  onMealLogged: (loggedDateKey?: string) => void;
}

type FloatingPickerTarget =
  | { mode: 'preselect' }
  | { mode: 'delta'; deltaId: string; grams: number; direction: 'add' | 'remove' }
  | { mode: 'new_rung'; grams: number };

const STATE_LABEL: Record<EngineState, { label: string; tone: 'accent' | 'muted' | 'danger' }> = {
  IDLE: { label: '● Stable', tone: 'accent' },
  CHANGING: { label: '● Weighing...', tone: 'muted' },
  SETTLING: { label: '● Settling', tone: 'muted' },
  LIFT_SUSPENDED: { label: '● Bowl Lifted', tone: 'muted' },
  DISCONNECTED: { label: '● Disconnected', tone: 'danger' },
};

type ManualSheetMode = 'weight_food' | 'barcode' | 'weight_gemini' | 'manual_macros' | 'saved';

export function ScaleSessionView({
  dbReady = true,
  drivers,
  activeScaleId,
  goals,
  todayTotals,
  todayEntries = [],
  selectedDateKey,
  todayDateKey,
  onSelectDateKey,
  liveScaleWeightG = null,
  initialAutoAssignFood,
  bluetoothPill,
  onConsumeInitialAutoAssignFood,
  onSendWeightToGemini,
  onNotify,
  onMealLogged,
}: ScaleSessionViewProps) {
  const dbSyncRev = useDbSyncRevision();
  const foods =
    useLiveQuery(() => (dbReady ? db.foodItems.toArray() : []), [dbReady, dbSyncRev]) ?? [];
  const containers =
    useLiveQuery(() => (dbReady ? db.containers.toArray() : []), [dbReady, dbSyncRev]) ?? [];
  const savedMeals =
    useLiveQuery(
      () => (dbReady ? db.savedMeals.orderBy('updatedAt').reverse().toArray() : []),
      [dbReady, dbSyncRev],
    ) ?? [];

  const [mode, setMode] = useState<SessionMode>('auto');
  const [samplesByScale, setSamplesByScale] = useState<Record<string, WeightSample[]>>({});
  const [engineStates, setEngineStates] = useState<Record<string, EngineState>>({});
  const [settleProgressByScale, setSettleProgressByScale] = useState<Record<string, number>>({});
  const [baselines, setBaselines] = useState<Record<string, number | null>>({});
  const [plateausByScale, setPlateausByScale] = useState<Record<string, number | null>>({});
  const [resolvedModesByScale, setResolvedModesByScale] = useState<
    Record<string, 'additive' | 'inverse' | null>
  >({});
  const [deltas, setDeltas] = useState<WeightDeltaEvent[]>([]);
  const [autoAssignFood, setAutoAssignFood] = useState<FoodItem | null>(null);
  const [floatingPicker, setFloatingPicker] = useState<FloatingPickerTarget | null>(null);
  const floatingPickerRef = useRef<FloatingPickerTarget | null>(null);
  floatingPickerRef.current = floatingPicker;
  const [showRungsSheet, setShowRungsSheet] = useState(false);
  const [showAddRungForm, setShowAddRungForm] = useState(false);
  const [addRungGrams, setAddRungGrams] = useState('100');
  const [restartedAtZero, setRestartedAtZero] = useState(false);
  const [taredNoticeCanClear, setTaredNoticeCanClear] = useState(false);
  const [barcodeLaunchNonce, setBarcodeLaunchNonce] = useState(0);
  const [showManualSheet, setShowManualSheet] = useState(false);
  const manualRecentMeals =
    useLiveQuery(
      () =>
        dbReady && showManualSheet
          ? db.mealEntries.orderBy('eatenAt').reverse().limit(80).toArray()
          : [],
      [dbReady, showManualSheet, dbSyncRev],
    ) ?? [];
  const recentManualEntries = useMemo(
    () => extractRecentManualEntries(manualRecentMeals, 6),
    [manualRecentMeals],
  );
  const [mealTimeWindows, setMealTimeWindows] = useState<MealTimeWindows>(() =>
    getStoredMealTimeWindows(),
  );
  useEffect(() => subscribeMealTimeWindows(setMealTimeWindows), []);

  const [manualMode, setManualMode] = useState<ManualSheetMode>('weight_food');
  const [launchBarcodeCamera, setLaunchBarcodeCamera] = useState(false);
  const [manualMealType, setManualMealType] = useState<MealType>(() =>
    getMealTypeForTime(new Date(), getStoredMealTimeWindows()),
  );
  const [manualDateKey, setManualDateKey] = useState(selectedDateKey);
  const [showDatePickerPopover, setShowDatePickerPopover] = useState(false);
  const [manualSearchGrams, setManualSearchGrams] = useState('');
  const [manualUnit, setManualUnit] = useState<PortionUnit>('g');
  const [manualTitle, setManualTitle] = useState('');
  const [manualKcal, setManualKcal] = useState('');
  const [manualProtein, setManualProtein] = useState('');
  const [manualCarbs, setManualCarbs] = useState('');
  const [manualFat, setManualFat] = useState('');
  const [splittingMeal, setSplittingMeal] = useState<SavedMeal | null>(null);
  const [editingMealEntry, setEditingMealEntry] = useState<MealEntry | null>(null);
  const [expandedMealId, setExpandedMealId] = useState<string | null>(null);
  const [editingRungId, setEditingRungId] = useState<string | null>(null);
  const [editGramsValue, setEditGramsValue] = useState('');
  const [mealType, setMealType] = useState<MealType>(() =>
    getMealTypeForTime(new Date(), getStoredMealTimeWindows()),
  );
  const [mealTitle, setMealTitle] = useState('');
  const [loggedSessionEntryId, setLoggedSessionEntryId] = useState<string | null>(null);
  const [lastSavedSignature, setLastSavedSignature] = useState<string | null>(null);
  const [autoLockMs, setAutoLockMs] = useState<number>(() => getStoredAutoLockMs());
  const autoLockMsRef = useRef<number>(autoLockMs);
  autoLockMsRef.current = autoLockMs;
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);

  const enginesRef = useRef<Map<string, DeltaEngine>>(new Map());
  const modeRef = useRef<SessionMode>(mode);
  modeRef.current = mode;

  const autoAssignFoodRef = useRef<FoodItem | null>(null);
  autoAssignFoodRef.current = autoAssignFood;
  const deltasRef = useRef<WeightDeltaEvent[]>(deltas);
  deltasRef.current = deltas;
  const nextRungAfterTareRef = useRef(false);
  const lastAppTareMsRef = useRef(0);
  const lastHardwareTareMsRef = useRef(0);
  const tarePauseUntilRef = useRef(0);
  const hadNutritionSyncRef = useRef(false);
  const wasScaleAtZeroRef = useRef(true);
  const lastPushedNutritionSigRef = useRef<string | null>(null);
  const lastNutritionPushAtRef = useRef(0);
  const [taringScale, setTaringScale] = useState(false);

  const activeDriver = drivers.find((d) => d.info.id === activeScaleId);
  const isActiveDriverConnected = Boolean(activeDriver?.info.connected);
  const isScaleActive = isActiveDriverConnected || deltas.length > 0;

  function applyTareReset(scaleId: string, source: 'hardware' | 'app') {
    const now = Date.now();
    if (source === 'hardware' && now - lastAppTareMsRef.current < 1500) {
      return;
    }
    if (source === 'hardware') {
      lastHardwareTareMsRef.current = now;
    }
    if (source === 'app') {
      lastAppTareMsRef.current = now;
      setSamplesByScale((prev) => {
        const list = prev[scaleId] ?? [];
        const cutoff = now - 60000;
        const synthetic: WeightSample = {
          scaleId,
          timestampMs: now,
          weightGrams: 0,
          rawUnit: 'g',
          isStable: true,
          isTareEvent: true,
        };
        return { ...prev, [scaleId]: [...list.filter((s) => s.timestampMs >= cutoff), synthetic] };
      });
    }

    lastPushedNutritionSigRef.current = null;
    const currentList = deltasRef.current;
    const activeForScale = currentList.filter((d) => d.scaleId === scaleId && !d.cancelled);

    if (
      activeForScale.length === 1 &&
      activeForScale[0].isInitialPlacement &&
      activeForScale[0].kind === 'unassigned'
    ) {
      const targetId = activeForScale[0].id;
      setDeltas((prev) => prev.filter((d) => d.id !== targetId));
      nextRungAfterTareRef.current = false;
      setRestartedAtZero(false);
      setTaredNoticeCanClear(false);
      setStatusNotice('Tared to 0.0g — ready to weigh.');
      return;
    }

    if (currentList.some((d) => !d.cancelled)) {
      nextRungAfterTareRef.current = true;
      setRestartedAtZero(true);
      setTaredNoticeCanClear(true);
      setStatusNotice('Tared to 0.0g — measuring independently on restarted ladder.');
      return;
    }

    nextRungAfterTareRef.current = false;
    setRestartedAtZero(false);
    setTaredNoticeCanClear(false);
    setStatusNotice('Tared to 0.0g.');
  }

  const handleEngineResultRef = useRef<(scaleId: string, res: DeltaStepResult) => void>(() => {});
  handleEngineResultRef.current = (scaleId: string, res: DeltaStepResult) => {
    setEngineStates((prev) => ({ ...prev, [scaleId]: res.state }));
    setSettleProgressByScale((prev) => ({ ...prev, [scaleId]: res.settleProgress }));
    setBaselines((prev) => ({ ...prev, [scaleId]: res.baselineG }));
    setPlateausByScale((prev) => ({ ...prev, [scaleId]: res.currentPlateauG }));
    setResolvedModesByScale((prev) => ({ ...prev, [scaleId]: res.resolvedMode ?? null }));

    if (res.tared) {
      applyTareReset(scaleId, 'hardware');
      return;
    }

    if (res.convertedInitialToInverseStack) {
      const removedIds = new Set(
        deltas
          .filter((d) => d.scaleId === scaleId && d.isInitialPlacement && d.kind === 'unassigned')
          .map((d) => d.id),
      );
      setDeltas((prev) =>
        prev.filter((d) => !(d.scaleId === scaleId && d.isInitialPlacement && d.kind === 'unassigned')),
      );
      const currPicker = floatingPickerRef.current;
      if (currPicker?.mode === 'delta' && removedIds.has(currPicker.deltaId)) {
        setFloatingPicker(null);
        setStatusNotice('Switched to lift-off mode — initial rung cleared.');
      }
    }

    if (res.cancelledLastRemoveDelta) {
      setDeltas((prev) => {
        const idx = [...prev]
          .reverse()
          .findIndex((d) => d.scaleId === scaleId && d.direction === 'remove' && !d.cancelled);
        if (idx === -1) return prev;
        const targetIdx = prev.length - 1 - idx;
        return prev.map((d, i) => (i === targetIdx ? { ...d, cancelled: true } : d));
      });
      setStatusNotice('Item returned to scale — cancelled previous lift-off.');
    }

    if (res.reanchoredAfterDisconnect) {
      setStatusNotice('Scale reconnected — re-anchored without creating false deltas.');
    }

    if (res.emittedDelta) {
      const emitted = res.emittedDelta;
      const preFood = autoAssignFoodRef.current;
      const factor = emitted.consumedGrams / 100;
      const afterTare = nextRungAfterTareRef.current || undefined;
      nextRungAfterTareRef.current = false;
      setRestartedAtZero(false);
      setTaredNoticeCanClear(false);

      const newEvent: WeightDeltaEvent = {
        id: safeRandomId(),
        scaleId: emitted.scaleId,
        timestampMs: emitted.timestampMs,
        fromPlateauG: emitted.fromPlateauG,
        toPlateauG: emitted.toPlateauG,
        deltaG: emitted.deltaG,
        consumedGrams: emitted.consumedGrams,
        direction: emitted.direction,
        isInitialPlacement: emitted.isInitialPlacement,
        afterTare,
        kind: preFood ? 'food' : 'unassigned',
        foodItemId: preFood?.id,
        label: preFood
          ? preFood.name
          : emitted.direction === 'add'
            ? `Added +${emitted.consumedGrams}g`
            : `Lifted −${emitted.consumedGrams}g`,
        kcal: preFood ? Math.round(preFood.kcalPer100g * factor) : 0,
        proteinG: preFood ? Math.round(preFood.protein100g * factor * 10) / 10 : 0,
        carbsG: preFood ? Math.round(preFood.carbs100g * factor * 10) / 10 : 0,
        fatG: preFood ? Math.round(preFood.fat100g * factor * 10) / 10 : 0,
        details: preFood ? scaleDetails(preFood.details, factor) : undefined,
      };
      setDeltas((prev) => [...prev, newEvent]);
      if (preFood) {
        autoAssignFoodRef.current = null;
        setAutoAssignFood(null);
        void markFoodItemUsed(preFood, emitted.consumedGrams);
        setStatusNotice(
          `Locked ${emitted.consumedGrams}g "${preFood.name.split(',')[0]}" — Next Lock cleared.`,
        );
      }
    }
  };

  function openManualSheet(nextMode: ManualSheetMode, autoCamera = false) {
    setManualMode(nextMode);
    setLaunchBarcodeCamera(autoCamera);
    if (nextMode === 'barcode' && autoCamera) {
      setBarcodeLaunchNonce((n) => n + 1);
    }
    setManualError(null);
    setManualMealType(getMealTypeForTime(new Date(), mealTimeWindows));
    setManualDateKey(selectedDateKey);
    setManualUnit('g');
    setManualSearchGrams('');
    setShowManualSheet(true);
  }

  useEffect(() => {
    if (!showDatePickerPopover) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowDatePickerPopover(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showDatePickerPopover]);

  // Ensure each driver has a DeltaEngine, sample subscription, and 150ms settle tick timer
  useEffect(() => {
    const unsubs: Array<() => void> = [];

    for (const driver of drivers) {
      if (!enginesRef.current.has(driver.info.id)) {
        const eng = new DeltaEngine(modeRef.current, { stableHoldMs: autoLockMsRef.current });
        if (autoAssignFoodRef.current) {
          eng.seedZeroBaselineIfEmpty();
        }
        enginesRef.current.set(driver.info.id, eng);
      }

      const unsub = driver.onSample((sample) => {
        const engine = enginesRef.current.get(sample.scaleId);
        if (!engine) return;
        const res = engine.ingest(sample);

        setSamplesByScale((prev) => {
          const list = prev[sample.scaleId] ?? [];
          const cutoff = sample.timestampMs - 60000;
          const next = [...list.filter((s) => s.timestampMs >= cutoff), sample];
          return { ...prev, [sample.scaleId]: next };
        });

        handleEngineResultRef.current(sample.scaleId, res);
      });

      unsubs.push(unsub);
      if (driver.onConnectionChange) {
        unsubs.push(
          driver.onConnectionChange((connected) => {
            if (connected) {
              setEngineStates((prev) => ({ ...prev }));
            }
          }),
        );
      }
    }

    const tickTimer = setInterval(() => {
      const now = Date.now();
      for (const d of drivers) {
        if (!d.info.connected) continue;
        const engine = enginesRef.current.get(d.info.id);
        if (!engine) continue;
        const res = engine.tick(now);
        if (res) {
          handleEngineResultRef.current(d.info.id, res);
        }
      }
    }, 150);

    return () => {
      clearInterval(tickTimer);
      for (const u of unsubs) u();
    };
  }, [drivers]);

  // If user selects a food first, anchor a 0g base so the first weighed item becomes Rung 1 directly
  useEffect(() => {
    if (!autoAssignFood || !activeScaleId) return;
    const eng = enginesRef.current.get(activeScaleId);
    if (eng?.seedZeroBaselineIfEmpty()) {
      setBaselines((prev) => ({ ...prev, [activeScaleId]: 0 }));
      setPlateausByScale((prev) => ({ ...prev, [activeScaleId]: 0 }));
    }
  }, [autoAssignFood, activeScaleId]);

  useEffect(() => {
    if (!initialAutoAssignFood) return;
    setAutoAssignFood(initialAutoAssignFood);
    const summary = formatFoodSummaryBasis(initialAutoAssignFood);
    setStatusNotice(
      `Loaded "${initialAutoAssignFood.name}" (${summary.kcal} kcal/${summary.shortPortion}) for proportional weighing.`,
    );
    onConsumeInitialAutoAssignFood?.();
  }, [initialAutoAssignFood, onConsumeInitialAutoAssignFood]);

  useEffect(() => {
    for (const engine of enginesRef.current.values()) {
      engine.setMode(mode);
    }
    setResolvedModesByScale({});
  }, [mode]);

  useEffect(() => {
    return subscribeAutoLockMs((nextMs) => {
      setAutoLockMs(nextMs);
      for (const engine of enginesRef.current.values()) {
        engine.setConfig({ stableHoldMs: nextMs });
      }
    });
  }, []);

  useEffect(() => {
    for (const engine of enginesRef.current.values()) {
      engine.setConfig({ stableHoldMs: autoLockMs });
    }
  }, [autoLockMs]);

  useEffect(() => {
    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;

    async function lock() {
      try {
        if ('wakeLock' in navigator) {
          sentinel = await navigator.wakeLock.request('screen');
        }
      } catch {
        // Wake lock optional
      }
      if (cancelled && sentinel) {
        sentinel.release().catch(() => {});
      }
    }
    lock();

    return () => {
      cancelled = true;
      sentinel?.release().catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!floatingPicker) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFloatingPicker(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [floatingPicker]);

  const activeSamples = samplesByScale[activeScaleId] ?? [];
  const latestSample = activeSamples[activeSamples.length - 1];
  const currentGrams = latestSample && !latestSample.isDiscontinuity ? latestSample.weightGrams : 0;
  const activeState = engineStates[activeScaleId] ?? 'IDLE';
  const activeSettleProgress = settleProgressByScale[activeScaleId] ?? 0;
  const activeBaseline = baselines[activeScaleId] ?? null;
  const activePlateauG = plateausByScale[activeScaleId] ?? null;
  const activeResolvedMode = resolvedModesByScale[activeScaleId] ?? null;
  const effectiveMode: SessionMode = mode === 'auto' ? (activeResolvedMode ?? 'auto') : mode;

  async function pushNutritionPayloadToScale(
    payload: Esn00NutritionPayload | null,
    sig: string,
  ) {
    if (!activeDriver?.info.connected || !activeDriver.setNutritionDisplay) return;
    lastPushedNutritionSigRef.current = sig;
    lastNutritionPushAtRef.current = Date.now();
    hadNutritionSyncRef.current = payload !== null;
    try {
      await activeDriver.setNutritionDisplay(payload);
    } catch (err) {
      lastPushedNutritionSigRef.current = null;
      setStatusNotice(
        err instanceof Error ? `ESN00 write failed: ${err.message}` : 'Failed to sync to ESN00.',
      );
    }
  }

  const matchedContainer: ContainerPreset | null = useMemo(() => {
    if (activeBaseline === null || activeBaseline <= 5) return null;
    return (
      containers.find((c) => Math.abs(c.tareGrams - activeBaseline) <= c.toleranceGrams) ?? null
    );
  }, [activeBaseline, containers]);

  function assignFoodToDelta(deltaId: string, food: FoodItem) {
    const target = deltas.find((d) => d.id === deltaId);
    setDeltas((prev) =>
      prev.map((d) => {
        if (d.id !== deltaId) return d;
        const factor = d.consumedGrams / 100;
        return {
          ...d,
          cancelled: false,
          kind: 'food',
          foodItemId: food.id,
          label: food.name,
          kcal: Math.round(food.kcalPer100g * factor),
          proteinG: Math.round(food.protein100g * factor * 10) / 10,
          carbsG: Math.round(food.carbs100g * factor * 10) / 10,
          fatG: Math.round(food.fat100g * factor * 10) / 10,
          details: scaleDetails(food.details, factor),
        };
      }),
    );
    setFloatingPicker(null);
    if (target) {
      const kcal = Math.round((food.kcalPer100g * target.consumedGrams) / 100);
      setStatusNotice(
        `Assigned "${food.name.split(',')[0]}" to ${target.consumedGrams}g rung (+${kcal} kcal).`,
      );
    } else {
      setStatusNotice('That rung was removed before assigning food.');
    }
  }

  function removeDelta(deltaId: string) {
    setDeltas((prev) => prev.filter((d) => d.id !== deltaId));
    if (floatingPicker?.mode === 'delta' && floatingPicker.deltaId === deltaId) {
      setFloatingPicker(null);
    }
    if (editingRungId === deltaId) {
      setEditingRungId(null);
    }
  }

  function updateDeltaGrams(deltaId: string, nextGrams: number) {
    if (!Number.isFinite(nextGrams) || nextGrams <= 0) return;

    setDeltas((prev) =>
      prev.map((d) => {
        if (d.id !== deltaId) return d;
        const food = d.foodItemId ? foods.find((f) => f.id === d.foodItemId) : undefined;
        return recalculateDeltaForGrams(d, nextGrams, food);
      }),
    );
    setEditingRungId(null);
  }

  function markDeltaKind(
    deltaId: string,
    kind: 'container' | 'packaging' | 'discarded',
    customLabel?: string,
  ) {
    setDeltas((prev) =>
      prev.map((d) =>
        d.id === deltaId
          ? {
              ...d,
              kind,
              foodItemId: undefined,
              label:
                customLabel ??
                (kind === 'container'
                  ? `Base / Packaging (${d.consumedGrams}g)`
                  : kind === 'packaging'
                    ? `Packaging / Wrapper (${d.consumedGrams}g)`
                    : 'Discarded'),
              kcal: 0,
              proteinG: 0,
              carbsG: 0,
              fatG: 0,
              details: undefined,
            }
          : d,
      ),
    );
    if (floatingPicker?.mode === 'delta' && floatingPicker.deltaId === deltaId) {
      setFloatingPicker(null);
    }
    if (editingRungId === deltaId) setEditingRungId(null);
  }

  function mergeWithPreviousDelta(deltaId: string) {
    setDeltas((prev) => {
      const idx = prev.findIndex((d) => d.id === deltaId);
      if (idx <= 0) return prev;
      const curr = prev[idx];
      let targetIdx = -1;
      for (let i = idx - 1; i >= 0; i--) {
        if (!prev[i].cancelled && prev[i].direction === curr.direction) {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx === -1) return prev;
      const target = prev[targetIdx];
      const newGrams = Math.round((target.consumedGrams + curr.consumedGrams) * 10) / 10;
      const food = target.foodItemId ? foods.find((f) => f.id === target.foodItemId) : null;
      const factor = newGrams / 100;

      const updatedTarget: WeightDeltaEvent = {
        ...target,
        toPlateauG: curr.toPlateauG,
        deltaG: Math.round((target.deltaG + curr.deltaG) * 10) / 10,
        consumedGrams: newGrams,
        kcal: food ? Math.round(food.kcalPer100g * factor) : target.kcal,
        proteinG: food ? Math.round(food.protein100g * factor * 10) / 10 : target.proteinG,
        carbsG: food ? Math.round(food.carbs100g * factor * 10) / 10 : target.carbsG,
        fatG: food ? Math.round(food.fat100g * factor * 10) / 10 : target.fatG,
        details: food
          ? scaleDetails(food.details, factor)
          : sumDetails([target.details, curr.details]),
      };

      return prev
        .map((d, i) => (i === targetIdx ? updatedTarget : d))
        .filter((_, i) => i !== idx);
    });
  }

  async function saveRungAsContainer(grams: number) {
    if (grams <= 5) return;
    const name = window.prompt('Name this container preset:', `Bowl (${grams}g)`);
    if (!name) return;
    await db.containers.put({
      id: safeRandomId(),
      name: name.trim(),
      tareGrams: grams,
      toleranceGrams: 4,
      lastUsedAt: Date.now(),
    });
    setStatusNotice(`Saved container preset "${name.trim()}" (${grams}g).`);
  }

  async function saveBaselineAsContainer() {
    if (activeBaseline === null || activeBaseline <= 5) return;
    await saveRungAsContainer(activeBaseline);
  }

  function handleResetSession() {
    setDeltas([]);
    setLoggedSessionEntryId(null);
    setLastSavedSignature(null);
    setMealTitle('');
    setMealType(getMealTypeForTime(new Date(), mealTimeWindows));
    setAutoAssignFood(null);
    setEditingRungId(null);
    nextRungAfterTareRef.current = false;
    setRestartedAtZero(false);
    setTaredNoticeCanClear(false);
    lastPushedNutritionSigRef.current = null;

    const nextSamples: Record<string, WeightSample[]> = {};
    const nextBaselines: Record<string, number | null> = {};
    const nextPlateaus: Record<string, number | null> = {};
    const nextStates: Record<string, EngineState> = {};
    const nextSettle: Record<string, number> = {};
    const nextResolved: Record<string, 'additive' | 'inverse' | null> = {};

    for (const [scaleId, engine] of enginesRef.current.entries()) {
      const list = samplesByScale[scaleId] ?? [];
      const latest = list[list.length - 1];
      const liveG = latest && !latest.isDiscontinuity ? latest.weightGrams : null;
      if (latest && !latest.isDiscontinuity) {
        nextSamples[scaleId] = [latest];
      }
      const res = engine.resetSynced(liveG);
      nextBaselines[scaleId] = res.baselineG;
      nextPlateaus[scaleId] = res.currentPlateauG;
      nextStates[scaleId] = res.state;
      nextSettle[scaleId] = 0;
      nextResolved[scaleId] = res.resolvedMode ?? null;
    }

    setSamplesByScale(nextSamples);
    setBaselines(nextBaselines);
    setPlateausByScale(nextPlateaus);
    setEngineStates(nextStates);
    setSettleProgressByScale(nextSettle);
    setResolvedModesByScale(nextResolved);

    if (activeDriver?.info.connected && activeDriver.setNutritionDisplay) {
      void pushNutritionPayloadToScale(null, 'CLEAR');
    }
    const activeSyncedG = nextPlateaus[activeScaleId] ?? nextBaselines[activeScaleId] ?? 0;
    setStatusNotice(
      activeSyncedG !== null && activeSyncedG > 3
        ? `Session reset — synced at ${activeSyncedG.toFixed(1)}g (remove item or tap Tare to zero).`
        : 'Session reset — synced at 0.0g.',
    );
  }

  async function handleScaleTare() {
    if (!activeDriver?.info.connected || !activeDriver.setTare || taringScale) return;
    setTaringScale(true);
    tarePauseUntilRef.current = Date.now() + 2500;
    lastAppTareMsRef.current = 0;
    const tareStartedAt = Date.now();
    try {
      const res = await activeDriver.setTare(true);
      if (res && !res.confirmed) {
        tarePauseUntilRef.current = 0;
        setStatusNotice(
          'Scale did not tare remotely — press Z/T on the ESN00 (app syncs automatically), or test commands in Settings → BLE.',
        );
        onNotify?.(
          'info',
          'Scale did not tare remotely',
          'Press the physical Z/T button on the ESN00, or inspect packets in Settings → BLE.',
        );
        return;
      }

      hadNutritionSyncRef.current = false;
      lastPushedNutritionSigRef.current = 'CLEAR';
      tarePauseUntilRef.current = Date.now() + 300;

      if (lastHardwareTareMsRef.current < tareStartedAt) {
        const engine = enginesRef.current.get(activeScaleId);
        const engRes = engine?.handleTare();
        if (engRes) {
          setEngineStates((prev) => ({ ...prev, [activeScaleId]: engRes.state }));
          setSettleProgressByScale((prev) => ({
            ...prev,
            [activeScaleId]: engRes.settleProgress,
          }));
          setBaselines((prev) => ({ ...prev, [activeScaleId]: engRes.baselineG }));
          setPlateausByScale((prev) => ({
            ...prev,
            [activeScaleId]: engRes.currentPlateauG,
          }));
          setResolvedModesByScale((prev) => ({
            ...prev,
            [activeScaleId]: engRes.resolvedMode ?? null,
          }));
        }
        applyTareReset(activeScaleId, 'app');
      }
    } catch (err) {
      tarePauseUntilRef.current = 0;
      setStatusNotice(
        err instanceof Error ? `ESN00 tare failed: ${err.message}` : 'Failed to tare ESN00.',
      );
    } finally {
      setTaringScale(false);
    }
  }

  async function handleManualFoodPick(
    food: FoodItem,
    gramsOverride?: number,
    meta?: { amount: number; unit: PortionUnit },
  ) {
    const foodBaseUnit = getFoodBaseUnit(food);
    const typedAmt = parseNumericInput(manualSearchGrams);
    const chosenUnit: PortionUnit =
      meta?.unit ?? (gramsOverride !== undefined ? foodBaseUnit : manualUnit);
    const chosenAmount: number =
      meta?.amount ??
      (gramsOverride !== undefined
        ? gramsOverride
        : typedAmt && typedAmt > 0
          ? typedAmt
          : food.servingGrams || 100);
    const rawBase =
      gramsOverride ?? toBaseAmount(chosenAmount, chosenUnit, food.servingGrams);
    const g = Math.max(0.1, Math.round(rawBase * 10) / 10);
    const factor = g / 100;
    const entry: MealEntry = {
      id: safeRandomId(),
      version: 1,
      dateKey: manualDateKey,
      eatenAt: eatenAtForDateKey(manualDateKey, todayDateKey),
      mealType: manualMealType,
      title: food.name,
      sourceType: 'manual',
      totalKcal: Math.round(food.kcalPer100g * factor),
      proteinG: Math.round(food.protein100g * factor * 10) / 10,
      carbsG: Math.round(food.carbs100g * factor * 10) / 10,
      fatG: Math.round(food.fat100g * factor * 10) / 10,
      details: scaleDetails(food.details, factor),
      components: [
        {
          id: safeRandomId(),
          label: food.name,
          foodItemId: food.id,
          grams: g,
          unit: chosenUnit,
          amount: Math.round(chosenAmount * 100) / 100,
          kcal: Math.round(food.kcalPer100g * factor),
          proteinG: Math.round(food.protein100g * factor * 10) / 10,
          carbsG: Math.round(food.carbs100g * factor * 10) / 10,
          fatG: Math.round(food.fat100g * factor * 10) / 10,
          details: scaleDetails(food.details, factor),
          source: food.source,
        },
      ],
    };
    const portionText = formatPortion(chosenAmount, chosenUnit);
    const targetDayLabel = formatDateKeyShort(manualDateKey, todayDateKey);
    const daySuffix = manualDateKey !== todayDateKey ? ` for ${targetDayLabel}` : '';
    try {
      await logMealEntry(entry);
      setManualError(null);
      setShowManualSheet(false);
      setStatusNotice(`Added ${portionText} "${food.name}"${daySuffix} (+${entry.totalKcal} kcal).`);
      onNotify?.(
        'success',
        `Added ${food.name}${daySuffix}`,
        `${portionText} · +${entry.totalKcal} kcal (P${entry.proteinG}g C${entry.carbsG}g F${entry.fatG}g)`,
      );
      onMealLogged(manualDateKey);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save meal entry.';
      console.error('Failed to log manual food:', err);
      setManualError(`Could not save "${food.name}": ${msg}`);
      setStatusNotice(`Save failed: ${msg}`);
      onNotify?.('error', `Could not add ${food.name}`, msg);
    }
  }

  async function handleQuickLogRecentManual(recent: RecentManualEntry) {
    const entry: MealEntry = {
      id: safeRandomId(),
      version: 1,
      dateKey: manualDateKey,
      eatenAt: eatenAtForDateKey(manualDateKey, todayDateKey),
      mealType: manualMealType,
      title: recent.title,
      sourceType: 'manual',
      totalKcal: recent.totalKcal,
      proteinG: recent.proteinG,
      carbsG: recent.carbsG,
      fatG: recent.fatG,
      components: [
        {
          id: safeRandomId(),
          label: recent.title,
          grams: 0,
          kcal: recent.totalKcal,
          proteinG: recent.proteinG,
          carbsG: recent.carbsG,
          fatG: recent.fatG,
        },
      ],
    };
    const targetDayLabel = formatDateKeyShort(manualDateKey, todayDateKey);
    const daySuffix = manualDateKey !== todayDateKey ? ` for ${targetDayLabel}` : '';
    try {
      await logMealEntry(entry);
      setManualError(null);
      setShowManualSheet(false);
      setStatusNotice(`Added "${recent.title}"${daySuffix} (+${recent.totalKcal} kcal).`);
      onNotify?.(
        'success',
        `Added ${recent.title}${daySuffix}`,
        `+${recent.totalKcal} kcal (P${recent.proteinG}g C${recent.carbsG}g F${recent.fatG}g)`,
      );
      onMealLogged(manualDateKey);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save meal entry.';
      console.error('Failed to log recent manual entry:', err);
      setManualError(`Could not save "${recent.title}": ${msg}`);
      setStatusNotice(`Save failed: ${msg}`);
      onNotify?.('error', `Could not add ${recent.title}`, msg);
    }
  }

  async function handleManualEntrySubmit(e: React.FormEvent) {
    e.preventDefault();
    const kcal = parseNumericInput(manualKcal) ?? 0;
    const proteinG = parseNumericInput(manualProtein) ?? 0;
    const carbsG = parseNumericInput(manualCarbs) ?? 0;
    const fatG = parseNumericInput(manualFat) ?? 0;
    if (!manualTitle.trim() && kcal <= 0) return;

    const entry: MealEntry = {
      id: safeRandomId(),
      version: 1,
      dateKey: manualDateKey,
      eatenAt: eatenAtForDateKey(manualDateKey, todayDateKey),
      mealType: manualMealType,
      title: manualTitle.trim() || 'Manual Entry',
      sourceType: 'manual',
      totalKcal: Math.round(kcal),
      proteinG: Math.round(proteinG * 10) / 10,
      carbsG: Math.round(carbsG * 10) / 10,
      fatG: Math.round(fatG * 10) / 10,
      components: [
        {
          id: safeRandomId(),
          label: manualTitle.trim() || 'Manual Entry',
          grams: 0,
          kcal: Math.round(kcal),
          proteinG,
          carbsG,
          fatG,
        },
      ],
    };
    const targetDayLabel = formatDateKeyShort(manualDateKey, todayDateKey);
    const daySuffix = manualDateKey !== todayDateKey ? ` for ${targetDayLabel}` : '';
    try {
      await logMealEntry(entry);
      setManualTitle('');
      setManualKcal('');
      setManualProtein('');
      setManualCarbs('');
      setManualFat('');
      setManualError(null);
      setShowManualSheet(false);
      setStatusNotice(`Added "${entry.title}"${daySuffix} (+${entry.totalKcal} kcal).`);
      onNotify?.(
        'success',
        `Added ${entry.title}${daySuffix}`,
        `+${entry.totalKcal} kcal (P${entry.proteinG}g C${entry.carbsG}g F${entry.fatG}g)`,
      );
      onMealLogged(manualDateKey);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save meal entry.';
      console.error('Failed to submit manual macro entry:', err);
      setManualError(`Could not save "${entry.title}": ${msg}`);
      setStatusNotice(`Save failed: ${msg}`);
      onNotify?.('error', `Could not add ${entry.title}`, msg);
    }
  }

  const activeFoodDeltas = deltas.filter((d) => !d.cancelled && d.kind === 'food');
  const unassignedCount = deltas.filter((d) => !d.cancelled && d.kind === 'unassigned').length;
  const sessionTotals: RingMacros = activeFoodDeltas.reduce(
    (acc, d) => ({
      kcal: acc.kcal + d.kcal,
      proteinG: acc.proteinG + d.proteinG,
      carbsG: acc.carbsG + d.carbsG,
      fatG: acc.fatG + d.fatG,
    }),
    { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 },
  );

  const savedSessionEntry = useMemo(
    () => (loggedSessionEntryId ? todayEntries.find((e) => e.id === loggedSessionEntryId) : undefined),
    [loggedSessionEntryId, todayEntries],
  );
  const activeSessionSignature = useMemo(
    () =>
      JSON.stringify({
        dateKey: selectedDateKey,
        title: mealTitle.trim(),
        mealType,
        items: activeFoodDeltas.map((d) => [d.id, d.consumedGrams, d.foodItemId ?? '', d.kcal]),
      }),
    [selectedDateKey, mealTitle, mealType, activeFoodDeltas],
  );
  const isSessionSavedAndClean = Boolean(
    savedSessionEntry && lastSavedSignature === activeSessionSignature,
  );
  const ringBase: RingMacros =
    savedSessionEntry && activeFoodDeltas.length > 0
      ? {
          kcal: Math.max(0, todayTotals.kcal - savedSessionEntry.totalKcal),
          proteinG: Math.max(
            0,
            Math.round((todayTotals.proteinG - savedSessionEntry.proteinG) * 10) / 10,
          ),
          carbsG: Math.max(
            0,
            Math.round((todayTotals.carbsG - savedSessionEntry.carbsG) * 10) / 10,
          ),
          fatG: Math.max(0, Math.round((todayTotals.fatG - savedSessionEntry.fatG) * 10) / 10),
        }
      : todayTotals;

  const activeAnchorG = activePlateauG ?? activeBaseline ?? (autoAssignFood ? 0 : null);
  const liveActiveGrams =
    isActiveDriverConnected && autoAssignFood
      ? computeLiveActiveDeltaGrams(currentGrams, activeAnchorG, effectiveMode, activeState)
      : 0;
  const liveDeltaDirection: 'add' | 'remove' =
    activeAnchorG !== null && currentGrams < activeAnchorG ? 'remove' : 'add';
  const liveActiveMacros: RingMacros =
    autoAssignFood && liveActiveGrams > 0
      ? {
          kcal: Math.round((autoAssignFood.kcalPer100g * liveActiveGrams) / 100),
          proteinG: Math.round((autoAssignFood.protein100g * liveActiveGrams) / 10) / 10,
          carbsG: Math.round((autoAssignFood.carbs100g * liveActiveGrams) / 10) / 10,
          fatG: Math.round((autoAssignFood.fat100g * liveActiveGrams) / 10) / 10,
        }
      : { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 };

  const combinedSessionTotals: RingMacros = {
    kcal: sessionTotals.kcal + liveActiveMacros.kcal,
    proteinG: Math.round((sessionTotals.proteinG + liveActiveMacros.proteinG) * 10) / 10,
    carbsG: Math.round((sessionTotals.carbsG + liveActiveMacros.carbsG) * 10) / 10,
    fatG: Math.round((sessionTotals.fatG + liveActiveMacros.fatG) * 10) / 10,
  };
  const autoAssignSummary = autoAssignFood ? formatFoodSummaryBasis(autoAssignFood) : null;

  const lastActiveFoodDelta = useMemo(() => {
    for (let i = activeFoodDeltas.length - 1; i >= 0; i--) {
      if (activeFoodDeltas[i].consumedGrams > 0) return activeFoodDeltas[i];
    }
    return null;
  }, [activeFoodDeltas]);

  const scaleDisplaySync = useMemo(() => {
    let payload: Esn00NutritionPayload | null = null;
    if (autoAssignFood) {
      const activeG =
        liveActiveGrams >= 0.5
          ? liveActiveGrams
          : (activeAnchorG === null || activeAnchorG <= 0.5) &&
              deltas.length === 0 &&
              currentGrams >= 0.5
            ? currentGrams
            : 0;
      if (activeG >= 0.5) {
        payload = foodItemToEsn00Nutrition(autoAssignFood, activeG);
      } else if (currentGrams > 0.5 && lastActiveFoodDelta) {
        payload = deltaToEsn00Nutrition(lastActiveFoodDelta);
      }
    } else if (currentGrams > 0.5 && lastActiveFoodDelta) {
      payload = deltaToEsn00Nutrition(lastActiveFoodDelta);
    }

    if (!payload) {
      return { payload: null as Esn00NutritionPayload | null, signature: 'CLEAR' };
    }
    const sig = [
      Math.round(payload.calories * 10),
      Math.round(payload.totalFat * 10),
      Math.round(payload.totalCarbs * 10),
      Math.round(payload.protein * 10),
    ].join('|');
    return { payload, signature: sig };
  }, [autoAssignFood, liveActiveGrams, deltas.length, currentGrams, lastActiveFoodDelta]);

  const scaleSettleFlag = Boolean(latestSample?.isStable);
  useEffect(() => {
    if (!isActiveDriverConnected || !activeDriver?.setNutritionDisplay) {
      wasScaleAtZeroRef.current = currentGrams <= 0.5;
      lastPushedNutritionSigRef.current = null;
      return;
    }

    if (currentGrams <= 0.5) {
      wasScaleAtZeroRef.current = true;
    } else if (wasScaleAtZeroRef.current) {
      wasScaleAtZeroRef.current = false;
      // ESN00 blanks its LCD at 0g; force re-push when weight returns to the pan
      lastPushedNutritionSigRef.current = null;
    }

    const { payload, signature } = scaleDisplaySync;
    if (taringScale) {
      return;
    }
    if (signature === lastPushedNutritionSigRef.current) {
      return;
    }
    if (signature === 'CLEAR' && !hadNutritionSyncRef.current) {
      return;
    }

    const tarePauseRemainingMs = Math.max(0, tarePauseUntilRef.current - Date.now());
    if (tarePauseRemainingMs > 0) {
      const timer = setTimeout(() => {
        void pushNutritionPayloadToScale(payload, signature);
      }, tarePauseRemainingMs + 20);
      return () => clearTimeout(timer);
    }

    const elapsed = Date.now() - lastNutritionPushAtRef.current;
    if (scaleSettleFlag || signature === 'CLEAR' || elapsed >= 220) {
      void pushNutritionPayloadToScale(payload, signature);
      return;
    }

    const timer = setTimeout(() => {
      void pushNutritionPayloadToScale(payload, signature);
    }, 220 - elapsed);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isActiveDriverConnected,
    activeDriver,
    currentGrams,
    scaleSettleFlag,
    scaleDisplaySync,
    taringScale,
  ]);

  const stepAnchorG = activePlateauG ?? activeBaseline;
  const ladderDeltaG = isActiveDriverConnected
    ? computeLiveActiveDeltaGrams(currentGrams, stepAnchorG, effectiveMode, activeState)
    : 0;
  const ladderDeltaDirection: 'add' | 'remove' =
    stepAnchorG !== null && currentGrams < stepAnchorG ? 'remove' : 'add';

  const manualLockAnchorG = activePlateauG ?? activeBaseline ?? 0;
  const manualLockRawDelta = Math.round((currentGrams - manualLockAnchorG) * 10) / 10;
  const useWholeScaleAsFirstRung =
    Math.abs(manualLockRawDelta) < 0.5 && currentGrams >= 0.5 && deltas.length === 0;
  const canManualLock =
    isActiveDriverConnected &&
    (Math.abs(manualLockRawDelta) >= 0.5 || useWholeScaleAsFirstRung);
  const manualLockGrams = useWholeScaleAsFirstRung
    ? Math.round(currentGrams * 10) / 10
    : Math.round(Math.abs(manualLockRawDelta) * 10) / 10;
  const manualLockDirection: 'add' | 'remove' =
    useWholeScaleAsFirstRung || manualLockRawDelta >= 0 ? 'add' : 'remove';
  const manualLockLabel = canManualLock
    ? `+ Lock ${manualLockDirection === 'remove' ? '−' : '+'}${manualLockGrams}g`
    : undefined;

  function appendManualRung(grams: number, food?: FoodItem | null) {
    const cleanG = Math.round(Math.max(0.1, grams) * 10) / 10;
    const anchorG = activePlateauG ?? activeBaseline ?? 0;
    const scaleId = activeScaleId || drivers[0]?.info.id || 'manual';
    const factor = cleanG / 100;
    const afterTare = nextRungAfterTareRef.current || undefined;
    nextRungAfterTareRef.current = false;
    setRestartedAtZero(false);
    setTaredNoticeCanClear(false);

    const newEvent: WeightDeltaEvent = {
      id: safeRandomId(),
      scaleId,
      timestampMs: Date.now(),
      fromPlateauG: anchorG,
      toPlateauG: anchorG,
      deltaG: cleanG,
      consumedGrams: cleanG,
      direction: 'add',
      afterTare,
      kind: food ? 'food' : 'unassigned',
      foodItemId: food?.id,
      label: food ? food.name : `Manual +${cleanG}g`,
      kcal: food ? Math.round(food.kcalPer100g * factor) : 0,
      proteinG: food ? Math.round(food.protein100g * factor * 10) / 10 : 0,
      carbsG: food ? Math.round(food.carbs100g * factor * 10) / 10 : 0,
      fatG: food ? Math.round(food.fat100g * factor * 10) / 10 : 0,
      details: food ? scaleDetails(food.details, factor) : undefined,
    };
    setDeltas((prev) => [...prev, newEvent]);
    if (food) {
      void markFoodItemUsed(food, cleanG);
      if (autoAssignFoodRef.current?.id === food.id) {
        autoAssignFoodRef.current = null;
        setAutoAssignFood(null);
      }
    }
    setShowAddRungForm(false);
    setStatusNotice(
      food
        ? `Added rung: ${cleanG}g "${food.name.split(',')[0]}" (+${newEvent.kcal} kcal).`
        : `Added unassigned ${cleanG}g rung.`,
    );
  }

  function handleManualLockRung() {
    if (!canManualLock || !activeScaleId) return;
    const fromG = useWholeScaleAsFirstRung ? 0 : manualLockAnchorG;
    const toG = Math.round(currentGrams * 10) / 10;
    const signedDelta = manualLockDirection === 'add' ? manualLockGrams : -manualLockGrams;
    const preFood = autoAssignFood;
    const factor = manualLockGrams / 100;
    const afterTare = nextRungAfterTareRef.current || undefined;
    nextRungAfterTareRef.current = false;
    setRestartedAtZero(false);
    setTaredNoticeCanClear(false);

    const isInitialAutoPlacement =
      deltas.length === 0 &&
      fromG <= 0.5 &&
      mode === 'auto' &&
      !activeResolvedMode &&
      !preFood &&
      !afterTare &&
      manualLockDirection === 'add';

    const newEvent: WeightDeltaEvent = {
      id: safeRandomId(),
      scaleId: activeScaleId,
      timestampMs: Date.now(),
      fromPlateauG: fromG,
      toPlateauG: toG,
      deltaG: signedDelta,
      consumedGrams: manualLockGrams,
      direction: manualLockDirection,
      isInitialPlacement: isInitialAutoPlacement || undefined,
      afterTare,
      kind: preFood ? 'food' : 'unassigned',
      foodItemId: preFood?.id,
      label: preFood
        ? preFood.name
        : manualLockDirection === 'add'
          ? `Added +${manualLockGrams}g`
          : `Lifted −${manualLockGrams}g`,
      kcal: preFood ? Math.round(preFood.kcalPer100g * factor) : 0,
      proteinG: preFood ? Math.round(preFood.protein100g * factor * 10) / 10 : 0,
      carbsG: preFood ? Math.round(preFood.carbs100g * factor * 10) / 10 : 0,
      fatG: preFood ? Math.round(preFood.fat100g * factor * 10) / 10 : 0,
      details: preFood ? scaleDetails(preFood.details, factor) : undefined,
    };

    setDeltas((prev) => [...prev, newEvent]);
    enginesRef.current
      .get(activeScaleId)
      ?.forceReanchor(
        toG,
        isInitialAutoPlacement ? undefined : manualLockDirection,
        isInitialAutoPlacement,
      );
    if (mode === 'auto' && !activeResolvedMode && !isInitialAutoPlacement) {
      setResolvedModesByScale((prev) => ({
        ...prev,
        [activeScaleId]: manualLockDirection === 'add' ? 'additive' : 'inverse',
      }));
    }
    setPlateausByScale((prev) => ({ ...prev, [activeScaleId]: toG }));
    setBaselines((prev) => ({
      ...prev,
      [activeScaleId]: isInitialAutoPlacement ? 0 : (prev[activeScaleId] ?? fromG),
    }));
    setEngineStates((prev) => ({ ...prev, [activeScaleId]: 'IDLE' }));
    setSettleProgressByScale((prev) => ({ ...prev, [activeScaleId]: 0 }));
    if (preFood) {
      autoAssignFoodRef.current = null;
      setAutoAssignFood(null);
      void markFoodItemUsed(preFood, manualLockGrams);
    }
    setStatusNotice(
      preFood
        ? `Locked ${manualLockGrams}g "${preFood.name.split(',')[0]}" (+${newEvent.kcal} kcal).`
        : `Locked ${manualLockDirection === 'remove' ? '−' : '+'}${manualLockGrams}g rung.`,
    );
  }

  async function handleLogSession() {
    if (activeFoodDeltas.length === 0) return;
    if (isSessionSavedAndClean && savedSessionEntry) {
      onNotify?.(
        'info',
        `Already saved "${savedSessionEntry.title}"`,
        'Add or edit rungs to update, or tap Reset to start a new meal.',
      );
      return;
    }

    const defaultTitle =
      activeFoodDeltas.length === 1
        ? activeFoodDeltas[0].label
        : `${activeFoodDeltas[0].label} + ${activeFoodDeltas.length - 1} more`;

    const components = activeFoodDeltas.map((d) => ({
      id: d.id,
      label: d.label,
      foodItemId: d.foodItemId,
      grams: d.consumedGrams,
      kcal: d.kcal,
      proteinG: d.proteinG,
      carbsG: d.carbsG,
      fatG: d.fatG,
      details: d.details,
    }));

    const targetDayLabel = formatDateKeyShort(selectedDateKey, todayDateKey);
    const daySuffix = selectedDateKey !== todayDateKey ? ` for ${targetDayLabel}` : '';

    if (savedSessionEntry) {
      const updatedEntry: MealEntry = {
        ...savedSessionEntry,
        dateKey: selectedDateKey,
        eatenAt:
          savedSessionEntry.dateKey === selectedDateKey
            ? savedSessionEntry.eatenAt
            : eatenAtForDateKey(selectedDateKey, todayDateKey),
        mealType,
        title: mealTitle.trim() || defaultTitle,
        totalKcal: Math.round(sessionTotals.kcal),
        proteinG: Math.round(sessionTotals.proteinG * 10) / 10,
        carbsG: Math.round(sessionTotals.carbsG * 10) / 10,
        fatG: Math.round(sessionTotals.fatG * 10) / 10,
        details: sumDetails(activeFoodDeltas.map((d) => d.details)),
        components,
      };
      await updateMealEntry(updatedEntry);
      setLastSavedSignature(activeSessionSignature);
      setStatusNotice(`Updated "${updatedEntry.title}"${daySuffix} — weighed rungs kept active.`);
      onNotify?.(
        'success',
        `Updated ${updatedEntry.title}${daySuffix}`,
        `+${updatedEntry.totalKcal} kcal`,
      );
      onMealLogged(selectedDateKey);
      return;
    }

    const entry: MealEntry = {
      id: safeRandomId(),
      version: 1,
      dateKey: selectedDateKey,
      eatenAt: eatenAtForDateKey(selectedDateKey, todayDateKey),
      mealType,
      title: mealTitle.trim() || defaultTitle,
      sourceType: 'scale_session',
      totalKcal: Math.round(sessionTotals.kcal),
      proteinG: Math.round(sessionTotals.proteinG * 10) / 10,
      carbsG: Math.round(sessionTotals.carbsG * 10) / 10,
      fatG: Math.round(sessionTotals.fatG * 10) / 10,
      details: sumDetails(activeFoodDeltas.map((d) => d.details)),
      components,
    };

    await logMealEntry(entry);
    setLoggedSessionEntryId(entry.id);
    setLastSavedSignature(activeSessionSignature);
    setStatusNotice(
      `Logged "${entry.title}"${daySuffix} — weighed state kept open (tap Reset when finished).`,
    );
    onNotify?.(
      'success',
      `Logged ${entry.title}${daySuffix}`,
      `+${entry.totalKcal} kcal · Weighed state kept`,
    );
    onMealLogged(selectedDateKey);
  }

  async function handleSaveSessionAsMeal() {
    if (activeFoodDeltas.length === 0) return;
    const defaultTitle =
      activeFoodDeltas.length === 1
        ? activeFoodDeltas[0].label
        : `${activeFoodDeltas[0].label} + ${activeFoodDeltas.length - 1} more`;
    const totalGrams = activeFoodDeltas.reduce((s, d) => s + d.consumedGrams, 0);
    const now = Date.now();
    await saveMealTemplate({
      id: safeRandomId(),
      name: mealTitle.trim() || defaultTitle,
      defaultMealType: mealType,
      sourceType: 'scale_session',
      totalKcal: Math.round(sessionTotals.kcal),
      proteinG: Math.round(sessionTotals.proteinG * 10) / 10,
      carbsG: Math.round(sessionTotals.carbsG * 10) / 10,
      fatG: Math.round(sessionTotals.fatG * 10) / 10,
      details: sumDetails(activeFoodDeltas.map((d) => d.details)),
      components: activeFoodDeltas.map((d) => ({
        id: d.id,
        label: d.label,
        foodItemId: d.foodItemId,
        grams: d.consumedGrams,
        kcal: d.kcal,
        proteinG: d.proteinG,
        carbsG: d.carbsG,
        fatG: d.fatG,
        details: d.details,
      })),
      yieldGrams: totalGrams > 0 ? Math.round(totalGrams * 10) / 10 : undefined,
      defaultServings: 1,
      createdAt: now,
      updatedAt: now,
    });
    const savedName = mealTitle.trim() || defaultTitle;
    setStatusNotice(`Saved "${savedName}" to Saved Meals — weighed state kept.`);
    onNotify?.('success', `Saved "${savedName}"`, 'Added to Saved Meals · Weighed state kept');
  }

  const stateMeta =
    isActiveDriverConnected && activeState === 'DISCONNECTED'
      ? { label: '● Connected', tone: 'accent' as const }
      : STATE_LABEL[activeState];

  const isTodaySelected = selectedDateKey === todayDateKey;
  const selectedDayShort = formatDateKeyShort(selectedDateKey, todayDateKey);
  const tomorrowKey = shiftDateKey(todayDateKey, 1);
  const yesterdayKey = shiftDateKey(todayDateKey, -1);

  const renderDaySwitcher = (compact = false) => (
    <div
      className={`inline-flex shrink-0 items-center rounded-xl p-0.5 ${compact ? 'text-[11px]' : 'text-xs'}`}
      style={{ background: 'var(--glass-pill-bg)' }}
    >
      <button
        type="button"
        aria-label="Previous day"
        onClick={() => onSelectDateKey(shiftDateKey(selectedDateKey, -1))}
        className="rounded-lg p-1.5 transition hover:opacity-80"
        style={{ color: 'var(--glass-muted)' }}
      >
        <ChevronLeft className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
      </button>
      <button
        type="button"
        aria-label="Select log date"
        onClick={() => setShowDatePickerPopover((v) => !v)}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium transition hover:opacity-80"
        style={{
          color: isTodaySelected ? 'var(--glass-text)' : 'var(--ring-pro)',
        }}
      >
        <Calendar className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
        <span className="whitespace-nowrap">{selectedDayShort}</span>
      </button>
      <button
        type="button"
        aria-label="Next day"
        onClick={() => onSelectDateKey(shiftDateKey(selectedDateKey, 1))}
        className="rounded-lg p-1.5 transition hover:opacity-80"
        style={{ color: 'var(--glass-muted)' }}
      >
        <ChevronRight className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
      </button>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5 overflow-hidden">
      {/* Unified Top Row: Scale Mode / Tare / Reset (when active) OR Day Switcher + Single Bluetooth Pill */}
      <div className="flex shrink-0 items-center justify-between gap-1.5 pt-0.5">
        {isScaleActive ? (
          <div className="flex min-w-0 items-center gap-1">
            <div
              className="inline-flex rounded-xl p-0.5 text-[11px]"
              style={{ background: 'var(--glass-pill-bg)' }}
            >
              {(
                [
                  [
                    'auto',
                    activeResolvedMode === 'additive'
                      ? 'Auto +'
                      : activeResolvedMode === 'inverse'
                        ? 'Auto −'
                        : 'Auto',
                  ],
                  ['additive', 'Add'],
                  ['inverse', 'Lift'],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className="rounded-lg px-2 py-1.5 font-medium transition"
                  style={
                    mode === m
                      ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                      : { color: 'var(--glass-muted)' }
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            {isActiveDriverConnected && activeDriver?.setTare && (
              <button
                type="button"
                disabled={taringScale}
                onClick={handleScaleTare}
                className="glass-btn shrink-0 rounded-xl px-2.5 py-1.5 text-[11px] font-medium disabled:opacity-60"
              >
                {taringScale ? 'Taring…' : 'Tare'}
              </button>
            )}
            <button
              type="button"
              title="Reset scale session"
              aria-label="Reset scale session"
              onClick={handleResetSession}
              className="glass-btn shrink-0 rounded-xl p-1.5"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          renderDaySwitcher(false)
        )}
        {bluetoothPill && <div className="shrink-0">{bluetoothPill}</div>}
      </div>

      {/* Rings Summary Card (+ 2x2 Manual Add grid when no scale session is active) */}
      <section className="glass-pane shrink-0 space-y-1.5 rounded-[16px] p-2">
        {(() => {
          const remainingKcal = Math.round(goals.calories - (ringBase.kcal + combinedSessionTotals.kcal));
          const displayDailyKcal = Math.round(ringBase.kcal + combinedSessionTotals.kcal);
          return (
            <ConcentricRings
              goals={goals}
              base={ringBase}
              steps={activeFoodDeltas.map((d) => ({
                kcal: d.kcal,
                proteinG: d.proteinG,
                carbsG: d.carbsG,
                fatG: d.fatG,
              }))}
              pending={isScaleActive ? liveActiveMacros : undefined}
              settleProgress={isScaleActive ? activeSettleProgress : 0}
              centerTop={
                isScaleActive
                  ? autoAssignFood
                    ? autoAssignFood.name.split(',')[0]
                    : 'Calories'
                  : formatRingCenterTitle(selectedDateKey, todayDateKey)
              }
              centerBig={displayDailyKcal.toLocaleString()}
              centerBottom={
                isScaleActive
                  ? combinedSessionTotals.kcal > 0
                    ? `+${Math.round(combinedSessionTotals.kcal)} kcal`
                    : autoAssignSummary
                      ? `${autoAssignSummary.kcal} kcal/${autoAssignSummary.shortPortion}`
                      : stateMeta.label
                  : remainingKcal >= 0
                    ? `${remainingKcal} left`
                    : `${Math.abs(remainingKcal)} over`
              }
              centerBottomTone={
                isScaleActive
                  ? combinedSessionTotals.kcal > 0
                    ? 'accent'
                    : stateMeta.tone
                  : remainingKcal >= 0
                    ? 'accent'
                    : 'danger'
              }
              weighingMode={isScaleActive}
              size={isScaleActive ? 144 : 212}
            />
          );
        })()}

        {!isScaleActive && (
          <div
            className="grid grid-cols-2 gap-1.5 pt-2"
            style={{ borderTop: '1px solid var(--glass-divider)' }}
          >
            <button
              type="button"
              onClick={() => openManualSheet('barcode', true)}
              className="glass-btn flex min-h-[40px] items-center justify-center gap-2 rounded-2xl px-3 py-2 text-xs font-semibold"
            >
              <Camera className="h-4 w-4" style={{ color: 'var(--ring-cal)' }} />
              Barcode Scan
            </button>
            <button
              type="button"
              onClick={() => openManualSheet('weight_food', false)}
              className="glass-cta flex min-h-[40px] items-center justify-center gap-2 rounded-2xl px-3 py-2 text-xs font-semibold"
            >
              <Search className="h-4 w-4" />
              Weight + Food
            </button>
            <button
              type="button"
              onClick={() => openManualSheet('weight_gemini', false)}
              className="glass-btn flex min-h-[40px] items-center justify-center gap-2 rounded-2xl px-3 py-2 text-xs font-semibold"
            >
              <Sparkles className="h-4 w-4" style={{ color: 'var(--ring-pro)' }} />
              Weight + AI
            </button>
            <button
              type="button"
              onClick={() => openManualSheet('manual_macros', false)}
              className="glass-btn flex min-h-[40px] items-center justify-center gap-2 rounded-2xl px-3 py-2 text-xs font-semibold"
            >
              <Plus className="h-4 w-4" style={{ color: 'var(--ring-fat)' }} />
              Manual Macros
            </button>
          </div>
        )}
      </section>

      {/* Dedicated Scale Section (shown when connected or session rungs exist; keeps Today's Meals visible) */}
      {isScaleActive && (
        <section className="glass-pane flex min-h-0 flex-[0_1_auto] flex-col gap-1.5 overflow-hidden rounded-[16px] p-2">
          <div className="flex shrink-0 items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setFloatingPicker({ mode: 'preselect' })}
                className="glass-btn flex min-w-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium"
                style={
                  autoAssignFood
                    ? { color: 'var(--ring-cal)' }
                    : { color: 'var(--glass-muted)' }
                }
              >
                <Utensils className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {autoAssignFood ? autoAssignFood.name.split(',')[0] : 'Next Lock Food'}
                </span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" />
              </button>
              {autoAssignFood && (
                <button
                  type="button"
                  title="Reset to Ask After Lock"
                  onClick={() => setAutoAssignFood(null)}
                  className="glass-btn shrink-0 rounded-full p-1.5"
                  style={{ color: 'var(--glass-muted)' }}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {currentGrams > 10 && (
                <button
                  type="button"
                  title={`Estimate ${Math.round(currentGrams)}g bowl with AI`}
                  onClick={() => onSendWeightToGemini(Math.round(currentGrams))}
                  className="glass-btn flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-medium"
                >
                  <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--ring-pro)' }} />
                  <span>AI</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => openManualSheet('weight_food', false)}
                className="glass-cta flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold"
              >
                <Plus className="h-3.5 w-3.5" />
                Manual
              </button>
            </div>
          </div>

          {autoAssignFood && (
            <div
              className="flex shrink-0 items-center justify-between gap-2 rounded-xl px-2.5 py-1 text-xs"
              style={{
                background: 'var(--glass-pill-bg)',
                border: '1px solid var(--glass-divider)',
              }}
            >
              <div className="min-w-0 truncate font-mono" style={{ color: 'var(--glass-text)' }}>
                {liveActiveGrams >= 1 ? (
                  <>
                    <span className="font-semibold" style={{ color: 'var(--ring-cal)' }}>
                      {liveDeltaDirection === 'remove' ? '−' : '+'}
                      {liveActiveGrams}g = +{liveActiveMacros.kcal} kcal
                    </span>{' '}
                    <span style={{ color: 'var(--glass-muted)' }}>
                      · P{liveActiveMacros.proteinG}g C{liveActiveMacros.carbsG}g F
                      {liveActiveMacros.fatG}g
                    </span>
                  </>
                ) : autoAssignSummary ? (
                  <span style={{ color: 'var(--glass-muted)' }}>
                    {autoAssignSummary.kcal} kcal/{autoAssignSummary.portionLabel} · P
                    {autoAssignSummary.protein}g C{autoAssignSummary.carbs}g F
                    {autoAssignSummary.fat}g
                  </span>
                ) : null}
              </div>
            </div>
          )}

          <StepLadder
            compact
            baselineG={activeBaseline}
            deltas={deltas.filter((d) => d.scaleId === activeScaleId)}
            liveGrams={currentGrams}
            engineState={activeState}
            settleProgress={activeSettleProgress}
            autoLockMs={autoLockMs}
            currentPlateauG={activePlateauG}
            effectiveMode={effectiveMode}
            stateLabel={stateMeta.label}
            stateTone={stateMeta.tone}
            liveDeltaG={ladderDeltaG}
            liveDeltaDirection={ladderDeltaDirection}
            liveActiveMacros={autoAssignFood ? liveActiveMacros : undefined}
            matchedContainerName={matchedContainer?.name ?? null}
            restartedAtZero={restartedAtZero}
            canManualLock={canManualLock}
            manualLockLabel={manualLockLabel}
            onManualLock={handleManualLockRung}
            onSaveBaseline={saveBaselineAsContainer}
            onSelectDelta={(deltaId) => {
              const found = deltas.find((x) => x.id === deltaId);
              setEditingRungId(deltaId);
              if (found) setEditGramsValue(String(found.consumedGrams));
              setShowRungsSheet(true);
            }}
          />

          {deltas.length > 0 && (
            <div className="min-h-0 flex-1 max-h-24 space-y-1 overflow-y-auto pr-0.5">
              {deltas.map((d) => (
                <SwipeActionRow
                  key={d.id}
                  testId={`primary-rung-row-${d.id}`}
                  swipeLabel={d.kind === 'food' ? 'Swap' : 'Assign'}
                  onTap={() => {
                    setEditingRungId(d.id);
                    setEditGramsValue(String(d.consumedGrams));
                    setShowRungsSheet(true);
                  }}
                  onSwipeEdit={() => {
                    setFloatingPicker({
                      mode: 'delta',
                      deltaId: d.id,
                      grams: d.consumedGrams,
                      direction: d.direction,
                    });
                  }}
                  className="rounded-xl px-2.5 py-1.5"
                  style={{
                    background: 'var(--glass-pill-bg)',
                    border: '1px solid var(--glass-divider)',
                    opacity: d.cancelled ? 0.6 : 1,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="shrink-0 font-mono text-xs font-bold"
                        style={{
                          color: d.direction === 'add' ? 'var(--ring-cal)' : 'var(--ring-carb)',
                        }}
                      >
                        {d.direction === 'add' ? `+${d.consumedGrams}g` : `−${d.consumedGrams}g`}
                      </span>
                      <span className="truncate text-xs font-semibold">
                        {d.cancelled ? `${d.label} (Put Back)` : d.label}
                      </span>
                    </div>
                    <div className="shrink-0 text-right font-mono text-[11px]">
                      {d.kind === 'food' ? (
                        <>
                          <span className="font-semibold" style={{ color: 'var(--ring-cal)' }}>
                            {d.kcal} kcal
                          </span>
                          <span style={{ color: 'var(--glass-muted)' }}>
                            {' '}
                            · P{d.proteinG} C{d.carbsG} F{d.fatG}
                          </span>
                        </>
                      ) : d.kind === 'unassigned' ? (
                        <span style={{ color: 'var(--ring-carb)' }}>Tap to assign</span>
                      ) : (
                        <span style={{ color: 'var(--glass-muted)' }}>0 kcal</span>
                      )}
                    </div>
                  </div>
                </SwipeActionRow>
              ))}
            </div>
          )}

          <div className="flex shrink-0 items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowRungsSheet(true)}
              className="glass-btn flex flex-1 items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition active:scale-[0.98]"
            >
              <span className="flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5" style={{ color: 'var(--ring-cal)' }} />
                <span>Rungs ({deltas.length})</span>
              </span>
              {unassignedCount > 0 ? (
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                  style={{ background: 'var(--glass-pill-bg)', color: 'var(--ring-carb)' }}
                >
                  {unassignedCount} unassigned
                </span>
              ) : (
                <span className="font-mono text-[11px]" style={{ color: 'var(--ring-cal)' }}>
                  {sessionTotals.kcal > 0 ? `+${Math.round(sessionTotals.kcal)} kcal` : 'View / Edit'}
                </span>
              )}
            </button>

            {activeFoodDeltas.length > 0 && (
              <button
                type="button"
                onClick={handleLogSession}
                className={`${isSessionSavedAndClean ? 'glass-btn' : 'glass-cta'} flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold`}
                style={isSessionSavedAndClean ? { color: 'var(--ring-cal)' } : undefined}
              >
                <Check className="h-3.5 w-3.5" />
                {isSessionSavedAndClean
                  ? 'Saved'
                  : savedSessionEntry
                    ? `Update (${activeFoodDeltas.length})`
                    : `Log (${activeFoodDeltas.length})`}
              </button>
            )}
          </div>
        </section>
      )}

      {statusNotice && (
        <div
          className="glass-pane flex shrink-0 items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-xs"
          style={{ color: 'var(--ring-pro)' }}
        >
          <span className="min-w-0 truncate">{statusNotice}</span>
          {taredNoticeCanClear && deltas.length > 0 && (
            <button
              type="button"
              onClick={handleResetSession}
              className="glass-btn shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
              style={{ color: 'var(--ring-carb)' }}
            >
              Clear Rungs
            </button>
          )}
        </div>
      )}

      {/* Selected Day's Meals Inline Feed (always visible, including during scale weighing) */}
      <section className="flex flex-1 min-h-[72px] flex-col gap-1.5 overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-2 px-1">
          <span
            className="truncate text-xs font-semibold uppercase tracking-wider"
            style={{ color: 'var(--glass-muted)' }}
          >
            {formatMealsHeading(selectedDateKey, todayDateKey, todayEntries.length)}
          </span>
          {isScaleActive ? (
            renderDaySwitcher(true)
          ) : (
            todayEntries.length > 0 && (
              <span className="shrink-0 font-mono text-xs" style={{ color: 'var(--glass-muted)' }}>
                {Math.round(todayTotals.kcal)} / {goals.calories} kcal · Swipe to edit
              </span>
            )
          )}
        </div>

        <div className="flex-1 min-h-0 space-y-2 overflow-y-auto pr-0.5">
          {todayEntries.length === 0 ? (
            <div
              className="glass-pane rounded-[14px] p-3.5 text-center text-sm"
              style={{ borderStyle: 'dashed', color: 'var(--glass-muted)' }}
            >
              {!isTodaySelected
                ? `No meals logged for ${selectedDayShort} yet — weigh on your ESN00 or tap Manual Add above.`
                : isScaleActive
                  ? 'Place food on your ESN00 or tap Rungs to assign items — logged meals will appear here.'
                  : 'Log food above or tap Bluetooth at top-right to weigh with your ESN00.'}
            </div>
          ) : (
            [...todayEntries]
              .sort((a, b) => b.eatenAt - a.eatenAt)
              .map((entry) => {
                const isExpanded = expandedMealId === entry.id;
                const timeStr = new Date(entry.eatenAt).toLocaleTimeString([], {
                  hour: 'numeric',
                  minute: '2-digit',
                });
                return (
                  <div
                    key={entry.id}
                    className="glass-pane overflow-hidden rounded-[14px]"
                  >
                    <SwipeActionRow
                      testId={`meal-row-${entry.id}`}
                      swipeLabel="Edit"
                      onTap={() => setExpandedMealId(isExpanded ? null : entry.id)}
                      onSwipeEdit={() => setEditingMealEntry(entry)}
                      className="px-3 py-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-semibold">{entry.title}</span>
                            <span
                              className="shrink-0 rounded px-1.5 py-0.5 text-[11px] uppercase"
                              style={{
                                background: 'var(--glass-pill-bg)',
                                color: 'var(--glass-muted)',
                              }}
                            >
                              {entry.mealType}
                            </span>
                            <span
                              className="shrink-0 font-mono text-[11px]"
                              style={{ color: 'var(--glass-muted)' }}
                            >
                              {timeStr}
                            </span>
                          </div>
                          <div
                            className="mt-0.5 font-mono text-xs"
                            style={{ color: 'var(--glass-muted)' }}
                          >
                            <span className="font-semibold" style={{ color: 'var(--ring-cal)' }}>
                              {entry.totalKcal} kcal
                            </span>{' '}
                            · P{Math.round(entry.proteinG)}g C{Math.round(entry.carbsG)}g F
                            {Math.round(entry.fatG)}g
                            {entry.components.length === 1 && entry.components[0].grams > 0
                              ? ` · ${formatPortion(
                                  entry.components[0].amount ?? entry.components[0].grams,
                                  entry.components[0].unit ?? 'g',
                                )}`
                              : entry.components.length > 1
                                ? ` · ${entry.components.length} items`
                                : ''}
                          </div>
                        </div>
                        <ChevronDown
                          className={`h-4 w-4 shrink-0 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                          style={{ color: 'var(--glass-muted)' }}
                        />
                      </div>
                    </SwipeActionRow>

                    {isExpanded && (
                      <div
                        className="space-y-2.5 px-3.5 pb-3 pt-2.5"
                        style={{ borderTop: '1px solid var(--glass-divider)' }}
                      >
                        {entry.components.length > 0 && (
                          <div className="space-y-1">
                            {entry.components.map((comp) => (
                              <div
                                key={comp.id}
                                className="flex items-center justify-between gap-2 text-xs"
                              >
                                <span className="truncate font-medium">
                                  {comp.label}
                                  {comp.grams > 0
                                    ? ` (${formatPortion(comp.amount ?? comp.grams, comp.unit ?? 'g')})`
                                    : ''}
                                </span>
                                <span
                                  className="shrink-0 font-mono"
                                  style={{ color: 'var(--glass-muted)' }}
                                >
                                  {comp.kcal} kcal · P{comp.proteinG} C{comp.carbsG} F{comp.fatG}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              await saveMealTemplate(mealEntryToSavedMeal(entry));
                              setStatusNotice(`Saved "${entry.title}" to Saved Meals.`);
                              onNotify?.(
                                'success',
                                `Saved "${entry.title}"`,
                                'Added to Saved Meals',
                              );
                            }}
                            className="glass-btn flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium"
                            style={{ color: 'var(--ring-pro)' }}
                          >
                            <Bookmark className="h-3.5 w-3.5" />
                            Save Meal
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingMealEntry(entry)}
                            className="glass-btn flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void deleteMealEntry(entry).then(() => {
                                onNotify?.('info', `Removed ${entry.title}`);
                              });
                            }}
                            className="glass-btn ml-auto flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Delete
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
          )}
        </div>
      </section>

      {/* Full-Page Swipeable Scale Rungs Sheet */}
      {showRungsSheet && (
        <SwipeSheet
          title={`Scale Rungs (${deltas.length})`}
          subtitle="Assign, edit grams, or remove any rung · Swipe down to close"
          onClose={() => {
            setShowRungsSheet(false);
            setShowAddRungForm(false);
          }}
        >
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {canManualLock && (
              <button
                type="button"
                onClick={handleManualLockRung}
                className="glass-cta flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                <Check className="h-3.5 w-3.5" />
                {manualLockLabel ?? '+ Lock Scale Rung'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowAddRungForm((v) => !v)}
              className="glass-btn flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
              style={{ color: 'var(--ring-cal)' }}
            >
              <Plus className="h-3.5 w-3.5" />
              {showAddRungForm ? 'Hide Add Rung' : 'Add Rung Manually'}
            </button>
          </div>

          {showAddRungForm && (() => {
            const parsedNewG = parseNumericInput(addRungGrams);
            const effectiveNewG = parsedNewG && parsedNewG > 0 ? parsedNewG : 100;
            return (
              <div
                className="shrink-0 space-y-2 rounded-xl p-2.5"
                style={{
                  background: 'var(--glass-pill-bg)',
                  border: '1px solid var(--glass-divider)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    {[50, 100, 150, 200].map((g) => (
                      <button
                        key={g}
                        type="button"
                        onClick={() => setAddRungGrams(String(g))}
                        className="rounded-lg px-2.5 py-1.5 font-mono text-xs"
                        style={
                          parsedNewG === g
                            ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                            : {
                                background: 'var(--glass-btn-bg)',
                                color: 'var(--glass-text)',
                              }
                        }
                      >
                        {g}g
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="100"
                      value={addRungGrams}
                      onChange={(e) => setAddRungGrams(sanitizeNumericInput(e.target.value))}
                      className="glass-input w-20 rounded-xl px-2.5 py-1.5 text-right font-mono text-xs"
                    />
                    <span className="text-xs" style={{ color: 'var(--glass-muted)' }}>
                      g
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setFloatingPicker({ mode: 'new_rung', grams: Math.round(effectiveNewG * 10) / 10 })
                    }
                    className="glass-cta flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                  >
                    <Utensils className="h-3.5 w-3.5" />
                    Pick Food ({Math.round(effectiveNewG * 10) / 10}g)
                  </button>
                  <button
                    type="button"
                    onClick={() => appendManualRung(effectiveNewG, autoAssignFood)}
                    className="glass-btn rounded-xl px-3.5 py-2 text-xs font-medium"
                  >
                    {autoAssignFood ? `+ Use ${autoAssignFood.name.split(',')[0]}` : 'Add Unassigned'}
                  </button>
                </div>
              </div>
            );
          })()}

          <div className="flex-1 min-h-0 space-y-1.5 overflow-y-auto pr-0.5">
            {deltas.length === 0 ? (
              <div
                className="glass-pane rounded-[14px] p-4 text-center text-xs"
                style={{ borderStyle: 'dashed', color: 'var(--glass-muted)' }}
              >
                Place a bowl/food on your ESN00 to lock Baseline, then add or lift food to create
                rungs.
              </div>
            ) : (
              deltas.map((d, index) => {
                const isEditing = editingRungId === d.id;
                const scaleName =
                  drivers.find((drv) => drv.info.id === d.scaleId)?.info.name ?? d.scaleId;
                return (
                  <div
                    key={d.id}
                    className="glass-pane overflow-hidden rounded-[14px]"
                    style={{ opacity: d.cancelled ? 0.65 : 1 }}
                  >
                    <SwipeActionRow
                      testId={`rung-row-${d.id}`}
                      swipeLabel={d.kind === 'food' ? 'Change' : 'Assign'}
                      onTap={() => {
                        setEditingRungId(isEditing ? null : d.id);
                        setEditGramsValue(String(d.consumedGrams));
                      }}
                      onSwipeEdit={() =>
                        setFloatingPicker({
                          mode: 'delta',
                          deltaId: d.id,
                          grams: d.consumedGrams,
                          direction: d.direction,
                        })
                      }
                      className="px-3 py-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="inline-flex shrink-0 items-center rounded-lg px-2 py-0.5 font-mono text-xs font-bold"
                              style={{
                                background: 'var(--glass-pill-bg)',
                                border: '1px solid var(--glass-divider)',
                                color:
                                  d.direction === 'add' ? 'var(--ring-cal)' : 'var(--ring-carb)',
                              }}
                            >
                              {d.direction === 'add'
                                ? `+${d.consumedGrams}g`
                                : `−${d.consumedGrams}g`}
                            </span>
                            <span className="truncate text-sm font-semibold">
                              {d.cancelled ? `${d.label} (Put Back)` : d.label}
                            </span>
                          </div>
                          <div
                            className="mt-1 flex flex-wrap items-center gap-2 text-xs"
                            style={{ color: 'var(--glass-muted)' }}
                          >
                            <span>{scaleName}</span>
                            {d.kind === 'food' ? (
                              <span className="font-mono font-medium">
                                <span style={{ color: 'var(--ring-cal)' }}>{d.kcal} kcal</span> · P
                                {d.proteinG}g C{d.carbsG}g F{d.fatG}g
                              </span>
                            ) : d.kind === 'unassigned' ? (
                              <span style={{ color: 'var(--ring-carb)' }}>
                                Tap to edit or swipe to assign food
                              </span>
                            ) : (
                              <span>0 kcal</span>
                            )}
                          </div>
                        </div>
                        <ChevronDown
                          className={`mt-1 h-4 w-4 shrink-0 transition-transform ${isEditing ? 'rotate-180' : ''}`}
                          style={{ color: 'var(--glass-muted)' }}
                        />
                      </div>
                    </SwipeActionRow>

                    {isEditing && (() => {
                      const matchedPreset =
                        d.kind === 'unassigned'
                          ? containers.find(
                              (c) => Math.abs(c.tareGrams - d.consumedGrams) <= c.toleranceGrams,
                            ) ?? null
                          : null;
                      return (
                      <div
                        className="space-y-2.5 px-3.5 pb-3 pt-2.5"
                        style={{ borderTop: '1px solid var(--glass-divider)' }}
                      >
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setFloatingPicker({
                                mode: 'delta',
                                deltaId: d.id,
                                grams: d.consumedGrams,
                                direction: d.direction,
                              })
                            }
                            className="glass-cta flex items-center gap-1 rounded-xl px-3.5 py-2 text-xs font-semibold"
                          >
                            <span>{d.kind === 'food' ? 'Change Food' : 'Assign Food'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              markDeltaKind(
                                d.id,
                                'container',
                                matchedPreset
                                  ? `${matchedPreset.name} (${d.consumedGrams}g)`
                                  : undefined,
                              )
                            }
                            className="glass-btn rounded-xl px-3 py-2 text-xs"
                            style={{ color: 'var(--glass-muted)' }}
                          >
                            {matchedPreset
                              ? `Use "${matchedPreset.name}" (0 kcal)`
                              : 'Base / Packaging (0 kcal)'}
                          </button>
                          {d.kind === 'container' && (
                            <button
                              type="button"
                              onClick={() => void saveRungAsContainer(d.consumedGrams)}
                              className="glass-btn rounded-xl px-3 py-2 text-xs"
                              style={{ color: 'var(--ring-pro)' }}
                            >
                              Save Bowl
                            </button>
                          )}
                          {index > 0 && !d.cancelled && (
                            <button
                              type="button"
                              onClick={() => mergeWithPreviousDelta(d.id)}
                              className="glass-btn flex items-center gap-1 rounded-xl px-3 py-2 text-xs"
                            >
                              <GitMerge className="h-3.5 w-3.5" />
                              Merge
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => removeDelta(d.id)}
                            className="glass-btn ml-auto flex items-center gap-1 rounded-xl px-3 py-2 text-xs hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Remove
                          </button>
                        </div>

                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const nextVal = parseNumericInput(editGramsValue);
                            if (nextVal !== null && nextVal > 0) {
                              updateDeltaGrams(d.id, nextVal);
                            }
                          }}
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const next = Math.max(
                                1,
                                (parseNumericInput(editGramsValue) ?? d.consumedGrams) - 5,
                              );
                              setEditGramsValue(String(Math.round(next * 10) / 10));
                            }}
                            className="glass-btn rounded-xl px-3 py-2 font-mono text-xs"
                          >
                            −5g
                          </button>
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              inputMode="decimal"
                              autoComplete="off"
                              placeholder="g"
                              autoFocus
                              value={editGramsValue}
                              onChange={(e) =>
                                setEditGramsValue(sanitizeNumericInput(e.target.value))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') setEditingRungId(null);
                              }}
                              className="glass-input w-20 rounded-xl px-2.5 py-2 font-mono text-xs"
                            />
                            <span className="text-xs" style={{ color: 'var(--glass-muted)' }}>
                              g
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const next =
                                (parseNumericInput(editGramsValue) ?? d.consumedGrams) + 5;
                              setEditGramsValue(String(Math.round(next * 10) / 10));
                            }}
                            className="glass-btn rounded-xl px-3 py-2 font-mono text-xs"
                          >
                            +5g
                          </button>
                          <button
                            type="submit"
                            className="glass-cta ml-auto rounded-xl px-4 py-2 text-xs font-semibold"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingRungId(null)}
                            className="glass-btn rounded-xl px-3 py-2 text-xs"
                          >
                            Cancel
                          </button>
                        </form>
                      </div>
                      );
                    })()}
                  </div>
                );
              })
            )}
          </div>

          {activeFoodDeltas.length > 0 && (
            <section
              className="glass-pane shrink-0 space-y-1.5 rounded-[14px] p-2.5"
              style={{ borderTop: '1px solid var(--glass-divider)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-sm font-bold" style={{ color: 'var(--ring-cal)' }}>
                  {Math.round(sessionTotals.kcal)} kcal
                </span>
                <span className="font-mono text-xs" style={{ color: 'var(--glass-muted)' }}>
                  P {Math.round(sessionTotals.proteinG)}g · C {Math.round(sessionTotals.carbsG)}g · F{' '}
                  {Math.round(sessionTotals.fatG)}g
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                <div className="flex items-center gap-1">
                  <span style={{ color: 'var(--glass-muted)' }}>For:</span>
                  {(
                    [
                      [todayDateKey, 'Today'],
                      [tomorrowKey, 'Tomorrow'],
                    ] as const
                  ).map(([dk, label]) => (
                    <button
                      key={dk}
                      type="button"
                      onClick={() => onSelectDateKey(dk)}
                      className="rounded-lg px-2 py-1 font-medium transition"
                      style={
                        selectedDateKey === dk
                          ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                          : { background: 'var(--glass-pill-bg)', color: 'var(--glass-muted)' }
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <input
                  type="date"
                  aria-label="Scale meal date"
                  value={selectedDateKey}
                  onChange={(e) => {
                    if (e.target.value) onSelectDateKey(e.target.value);
                  }}
                  className="glass-input rounded-lg px-2 py-1 font-mono text-[11px]"
                />
              </div>

              <div className="flex gap-1.5">
                <input
                  type="text"
                  placeholder="Optional meal title..."
                  value={mealTitle}
                  onChange={(e) => setMealTitle(e.target.value)}
                  className="glass-input min-w-0 flex-1 rounded-xl px-2.5 py-1.5 text-xs"
                />
                <select
                  value={mealType}
                  onChange={(e) => setMealType(e.target.value as MealType)}
                  className="glass-input shrink-0 rounded-xl px-2 py-1.5 text-xs"
                >
                  <option value="breakfast">Breakfast</option>
                  <option value="lunch">Lunch</option>
                  <option value="dinner">Dinner</option>
                  <option value="snack">Snack</option>
                </select>
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={handleSaveSessionAsMeal}
                  title="Save meal template"
                  className="glass-btn flex shrink-0 items-center gap-1 rounded-xl px-3 py-2 text-xs"
                  style={{ color: 'var(--ring-pro)' }}
                >
                  <Bookmark className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogSession()}
                  className={`${isSessionSavedAndClean ? 'glass-btn' : 'glass-cta'} flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold`}
                  style={isSessionSavedAndClean ? { color: 'var(--ring-cal)' } : undefined}
                >
                  <Check className="h-3.5 w-3.5" />
                  {isSessionSavedAndClean
                    ? 'Saved'
                    : savedSessionEntry
                      ? `Update (${activeFoodDeltas.length})`
                      : `Log (${activeFoodDeltas.length})`}
                </button>
              </div>
            </section>
          )}
        </SwipeSheet>
      )}

      {/* Full-Page Swipeable Food List Sheet */}
      {floatingPicker && (
        <SwipeSheet
          title={
            floatingPicker.mode === 'preselect'
              ? 'Select Next Food (Pre-Select)'
              : floatingPicker.mode === 'new_rung'
                ? `Add Food Rung (${floatingPicker.grams}g)`
                : `Assign Food to Rung (${floatingPicker.grams}g)`
          }
          subtitle="Swipe down to close"
          onClose={() => setFloatingPicker(null)}
        >
          {floatingPicker.mode === 'preselect' ? (
            <button
              type="button"
              onClick={() => {
                setAutoAssignFood(null);
                setFloatingPicker(null);
              }}
              className="glass-btn flex shrink-0 w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-xs font-medium"
              style={{
                color: autoAssignFood === null ? 'var(--ring-cal)' : 'var(--glass-text)',
              }}
            >
              <span>Ask After Lock (No Pre-Selection)</span>
              {autoAssignFood === null && <Check className="h-4 w-4" />}
            </button>
          ) : floatingPicker.mode === 'delta' ? (
            <button
              type="button"
              onClick={() => markDeltaKind(floatingPicker.deltaId, 'container')}
              className="glass-btn flex shrink-0 w-full items-center justify-center rounded-xl px-3 py-2.5 text-xs font-medium"
              style={{ color: 'var(--glass-muted)' }}
            >
              Base / Packaging (0 kcal)
            </button>
          ) : null}

          <FoodPicker
            key={
              floatingPicker.mode === 'delta'
                ? `delta-${floatingPicker.deltaId}`
                : floatingPicker.mode
            }
            fullHeight
            usingScale
            grams={
              floatingPicker.mode === 'delta' || floatingPicker.mode === 'new_rung'
                ? floatingPicker.grams
                : 100
            }
            deltaGrams={floatingPicker.mode === 'delta' ? floatingPicker.grams : undefined}
            deltaDirection={
              floatingPicker.mode === 'delta' ? floatingPicker.direction : undefined
            }
            onSelectFood={(food, gramsOverride) => {
              if (floatingPicker.mode === 'preselect') {
                setAutoAssignFood(food);
                setFloatingPicker(null);
              } else if (floatingPicker.mode === 'new_rung') {
                appendManualRung(gramsOverride ?? floatingPicker.grams, food);
                setFloatingPicker(null);
              } else {
                assignFoodToDelta(floatingPicker.deltaId, food);
              }
            }}
            onCancel={() => setFloatingPicker(null)}
          />
        </SwipeSheet>
      )}

      {/* Full-Page Swipeable Manual Add Sheet */}
      {showManualSheet && (() => {
        const parsedManualAmt = parseNumericInput(manualSearchGrams);
        const hasExplicitManualAmt = Boolean(parsedManualAmt && parsedManualAmt > 0);
        const defaultForUnit =
          manualUnit === 'serving' || manualUnit === 'cup' || manualUnit === 'tbsp' || manualUnit === 'tsp'
            ? 1
            : manualUnit === 'oz'
              ? 4
              : manualUnit === 'fl_oz'
                ? 12
                : 100;
        const manualAmt = parsedManualAmt && parsedManualAmt > 0 ? parsedManualAmt : defaultForUnit;
        const manualBaseG = toBaseAmount(manualAmt, manualUnit);
        const unitPresets = getPresetsForUnit(manualUnit);
        const unitPlaceholder =
          manualUnit === 'g' || manualUnit === 'ml' ? 'Auto' : String(defaultForUnit);
        return (
          <SwipeSheet
            title="Manual Add"
            subtitle="Swipe down to close"
            onClose={() => setShowManualSheet(false)}
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5">
              <div
                className="inline-flex rounded-xl p-1 text-xs"
                style={{ background: 'var(--glass-pill-bg)' }}
              >
                {(
                  [
                    ['weight_food', 'Weight+Food'],
                    ['barcode', 'Barcode'],
                    ['weight_gemini', 'AI'],
                    ['manual_macros', 'Macros'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setManualMode(id);
                      if (id === 'barcode') {
                        setLaunchBarcodeCamera(true);
                        setBarcodeLaunchNonce((n) => n + 1);
                      } else {
                        setLaunchBarcodeCamera(false);
                      }
                      setManualError(null);
                    }}
                    className="rounded-lg px-3 py-2 font-medium transition"
                    style={
                      manualMode === id
                        ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                        : { color: 'var(--glass-muted)' }
                    }
                  >
                    {label}
                  </button>
                ))}
                {savedMeals.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setManualMode('saved');
                      setLaunchBarcodeCamera(false);
                      setManualError(null);
                    }}
                    className="rounded-lg px-3 py-2 font-medium transition"
                    style={
                      manualMode === 'saved'
                        ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                        : { color: 'var(--glass-muted)' }
                    }
                  >
                    Saved ({savedMeals.length})
                  </button>
                )}
              </div>
              <select
                value={manualMealType}
                onChange={(e) => setManualMealType(e.target.value as MealType)}
                className="glass-input rounded-xl px-2.5 py-2 text-xs"
              >
                <option value="breakfast">Breakfast</option>
                <option value="lunch">Lunch</option>
                <option value="dinner">Dinner</option>
                <option value="snack">Snack</option>
              </select>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 text-[11px]">
              <div className="flex items-center gap-1">
                <span style={{ color: 'var(--glass-muted)' }}>For:</span>
                {(
                  [
                    [todayDateKey, 'Today'],
                    [tomorrowKey, 'Tomorrow'],
                  ] as const
                ).map(([dk, label]) => (
                  <button
                    key={dk}
                    type="button"
                    onClick={() => setManualDateKey(dk)}
                    className="rounded-lg px-2.5 py-1 font-medium transition"
                    style={
                      manualDateKey === dk
                        ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                        : { background: 'var(--glass-pill-bg)', color: 'var(--glass-muted)' }
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                type="date"
                aria-label="Manual meal date"
                value={manualDateKey}
                onChange={(e) => {
                  if (e.target.value) setManualDateKey(e.target.value);
                }}
                className="glass-input rounded-lg px-2 py-1 font-mono text-[11px]"
              />
            </div>

            {manualError && (
              <div className="shrink-0 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {manualError}
              </div>
            )}

            {(manualMode === 'weight_food' ||
              manualMode === 'barcode' ||
              manualMode === 'weight_gemini') && (
              <div
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl px-2.5 py-1.5"
                style={{
                  background: 'var(--glass-pill-bg)',
                  border: '1px solid var(--glass-divider)',
                }}
              >
                <div className="flex flex-wrap items-center gap-1">
                  {(manualUnit === 'g' || manualUnit === 'ml') && (
                    <button
                      type="button"
                      onClick={() => setManualSearchGrams('')}
                      className="rounded-lg px-2 py-1 font-mono text-xs"
                      style={
                        !hasExplicitManualAmt
                          ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                          : { color: 'var(--glass-text)' }
                      }
                    >
                      Auto
                    </button>
                  )}
                  {unitPresets.map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setManualSearchGrams(String(val))}
                      className="rounded-lg px-2 py-1 font-mono text-xs"
                      style={
                        parsedManualAmt === val
                          ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                          : { color: 'var(--glass-text)' }
                      }
                    >
                      {val}
                      {manualUnit === 'g' || manualUnit === 'ml'
                        ? manualUnit
                        : ` ${formatUnitLabel(manualUnit)}`}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label="Portion amount"
                    placeholder={unitPlaceholder}
                    value={manualSearchGrams}
                    onChange={(e) => setManualSearchGrams(sanitizeNumericInput(e.target.value))}
                    className="glass-input w-16 rounded-lg px-2 py-1 text-right font-mono text-xs"
                  />
                  <select
                    aria-label="Unit"
                    value={manualUnit}
                    onChange={(e) => {
                      const nextUnit = e.target.value as PortionUnit;
                      setManualUnit(nextUnit);
                      if (nextUnit === 'serving' || nextUnit === 'cup' || nextUnit === 'tbsp' || nextUnit === 'tsp') {
                        setManualSearchGrams('1');
                      } else if (nextUnit === 'fl_oz') {
                        setManualSearchGrams('12');
                      } else if (nextUnit === 'oz') {
                        setManualSearchGrams('4');
                      } else if (!parsedManualAmt || parsedManualAmt <= 16) {
                        setManualSearchGrams('');
                      }
                    }}
                    className="glass-input rounded-lg px-1.5 py-1 font-mono text-xs font-medium"
                  >
                    {PORTION_UNITS.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.shortLabel}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {manualMode === 'weight_food' && (
              <FoodPicker
                fullHeight
                hideTabBar
                initialTab="search"
                grams={manualBaseG}
                amount={manualAmt}
                unit={manualUnit}
                hasExplicitAmount={hasExplicitManualAmt}
                onAmountChange={(nextAmt, nextUnit) => {
                  setManualSearchGrams(nextAmt > 0 ? String(nextAmt) : '');
                  if (nextUnit) setManualUnit(nextUnit);
                }}
                onGramsChange={(nextG) => setManualSearchGrams(String(nextG))}
                onSelectFood={handleManualFoodPick}
                onCancel={() => setShowManualSheet(false)}
              />
            )}

            {manualMode === 'barcode' && (
              <FoodPicker
                fullHeight
                hideTabBar
                initialTab="barcode"
                autoScanBarcode={launchBarcodeCamera}
                barcodeScanTrigger={barcodeLaunchNonce}
                grams={manualBaseG}
                amount={manualAmt}
                unit={manualUnit}
                hasExplicitAmount={hasExplicitManualAmt}
                onAmountChange={(nextAmt, nextUnit) => {
                  setManualSearchGrams(nextAmt > 0 ? String(nextAmt) : '');
                  if (nextUnit) setManualUnit(nextUnit);
                }}
                onGramsChange={(nextG) => setManualSearchGrams(String(nextG))}
                onSelectFood={handleManualFoodPick}
                onCancel={() => setShowManualSheet(false)}
              />
            )}

            {manualMode === 'weight_gemini' && (
              <div className="flex flex-1 min-h-0 flex-col gap-2 overflow-hidden">
                <button
                  type="button"
                  onClick={() => {
                    setShowManualSheet(false);
                    onSendWeightToGemini(hasExplicitManualAmt ? Math.round(manualBaseG) : 0);
                  }}
                  className="glass-btn flex shrink-0 items-center justify-between rounded-xl px-3.5 py-2.5 text-xs font-medium"
                  style={{ color: 'var(--ring-cal)' }}
                >
                  <span className="flex items-center gap-1.5">
                    <Sparkles className="h-4 w-4" style={{ color: 'var(--ring-pro)' }} />
                    {hasExplicitManualAmt
                      ? `Estimate Multi-Item Bowl (${formatPortion(manualAmt, manualUnit)}) with AI`
                      : 'Estimate Multi-Item Bowl with AI'}
                  </span>
                  <span className="font-semibold">Open →</span>
                </button>
                <FoodPicker
                  fullHeight
                  hideTabBar
                  initialTab="gemini"
                  grams={manualBaseG}
                  amount={manualAmt}
                  unit={manualUnit}
                  hasExplicitAmount={hasExplicitManualAmt}
                  promptWeightGrams={hasExplicitManualAmt ? manualBaseG : undefined}
                  onAmountChange={(nextAmt, nextUnit) => {
                    setManualSearchGrams(nextAmt > 0 ? String(nextAmt) : '');
                    if (nextUnit) setManualUnit(nextUnit);
                  }}
                  onGramsChange={(nextG) => setManualSearchGrams(String(nextG))}
                  onSelectFood={handleManualFoodPick}
                  onCancel={() => setShowManualSheet(false)}
                />
              </div>
            )}

            {manualMode === 'saved' && (
              <div className="flex-1 min-h-0 space-y-1.5 overflow-y-auto pr-0.5">
                {savedMeals.map((m) => {
                  const yieldG = getSavedMealYieldGrams(m);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setShowManualSheet(false);
                        setSplittingMeal(m);
                      }}
                      className="glass-btn flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left text-xs"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium">{m.name}</div>
                        <div className="font-mono text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                          P{m.proteinG}g · C{m.carbsG}g · F{m.fatG}g
                          {yieldG ? ` · ${yieldG}g` : ''}
                          {m.defaultServings && m.defaultServings > 1
                            ? ` (${m.defaultServings} srv)`
                            : ''}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono font-semibold" style={{ color: 'var(--ring-cal)' }}>
                        {m.totalKcal} kcal →
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {manualMode === 'manual_macros' && (
              <form
                onSubmit={handleManualEntrySubmit}
                className="flex-1 min-h-0 space-y-3 overflow-y-auto pr-0.5"
              >
                <input
                  type="text"
                  placeholder="Food or meal name (e.g. Protein Shake)"
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                />
                <div className="grid grid-cols-4 gap-2">
                  <div>
                    <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                      Calories
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="kcal"
                      value={manualKcal}
                      onChange={(e) => setManualKcal(sanitizeNumericInput(e.target.value))}
                      className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[11px]" style={{ color: 'var(--ring-pro)' }}>
                      Protein (g)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      value={manualProtein}
                      onChange={(e) => setManualProtein(sanitizeNumericInput(e.target.value))}
                      className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[11px]" style={{ color: 'var(--ring-carb)' }}>
                      Carbs (g)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      value={manualCarbs}
                      onChange={(e) => setManualCarbs(sanitizeNumericInput(e.target.value))}
                      className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[11px]" style={{ color: 'var(--ring-fat)' }}>
                      Fat (g)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      value={manualFat}
                      onChange={(e) => setManualFat(sanitizeNumericInput(e.target.value))}
                      className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowManualSheet(false)}
                    className="glass-btn rounded-xl px-4 py-2.5 text-sm"
                    style={{ color: 'var(--glass-muted)' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="glass-cta rounded-xl px-5 py-2.5 text-sm font-semibold"
                  >
                    Save Entry
                  </button>
                </div>

                {recentManualEntries.length > 0 && (
                  <div
                    className="space-y-1.5 pt-3"
                    style={{ borderTop: '1px solid var(--glass-divider)' }}
                  >
                    <div
                      className="flex items-center gap-1.5 px-0.5 text-[11px] font-semibold uppercase tracking-wider"
                      style={{ color: 'var(--ring-cal)' }}
                    >
                      <Clock className="h-3.5 w-3.5" />
                      <span>Recently Logged</span>
                    </div>
                    {recentManualEntries.map((r) => (
                      <div
                        key={r.key}
                        className="glass-btn flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setManualTitle(r.title);
                            setManualKcal(String(r.totalKcal));
                            setManualProtein(String(r.proteinG));
                            setManualCarbs(String(r.carbsG));
                            setManualFat(String(r.fatG));
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate text-sm font-medium">{r.title}</div>
                          <div
                            className="font-mono text-[11px]"
                            style={{ color: 'var(--glass-muted)' }}
                          >
                            {r.totalKcal} kcal · P{r.proteinG}g C{r.carbsG}g F{r.fatG}g
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleQuickLogRecentManual(r)}
                          className="glass-cta shrink-0 rounded-xl px-3 py-2 text-xs font-semibold"
                        >
                          + Log
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </form>
            )}
          </SwipeSheet>
        );
      })()}

      {showDatePickerPopover && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-3 pt-14 backdrop-blur-xs"
          onClick={() => setShowDatePickerPopover(false)}
        >
          <div
            className="glass-pane w-full max-w-xs space-y-2.5 rounded-[18px] p-3.5"
            style={{ background: 'var(--glass-modal-bg)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">Log Date</span>
              <button
                type="button"
                aria-label="Close date picker"
                onClick={() => setShowDatePickerPopover(false)}
                className="glass-btn rounded-lg p-1"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-xs">
              {(
                [
                  [yesterdayKey, 'Yesterday'],
                  [todayDateKey, 'Today'],
                  [tomorrowKey, 'Tomorrow'],
                ] as const
              ).map(([dk, label]) => (
                <button
                  key={dk}
                  type="button"
                  onClick={() => {
                    onSelectDateKey(dk);
                    setShowDatePickerPopover(false);
                  }}
                  className="rounded-xl px-2 py-2 font-medium transition"
                  style={
                    selectedDateKey === dk
                      ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                      : { background: 'var(--glass-pill-bg)', color: 'var(--glass-text)' }
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <input
              type="date"
              aria-label="Choose date"
              value={selectedDateKey}
              onChange={(e) => {
                if (e.target.value) {
                  onSelectDateKey(e.target.value);
                  setShowDatePickerPopover(false);
                }
              }}
              className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
            />
          </div>
        </div>
      )}

      {splittingMeal && (
        <SplitSavedMealModal
          meal={splittingMeal}
          defaultDateKey={selectedDateKey}
          liveScaleWeightG={liveScaleWeightG}
          onWeighOnScale={(food) => {
            setAutoAssignFood(food);
            const summary = formatFoodSummaryBasis(food);
            setStatusNotice(
              `Loaded "${food.name}" (${summary.kcal} kcal/${summary.shortPortion}) for proportional weighing.`,
            );
          }}
          onLogged={(entry) => {
            const label = formatDateKeyShort(entry.dateKey, todayDateKey);
            const suffix = entry.dateKey !== todayDateKey ? ` for ${label}` : '';
            setStatusNotice(`Logged "${entry.title}"${suffix} (+${entry.totalKcal} kcal).`);
            onNotify?.('success', `Added ${entry.title}${suffix}`, `+${entry.totalKcal} kcal`);
            onMealLogged(entry.dateKey);
          }}
          onClose={() => setSplittingMeal(null)}
        />
      )}

      {editingMealEntry && (
        <MealEditorModal
          mode="entry"
          initialEntry={editingMealEntry}
          onSaveEntry={async (updated) => {
            await updateMealEntry(updated);
            setStatusNotice(`Updated "${updated.title}".`);
            onNotify?.('success', `Updated ${updated.title}`, `${updated.totalKcal} kcal`);
          }}
          onClose={() => setEditingMealEntry(null)}
        />
      )}
    </div>
  );
}
