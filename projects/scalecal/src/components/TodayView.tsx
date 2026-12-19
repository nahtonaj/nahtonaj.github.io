import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Bookmark,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Pencil,
  Plus,
  Scale,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_GOALS,
  db,
  deleteMealEntry,
  getLocalDateKey,
  logMealEntry,
  mealEntryToSavedMeal,
  saveMealTemplate,
  shiftDateKey,
  updateMealEntry,
} from '../data/db';
import { hasAnyDetails, scaleDetails, sumDetails } from '../domain/nutrients';
import { parseNumericInput, sanitizeNumericInput } from '../domain/numberInput';
import { getSavedMealYieldGrams } from '../domain/savedMealPortion';
import { formatPortion, getFoodBaseUnit } from '../domain/units';
import type { FoodItem, MealEntry, MealType, PortionUnit, SavedMeal } from '../domain/types';
import { ConcentricRings } from './ConcentricRings';
import { DetailedNutrientsPanel } from './DetailedNutrientsPanel';
import { FoodPicker } from './FoodPicker';
import { MealEditorModal } from './MealEditorModal';
import { SplitSavedMealModal } from './SplitSavedMealModal';
import { SwipeSheet } from './SwipeSheet';

interface TodayViewProps {
  liveScaleWeightG?: number | null;
  onWeighOnScale?: (food: FoodItem) => void;
  onGoToScale: () => void;
  onGoToGemini: () => void;
}

const MEAL_TYPE_LABELS: Record<MealType, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  snack: 'Snacks',
};

export function TodayView({
  liveScaleWeightG,
  onWeighOnScale,
  onGoToScale,
  onGoToGemini,
}: TodayViewProps) {
  const todayKey = getLocalDateKey();
  const [dateKey, setDateKey] = useState(todayKey);
  const goals = useLiveQuery(() => db.dailyGoals.get('default'), []) ?? DEFAULT_GOALS;
  const entries =
    useLiveQuery(
      () => db.mealEntries.where('dateKey').equals(dateKey).sortBy('eatenAt'),
      [dateKey],
    ) ?? [];
  const savedMeals =
    useLiveQuery(() => db.savedMeals.orderBy('updatedAt').reverse().toArray(), []) ?? [];
  const [splittingMeal, setSplittingMeal] = useState<SavedMeal | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingEntry, setEditingEntry] = useState<MealEntry | null>(null);
  const [savedNoticeId, setSavedNoticeId] = useState<string | null>(null);
  const [showTodayDetails, setShowTodayDetails] = useState(false);
  const [showGoalEditor, setShowGoalEditor] = useState(false);
  const [goalCal, setGoalCal] = useState('');
  const [goalPro, setGoalPro] = useState('');
  const [goalCarb, setGoalCarb] = useState('');
  const [goalFat, setGoalFat] = useState('');

  const [showManualModal, setShowManualModal] = useState(false);
  const [quickAddMode, setQuickAddMode] = useState<'search' | 'saved' | 'manual'>('search');
  const [searchGrams, setSearchGrams] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualMealType, setManualMealType] = useState<MealType>('snack');
  const [manualKcal, setManualKcal] = useState('');
  const [manualProtein, setManualProtein] = useState('');
  const [manualCarbs, setManualCarbs] = useState('');
  const [manualFat, setManualFat] = useState('');

  useEffect(() => {
    if (!showManualModal && !showGoalEditor && !showTodayDetails) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowManualModal(false);
        setShowGoalEditor(false);
        setShowTodayDetails(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showManualModal, showGoalEditor, showTodayDetails]);

  function openGoalEditor() {
    if (!showGoalEditor) {
      setGoalCal(String(goals.calories));
      setGoalPro(String(goals.proteinG));
      setGoalCarb(String(goals.carbsG));
      setGoalFat(String(goals.fatG));
    }
    setShowGoalEditor((v) => !v);
  }

  function applyMacroSplit(pPct: number, cPct: number, fPct: number) {
    const kcal = Math.max(800, Number(goalCal) || goals.calories);
    setGoalCal(String(Math.round(kcal)));
    setGoalPro(String(Math.round((kcal * pPct) / 4)));
    setGoalCarb(String(Math.round((kcal * cPct) / 4)));
    setGoalFat(String(Math.round((kcal * fPct) / 9)));
  }

  async function handleSaveGoals(e: React.FormEvent) {
    e.preventDefault();
    await db.dailyGoals.put({
      id: 'default',
      calories: Math.max(100, Number(goalCal) || DEFAULT_GOALS.calories),
      proteinG: Math.max(10, Number(goalPro) || DEFAULT_GOALS.proteinG),
      carbsG: Math.max(10, Number(goalCarb) || DEFAULT_GOALS.carbsG),
      fatG: Math.max(10, Number(goalFat) || DEFAULT_GOALS.fatG),
    });
    setShowGoalEditor(false);
  }

  async function handleFoodPickerLog(
    food: FoodItem,
    gramsOverride?: number,
    meta?: { amount: number; unit: PortionUnit },
  ) {
    const parsedSearchG = parseNumericInput(searchGrams);
    const chosenUnit: PortionUnit = meta?.unit ?? getFoodBaseUnit(food);
    const chosenAmount =
      meta?.amount ??
      (gramsOverride !== undefined
        ? gramsOverride
        : parsedSearchG && parsedSearchG > 0
          ? parsedSearchG
          : food.servingGrams || 100);
    const grams = Math.max(
      0.1,
      Math.round((gramsOverride ?? (parsedSearchG && parsedSearchG > 0 ? parsedSearchG : food.servingGrams || 100)) * 10) / 10,
    );
    const factor = grams / 100;
    const kcal = Math.round(food.kcalPer100g * factor);
    const proteinG = Math.round(food.protein100g * factor * 10) / 10;
    const carbsG = Math.round(food.carbs100g * factor * 10) / 10;
    const fatG = Math.round(food.fat100g * factor * 10) / 10;
    const details = scaleDetails(food.details, factor);

    const entry: MealEntry = {
      id: crypto.randomUUID(),
      version: 1,
      dateKey,
      eatenAt: Date.now(),
      mealType: manualMealType,
      title: `${food.name} (${formatPortion(chosenAmount, chosenUnit)})`,
      sourceType: 'manual',
      totalKcal: kcal,
      proteinG,
      carbsG,
      fatG,
      details,
      components: [
        {
          id: crypto.randomUUID(),
          label: food.name,
          foodItemId: food.id,
          grams,
          unit: chosenUnit,
          amount: Math.round(chosenAmount * 100) / 100,
          kcal,
          proteinG,
          carbsG,
          fatG,
          details,
          source: food.source,
        },
      ],
    };
    await logMealEntry(entry);
    setSearchGrams('');
    setShowManualModal(false);
  }

  async function handleSaveEntryAsTemplate(entry: MealEntry) {
    await saveMealTemplate(mealEntryToSavedMeal(entry));
    setSavedNoticeId(entry.id);
    setTimeout(() => setSavedNoticeId((curr) => (curr === entry.id ? null : curr)), 2000);
  }

  const totals = entries.reduce(
    (acc, e) => ({
      kcal: acc.kcal + e.totalKcal,
      proteinG: acc.proteinG + e.proteinG,
      carbsG: acc.carbsG + e.carbsG,
      fatG: acc.fatG + e.fatG,
    }),
    { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 },
  );

  const todayDetails = sumDetails(entries.map((e) => e.details));
  const remainingKcal = Math.round(goals.calories - totals.kcal);

  const macroKcalFromEditor = Math.round(
    (Number(goalPro) || 0) * 4 + (Number(goalCarb) || 0) * 4 + (Number(goalFat) || 0) * 9,
  );

  async function handleManualSave(e: React.FormEvent) {
    e.preventDefault();
    const kcal = Number(manualKcal) || 0;
    const proteinG = Number(manualProtein) || 0;
    const carbsG = Number(manualCarbs) || 0;
    const fatG = Number(manualFat) || 0;
    if (!manualTitle.trim() && kcal <= 0) return;

    const entry: MealEntry = {
      id: crypto.randomUUID(),
      version: 1,
      dateKey,
      eatenAt: Date.now(),
      mealType: manualMealType,
      title: manualTitle.trim() || 'Quick Add',
      sourceType: 'manual',
      totalKcal: Math.round(kcal),
      proteinG: Math.round(proteinG * 10) / 10,
      carbsG: Math.round(carbsG * 10) / 10,
      fatG: Math.round(fatG * 10) / 10,
      components: [
        {
          id: crypto.randomUUID(),
          label: manualTitle.trim() || 'Quick Add',
          grams: 0,
          kcal: Math.round(kcal),
          proteinG,
          carbsG,
          fatG,
        },
      ],
    };

    await logMealEntry(entry);
    setManualTitle('');
    setManualKcal('');
    setManualProtein('');
    setManualCarbs('');
    setManualFat('');
    setShowManualModal(false);
  }

  const grouped: Record<MealType, MealEntry[]> = {
    breakfast: entries.filter((e) => e.mealType === 'breakfast'),
    lunch: entries.filter((e) => e.mealType === 'lunch'),
    dinner: entries.filter((e) => e.mealType === 'dinner'),
    snack: entries.filter((e) => e.mealType === 'snack'),
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5 overflow-hidden">
      {/* Concentric 4-Ring Glass Card */}
      <section className="glass-pane shrink-0 rounded-[16px] p-3 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setDateKey((d) => shiftDateKey(d, -1))}
              className="glass-btn rounded-lg p-1"
              title="Previous day"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setDateKey(todayKey)}
              className="rounded-lg px-2 py-0.5 font-medium"
              style={{
                color: dateKey === todayKey ? 'var(--glass-text)' : 'var(--ring-pro)',
              }}
            >
              {dateKey === todayKey ? `Today · ${dateKey.slice(5)}` : dateKey}
            </button>
            <button
              type="button"
              disabled={dateKey >= todayKey}
              onClick={() => setDateKey((d) => shiftDateKey(d, 1))}
              className="glass-btn rounded-lg p-1 disabled:opacity-35"
              title="Next day"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={openGoalEditor}
            className="glass-btn flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium"
          >
            <SlidersHorizontal className="h-3 w-3" />
            {`Goals · ${goals.calories}`}
          </button>
        </div>

        <ConcentricRings
          goals={goals}
          base={totals}
          centerTop="Calories"
          centerBig={Math.round(totals.kcal).toLocaleString()}
          centerBottom={
            remainingKcal >= 0 ? `${remainingKcal} left` : `${Math.abs(remainingKcal)} over`
          }
          centerBottomTone={remainingKcal >= 0 ? 'accent' : 'danger'}
          size={236}
        />

        {/* Trigger for Floating Micronutrients Sheet */}
        <div className="pt-2" style={{ borderTop: '1px solid var(--glass-divider)' }}>
          <button
            type="button"
            onClick={() => setShowTodayDetails(true)}
            className="flex w-full items-center justify-between text-xs font-medium"
          >
            <span style={{ color: 'var(--glass-muted)' }}>
              Fiber, fats, minerals &amp; vitamins
              {todayDetails?.fiberG !== undefined && (
                <span className="ml-2 font-mono" style={{ color: 'var(--ring-cal)' }}>
                  Fiber {todayDetails.fiberG}g
                </span>
              )}
            </span>
            <ChevronDown className="h-4 w-4" style={{ color: 'var(--glass-muted)' }} />
          </button>
        </div>
      </section>

      {/* Floating Daily Goals Editor */}
      {showGoalEditor && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center"
          onClick={() => setShowGoalEditor(false)}
        >
          <form
            onSubmit={handleSaveGoals}
            className="glass-pane w-full max-w-md space-y-3 rounded-[20px] p-4"
            style={{ background: 'var(--glass-modal-bg)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">Configure Daily Goals</span>
              <span className="font-mono text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                4P+4C+9F = {macroKcalFromEditor} kcal
              </span>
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
                  value={goalCal}
                  onChange={(e) =>
                    setGoalCal(sanitizeNumericInput(e.target.value, { allowDecimal: false }))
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
                  value={goalPro}
                  onChange={(e) =>
                    setGoalPro(sanitizeNumericInput(e.target.value, { allowDecimal: false }))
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
                  value={goalCarb}
                  onChange={(e) =>
                    setGoalCarb(sanitizeNumericInput(e.target.value, { allowDecimal: false }))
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
                  value={goalFat}
                  onChange={(e) =>
                    setGoalFat(sanitizeNumericInput(e.target.value, { allowDecimal: false }))
                  }
                  className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => applyMacroSplit(0.3, 0.4, 0.3)}
                className="glass-btn rounded-md px-2 py-1"
              >
                30/40/30 Split
              </button>
              <button
                type="button"
                onClick={() => applyMacroSplit(0.35, 0.35, 0.3)}
                className="glass-btn rounded-md px-2 py-1"
              >
                High-P 35/35/30
              </button>
              <button
                type="button"
                onClick={() => applyMacroSplit(0.35, 0.2, 0.45)}
                className="glass-btn rounded-md px-2 py-1"
              >
                Low-Carb 35/20/45
              </button>
              <button
                type="button"
                onClick={() => setGoalCal(String(macroKcalFromEditor))}
                className="glass-btn rounded-md px-2 py-1"
              >
                Match kcal
              </button>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowGoalEditor(false)}
                className="px-3 py-1.5 text-xs"
                style={{ color: 'var(--glass-muted)' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="glass-cta rounded-lg px-3.5 py-1.5 text-xs font-semibold"
              >
                Save Goals
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Floating Today Micronutrients Sheet */}
      {showTodayDetails && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center"
          onClick={() => setShowTodayDetails(false)}
        >
          <div
            className="glass-pane w-full max-w-md max-h-[80vh] overflow-y-auto space-y-2.5 rounded-[20px] p-4"
            style={{ background: 'var(--glass-modal-bg)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">Today&apos;s Micros &amp; Breakdown</span>
              <button
                type="button"
                onClick={() => setShowTodayDetails(false)}
                className="glass-btn rounded-lg p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <DetailedNutrientsPanel details={todayDetails} showDailyRefs />
          </div>
        </div>
      )}

      {/* Glass Action Strip */}
      <div className="grid shrink-0 grid-cols-3 gap-2">
        <button
          type="button"
          onClick={onGoToScale}
          className="glass-cta flex items-center justify-center gap-1.5 rounded-[12px] px-3 py-2.5 text-xs font-semibold"
        >
          <Scale className="h-4 w-4" />
          Weigh Meal
        </button>
        <button
          type="button"
          onClick={onGoToGemini}
          className="glass-btn flex items-center justify-center gap-1.5 rounded-[12px] px-3 py-2.5 text-xs font-medium"
        >
          <Sparkles className="h-4 w-4" style={{ color: 'var(--ring-pro)' }} />
          Gemini Paste
        </button>
        <button
          type="button"
          onClick={() => setShowManualModal((v) => !v)}
          className="glass-btn flex items-center justify-center gap-1.5 rounded-[12px] px-3 py-2.5 text-xs font-medium"
        >
          <Plus className="h-4 w-4" style={{ color: 'var(--ring-cal)' }} />
          Quick Add
        </button>
      </div>

      {/* Full-Page Swipeable Quick-Add Food Sheet */}
      {showManualModal && (
        <SwipeSheet
          title="Quick Add Food"
          subtitle="Swipe down to close"
          onClose={() => setShowManualModal(false)}
        >
          <div className="flex shrink-0 items-center justify-between gap-2">
            <div
              className="inline-flex rounded-lg p-0.5 text-xs"
              style={{ background: 'var(--glass-pill-bg)' }}
            >
              <button
                type="button"
                onClick={() => setQuickAddMode('search')}
                className="rounded-md px-2.5 py-1 font-medium transition"
                style={
                  quickAddMode === 'search'
                    ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                    : { color: 'var(--glass-muted)' }
                }
              >
                Search / Scan
              </button>
              <button
                type="button"
                onClick={() => setQuickAddMode('saved')}
                className="rounded-md px-2.5 py-1 font-medium transition"
                style={
                  quickAddMode === 'saved'
                    ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                    : { color: 'var(--glass-muted)' }
                }
              >
                Saved ({savedMeals.length})
              </button>
              <button
                type="button"
                onClick={() => setQuickAddMode('manual')}
                className="rounded-md px-2.5 py-1 font-medium transition"
                style={
                  quickAddMode === 'manual'
                    ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                    : { color: 'var(--glass-muted)' }
                }
              >
                Manual
              </button>
            </div>
            <select
              value={manualMealType}
              onChange={(e) => setManualMealType(e.target.value as MealType)}
              className="glass-input rounded-lg px-2.5 py-1 text-xs"
            >
              <option value="breakfast">Breakfast</option>
              <option value="lunch">Lunch</option>
              <option value="dinner">Dinner</option>
              <option value="snack">Snack</option>
            </select>
          </div>

          {quickAddMode === 'search' ? (() => {
            const parsedSearchG = parseNumericInput(searchGrams);
            const hasExplicitSearchG = Boolean(parsedSearchG && parsedSearchG > 0);
            return (
              <div className="flex flex-1 min-h-0 flex-col gap-2 overflow-hidden">
                <div className="flex shrink-0 items-center gap-2">
                  <label className="text-xs" style={{ color: 'var(--glass-muted)' }}>
                    Amount (grams):
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="Auto"
                    value={searchGrams}
                    onChange={(e) => setSearchGrams(sanitizeNumericInput(e.target.value))}
                    className="glass-input w-24 rounded-lg px-2.5 py-1 font-mono text-xs"
                  />
                </div>
                <FoodPicker
                  fullHeight
                  grams={hasExplicitSearchG ? parsedSearchG! : 100}
                  hasExplicitAmount={hasExplicitSearchG}
                  onGramsChange={(nextG) => setSearchGrams(String(nextG))}
                  onAmountChange={(nextAmt) => setSearchGrams(nextAmt > 0 ? String(nextAmt) : '')}
                  onSelectFood={handleFoodPickerLog}
                  onCancel={() => setShowManualModal(false)}
                />
              </div>
            );
          })() : quickAddMode === 'saved' ? (
            <div className="flex-1 min-h-0 space-y-1.5 overflow-y-auto pr-0.5">
              {savedMeals.length === 0 ? (
                <div
                  className="rounded-xl p-4 text-center text-xs"
                  style={{ border: '1px dashed var(--glass-divider)', color: 'var(--glass-muted)' }}
                >
                  No saved meals yet. Save a Gemini estimate, Scale meal, or create one in Data → Saved.
                </div>
              ) : (
                savedMeals.map((m) => {
                  const yieldG = getSavedMealYieldGrams(m);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setShowManualModal(false);
                        setSplittingMeal(m);
                      }}
                      className="glass-btn flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs"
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
                })
              )}
            </div>
          ) : (
            <form onSubmit={handleManualSave} className="flex-1 min-h-0 space-y-3 overflow-y-auto pr-0.5">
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
                  onClick={() => setShowManualModal(false)}
                  className="px-3 py-1.5 text-xs"
                  style={{ color: 'var(--glass-muted)' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="glass-cta rounded-lg px-4 py-1.5 text-xs font-semibold"
                >
                  Save Entry
                </button>
              </div>
            </form>
          )}
        </SwipeSheet>
      )}

      {/* Meals Diary Area (contained, no outer scroll) */}
      <div className="flex-1 min-h-0 overflow-y-auto space-y-2.5 pr-0.5">
        {entries.length === 0 ? (
          <div
            className="glass-pane rounded-[14px] p-5 text-center"
            style={{ borderStyle: 'dashed' }}
          >
            <p className="text-sm font-medium">No meals logged yet today.</p>
            <p className="mt-1 text-xs" style={{ color: 'var(--glass-muted)' }}>
              Connect your scale, tap Gemini Paste, or Quick Add a food above.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
          {(Object.keys(grouped) as MealType[]).map((mealType) => {
            const list = grouped[mealType];
            if (list.length === 0) return null;
            const mealKcal = list.reduce((s, x) => s + x.totalKcal, 0);
            return (
              <div key={mealType} className="glass-pane rounded-[14px] px-4 py-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2
                    className="text-xs font-medium uppercase tracking-wider"
                    style={{ color: 'var(--glass-muted)' }}
                  >
                    {MEAL_TYPE_LABELS[mealType]}
                  </h2>
                  <span className="font-mono text-xs" style={{ color: 'var(--glass-muted)' }}>
                    {Math.round(mealKcal)} kcal
                  </span>
                </div>

                {list.map((entry, idx) => {
                  const isOpen = expandedId === entry.id;
                  return (
                    <div
                      key={entry.id}
                      style={
                        idx > 0
                          ? { borderTop: '1px solid var(--glass-divider)', paddingTop: '10px' }
                          : undefined
                      }
                    >
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => setExpandedId(isOpen ? null : entry.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            setExpandedId(isOpen ? null : entry.id);
                          }
                        }}
                        className="flex cursor-pointer items-center justify-between gap-2"
                      >
                        <div className="min-w-0 pr-2">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-xs font-medium">{entry.title}</span>
                            <span
                              className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px]"
                              style={{
                                background: 'var(--glass-pill-bg)',
                                color: 'var(--glass-muted)',
                              }}
                            >
                              {entry.sourceType === 'scale_session'
                                ? 'Scale'
                                : entry.sourceType === 'gemini_paste'
                                  ? 'Gemini'
                                  : entry.sourceType === 'saved_meal'
                                    ? 'Saved'
                                    : entry.sourceType === 'vesync_import'
                                      ? 'VeSync'
                                      : 'Manual'}
                            </span>
                          </div>
                          <div className="mt-0.5 flex gap-3 font-mono text-[11px]">
                            <span style={{ color: 'var(--ring-pro)' }}>
                              P {Math.round(entry.proteinG)}g
                            </span>
                            <span style={{ color: 'var(--ring-carb)' }}>
                              C {Math.round(entry.carbsG)}g
                            </span>
                            <span style={{ color: 'var(--ring-fat)' }}>
                              F {Math.round(entry.fatG)}g
                            </span>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-xs font-semibold tabular-nums">
                            {Math.round(entry.totalKcal)} kcal
                          </span>
                          {isOpen ? (
                            <ChevronUp
                              className="h-4 w-4"
                              style={{ color: 'var(--glass-muted)' }}
                            />
                          ) : (
                            <ChevronDown
                              className="h-4 w-4"
                              style={{ color: 'var(--glass-muted)' }}
                            />
                          )}
                        </div>
                      </div>

                      {isOpen && (
                        <div
                          className="mt-2.5 pt-2.5 text-xs"
                          style={{ borderTop: '1px solid var(--glass-divider)' }}
                        >
                          <div className="space-y-1.5">
                            {entry.components.map((c) => (
                              <div
                                key={c.id}
                                className="flex items-center justify-between"
                                style={{ color: 'var(--glass-muted)' }}
                              >
                                <span className="truncate pr-2" style={{ color: 'var(--glass-text)' }}>
                                  {c.label}
                                  {c.grams > 0 ? ` (${Math.round(c.grams)}g)` : ''}
                                </span>
                                <span className="shrink-0 font-mono">
                                  {Math.round(c.kcal)} kcal • P{Math.round(c.proteinG)} C
                                  {Math.round(c.carbsG)} F{Math.round(c.fatG)}
                                </span>
                              </div>
                            ))}
                          </div>
                          {hasAnyDetails(entry.details) && (
                            <div
                              className="mt-2.5 pt-2"
                              style={{ borderTop: '1px solid var(--glass-divider)' }}
                            >
                              <DetailedNutrientsPanel details={entry.details} compact />
                            </div>
                          )}
                          {entry.notes && (
                            <p className="mt-2 text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                              {entry.notes}
                            </p>
                          )}
                          <div className="mt-2.5 flex flex-wrap justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleSaveEntryAsTemplate(entry)}
                              className="glass-btn flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs"
                              style={{ color: 'var(--ring-pro)' }}
                            >
                              <Bookmark className="h-3.5 w-3.5" />
                              {savedNoticeId === entry.id ? 'Saved!' : 'Save'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingEntry(entry)}
                              className="glass-btn flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteMealEntry(entry)}
                              className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-rose-400 hover:bg-rose-500/10"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
          </div>
        )}
      </div>

      {editingEntry && (
        <MealEditorModal
          mode="entry"
          initialEntry={editingEntry}
          onSaveEntry={updateMealEntry}
          onClose={() => setEditingEntry(null)}
        />
      )}

      {splittingMeal && (
        <SplitSavedMealModal
          meal={splittingMeal}
          defaultDateKey={dateKey}
          liveScaleWeightG={liveScaleWeightG}
          onWeighOnScale={onWeighOnScale}
          onLogged={() => setSplittingMeal(null)}
          onClose={() => setSplittingMeal(null)}
        />
      )}
    </div>
  );
}
