import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  Check,
  Pencil,
  Plus,
  Scale,
  Trash2,
  X,
} from 'lucide-react';
import { parseNumericInput, sanitizeNumericInput } from '../domain/numberInput';
import { scaleDetails } from '../domain/nutrients';
import {
  PORTION_UNITS,
  formatPortion,
  formatUnitLabel,
  getFoodBaseUnit,
  getPresetsForUnit,
  toBaseAmount,
} from '../domain/units';
import type { FoodItem, PortionUnit } from '../domain/types';
import { DetailedNutrientsPanel } from './DetailedNutrientsPanel';

interface FoodPreviewModalProps {
  food: FoodItem;
  isLocalInDb: boolean;
  targetDateLabel?: string;
  onSaveToDb?: (food: FoodItem) => Promise<void> | void;
  onEdit?: (food: FoodItem) => void;
  onDelete?: (food: FoodItem) => Promise<void> | void;
  onWeighOnScale?: (food: FoodItem) => void;
  onLogToToday?: (
    food: FoodItem,
    grams: number,
    meta?: { amount: number; unit: PortionUnit },
  ) => Promise<void> | void;
  onClose: () => void;
}

function sourceBadgeLabel(source: FoodItem['source']): string {
  switch (source) {
    case 'usda':
      return 'USDA Core';
    case 'usda_fdc':
      return 'USDA FDC';
    case 'openfoodfacts':
      return 'Open Food Facts';
    case 'gemini':
      return 'AI';
    case 'custom':
      return 'Custom';
  }
}

export function FoodPreviewModal({
  food,
  isLocalInDb,
  targetDateLabel = 'Today',
  onSaveToDb,
  onEdit,
  onDelete,
  onWeighOnScale,
  onLogToToday,
  onClose,
}: FoodPreviewModalProps) {
  const baseUnit = getFoodBaseUnit(food);
  const [unit, setUnit] = useState<PortionUnit>(baseUnit);
  const [gramsInput, setGramsInput] = useState(() =>
    food.servingGrams && food.servingGrams > 0 ? String(food.servingGrams) : '100',
  );
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    const nextBase = getFoodBaseUnit(food);
    setUnit(nextBase);
    setGramsInput(
      food.servingGrams && food.servingGrams > 0 ? String(food.servingGrams) : '100',
    );
  }, [food.id, food.servingGrams, food.baseUnit, food.servingLabel]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const parsedAmount = parseNumericInput(gramsInput);
  const defaultForUnit =
    unit === 'serving' || unit === 'cup' || unit === 'tbsp' || unit === 'tsp'
      ? 1
      : unit === 'oz'
        ? 4
        : unit === 'fl_oz'
          ? 12
          : 100;
  const displayAmount = parsedAmount !== null && parsedAmount > 0 ? parsedAmount : defaultForUnit;
  const grams = toBaseAmount(displayAmount, unit, food.servingGrams);
  const factor = grams / 100;
  const presets = getPresetsForUnit(unit);

  const scaledKcal = Math.round(food.kcalPer100g * factor);
  const scaledP = Math.round(food.protein100g * factor * 10) / 10;
  const scaledC = Math.round(food.carbs100g * factor * 10) / 10;
  const scaledF = Math.round(food.fat100g * factor * 10) / 10;
  const scaledDetails = scaleDetails(food.details, factor);

  const pKcal = scaledP * 4;
  const cKcal = scaledC * 4;
  const fKcal = scaledF * 9;
  const macroSum = pKcal + cKcal + fKcal;
  const pPct = macroSum > 0 ? Math.round((pKcal / macroSum) * 100) : 0;
  const cPct = macroSum > 0 ? Math.round((cKcal / macroSum) * 100) : 0;
  const fPct = macroSum > 0 ? Math.max(0, 100 - pPct - cPct) : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/65 p-3 backdrop-blur-sm sm:items-center"
      onClick={onClose}
    >
      <div
        className="glass-pane w-full max-w-md max-h-[88dvh] overflow-y-auto space-y-3 rounded-[20px] p-4"
        style={{ background: 'var(--glass-modal-bg)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold leading-snug">{food.name}</h3>
            <div
              className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]"
              style={{ color: 'var(--glass-muted)' }}
            >
              <span
                className="rounded px-1.5 py-0.5 uppercase font-medium"
                style={{ background: 'var(--glass-pill-bg)', color: 'var(--ring-pro)' }}
              >
                {sourceBadgeLabel(food.source)}
              </span>
              {food.brand && <span>{food.brand}</span>}
              <span>· {food.category}</span>
              {food.servingLabel && <span>· {food.servingLabel}</span>}
              {food.barcode && <span className="font-mono">· #{food.barcode}</span>}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="glass-btn shrink-0 rounded-xl p-2"
            aria-label="Close food preview"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Portion Weight Previewer */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1">
            {food.servingGrams && food.servingGrams > 0 && (
              <button
                type="button"
                onClick={() => {
                  setUnit(baseUnit);
                  setGramsInput(String(food.servingGrams));
                }}
                className="rounded-xl px-3 py-1.5 font-mono text-xs transition"
                style={
                  unit === baseUnit && parsedAmount === food.servingGrams
                    ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                    : {
                        background: 'var(--glass-pill-bg)',
                        border: '1px solid var(--glass-divider)',
                        color: 'var(--ring-pro)',
                      }
                }
              >
                1 srv ({formatPortion(food.servingGrams, baseUnit)})
              </button>
            )}
            {presets.map((val) => {
              const active = parsedAmount === val;
              return (
                <button
                  key={val}
                  type="button"
                  onClick={() => setGramsInput(String(val))}
                  className="rounded-xl px-3 py-1.5 font-mono text-xs transition"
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
                  {formatPortion(val, unit)}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-1">
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder={String(defaultForUnit)}
              value={gramsInput}
              onChange={(e) => setGramsInput(sanitizeNumericInput(e.target.value))}
              className="glass-input w-16 rounded-lg px-2 py-1 text-right font-mono text-xs"
            />
            <select
              aria-label="Preview unit"
              value={unit}
              onChange={(e) => {
                const nextUnit = e.target.value as PortionUnit;
                setUnit(nextUnit);
                if (nextUnit === 'serving' || nextUnit === 'cup' || nextUnit === 'tbsp' || nextUnit === 'tsp') {
                  setGramsInput('1');
                } else if (nextUnit === 'fl_oz') {
                  setGramsInput('12');
                } else if (nextUnit === 'oz') {
                  setGramsInput('4');
                }
              }}
              className="glass-input rounded-lg px-1.5 py-1 font-mono text-xs font-medium"
            >
              {PORTION_UNITS.map((u) => (
                <option key={u.id} value={u.id}>
                  {formatUnitLabel(u.id)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Macros + P/C/F Split Bar */}
        <div
          className="space-y-2 rounded-xl p-3"
          style={{
            background: 'var(--glass-pill-bg)',
            border: '1px solid var(--glass-divider)',
          }}
        >
          <div className="grid grid-cols-4 gap-1.5 text-center text-xs">
            <div>
              <div className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                Calories
              </div>
              <div className="font-mono text-base font-bold" style={{ color: 'var(--ring-cal)' }}>
                {scaledKcal}
              </div>
            </div>
            <div>
              <div className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                Protein
              </div>
              <div className="font-mono text-base font-bold" style={{ color: 'var(--ring-pro)' }}>
                {scaledP}g
              </div>
            </div>
            <div>
              <div className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                Carbs
              </div>
              <div className="font-mono text-base font-bold" style={{ color: 'var(--ring-carb)' }}>
                {scaledC}g
              </div>
            </div>
            <div>
              <div className="text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                Fat
              </div>
              <div className="font-mono text-base font-bold" style={{ color: 'var(--ring-fat)' }}>
                {scaledF}g
              </div>
            </div>
          </div>

          {macroSum > 0 && (
            <div className="space-y-1">
              <div
                className="flex h-1.5 w-full overflow-hidden rounded-full"
                style={{ background: 'var(--ring-track)' }}
              >
                <div style={{ width: `${pPct}%`, background: 'var(--ring-pro)' }} />
                <div style={{ width: `${cPct}%`, background: 'var(--ring-carb)' }} />
                <div style={{ width: `${fPct}%`, background: 'var(--ring-fat)' }} />
              </div>
              <div
                className="flex justify-between font-mono text-[10px]"
                style={{ color: 'var(--glass-muted)' }}
              >
                <span>P {pPct}%</span>
                <span>C {cPct}%</span>
                <span>F {fPct}%</span>
              </div>
            </div>
          )}

          {food.macroWarning && (
            <div className="flex items-center gap-1.5 text-[11px] text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{food.macroWarning}</span>
            </div>
          )}
        </div>

        {/* Full Micronutrients Breakdown */}
        <DetailedNutrientsPanel details={scaledDetails} showDailyRefs />

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
          {!isLocalInDb && onSaveToDb && (
            <button
              type="button"
              onClick={async () => {
                await onSaveToDb(food);
                setSavedNotice(true);
              }}
              className="glass-btn flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-medium"
              style={{ color: 'var(--ring-cal)' }}
            >
              {savedNotice ? <Check className="h-4 w-4" /> : <Bookmark className="h-4 w-4" />}
              {savedNotice ? 'Saved to DB' : 'Save to DB'}
            </button>
          )}
          {onWeighOnScale && (
            <button
              type="button"
              onClick={() => {
                onWeighOnScale(food);
                onClose();
              }}
              className="glass-btn flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-medium"
              style={{ color: 'var(--ring-pro)' }}
            >
              <Scale className="h-4 w-4" />
              Weigh
            </button>
          )}
          {onEdit && (
            <button
              type="button"
              onClick={() => {
                onEdit(food);
                onClose();
              }}
              className="glass-btn flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-medium"
            >
              <Pencil className="h-4 w-4" />
              Edit
            </button>
          )}
          {isLocalInDb && onDelete && (
            <button
              type="button"
              title="Delete food"
              onClick={async () => {
                await onDelete(food);
                onClose();
              }}
              className="glass-btn rounded-xl p-2.5 text-rose-400"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
          {onLogToToday && (
            <button
              type="button"
              onClick={async () => {
                await onLogToToday(food, grams, { amount: displayAmount, unit });
                onClose();
              }}
              className="glass-cta ml-auto flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-semibold"
            >
              <Plus className="h-4 w-4" />
              Log to {targetDateLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
