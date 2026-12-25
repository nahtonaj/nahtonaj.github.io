import { useEffect, useMemo, useState } from 'react';
import { Check, Percent, Scale, Utensils, X } from 'lucide-react';
import { logMealEntry, saveMealTemplate } from '../data/db';
import { getMealTypeForTime } from '../domain/mealTimeWindows';
import { parseNumericInput, sanitizeNumericInput } from '../domain/numberInput';
import {
  type PortionSplitMode,
  computePortionRatio,
  getSavedMealYieldGrams,
  savedMealToFoodItem,
  scaleSavedMealPortion,
} from '../domain/savedMealPortion';
import type { FoodItem, MealEntry, MealType, SavedMeal } from '../domain/types';

interface SplitSavedMealModalProps {
  meal: SavedMeal;
  defaultDateKey: string;
  liveScaleWeightG?: number | null;
  onWeighOnScale?: (food: FoodItem) => void;
  onLogged: (entry: MealEntry) => void;
  onClose: () => void;
}

export function SplitSavedMealModal({
  meal,
  defaultDateKey,
  liveScaleWeightG,
  onWeighOnScale,
  onLogged,
  onClose,
}: SplitSavedMealModalProps) {
  const savedYield = getSavedMealYieldGrams(meal);
  const seedServings =
    meal.defaultServings && meal.defaultServings > 1 ? meal.defaultServings : 1;
  const hasLiveScale = typeof liveScaleWeightG === 'number' && liveScaleWeightG > 0;

  const [mode, setMode] = useState<PortionSplitMode>(
    hasLiveScale && savedYield ? 'grams' : 'servings',
  );
  const [servingsTaken, setServingsTaken] = useState('1');
  const [totalServings, setTotalServings] = useState(String(seedServings));
  const [yieldGramsInput, setYieldGramsInput] = useState(savedYield ? String(savedYield) : '');
  const [portionGramsInput, setPortionGramsInput] = useState(() => {
    if (hasLiveScale) return String(Math.round((liveScaleWeightG ?? 0) * 10) / 10);
    if (savedYield) return String(Math.round((savedYield / seedServings) * 10) / 10);
    return '';
  });
  const [percentInput, setPercentInput] = useState('50');
  const [saveUpdatedYield, setSaveUpdatedYield] = useState(true);
  const [mealType, setMealType] = useState<MealType>(() => getMealTypeForTime());
  const [dateKey, setDateKey] = useState(defaultDateKey);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const parsedYield = Number(yieldGramsInput);
  const effectiveYield =
    Number.isFinite(parsedYield) && parsedYield > 0 ? Math.round(parsedYield * 10) / 10 : undefined;
  const yieldChanged =
    effectiveYield !== undefined &&
    (savedYield === undefined || Math.abs(effectiveYield - savedYield) >= 0.1);

  const parsedPortionG = Number(portionGramsInput);
  const parsedServingsTaken = Number(servingsTaken);
  const parsedTotalServings = Number(totalServings);
  const parsedPercent = Number(percentInput);

  const ratio = computePortionRatio({
    mode,
    servingsTaken: parsedServingsTaken,
    totalServings: parsedTotalServings,
    portionGrams: parsedPortionG,
    yieldGrams: effectiveYield,
    percent: parsedPercent,
  });

  const labelSuffix = useMemo(() => {
    if (ratio <= 0 || Math.abs(ratio - 1) < 0.0001) return undefined;
    if (mode === 'grams' && Number.isFinite(parsedPortionG) && parsedPortionG > 0) {
      return `${Math.round(parsedPortionG * 10) / 10}g`;
    }
    if (
      mode === 'servings' &&
      Number.isFinite(parsedServingsTaken) &&
      Number.isFinite(parsedTotalServings) &&
      parsedServingsTaken > 0 &&
      parsedTotalServings > 0
    ) {
      return `${parsedServingsTaken}/${parsedTotalServings}`;
    }
    return `${Math.round(ratio * 1000) / 10}%`;
  }, [mode, parsedPortionG, parsedServingsTaken, parsedTotalServings, ratio]);

  const previewEntry = useMemo(
    () =>
      scaleSavedMealPortion(meal, {
        ratio,
        dateKey,
        mealType,
        labelSuffix,
        portionGrams:
          mode === 'grams' && Number.isFinite(parsedPortionG) && parsedPortionG > 0
            ? parsedPortionG
            : effectiveYield
              ? effectiveYield * ratio
              : undefined,
        yieldGrams: effectiveYield,
      }),
    [meal, ratio, dateKey, mealType, labelSuffix, mode, parsedPortionG, effectiveYield],
  );

  const estimatedPortionG =
    mode === 'grams' && Number.isFinite(parsedPortionG) && parsedPortionG > 0
      ? Math.round(parsedPortionG * 10) / 10
      : effectiveYield && ratio > 0
        ? Math.round(effectiveYield * ratio * 10) / 10
        : undefined;

  const kcalPer100g =
    effectiveYield && effectiveYield > 0
      ? Math.round((meal.totalKcal * 100) / effectiveYield)
      : undefined;

  async function maybePersistBatchMetadata() {
    const shouldSaveYield = saveUpdatedYield && yieldChanged && effectiveYield !== undefined;
    const servingsChanged =
      mode === 'servings' &&
      Number.isFinite(parsedTotalServings) &&
      parsedTotalServings >= 1 &&
      parsedTotalServings !== (meal.defaultServings ?? 1);
    if (!shouldSaveYield && !servingsChanged) return meal;

    const updated: SavedMeal = {
      ...meal,
      yieldGrams: shouldSaveYield ? effectiveYield : meal.yieldGrams,
      defaultServings: servingsChanged
        ? Math.round(parsedTotalServings * 10) / 10
        : meal.defaultServings,
      updatedAt: Date.now(),
    };
    await saveMealTemplate(updated);
    return updated;
  }

  async function handleLogPortion(e: React.FormEvent) {
    e.preventDefault();
    if (ratio <= 0 || submitting) return;
    setSubmitting(true);
    try {
      await maybePersistBatchMetadata();
      await logMealEntry(previewEntry);
      onLogged(previewEntry);
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleWeighOnScale() {
    if (!onWeighOnScale || !effectiveYield || effectiveYield <= 0) return;
    const updatedMeal = await maybePersistBatchMetadata();
    const food = savedMealToFoodItem(updatedMeal, effectiveYield);
    if (!food) return;
    onWeighOnScale(food);
    onClose();
  }

  const quickServingDensities = [1, 2, 3, 4, 5, 6];
  if (
    seedServings > 6 &&
    Number.isInteger(seedServings) &&
    !quickServingDensities.includes(seedServings)
  ) {
    quickServingDensities.push(seedServings);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/65 p-3 backdrop-blur-sm sm:items-center"
      onClick={onClose}
    >
      <form
        onSubmit={handleLogPortion}
        className="glass-pane w-full max-w-md max-h-[88dvh] overflow-y-auto space-y-3 rounded-[20px] p-4"
        style={{ background: 'var(--glass-modal-bg)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold">{meal.name}</h3>
            <p className="font-mono text-[11px]" style={{ color: 'var(--glass-muted)' }}>
              Full batch: {meal.totalKcal} kcal · P{meal.proteinG} C{meal.carbsG} F{meal.fatG}
              {savedYield ? ` · ${savedYield}g` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="glass-btn shrink-0 rounded-xl p-2"
            aria-label="Close split portion modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div
          className="grid grid-cols-3 rounded-xl p-1 text-xs"
          style={{ background: 'var(--glass-pill-bg)', border: '1px solid var(--glass-divider)' }}
        >
          {(
            [
              ['servings', 'Servings (1/N)', Utensils],
              ['grams', 'Weight (g)', Scale],
              ['percent', 'Percent (%)', Percent],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMode(id)}
              className="flex items-center justify-center gap-1 rounded-lg py-2.5 font-medium transition"
              style={
                mode === id
                  ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                  : { color: 'var(--glass-muted)' }
              }
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        {/* Servings Mode */}
        {mode === 'servings' && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1.5">
              {quickServingDensities.map((denom) => {
                const active =
                  Number(servingsTaken) === 1 && Number(totalServings) === denom;
                return (
                  <button
                    key={denom}
                    type="button"
                    onClick={() => {
                      setServingsTaken('1');
                      setTotalServings(String(denom));
                    }}
                    className="rounded-xl px-3 py-2 font-mono text-xs font-medium transition"
                    style={
                      active
                        ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                        : {
                            background: 'var(--glass-pill-bg)',
                            border: '1px solid var(--glass-divider)',
                            color: 'var(--glass-text)',
                          }
                    }
                  >
                    {denom === 1 ? 'Full (1/1)' : `1/${denom}`}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  Portions Taken
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="1"
                  value={servingsTaken}
                  onChange={(e) => setServingsTaken(sanitizeNumericInput(e.target.value))}
                  className="glass-input mt-0.5 w-full rounded-xl px-2.5 py-1.5 font-mono text-xs"
                />
              </div>
              <div>
                <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  Total Batch Servings
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="1"
                  value={totalServings}
                  onChange={(e) => setTotalServings(sanitizeNumericInput(e.target.value))}
                  className="glass-input mt-0.5 w-full rounded-xl px-2.5 py-1.5 font-mono text-xs"
                />
              </div>
            </div>
          </div>
        )}

        {/* Weight Mode */}
        {mode === 'grams' && (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="flex items-center justify-between gap-1">
                  <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                    Portion (g)
                  </label>
                  {hasLiveScale && (
                    <button
                      type="button"
                      onClick={() =>
                        setPortionGramsInput(
                          String(Math.round((liveScaleWeightG ?? 0) * 10) / 10),
                        )
                      }
                      className="text-[10px] font-medium hover:underline"
                      style={{ color: 'var(--ring-cal)' }}
                    >
                      Scale {liveScaleWeightG?.toFixed(1)}g
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="e.g. 312"
                  value={portionGramsInput}
                  onChange={(e) => setPortionGramsInput(sanitizeNumericInput(e.target.value))}
                  className="glass-input mt-0.5 w-full rounded-xl px-2.5 py-1.5 font-mono text-xs"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-1">
                  <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                    Cooked Yield (g)
                  </label>
                  {hasLiveScale && (
                    <button
                      type="button"
                      onClick={() =>
                        setYieldGramsInput(
                          String(Math.round((liveScaleWeightG ?? 0) * 10) / 10),
                        )
                      }
                      className="text-[10px] font-medium hover:underline"
                      style={{ color: 'var(--ring-pro)' }}
                    >
                      Set = Scale
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="Total pot g"
                  value={yieldGramsInput}
                  onChange={(e) => setYieldGramsInput(sanitizeNumericInput(e.target.value))}
                  className="glass-input mt-0.5 w-full rounded-xl px-2.5 py-1.5 font-mono text-xs"
                />
              </div>
            </div>

            {!effectiveYield && (
              <p className="text-[11px]" style={{ color: 'var(--ring-carb)' }}>
                Enter total cooked batch weight (or weigh the finished pot on your scale) to
                calculate per-gram nutrition.
              </p>
            )}

            {yieldChanged && effectiveYield && (
              <label
                className="flex cursor-pointer items-center gap-2 text-[11px]"
                style={{ color: 'var(--glass-muted)' }}
              >
                <input
                  type="checkbox"
                  checked={saveUpdatedYield}
                  onChange={(e) => setSaveUpdatedYield(e.target.checked)}
                />
                <span>Save updated cooked yield ({effectiveYield}g) to this meal</span>
              </label>
            )}
          </div>
        )}

        {/* Percent Mode */}
        {mode === 'percent' && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1.5">
              {[25, 33, 50, 75, 100].map((pct) => {
                const active = parseNumericInput(percentInput) === pct;
                return (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setPercentInput(String(pct))}
                    className="rounded-xl px-3 py-2 font-mono text-xs font-medium transition"
                    style={
                      active
                        ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                        : {
                            background: 'var(--glass-pill-bg)',
                            border: '1px solid var(--glass-divider)',
                            color: 'var(--glass-text)',
                          }
                    }
                  >
                    {pct}%
                  </button>
                );
              })}
            </div>
            <div>
              <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                Batch Percentage (%)
              </label>
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder="50"
                value={percentInput}
                onChange={(e) => setPercentInput(sanitizeNumericInput(e.target.value))}
                className="glass-input mt-0.5 w-full rounded-xl px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
          </div>
        )}

        {/* Scaled Nutrition Live Preview */}
        <div
          className="space-y-2 rounded-xl p-3"
          style={{
            background: 'var(--glass-pill-bg)',
            border: '1px solid var(--glass-divider)',
          }}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium">
              Portion Preview ({Math.round(ratio * 1000) / 10}%)
              {estimatedPortionG ? ` · ${estimatedPortionG}g` : ''}
            </span>
            {kcalPer100g !== undefined && (
              <span className="font-mono text-[11px]" style={{ color: 'var(--ring-pro)' }}>
                {kcalPer100g} kcal/100g
              </span>
            )}
          </div>

          <div className="grid grid-cols-4 gap-1.5 text-center text-xs">
            <div>
              <div className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                Calories
              </div>
              <div className="font-mono text-sm font-bold" style={{ color: 'var(--ring-cal)' }}>
                {previewEntry.totalKcal}
              </div>
            </div>
            <div>
              <div className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                Protein
              </div>
              <div className="font-mono text-sm font-bold" style={{ color: 'var(--ring-pro)' }}>
                {previewEntry.proteinG}g
              </div>
            </div>
            <div>
              <div className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                Carbs
              </div>
              <div className="font-mono text-sm font-bold" style={{ color: 'var(--ring-carb)' }}>
                {previewEntry.carbsG}g
              </div>
            </div>
            <div>
              <div className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                Fat
              </div>
              <div className="font-mono text-sm font-bold" style={{ color: 'var(--ring-fat)' }}>
                {previewEntry.fatG}g
              </div>
            </div>
          </div>
        </div>

        {/* Target Meal Type & Date */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
              Meal Type
            </label>
            <select
              value={mealType}
              onChange={(e) => setMealType(e.target.value as MealType)}
              className="glass-input mt-0.5 w-full rounded-xl px-2.5 py-1.5 text-xs"
            >
              <option value="breakfast">Breakfast</option>
              <option value="lunch">Lunch</option>
              <option value="dinner">Dinner</option>
              <option value="snack">Snack</option>
            </select>
          </div>
          <div>
            <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
              Date
            </label>
            <input
              type="date"
              value={dateKey}
              onChange={(e) => setDateKey(e.target.value)}
              className="glass-input mt-0.5 w-full rounded-xl px-2.5 py-1.5 font-mono text-xs"
            />
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {onWeighOnScale && effectiveYield && effectiveYield > 0 && (
            <button
              type="button"
              onClick={handleWeighOnScale}
              className="glass-btn mr-auto flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-medium"
              style={{ color: 'var(--ring-pro)' }}
            >
              <Scale className="h-4 w-4" />
              Weigh on Scale
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="glass-btn rounded-xl px-3.5 py-2.5 text-xs font-medium"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={ratio <= 0 || submitting}
            className="glass-cta flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-semibold disabled:opacity-45"
          >
            <Check className="h-4 w-4" />
            Log Portion
          </button>
        </div>
      </form>
    </div>
  );
}
