import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Bookmark,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Pencil,
  Plus,
  Scale,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_GOALS,
  cacheFoodItem,
  db,
  deleteFoodItem,
  deleteMealEntry,
  deleteSavedMeal,
  getLocalDateKey,
  logMealEntry,
  markFoodItemUsed,
  mealEntryToSavedMeal,
  previewFoodDatabaseHygiene,
  runFoodDatabaseHygiene,
  safeRandomId,
  saveMealTemplate,
  updateMealEntry,
} from '../data/db';
import type { FoodDatabaseAuditReport } from '../domain/foodDbHygiene';
import {
  type AnalyticsMetric,
  type AnalyticsPeriod,
  aggregateNutritionPeriod,
} from '../domain/analytics';
import { normalizeBarcode } from '../domain/barcode';
import { eatenAtForDateKey, formatDateKeyShort } from '../domain/dateUtils';
import {
  type SearchSourceFilter,
  dedupeAndRankFoods,
  matchesSourceFilter,
} from '../domain/foodSearch';
import { scaleDetails } from '../domain/nutrients';
import { extractRecentFoods } from '../domain/recentFoods';
import { getSavedMealYieldGrams, savedMealToFoodItem } from '../domain/savedMealPortion';
import { formatFoodSummaryBasis, formatPortion, getFoodBaseUnit } from '../domain/units';
import type { FoodItem, MealEntry, PortionUnit, SavedMeal } from '../domain/types';
import { useDbSyncRevision } from '../hooks/useDbSyncRevision';
import type { AppNotifyFn } from '../App';
import { lookupBarcodeOpenFoodFacts, searchRemoteFoodDatabases } from '../services/nutritionLookup';
import { BackupRestorePanel } from './BackupRestorePanel';
import { BarcodeScannerModal } from './BarcodeScannerModal';
import { DetailedNutrientsPanel } from './DetailedNutrientsPanel';
import { FoodEditorModal } from './FoodEditorModal';
import { FoodPicker } from './FoodPicker';
import { FoodPreviewModal } from './FoodPreviewModal';
import { MealEditorModal } from './MealEditorModal';
import { SplitSavedMealModal } from './SplitSavedMealModal';
import { SwipeSheet } from './SwipeSheet';

type DataSubTab = 'trends' | 'meals' | 'foods' | 'import';

interface DataViewProps {
  selectedDateKey?: string;
  todayDateKey?: string;
  liveScaleWeightG?: number | null;
  onWeighOnScale?: (food: FoodItem) => void;
  onNotify?: AppNotifyFn;
}

export function DataView({
  selectedDateKey,
  todayDateKey,
  liveScaleWeightG,
  onWeighOnScale,
  onNotify,
}: DataViewProps = {}) {
  const effectiveTodayKey = todayDateKey ?? getLocalDateKey();
  const effectiveTargetDateKey = selectedDateKey ?? effectiveTodayKey;
  const targetDateLabel = formatDateKeyShort(effectiveTargetDateKey, effectiveTodayKey);
  const dbSyncRev = useDbSyncRevision();
  const goals = useLiveQuery(() => db.dailyGoals.get('default'), [dbSyncRev]) ?? DEFAULT_GOALS;
  const allEntries =
    useLiveQuery(() => db.mealEntries.orderBy('eatenAt').reverse().toArray(), [dbSyncRev]) ?? [];
  const savedMeals =
    useLiveQuery(() => db.savedMeals.orderBy('updatedAt').reverse().toArray(), [dbSyncRev]) ?? [];
  const foodItems = useLiveQuery(() => db.foodItems.toArray(), [dbSyncRev]) ?? [];

  const [subTab, setSubTab] = useState<DataSubTab>('trends');
  const [period, setPeriod] = useState<AnalyticsPeriod>('7d');
  const [periodOffset, setPeriodOffset] = useState(0);
  const [metric, setMetric] = useState<AnalyticsMetric>('kcal');
  const [selectedBucketKey, setSelectedBucketKey] = useState<string | null>(null);
  const [showAvgMicros, setShowAvgMicros] = useState(false);

  const [mealsScope, setMealsScope] = useState<'saved' | 'history'>('saved');
  const [mealsQuery, setMealsQuery] = useState('');

  const [foodQuery, setFoodQuery] = useState('');
  const [foodSourceFilter, setFoodSourceFilter] = useState<SearchSourceFilter>('all');
  const [foodRemoteUsda, setFoodRemoteUsda] = useState<FoodItem[]>([]);
  const [foodRemoteOff, setFoodRemoteOff] = useState<FoodItem[]>([]);
  const [foodRemoteLoading, setFoodRemoteLoading] = useState(false);
  const [foodRemoteWarnings, setFoodRemoteWarnings] = useState<string[]>([]);
  const [showFoodScanner, setShowFoodScanner] = useState(false);
  const [showFoodGeminiModal, setShowFoodGeminiModal] = useState(false);
  const [missingFoodBarcode, setMissingFoodBarcode] = useState('');
  const [previewFood, setPreviewFood] = useState<FoodItem | null>(null);

  const [notice, setNotice] = useState<string | null>(null);

  const [editingEntry, setEditingEntry] = useState<MealEntry | null>(null);
  const [editingSavedMeal, setEditingSavedMeal] = useState<SavedMeal | null>(null);
  const [splittingMeal, setSplittingMeal] = useState<SavedMeal | null>(null);
  const [creatingCustomMeal, setCreatingCustomMeal] = useState(false);
  const [editingFood, setEditingFood] = useState<FoodItem | null>(null);
  const [auditReport, setAuditReport] = useState<FoodDatabaseAuditReport | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);

  async function handleOpenFoodAudit() {
    setAuditBusy(true);
    try {
      const report = await previewFoodDatabaseHygiene();
      setAuditReport(report);
    } finally {
      setAuditBusy(false);
    }
  }

  async function handleApplyFoodAudit() {
    setAuditBusy(true);
    try {
      const report = await runFoodDatabaseHygiene();
      const pruned = report.removedIds.length;
      const repaired = report.repairedItems.length;
      setAuditReport(await previewFoodDatabaseHygiene());
      showToast(
        pruned > 0 || repaired > 0
          ? `Pruned ${pruned} duplicate(s) & repaired ${repaired} item(s).`
          : 'Food database is already clean.',
      );
    } finally {
      setAuditBusy(false);
    }
  }

  function showToast(msg: string) {
    if (onNotify) {
      onNotify('success', msg);
      return;
    }
    setNotice(msg);
    setTimeout(() => {
      setNotice((curr) => (curr === msg ? null : curr));
    }, 2600);
  }

  const periodResult = useMemo(
    () => aggregateNutritionPeriod(allEntries, goals, period, periodOffset),
    [allEntries, goals, period, periodOffset],
  );
  const { buckets, summary } = periodResult;

  const selectedBucket = useMemo(
    () => buckets.find((b) => b.key === selectedBucketKey) ?? null,
    [buckets, selectedBucketKey],
  );

  const historyEntries = useMemo(() => {
    const startKey = selectedBucket ? selectedBucket.startDateKey : periodResult.startDateKey;
    const endKey = selectedBucket ? selectedBucket.endDateKey : periodResult.endDateKey;
    return allEntries
      .filter((e) => e.dateKey >= startKey && e.dateKey <= endKey)
      .slice(0, 40);
  }, [allEntries, selectedBucket, periodResult.startDateKey, periodResult.endDateKey]);

  // Live multi-DB semantic + fuzzy search inside Foods tab
  useEffect(() => {
    if (subTab !== 'foods') return;
    const trimmed = foodQuery.trim();
    if (trimmed.length < 2) {
      setFoodRemoteUsda([]);
      setFoodRemoteOff([]);
      setFoodRemoteWarnings([]);
      setFoodRemoteLoading(false);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setFoodRemoteUsda([]);
      setFoodRemoteOff([]);
      setFoodRemoteWarnings(['Offline — showing local foods.']);
      setFoodRemoteLoading(false);
      return;
    }

    let cancelled = false;
    setFoodRemoteLoading(true);
    const timer = setTimeout(() => {
      searchRemoteFoodDatabases(trimmed)
        .then((res) => {
          if (cancelled) return;
          setFoodRemoteUsda(res.usda);
          setFoodRemoteOff(res.off);
          setFoodRemoteWarnings(res.warnings);
        })
        .catch(() => {
          if (!cancelled) {
            setFoodRemoteWarnings(['Remote databases unavailable; showing local foods.']);
          }
        })
        .finally(() => {
          if (!cancelled) setFoodRemoteLoading(false);
        });
    }, 380);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [foodQuery, subTab]);

  const localFoodIds = useMemo(() => new Set(foodItems.map((f) => f.id)), [foodItems]);

  const filteredSavedMeals = useMemo(() => {
    const q = mealsQuery.trim().toLowerCase();
    if (!q) return savedMeals;
    return savedMeals.filter((m) => m.name.toLowerCase().includes(q));
  }, [savedMeals, mealsQuery]);

  const filteredAllMeals = useMemo(() => {
    const q = mealsQuery.trim().toLowerCase();
    if (!q) return allEntries.slice(0, 60);
    return allEntries
      .filter(
        (e) =>
          e.title.toLowerCase().includes(q) ||
          e.dateKey.includes(q) ||
          e.mealType.toLowerCase().includes(q),
      )
      .slice(0, 60);
  }, [allEntries, mealsQuery]);

  const foodRecencyById = useMemo(() => {
    const recents = extractRecentFoods(allEntries, foodItems, 200);
    return new Map(recents.map((r) => [r.food.id, r.lastUsedAt]));
  }, [allEntries, foodItems]);

  const rankedFoods = useMemo(() => {
    return dedupeAndRankFoods(foodQuery, [foodItems, foodRemoteUsda, foodRemoteOff], 60, {
      recencyById: foodRecencyById,
    });
  }, [foodQuery, foodItems, foodRemoteUsda, foodRemoteOff, foodRecencyById]);

  const visibleFoods = useMemo(() => {
    return rankedFoods.filter((r) => matchesSourceFilter(r.food, foodSourceFilter)).slice(0, 45);
  }, [rankedFoods, foodSourceFilter]);

  const trimmedFoodQuery = foodQuery.trim();
  const shouldPromoteFoodGemini =
    trimmedFoodQuery.length >= 2 &&
    !foodRemoteLoading &&
    (visibleFoods.length === 0 || (visibleFoods[0]?.score ?? 0) < 55);

  async function handleFoodBarcodeDetected(code: string) {
    setShowFoodScanner(false);
    const clean = normalizeBarcode(code) ?? code.trim();
    try {
      const { item } = await lookupBarcodeOpenFoodFacts(clean);
      if (item) {
        setPreviewFood(item);
      } else {
        setMissingFoodBarcode(clean);
        setShowFoodGeminiModal(true);
        showToast(`Barcode ${clean} not found — ask AI or add custom to save it.`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Barcode lookup failed.');
    }
  }

  async function handleLogFoodToToday(
    food: FoodItem,
    grams: number,
    meta?: { amount: number; unit: PortionUnit },
  ) {
    const baseUnit = getFoodBaseUnit(food);
    const chosenUnit: PortionUnit = meta?.unit ?? baseUnit;
    const chosenAmount: number = meta?.amount ?? grams;
    const factor = grams / 100;
    await cacheFoodItem(food);
    const entry: MealEntry = {
      id: safeRandomId(),
      version: 1,
      dateKey: effectiveTargetDateKey,
      eatenAt: eatenAtForDateKey(effectiveTargetDateKey, effectiveTodayKey),
      mealType: 'snack',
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
          grams: Math.round(grams * 10) / 10,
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
    await logMealEntry(entry);
    void markFoodItemUsed(food, grams, chosenUnit, chosenAmount).catch(() => {});
    const portionLabel = formatPortion(chosenAmount, chosenUnit);
    const daySuffix =
      effectiveTargetDateKey !== effectiveTodayKey ? ` for ${targetDateLabel}` : '';
    if (onNotify) {
      onNotify(
        'success',
        `Added ${food.name}${daySuffix}`,
        `${portionLabel} · +${entry.totalKcal} kcal (P${entry.proteinG}g C${entry.carbsG}g F${entry.fatG}g)`,
      );
    } else {
      showToast(`Logged ${portionLabel} "${food.name}"${daySuffix} (+${entry.totalKcal} kcal).`);
    }
  }

  async function handleSaveEntryAsMeal(entry: MealEntry) {
    await saveMealTemplate(mealEntryToSavedMeal(entry));
    showToast(`Saved "${entry.title}" to Saved Meals.`);
  }

  // Chart dimensions & active metric scaling
  const chartW = 360;
  const chartH = 104;
  const padL = 34;
  const padR = 8;
  const padT = 10;
  const padB = 18;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;
  const barStep = plotW / Math.max(1, buckets.length);
  const barW = Math.max(3, barStep * 0.68);

  const metricGoal =
    metric === 'kcal'
      ? goals.calories
      : metric === 'proteinG'
        ? goals.proteinG
        : metric === 'carbsG'
          ? goals.carbsG
          : metric === 'fatG'
            ? goals.fatG
            : 100;

  const metricColor =
    metric === 'kcal'
      ? 'var(--ring-cal)'
      : metric === 'proteinG'
        ? 'var(--ring-pro)'
        : metric === 'carbsG'
          ? 'var(--ring-carb)'
          : 'var(--ring-fat)';

  const getBucketMetricVal = (b: (typeof buckets)[number]) =>
    metric === 'kcal'
      ? b.avgKcal
      : metric === 'proteinG'
        ? b.avgProteinG
        : metric === 'carbsG'
          ? b.avgCarbsG
          : b.avgFatG;

  const maxMetricVal =
    metric === 'split'
      ? 100
      : Math.max(
          metricGoal * 1.15,
          ...buckets.map(getBucketMetricVal),
          metric === 'kcal' ? 500 : 25,
        );
  const goalY = padT + plotH - (Math.min(maxMetricVal, metricGoal) / maxMetricVal) * plotH;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden">
      {/* Sub-tab Switcher */}
      <div
        className="grid shrink-0 grid-cols-4 rounded-xl p-1 text-xs"
        style={{ background: 'var(--glass-pill-bg)', border: '1px solid var(--glass-divider)' }}
      >
        {(
          [
            ['trends', 'Trends'],
            ['meals', `Meals (${savedMeals.length})`],
            ['foods', `Foods (${foodItems.length})`],
            ['import', 'Backup'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className="rounded-lg py-2.5 font-medium transition"
            style={
              subTab === id
                ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                : { color: 'var(--glass-muted)' }
            }
          >
            {label}
          </button>
        ))}
      </div>

      {notice && (
        <div
          className="glass-pane shrink-0 rounded-xl px-3 py-1.5 text-xs"
          style={{ color: 'var(--ring-cal)' }}
        >
          {notice}
        </div>
      )}

      {/* TRENDS SUB-TAB */}
      {subTab === 'trends' && (
        <div className="flex flex-1 min-h-0 flex-col gap-2 overflow-hidden">
          <div className="glass-pane shrink-0 space-y-2 rounded-[16px] p-3">
            {/* Row 1: Period Selector (7D / 30D / 12W / 6M / 1Y) + Prev/Next */}
            <div className="flex items-center justify-between gap-1.5">
              <div
                className="inline-flex rounded-lg p-0.5 text-[11px]"
                style={{ background: 'var(--glass-pill-bg)' }}
              >
                {(
                  [
                    ['7d', '7D'],
                    ['30d', '30D'],
                    ['12w', '12W'],
                    ['6m', '6M'],
                    ['12m', '1Y'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setPeriod(id);
                      setPeriodOffset(0);
                      setSelectedBucketKey(null);
                    }}
                    className="rounded-lg px-2.5 py-1.5 font-mono font-medium transition"
                    style={
                      period === id
                        ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                        : { color: 'var(--glass-muted)' }
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setPeriodOffset((o) => o - 1);
                    setSelectedBucketKey(null);
                  }}
                  title="Previous period"
                  className="glass-btn rounded-xl p-2"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <span
                  className="max-w-[110px] truncate font-mono text-[10px]"
                  style={{ color: 'var(--glass-text)' }}
                >
                  {periodResult.rangeLabel}
                </span>
                <button
                  type="button"
                  disabled={periodOffset >= 0}
                  onClick={() => {
                    setPeriodOffset((o) => Math.min(0, o + 1));
                    setSelectedBucketKey(null);
                  }}
                  title="Next period"
                  className="glass-btn rounded-xl p-2 disabled:opacity-35"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Row 2: Metric Switcher + Micros */}
            <div className="flex items-center justify-between gap-2">
              <div
                className="inline-flex rounded-lg p-0.5 text-[11px]"
                style={{ background: 'var(--glass-pill-bg)' }}
              >
                {(
                  [
                    ['kcal', 'Cal'],
                    ['proteinG', 'Pro'],
                    ['carbsG', 'Carb'],
                    ['fatG', 'Fat'],
                    ['split', 'Split'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setMetric(id)}
                    className="rounded-lg px-2.5 py-1.5 font-medium transition"
                    style={
                      metric === id
                        ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                        : { color: 'var(--glass-muted)' }
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setShowAvgMicros(true)}
                className="glass-btn rounded-xl px-3 py-1.5 text-xs font-medium"
                style={{ color: 'var(--ring-pro)' }}
              >
                Micros
              </button>
            </div>

            {/* Row 3: KPI Averages + Macro Ratio Strip */}
            <div className="grid grid-cols-4 gap-1.5 text-center text-xs">
              <div>
                <div className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  Avg Cal
                </div>
                <div className="font-mono text-sm font-bold" style={{ color: 'var(--ring-cal)' }}>
                  {summary.avgKcal.toLocaleString()}
                </div>
                {summary.deltaKcal !== null && (
                  <div
                    className="font-mono text-[10px]"
                    style={{
                      color:
                        summary.deltaKcal === 0
                          ? 'var(--glass-muted)'
                          : summary.deltaKcal > 0
                            ? 'var(--ring-carb)'
                            : 'var(--ring-cal)',
                    }}
                  >
                    {summary.deltaKcal > 0 ? `+${summary.deltaKcal}` : summary.deltaKcal} vs prev
                  </div>
                )}
              </div>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  Avg Pro
                </div>
                <div className="font-mono text-sm font-bold" style={{ color: 'var(--ring-pro)' }}>
                  {summary.avgProteinG}g
                </div>
                <div className="font-mono text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                  {summary.macroPct.p}%
                </div>
              </div>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  Avg Carb
                </div>
                <div className="font-mono text-sm font-bold" style={{ color: 'var(--ring-carb)' }}>
                  {summary.avgCarbsG}g
                </div>
                <div className="font-mono text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                  {summary.macroPct.c}%
                </div>
              </div>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  Avg Fat
                </div>
                <div className="font-mono text-sm font-bold" style={{ color: 'var(--ring-fat)' }}>
                  {summary.avgFatG}g
                </div>
                <div className="font-mono text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                  {summary.macroPct.f}%
                </div>
              </div>
            </div>

            {/* Proportional P/C/F Energy Split Bar + Consistency */}
            <div className="space-y-1">
              <div
                className="flex h-1.5 w-full overflow-hidden rounded-full"
                style={{ background: 'var(--ring-track)' }}
              >
                {summary.daysLogged > 0 && (
                  <>
                    <div
                      style={{
                        width: `${summary.macroPct.p}%`,
                        background: 'var(--ring-pro)',
                      }}
                    />
                    <div
                      style={{
                        width: `${summary.macroPct.c}%`,
                        background: 'var(--ring-carb)',
                      }}
                    />
                    <div
                      style={{
                        width: `${summary.macroPct.f}%`,
                        background: 'var(--ring-fat)',
                      }}
                    />
                  </>
                )}
              </div>
              <div
                className="flex items-center justify-between font-mono text-[10px]"
                style={{ color: 'var(--glass-muted)' }}
              >
                <span>
                  {summary.daysLogged}/{summary.totalDays}d logged · {summary.goalHitDays} hit (±10%)
                </span>
                <span>
                  {periodResult.granularity === 'day'
                    ? 'Daily totals'
                    : periodResult.granularity === 'week'
                      ? 'Weekly daily-avg'
                      : 'Monthly daily-avg'}
                </span>
              </div>
            </div>

            {/* Row 4: Interactive Multi-Period SVG Chart */}
            <div
              className="rounded-xl p-1.5"
              style={{ background: 'var(--glass-pill-bg)', border: '1px solid var(--glass-divider)' }}
            >
              <svg viewBox={`0 0 ${chartW} ${chartH}`} className="h-24 w-full overflow-visible">
                {metric !== 'split' ? (
                  <>
                    <line
                      x1={padL}
                      y1={goalY}
                      x2={chartW - padR}
                      y2={goalY}
                      stroke={metricColor}
                      strokeOpacity={0.55}
                      strokeDasharray="3 3"
                    />
                    <text
                      x={padL - 4}
                      y={goalY + 3}
                      textAnchor="end"
                      fill={metricColor}
                      fontSize={10}
                      fontFamily="monospace"
                    >
                      {metricGoal}
                    </text>
                  </>
                ) : (
                  <text
                    x={padL - 4}
                    y={padT + 8}
                    textAnchor="end"
                    fill="var(--glass-muted)"
                    fontSize={9}
                    fontFamily="monospace"
                  >
                    100%
                  </text>
                )}

                {buckets.map((b, idx) => {
                  const x = padL + idx * barStep + (barStep - barW) / 2;
                  const isSel = selectedBucketKey === b.key;
                  const rx = Math.min(3, barW / 2);
                  const showLabel =
                    buckets.length <= 12 ||
                    idx === 0 ||
                    idx === buckets.length - 1 ||
                    idx % 6 === 0;

                  if (metric === 'split') {
                    const pK = b.avgProteinG * 4;
                    const cK = b.avgCarbsG * 4;
                    const fK = b.avgFatG * 9;
                    const totK = pK + cK + fK;
                    const hasData = b.daysLogged > 0 && totK > 0;
                    const pH = hasData ? (pK / totK) * plotH : 0;
                    const cH = hasData ? (cK / totK) * plotH : 0;
                    const fH = hasData ? Math.max(0, plotH - pH - cH) : 0;

                    return (
                      <g
                        key={b.key}
                        className="cursor-pointer"
                        opacity={selectedBucketKey && !isSel ? 0.35 : 1}
                        onClick={() =>
                          setSelectedBucketKey((curr) => (curr === b.key ? null : b.key))
                        }
                      >
                        {!hasData ? (
                          <rect
                            x={x}
                            y={padT + plotH - 2}
                            width={barW}
                            height={2}
                            rx={rx}
                            fill="var(--ring-track)"
                          />
                        ) : (
                          <>
                            <rect
                              x={x}
                              y={padT}
                              width={barW}
                              height={pH}
                              fill="var(--ring-pro)"
                            />
                            <rect
                              x={x}
                              y={padT + pH}
                              width={barW}
                              height={cH}
                              fill="var(--ring-carb)"
                            />
                            <rect
                              x={x}
                              y={padT + pH + cH}
                              width={barW}
                              height={fH}
                              fill="var(--ring-fat)"
                            />
                            {isSel && (
                              <rect
                                x={x}
                                y={padT}
                                width={barW}
                                height={plotH}
                                fill="none"
                                stroke="var(--glass-text)"
                                strokeWidth={1.2}
                              />
                            )}
                          </>
                        )}
                        {showLabel && (
                          <text
                            x={x + barW / 2}
                            y={chartH - 3}
                            textAnchor="middle"
                            fill={isSel ? 'var(--glass-text)' : 'var(--glass-muted)'}
                            fontSize={9}
                            fontFamily="monospace"
                          >
                            {b.shortLabel}
                          </text>
                        )}
                      </g>
                    );
                  }

                  const val = getBucketMetricVal(b);
                  const barH = b.daysLogged > 0 && val > 0 ? Math.max(3, (val / maxMetricVal) * plotH) : 2;
                  const y = padT + plotH - barH;
                  const overGoal = metric === 'kcal' && val > goals.calories * 1.1;
                  const fill =
                    b.daysLogged === 0
                      ? 'var(--ring-track)'
                      : overGoal
                        ? 'var(--ring-carb)'
                        : metricColor;

                  return (
                    <g
                      key={b.key}
                      className="cursor-pointer"
                      onClick={() =>
                        setSelectedBucketKey((curr) => (curr === b.key ? null : b.key))
                      }
                    >
                      <rect
                        x={x}
                        y={y}
                        width={barW}
                        height={barH}
                        rx={rx}
                        fill={fill}
                        opacity={selectedBucketKey && !isSel ? 0.4 : 1}
                        stroke={isSel ? 'var(--glass-text)' : 'none'}
                        strokeWidth={isSel ? 1.2 : 0}
                      />
                      {showLabel && (
                        <text
                          x={x + barW / 2}
                          y={chartH - 3}
                          textAnchor="middle"
                          fill={isSel ? 'var(--glass-text)' : 'var(--glass-muted)'}
                          fontSize={9}
                          fontFamily="monospace"
                        >
                          {b.shortLabel}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Filtered History List */}
          <div className="flex shrink-0 items-center justify-between gap-2 px-1 text-xs">
            <span className="truncate font-medium" style={{ color: 'var(--glass-muted)' }}>
              {selectedBucket
                ? `${selectedBucket.rangeLabel} · ${selectedBucket.daysLogged > 0 ? `${selectedBucket.avgKcal} kcal/d (${selectedBucket.daysLogged}d)` : 'No logs'}`
                : `Meals in Window (${historyEntries.length})`}
            </span>
            {selectedBucket && (
              <button
                type="button"
                onClick={() => setSelectedBucketKey(null)}
                className="shrink-0 text-[11px] underline"
                style={{ color: 'var(--ring-pro)' }}
              >
                All in Period
              </button>
            )}
          </div>

          <div className="flex-1 min-h-0 space-y-1.5 overflow-y-auto pr-0.5">
            {historyEntries.length === 0 ? (
              <div
                className="glass-pane rounded-[14px] p-4 text-center text-xs"
                style={{ borderStyle: 'dashed', color: 'var(--glass-muted)' }}
              >
                {selectedBucket
                  ? `No meals logged in ${selectedBucket.rangeLabel}.`
                  : 'Log meals or import VeSync / Health Connect history to analyze multi-day, weekly & monthly trends.'}
              </div>
            ) : (
              historyEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="glass-pane flex items-center justify-between gap-2 rounded-[14px] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium">{entry.title}</span>
                      <span
                        className="shrink-0 rounded px-1 py-0.5 font-mono text-[10px]"
                        style={{ background: 'var(--glass-pill-bg)', color: 'var(--glass-muted)' }}
                      >
                        {entry.dateKey.slice(5)}
                      </span>
                    </div>
                    <div className="font-mono text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                      {entry.totalKcal} kcal · P{Math.round(entry.proteinG)} C
                      {Math.round(entry.carbsG)} F{Math.round(entry.fatG)}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title="Save as reusable meal"
                      onClick={() => handleSaveEntryAsMeal(entry)}
                      className="glass-btn rounded-xl p-2.5"
                      style={{ color: 'var(--ring-pro)' }}
                    >
                      <Bookmark className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      title="Edit logged meal"
                      onClick={() => setEditingEntry(entry)}
                      className="glass-btn rounded-xl p-2.5"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      title="Delete meal"
                      onClick={() => deleteMealEntry(entry)}
                      className="glass-btn rounded-xl p-2.5 hover:text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* MEALS SUB-TAB (Saved Meals + Full Logged Meal Editor) */}
      {subTab === 'meals' && (
        <div className="flex flex-1 min-h-0 flex-col gap-2 overflow-hidden">
          <div className="flex shrink-0 items-center gap-1.5">
            <div
              className="inline-flex rounded-lg p-0.5 text-xs"
              style={{ background: 'var(--glass-pill-bg)' }}
            >
              <button
                type="button"
                onClick={() => setMealsScope('saved')}
                className="rounded-lg px-3 py-2 font-medium transition"
                style={
                  mealsScope === 'saved'
                    ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                    : { color: 'var(--glass-muted)' }
                }
              >
                Saved ({savedMeals.length})
              </button>
              <button
                type="button"
                onClick={() => setMealsScope('history')}
                className="rounded-lg px-3 py-2 font-medium transition"
                style={
                  mealsScope === 'history'
                    ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                    : { color: 'var(--glass-muted)' }
                }
              >
                History ({allEntries.length})
              </button>
            </div>

            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4"
                style={{ color: 'var(--glass-muted)' }}
              />
              <input
                type="text"
                placeholder={mealsScope === 'saved' ? 'Filter saved meals...' : 'Search logged meals...'}
                value={mealsQuery}
                onChange={(e) => setMealsQuery(e.target.value)}
                className="glass-input w-full rounded-xl py-2 pl-8 pr-2.5 text-xs"
              />
            </div>

            <button
              type="button"
              onClick={() => setCreatingCustomMeal(true)}
              className="glass-cta flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
            >
              <Plus className="h-4 w-4" />
              Meal
            </button>
          </div>

          <div className="flex-1 min-h-0 space-y-1.5 overflow-y-auto pr-0.5">
            {mealsScope === 'saved' ? (
              filteredSavedMeals.length === 0 ? (
                <div
                  className="glass-pane rounded-[14px] p-4 text-center text-xs"
                  style={{ borderStyle: 'dashed', color: 'var(--glass-muted)' }}
                >
                  No saved meals yet. Tap + Meal above, or save from Scale / AI / History.
                </div>
              ) : (
                filteredSavedMeals.map((m) => {
                  const yieldG = getSavedMealYieldGrams(m);
                  const density = yieldG ? Math.round((m.totalKcal * 100) / yieldG) : undefined;
                  return (
                    <div
                      key={m.id}
                      className="glass-pane flex items-center justify-between gap-2 rounded-[14px] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium">{m.name}</span>
                          <span
                            className="shrink-0 rounded px-1 py-0.5 text-[10px] uppercase"
                            style={{ background: 'var(--glass-pill-bg)', color: 'var(--glass-muted)' }}
                          >
                            {m.sourceType === 'gemini_paste'
                              ? 'AI'
                              : m.sourceType === 'scale_session'
                                ? 'Scale'
                                : m.sourceType}
                          </span>
                        </div>
                        <div className="font-mono text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                          {m.totalKcal} kcal · P{m.proteinG} C{m.carbsG} F{m.fatG}
                          {yieldG ? ` · ${yieldG}g` : ''}
                          {m.defaultServings && m.defaultServings > 1
                            ? ` (${m.defaultServings} srv)`
                            : ''}
                          {density !== undefined ? ` · ${density}/100g` : ''}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {yieldG && onWeighOnScale && (
                          <button
                            type="button"
                            title="Weigh portion on Scale & ESN00"
                            onClick={() => {
                              const food = savedMealToFoodItem(m);
                              if (food) onWeighOnScale(food);
                            }}
                            className="glass-btn rounded-xl p-2.5"
                            style={{ color: 'var(--ring-pro)' }}
                          >
                            <Scale className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setSplittingMeal(m)}
                          className="glass-cta rounded-xl px-3 py-2 text-xs font-semibold"
                        >
                          Split / Log
                        </button>
                        <button
                          type="button"
                          title="Edit meal & ingredients"
                          onClick={() => setEditingSavedMeal(m)}
                          className="glass-btn rounded-xl p-2.5"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          title="Delete saved meal"
                          onClick={() => deleteSavedMeal(m.id)}
                          className="glass-btn rounded-xl p-2.5 hover:text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )
            ) : filteredAllMeals.length === 0 ? (
              <div
                className="glass-pane rounded-[14px] p-4 text-center text-xs"
                style={{ borderStyle: 'dashed', color: 'var(--glass-muted)' }}
              >
                No logged meals match your search.
              </div>
            ) : (
              filteredAllMeals.map((entry) => (
                <div
                  key={entry.id}
                  className="glass-pane flex items-center justify-between gap-2 rounded-[14px] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium">{entry.title}</span>
                      <span
                        className="shrink-0 rounded px-1 py-0.5 font-mono text-[10px]"
                        style={{ background: 'var(--glass-pill-bg)', color: 'var(--glass-muted)' }}
                      >
                        {entry.dateKey} · {entry.mealType}
                      </span>
                    </div>
                    <div className="font-mono text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                      {entry.totalKcal} kcal · P{Math.round(entry.proteinG)} C
                      {Math.round(entry.carbsG)} F{Math.round(entry.fatG)}
                      {entry.components.length > 0 ? ` · ${entry.components.length} items` : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title="Save as reusable meal"
                      onClick={() => handleSaveEntryAsMeal(entry)}
                      className="glass-btn rounded-xl p-2.5"
                      style={{ color: 'var(--ring-pro)' }}
                    >
                      <Bookmark className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      title="Edit logged meal"
                      onClick={() => setEditingEntry(entry)}
                      className="glass-btn rounded-xl p-2.5"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      title="Delete meal"
                      onClick={() => deleteMealEntry(entry)}
                      className="glass-btn rounded-xl p-2.5 hover:text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* FOODS DATABASE BROWSER, PREVIEWER & UNIFIED MULTI-DB SEARCH */}
      {subTab === 'foods' && (
        <div className="flex flex-1 min-h-0 flex-col gap-2 overflow-hidden">
          <div className="glass-pane shrink-0 space-y-2 rounded-[14px] p-2.5">
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4"
                  style={{ color: 'var(--glass-muted)' }}
                />
                <input
                  type="text"
                  placeholder="Search Local, USDA & OFF (fuzzy/semantic: pb, guac, chiken)..."
                  value={foodQuery}
                  onChange={(e) => setFoodQuery(e.target.value)}
                  className="glass-input w-full rounded-xl py-2 pl-8 pr-2.5 text-xs"
                />
              </div>
              <button
                type="button"
                title="Audit duplicates & accuracy"
                onClick={() => void handleOpenFoodAudit()}
                className="glass-btn flex shrink-0 items-center gap-1 rounded-xl px-2.5 py-2 text-xs font-medium"
                style={{ color: 'var(--ring-pro)' }}
              >
                <ShieldCheck className="h-4 w-4" />
                <span>Audit</span>
              </button>
              <button
                type="button"
                title="Scan barcode"
                onClick={() => setShowFoodScanner(true)}
                className="glass-btn rounded-xl p-2.5"
                style={{ color: 'var(--ring-cal)' }}
              >
                <Camera className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() =>
                  setEditingFood({
                    id: `custom-${safeRandomId()}`,
                    name: '',
                    category: 'Custom',
                    kcalPer100g: 0,
                    protein100g: 0,
                    carbs100g: 0,
                    fat100g: 0,
                    source: 'custom',
                  })
                }
                className="glass-cta flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                <Plus className="h-4 w-4" />
                Food
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex flex-wrap gap-1 text-[10px]">
                {(
                  [
                    ['all', 'All DBs'],
                    ['local', 'Local'],
                    ['usda_fdc', 'USDA'],
                    ['openfoodfacts', 'OFF'],
                    ['custom', 'Custom'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setFoodSourceFilter(id)}
                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
                    style={
                      foodSourceFilter === id
                        ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                        : { background: 'var(--glass-btn-bg)', color: 'var(--glass-muted)' }
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
              {foodRemoteLoading && (
                <span
                  className="flex items-center gap-1 text-[10px]"
                  style={{ color: 'var(--ring-pro)' }}
                >
                  <Loader2 className="h-3 w-3 animate-spin" />
                  USDA &amp; OFF…
                </span>
              )}
            </div>

            {foodRemoteWarnings.length > 0 && (
              <p className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                {foodRemoteWarnings[0]}
              </p>
            )}
          </div>

          {shouldPromoteFoodGemini && (
            <button
              type="button"
              onClick={() => {
                setMissingFoodBarcode('');
                setShowFoodGeminiModal(true);
              }}
              className="glass-pane flex shrink-0 items-center justify-between gap-2 rounded-[14px] px-3.5 py-2.5 text-left text-xs"
              style={{ color: 'var(--ring-cal)' }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Sparkles className="h-4 w-4 shrink-0" style={{ color: 'var(--ring-pro)' }} />
                <span className="truncate font-medium">
                  Ask AI for &ldquo;{trimmedFoodQuery}&rdquo;
                </span>
              </div>
              <span className="shrink-0 text-xs font-semibold">Import →</span>
            </button>
          )}

          <div className="flex-1 min-h-0 space-y-1.5 overflow-y-auto pr-0.5">
            {visibleFoods.length === 0 && !foodRemoteLoading ? (
              <div
                className="glass-pane rounded-[14px] p-4 text-center text-xs"
                style={{ borderStyle: 'dashed', color: 'var(--glass-muted)' }}
              >
                {trimmedFoodQuery
                  ? `No foods found for "${trimmedFoodQuery}". Tap Ask AI above to import it.`
                  : 'Browse or search foods across your local database, USDA FDC, and Open Food Facts.'}
              </div>
            ) : (
              visibleFoods.map(({ food: f, matchReason }) => {
                const isLocal = localFoodIds.has(f.id);
                const summary = formatFoodSummaryBasis(f);
                return (
                  <div
                    key={f.id}
                    className="glass-pane flex items-center justify-between gap-2 rounded-[14px] px-3 py-2 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewFood(f)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{f.name}</span>
                        <span
                          className="shrink-0 rounded px-1 py-0.5 text-[10px] uppercase"
                          style={{ background: 'var(--glass-pill-bg)', color: 'var(--glass-muted)' }}
                        >
                          {f.source === 'usda_fdc'
                            ? 'USDA FDC'
                            : f.source === 'openfoodfacts'
                              ? 'OFF'
                              : f.source === 'gemini'
                                ? 'AI'
                                : f.source}
                        </span>
                        {(matchReason === 'semantic' || matchReason === 'fuzzy') && (
                          <span
                            className="shrink-0 rounded px-1 py-0.5 text-[9px] capitalize"
                            style={{
                              background: 'var(--glass-pill-bg)',
                              color:
                                matchReason === 'semantic' ? 'var(--ring-pro)' : 'var(--ring-carb)',
                            }}
                          >
                            {matchReason}
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                        {summary.kcal} kcal/{summary.portionLabel} · P{summary.protein} C
                        {summary.carbs} F{summary.fat}
                        {f.barcode ? ` · #${f.barcode}` : ''}
                      </div>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setPreviewFood(f)}
                        className="glass-btn rounded-xl px-3 py-2 text-xs font-medium"
                        style={{ color: 'var(--ring-pro)' }}
                      >
                        Preview
                      </button>
                      <button
                        type="button"
                        title="Edit food item"
                        onClick={() => setEditingFood(f)}
                        className="glass-btn rounded-xl p-2.5"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      {isLocal && (
                        <button
                          type="button"
                          title="Delete food item"
                          onClick={() => deleteFoodItem(f.id)}
                          className="glass-btn rounded-xl p-2.5 hover:text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {trimmedFoodQuery.length >= 2 && !shouldPromoteFoodGemini && (
              <button
                type="button"
                onClick={() => {
                setMissingFoodBarcode('');
                setShowFoodGeminiModal(true);
              }}
                className="flex w-full items-center justify-between gap-2 rounded-[14px] px-3.5 py-2.5 text-left text-xs"
                style={{
                  border: '1px solid var(--glass-divider)',
                  color: 'var(--ring-cal)',
                }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Sparkles className="h-4 w-4 shrink-0" style={{ color: 'var(--ring-pro)' }} />
                  <span className="truncate font-medium">
                    Not listed? Ask AI for &ldquo;{trimmedFoodQuery}&rdquo;
                  </span>
                </div>
                <span className="shrink-0 text-xs font-semibold">Import →</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* BACKUP / EXPORT / IMPORT SUB-TAB */}
      {subTab === 'import' && (
        <BackupRestorePanel
          onNotify={onNotify}
          onImported={() => setSubTab('trends')}
        />
      )}

      {/* Floating Window-Average Micronutrients Modal */}
      {showAvgMicros && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center"
          onClick={() => setShowAvgMicros(false)}
        >
          <div
            className="glass-pane w-full max-w-md max-h-[85dvh] overflow-y-auto space-y-2.5 rounded-[20px] p-4"
            style={{ background: 'var(--glass-modal-bg)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">
                {periodResult.rangeLabel} · Daily Average Micros
              </span>
              <button
                type="button"
                onClick={() => setShowAvgMicros(false)}
                className="glass-btn rounded-xl p-2"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <DetailedNutrientsPanel details={summary.avgDetails} showDailyRefs />
          </div>
        </div>
      )}

      {editingEntry && (
        <MealEditorModal
          mode="entry"
          initialEntry={editingEntry}
          onSaveEntry={async (updated) => {
            await updateMealEntry(updated);
            showToast(`Updated "${updated.title}".`);
          }}
          onClose={() => setEditingEntry(null)}
        />
      )}

      {(editingSavedMeal || creatingCustomMeal) && (
        <MealEditorModal
          mode="saved"
          initialSaved={editingSavedMeal ?? undefined}
          onSaveSaved={async (saved) => {
            await saveMealTemplate(saved);
            showToast(`Saved "${saved.name}".`);
          }}
          onClose={() => {
            setEditingSavedMeal(null);
            setCreatingCustomMeal(false);
          }}
        />
      )}

      {editingFood && (
        <FoodEditorModal
          initialFood={editingFood}
          onSave={async (updatedFood) => {
            await cacheFoodItem(updatedFood);
            showToast(`Saved "${updatedFood.name}".`);
          }}
          onClose={() => setEditingFood(null)}
        />
      )}

      {splittingMeal && (
        <SplitSavedMealModal
          meal={splittingMeal}
          defaultDateKey={effectiveTargetDateKey}
          liveScaleWeightG={liveScaleWeightG}
          onWeighOnScale={onWeighOnScale}
          onLogged={(entry) =>
            showToast(`Logged "${entry.title}" (+${entry.totalKcal} kcal).`)
          }
          onClose={() => setSplittingMeal(null)}
        />
      )}

      {previewFood && (
        <FoodPreviewModal
          food={previewFood}
          isLocalInDb={localFoodIds.has(previewFood.id)}
          targetDateLabel={targetDateLabel}
          onSaveToDb={async (food) => {
            await cacheFoodItem(food);
            showToast(`Saved "${food.name}" to your Food DB.`);
          }}
          onEdit={(food) => setEditingFood(food)}
          onDelete={async (food) => {
            await deleteFoodItem(food.id);
            showToast(`Deleted "${food.name}".`);
          }}
          onWeighOnScale={onWeighOnScale}
          onLogToToday={handleLogFoodToToday}
          onClose={() => setPreviewFood(null)}
        />
      )}

      {showFoodScanner && (
        <BarcodeScannerModal
          onDetected={handleFoodBarcodeDetected}
          onClose={() => setShowFoodScanner(false)}
        />
      )}

      {auditReport && (() => {
        const fixCount = auditReport.removedIds.length + auditReport.repairedItems.length;
        return (
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/65 p-3 backdrop-blur-sm sm:items-center"
            onClick={() => setAuditReport(null)}
          >
            <div
              className="glass-pane flex max-h-[85dvh] w-full max-w-md flex-col gap-3 overflow-hidden rounded-[20px] p-4"
              style={{ background: 'var(--glass-modal-bg)' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold">Food Database Audit</h3>
                  <p className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                    {auditReport.totalFoods} local items · {auditReport.removedIds.length} duplicate(s) ·{' '}
                    {auditReport.repairedItems.length} auto-fix(es) · {auditReport.flaggedItems.length} flagged
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close audit"
                  onClick={() => setAuditReport(null)}
                  className="glass-btn rounded-xl p-2"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 min-h-0 space-y-2.5 overflow-y-auto pr-0.5 text-xs">
                {fixCount === 0 && auditReport.flaggedItems.length === 0 && (
                  <div
                    className="flex items-center gap-2 rounded-xl p-3"
                    style={{ background: 'var(--glass-pill-bg)', color: 'var(--ring-cal)' }}
                  >
                    <Check className="h-4 w-4 shrink-0" />
                    <span>No duplicates, prefix issues, or macro mismatches found.</span>
                  </div>
                )}

                {auditReport.duplicateGroups.length > 0 && (
                  <div className="space-y-1.5">
                    <div
                      className="text-[11px] font-semibold uppercase tracking-wider"
                      style={{ color: 'var(--ring-pro)' }}
                    >
                      Duplicate Groups ({auditReport.duplicateGroups.length})
                    </div>
                    {auditReport.duplicateGroups.map((g, idx) => (
                      <div
                        key={`${g.winner.id}-${idx}`}
                        className="space-y-1 rounded-xl p-2.5"
                        style={{
                          background: 'var(--glass-pill-bg)',
                          border: '1px solid var(--glass-divider)',
                        }}
                      >
                        <div className="font-medium">
                          Keep: {g.winner.name}{' '}
                          <span className="text-[10px] uppercase" style={{ color: 'var(--glass-muted)' }}>
                            ({g.winner.source})
                          </span>
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                          Merge &amp; remove {g.removed.length}:{' '}
                          {g.removed.map((r) => `${r.name} (${r.source})`).join(', ')}
                        </div>
                        <div className="text-[10px] font-mono" style={{ color: 'var(--ring-pro)' }}>
                          Matched by {g.reason === 'barcode' ? `barcode #${g.key}` : 'name + macros'}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {auditReport.repairedItems.length > 0 && (
                  <div className="space-y-1.5">
                    <div
                      className="text-[11px] font-semibold uppercase tracking-wider"
                      style={{ color: 'var(--ring-cal)' }}
                    >
                      Auto-Repairs ({auditReport.repairedItems.length})
                    </div>
                    {auditReport.repairedItems.map((rep) => (
                      <div
                        key={rep.before.id}
                        className="space-y-0.5 rounded-xl p-2.5"
                        style={{
                          background: 'var(--glass-pill-bg)',
                          border: '1px solid var(--glass-divider)',
                        }}
                      >
                        <div className="font-medium">{rep.after.name}</div>
                        <div className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                          {rep.reasons.join(' · ')}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {auditReport.flaggedItems.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-400">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>Review Flagged Macros ({auditReport.flaggedItems.length})</span>
                    </div>
                    {auditReport.flaggedItems.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-xl p-2.5"
                        style={{
                          background: 'var(--glass-pill-bg)',
                          border: '1px solid var(--glass-divider)',
                        }}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium">{item.name}</div>
                          <div className="text-[10px] text-amber-400">{item.macroWarning}</div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setAuditReport(null);
                              setEditingFood(item);
                            }}
                            className="glass-btn rounded-lg p-1.5"
                            title="Edit food item"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await deleteFoodItem(item.id);
                              setAuditReport(await previewFoodDatabaseHygiene());
                            }}
                            className="glass-btn rounded-lg p-1.5 hover:text-rose-400"
                            title="Delete food item"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {fixCount > 0 && (
                <button
                  type="button"
                  disabled={auditBusy}
                  onClick={() => void handleApplyFoodAudit()}
                  className="glass-cta w-full rounded-xl py-2.5 text-sm font-semibold disabled:opacity-50"
                >
                  {auditBusy
                    ? 'Cleaning…'
                    : `Prune ${auditReport.removedIds.length} & Repair ${auditReport.repairedItems.length}`}
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {showFoodGeminiModal && (
        <SwipeSheet
          title={missingFoodBarcode ? `Barcode #${missingFoodBarcode} Not Found` : 'Import Food via AI'}
          subtitle="Swipe down to close"
          onClose={() => {
            setShowFoodGeminiModal(false);
            setMissingFoodBarcode('');
          }}
        >
          <FoodPicker
            fullHeight
            grams={100}
            initialTab="gemini"
            initialBarcode={missingFoodBarcode || undefined}
            initialQuery={missingFoodBarcode ? '' : foodQuery}
            onSelectFood={async (food) => {
              await cacheFoodItem(food).catch(() => {});
              setShowFoodGeminiModal(false);
              setMissingFoodBarcode('');
              setPreviewFood(food);
              showToast(`Imported "${food.name}" to Food DB.`);
            }}
            onCancel={() => {
              setShowFoodGeminiModal(false);
              setMissingFoodBarcode('');
            }}
          />
        </SwipeSheet>
      )}
    </div>
  );
}
