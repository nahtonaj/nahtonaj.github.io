import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { checkMacroConsistency } from '../domain/macroRepair';
import {
  numberToInputString,
  parseNumericInput,
  sanitizeNumericInput,
} from '../domain/numberInput';
import { NUTRIENT_FIELDS, hasAnyDetails } from '../domain/nutrients';
import {
  getFoodBaseUnit,
  normalizeNutritionToPer100,
  scaleNutritionFromPer100,
} from '../domain/units';
import type { BaseUnit, DetailedNutrients, FoodItem } from '../domain/types';

type NutritionEntryBasis = 'serving' | 'per100';

function convertScaledNumericString(raw: string, scale: number, decimals: 0 | 1 | 2): string {
  if (raw.trim() === '') return '';
  const n = parseNumericInput(raw);
  if (n === null) return raw;
  const mult = decimals === 0 ? 1 : decimals === 1 ? 10 : 100;
  return String(Math.round(n * scale * mult) / mult);
}

interface FoodEditorModalProps {
  initialFood: FoodItem;
  onSave: (food: FoodItem) => Promise<void> | void;
  onClose: () => void;
}

export function FoodEditorModal({ initialFood, onSave, onClose }: FoodEditorModalProps) {
  const isNewBlankFood = initialFood.name.trim() === '';
  const hasInitialServing = Boolean(initialFood.servingGrams && initialFood.servingGrams > 0);
  const initialBasis: NutritionEntryBasis = isNewBlankFood || hasInitialServing ? 'serving' : 'per100';
  const initialScaled =
    !isNewBlankFood && hasInitialServing
      ? scaleNutritionFromPer100(initialFood, initialFood.servingGrams!)
      : null;

  const [name, setName] = useState(initialFood.name);
  const [brand, setBrand] = useState(initialFood.brand ?? '');
  const [barcode, setBarcode] = useState(initialFood.barcode ?? '');
  const [category, setCategory] = useState(initialFood.category);
  const [baseUnit, setBaseUnit] = useState<BaseUnit>(getFoodBaseUnit(initialFood));
  const [servingGrams, setServingGrams] = useState(
    hasInitialServing ? String(initialFood.servingGrams) : '',
  );
  const [servingLabel, setServingLabel] = useState(initialFood.servingLabel ?? '');
  const [entryBasis, setEntryBasis] = useState<NutritionEntryBasis>(initialBasis);
  const [kcal, setKcal] = useState(
    numberToInputString(initialScaled ? initialScaled.kcal : initialFood.kcalPer100g, {
      blankIfZero: isNewBlankFood,
    }),
  );
  const [protein, setProtein] = useState(
    numberToInputString(initialScaled ? initialScaled.protein : initialFood.protein100g, {
      blankIfZero: isNewBlankFood,
    }),
  );
  const [carbs, setCarbs] = useState(
    numberToInputString(initialScaled ? initialScaled.carbs : initialFood.carbs100g, {
      blankIfZero: isNewBlankFood,
    }),
  );
  const [fat, setFat] = useState(
    numberToInputString(initialScaled ? initialScaled.fat : initialFood.fat100g, {
      blankIfZero: isNewBlankFood,
    }),
  );
  const [showMicros, setShowMicros] = useState(false);
  const [micros, setMicros] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    const sourceDetails = initialScaled ? initialScaled.details : initialFood.details;
    if (sourceDetails) {
      for (const f of NUTRIENT_FIELDS) {
        const val = sourceDetails[f.key];
        if (val !== undefined) out[f.key] = String(val);
      }
    }
    return out;
  });

  const parsedSrv = parseNumericInput(servingGrams);
  const activeBasisAmount = entryBasis === 'serving' && parsedSrv && parsedSrv > 0 ? parsedSrv : 100;

  function handleSwitchBasis(nextBasis: NutritionEntryBasis) {
    if (nextBasis === entryBasis) return;
    if (parsedSrv && parsedSrv > 0 && Math.abs(parsedSrv - 100) >= 0.01) {
      const toPer100 = nextBasis === 'per100';
      const scale = toPer100 ? 100 / parsedSrv : parsedSrv / 100;
      setKcal((v) => convertScaledNumericString(v, scale, toPer100 ? 2 : 0));
      setProtein((v) => convertScaledNumericString(v, scale, toPer100 ? 2 : 1));
      setCarbs((v) => convertScaledNumericString(v, scale, toPer100 ? 2 : 1));
      setFat((v) => convertScaledNumericString(v, scale, toPer100 ? 2 : 1));
      setMicros((prev) => {
        const next: Record<string, string> = {};
        for (const [k, val] of Object.entries(prev)) {
          next[k] = convertScaledNumericString(val, scale, toPer100 ? 2 : 1);
        }
        return next;
      });
    }
    setEntryBasis(nextBasis);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;

    const details: DetailedNutrients = {};
    for (const f of NUTRIENT_FIELDS) {
      const raw = micros[f.key];
      if (raw !== undefined) {
        const n = parseNumericInput(raw);
        if (n !== null) details[f.key] = n;
      }
    }

    const rawKcal = Math.max(0, parseNumericInput(kcal) ?? 0);
    const rawP = Math.max(0, parseNumericInput(protein) ?? 0);
    const rawC = Math.max(0, parseNumericInput(carbs) ?? 0);
    const rawF = Math.max(0, parseNumericInput(fat) ?? 0);
    const normalized = normalizeNutritionToPer100(
      {
        kcal: rawKcal,
        protein: rawP,
        carbs: rawC,
        fat: rawF,
        details: hasAnyDetails(details) ? details : undefined,
      },
      activeBasisAmount,
    );

    await onSave({
      ...initialFood,
      name: name.trim(),
      brand: brand.trim() || undefined,
      barcode: barcode.trim() || undefined,
      category: category.trim() || 'Custom',
      baseUnit,
      servingGrams: parsedSrv && parsedSrv > 0 ? Math.round(parsedSrv * 10) / 10 : undefined,
      servingLabel: servingLabel.trim() || undefined,
      kcalPer100g: normalized.kcalPer100g,
      protein100g: normalized.protein100g,
      carbs100g: normalized.carbs100g,
      fat100g: normalized.fat100g,
      macroWarning: checkMacroConsistency(
        normalized.kcalPer100g,
        normalized.protein100g,
        normalized.carbs100g,
        normalized.fat100g,
      ),
      details: normalized.details,
    });
    onClose();
  }

  const rawKcalVal = Math.max(0, parseNumericInput(kcal) ?? 0);
  const rawPVal = Math.max(0, parseNumericInput(protein) ?? 0);
  const rawCVal = Math.max(0, parseNumericInput(carbs) ?? 0);
  const rawFVal = Math.max(0, parseNumericInput(fat) ?? 0);
  const hasAnyMacro = rawKcalVal > 0 || rawPVal > 0 || rawCVal > 0 || rawFVal > 0;
  const showConversionPreview =
    Boolean(parsedSrv && parsedSrv > 0 && Math.abs(parsedSrv - 100) >= 0.1) && hasAnyMacro;
  const livePreviewNorm =
    showConversionPreview && entryBasis === 'serving' && parsedSrv
      ? normalizeNutritionToPer100(
          { kcal: rawKcalVal, protein: rawPVal, carbs: rawCVal, fat: rawFVal },
          parsedSrv,
        )
      : null;
  const livePreviewScaled =
    showConversionPreview && entryBasis === 'per100' && parsedSrv
      ? scaleNutritionFromPer100(
          {
            kcalPer100g: rawKcalVal,
            protein100g: rawPVal,
            carbs100g: rawCVal,
            fat100g: rawFVal,
          },
          parsedSrv,
        )
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/65 p-3 backdrop-blur-sm sm:items-center"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        className="glass-pane w-full max-w-md max-h-[88dvh] overflow-y-auto space-y-3 rounded-[20px] p-4"
        style={{ background: 'var(--glass-modal-bg)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{isNewBlankFood ? 'New Food' : 'Edit Food'}</h3>
          <div className="flex items-center gap-1.5">
            <div
              className="inline-flex rounded-lg p-0.5 text-[11px]"
              style={{ background: 'var(--glass-pill-bg)' }}
            >
              {(['g', 'ml'] as const).map((u) => (
                <button
                  key={u}
                  type="button"
                  aria-label={u === 'g' ? 'Unit grams' : 'Unit milliliters'}
                  onClick={() => setBaseUnit(u)}
                  className="rounded-md px-2 py-1 font-mono font-medium"
                  style={
                    baseUnit === u
                      ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                      : { color: 'var(--glass-muted)' }
                  }
                >
                  {u}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="glass-btn rounded-lg p-1"
              aria-label="Close food editor"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <input
          type="text"
          required
          placeholder="Food name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="glass-input w-full rounded-xl px-3 py-2 text-xs"
        />

        <div className="grid grid-cols-3 gap-2">
          <input
            type="text"
            placeholder="Brand"
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
          />
          <input
            type="text"
            inputMode="numeric"
            placeholder="Barcode"
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            className="glass-input rounded-xl px-2.5 py-1.5 font-mono text-xs"
          />
          <input
            type="text"
            placeholder="Category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder={`Serving size (${baseUnit})`}
            value={servingGrams}
            onChange={(e) => setServingGrams(sanitizeNumericInput(e.target.value))}
            className="glass-input rounded-xl px-2.5 py-1.5 font-mono text-xs"
          />
          <input
            type="text"
            placeholder={`Serving label (e.g. 1 bottle 414${baseUnit})`}
            value={servingLabel}
            onChange={(e) => setServingLabel(e.target.value)}
            className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
          />
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span style={{ color: 'var(--glass-muted)' }}>Values entered</span>
          <div
            className="inline-flex rounded-lg p-0.5"
            style={{ background: 'var(--glass-pill-bg)' }}
          >
            <button
              type="button"
              onClick={() => handleSwitchBasis('serving')}
              className="rounded-md px-2.5 py-1 font-mono font-medium transition"
              style={
                entryBasis === 'serving'
                  ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                  : { color: 'var(--glass-muted)' }
              }
            >
              Per serving ({parsedSrv && parsedSrv > 0 ? parsedSrv : 100}
              {baseUnit})
            </button>
            <button
              type="button"
              onClick={() => handleSwitchBasis('per100')}
              className="rounded-md px-2.5 py-1 font-mono font-medium transition"
              style={
                entryBasis === 'per100'
                  ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                  : { color: 'var(--glass-muted)' }
              }
            >
              Per 100{baseUnit}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-2">
          <div>
            <label className="text-[11px]" style={{ color: 'var(--ring-cal)' }}>
              kcal/{activeBasisAmount}
              {baseUnit}
            </label>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              value={kcal}
              onChange={(e) => setKcal(sanitizeNumericInput(e.target.value))}
              className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
            />
          </div>
          <div>
            <label className="text-[11px]" style={{ color: 'var(--ring-pro)' }}>
              P/{activeBasisAmount}
              {baseUnit}
            </label>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              value={protein}
              onChange={(e) => setProtein(sanitizeNumericInput(e.target.value))}
              className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
            />
          </div>
          <div>
            <label className="text-[11px]" style={{ color: 'var(--ring-carb)' }}>
              C/{activeBasisAmount}
              {baseUnit}
            </label>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              value={carbs}
              onChange={(e) => setCarbs(sanitizeNumericInput(e.target.value))}
              className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
            />
          </div>
          <div>
            <label className="text-[11px]" style={{ color: 'var(--ring-fat)' }}>
              F/{activeBasisAmount}
              {baseUnit}
            </label>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              value={fat}
              onChange={(e) => setFat(sanitizeNumericInput(e.target.value))}
              className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
            />
          </div>
        </div>

        {livePreviewNorm && (
          <div className="font-mono text-[11px]" style={{ color: 'var(--glass-muted)' }}>
            Normalized: {Math.round(livePreviewNorm.kcalPer100g * 10) / 10} kcal/100{baseUnit} · P
            {Math.round(livePreviewNorm.protein100g * 10) / 10} C
            {Math.round(livePreviewNorm.carbs100g * 10) / 10} F
            {Math.round(livePreviewNorm.fat100g * 10) / 10}
          </div>
        )}
        {livePreviewScaled && parsedSrv && (
          <div className="font-mono text-[11px]" style={{ color: 'var(--ring-pro)' }}>
            Per serving ({parsedSrv}
            {baseUnit}): {livePreviewScaled.kcal} kcal · P{livePreviewScaled.protein}g C
            {livePreviewScaled.carbs}g F{livePreviewScaled.fat}g
          </div>
        )}

        <button
          type="button"
          onClick={() => setShowMicros((v) => !v)}
          className="text-xs underline"
          style={{ color: 'var(--ring-pro)' }}
        >
          {showMicros
            ? 'Hide Fiber, Fats, Minerals & Vitamins'
            : `+ Edit Fiber, Fats, Minerals & Vitamins (per ${activeBasisAmount}${baseUnit})`}
        </button>

        {showMicros && (
          <div
            className="grid grid-cols-3 gap-1.5 rounded-xl p-2.5"
            style={{ border: '1px solid var(--glass-divider)' }}
          >
            {NUTRIENT_FIELDS.map((field) => (
              <input
                key={field.key}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder={`${field.shortLabel} (${field.unit})`}
                value={micros[field.key] ?? ''}
                onChange={(e) =>
                  setMicros((prev) => ({
                    ...prev,
                    [field.key]: sanitizeNumericInput(e.target.value),
                  }))
                }
                className="glass-input rounded-lg px-2 py-1 font-mono text-[10px]"
              />
            ))}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="glass-btn rounded-xl px-3.5 py-2 text-xs"
          >
            Cancel
          </button>
          <button type="submit" className="glass-cta rounded-xl px-4 py-2 text-xs font-semibold">
            Save Food
          </button>
        </div>
      </form>
    </div>
  );
}
