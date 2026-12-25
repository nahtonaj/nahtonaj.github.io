import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { getLocalDateKey, safeRandomId } from '../data/db';
import {
  numberToInputString,
  parseNumericInput,
  sanitizeNumericInput,
} from '../domain/numberInput';
import { scaleDetails, sumDetails } from '../domain/nutrients';
import { getSavedMealYieldGrams } from '../domain/savedMealPortion';
import { fromBaseAmount, getFoodBaseUnit } from '../domain/units';
import type {
  FoodItem,
  MealEntry,
  MealEntryComponent,
  MealType,
  PortionUnit,
  SavedMeal,
} from '../domain/types';
import { FoodPicker } from './FoodPicker';

interface MealEditorModalProps {
  mode: 'entry' | 'saved';
  initialEntry?: MealEntry;
  initialSaved?: SavedMeal;
  onSaveEntry?: (updated: MealEntry) => Promise<void> | void;
  onSaveSaved?: (saved: SavedMeal) => Promise<void> | void;
  onClose: () => void;
}

export function MealEditorModal({
  mode,
  initialEntry,
  initialSaved,
  onSaveEntry,
  onSaveSaved,
  onClose,
}: MealEditorModalProps) {
  const seedTitle =
    mode === 'entry' ? (initialEntry?.title ?? '') : (initialSaved?.name ?? '');
  const seedMealType: MealType =
    mode === 'entry'
      ? (initialEntry?.mealType ?? 'lunch')
      : (initialSaved?.defaultMealType ?? 'lunch');
  const seedComponents: MealEntryComponent[] =
    mode === 'entry'
      ? (initialEntry?.components ?? [])
      : (initialSaved?.components ?? []);

  const isNewBlank = !initialEntry && !initialSaved;
  const [title, setTitle] = useState(seedTitle);
  const [mealType, setMealType] = useState<MealType>(seedMealType);
  const [dateKey, setDateKey] = useState(initialEntry?.dateKey ?? getLocalDateKey());
  const [kcal, setKcal] = useState(
    numberToInputString(
      mode === 'entry' ? initialEntry?.totalKcal : initialSaved?.totalKcal,
      { blankIfZero: isNewBlank },
    ),
  );
  const [proteinG, setProteinG] = useState(
    numberToInputString(
      mode === 'entry' ? initialEntry?.proteinG : initialSaved?.proteinG,
      { blankIfZero: isNewBlank },
    ),
  );
  const [carbsG, setCarbsG] = useState(
    numberToInputString(
      mode === 'entry' ? initialEntry?.carbsG : initialSaved?.carbsG,
      { blankIfZero: isNewBlank },
    ),
  );
  const [fatG, setFatG] = useState(
    numberToInputString(
      mode === 'entry' ? initialEntry?.fatG : initialSaved?.fatG,
      { blankIfZero: isNewBlank },
    ),
  );
  const [notes, setNotes] = useState(
    mode === 'entry' ? (initialEntry?.notes ?? '') : (initialSaved?.notes ?? ''),
  );
  const seedYield = mode === 'saved' ? getSavedMealYieldGrams(initialSaved) : undefined;
  const [yieldGrams, setYieldGrams] = useState(seedYield ? String(seedYield) : '');
  const [defaultServings, setDefaultServings] = useState(
    String(initialSaved?.defaultServings && initialSaved.defaultServings >= 1 ? initialSaved.defaultServings : 1),
  );
  const [components, setComponents] = useState<MealEntryComponent[]>(seedComponents);
  const baseComponentRef = useRef<Map<string, MealEntryComponent>>(
    new Map(seedComponents.map((c) => [c.id, c])),
  );
  const [componentGramInputs, setComponentGramInputs] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const c of seedComponents) {
      out[c.id] = numberToInputString(c.grams, { blankIfZero: true });
    }
    return out;
  });
  const [showAddIngredient, setShowAddIngredient] = useState(false);
  const [newIngGrams, setNewIngGrams] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function syncTotalsFromComponents(nextComps: MealEntryComponent[]) {
    if (nextComps.length === 0) return;
    const sumKcal = nextComps.reduce((s, c) => s + c.kcal, 0);
    const sumP = nextComps.reduce((s, c) => s + c.proteinG, 0);
    const sumC = nextComps.reduce((s, c) => s + c.carbsG, 0);
    const sumF = nextComps.reduce((s, c) => s + c.fatG, 0);
    setKcal(String(Math.round(sumKcal)));
    setProteinG(String(Math.round(sumP * 10) / 10));
    setCarbsG(String(Math.round(sumC * 10) / 10));
    setFatG(String(Math.round(sumF * 10) / 10));
  }

  function handleComponentGramChange(idx: number, rawGrams: string) {
    const targetComp = components[idx];
    if (!targetComp) return;
    const clean = sanitizeNumericInput(rawGrams);
    setComponentGramInputs((prev) => ({ ...prev, [targetComp.id]: clean }));

    const val = parseNumericInput(clean);
    if (clean === '' || val === null) {
      return;
    }

    const baseComp = baseComponentRef.current.get(targetComp.id) ?? targetComp;
    if (baseComp.grams > 0 && !baseComponentRef.current.has(targetComp.id)) {
      baseComponentRef.current.set(targetComp.id, baseComp);
    }
    const baseG = baseComp.grams > 0 ? baseComp.grams : 100;
    const ratio = val / baseG;
    const nextGrams = Math.round(val * 10) / 10;
    const next = components.map((c, i) => {
      if (i !== idx) return c;
      const nextAmount =
        c.unit && c.unit !== 'serving'
          ? fromBaseAmount(nextGrams, c.unit)
          : c.unit === 'serving' && baseComp.amount && baseComp.grams > 0
            ? Math.round(baseComp.amount * ratio * 100) / 100
            : nextGrams;
      return {
        ...c,
        grams: nextGrams,
        ...(c.amount !== undefined || c.unit !== undefined ? { amount: nextAmount } : {}),
        kcal: Math.round(baseComp.kcal * ratio),
        proteinG: Math.round(baseComp.proteinG * ratio * 10) / 10,
        carbsG: Math.round(baseComp.carbsG * ratio * 10) / 10,
        fatG: Math.round(baseComp.fatG * ratio * 10) / 10,
        details: scaleDetails(baseComp.details, ratio),
      };
    });
    setComponents(next);
    syncTotalsFromComponents(next);
  }

  function handleRemoveComponent(idx: number) {
    const removed = components[idx];
    const next = components.filter((_, i) => i !== idx);
    if (removed) {
      baseComponentRef.current.delete(removed.id);
      setComponentGramInputs((prev) => {
        const copy = { ...prev };
        delete copy[removed.id];
        return copy;
      });
    }
    setComponents(next);
    if (next.length > 0) {
      syncTotalsFromComponents(next);
    }
  }

  function handleAddIngredientFood(
    food: FoodItem,
    gramsOverride?: number,
    meta?: { amount: number; unit: PortionUnit },
  ) {
    const parsedNew = parseNumericInput(newIngGrams);
    const g = Math.max(
      0.1,
      gramsOverride ?? (parsedNew && parsedNew > 0 ? parsedNew : food.servingGrams || 100),
    );
    const factor = g / 100;
    const roundedG = Math.round(g * 10) / 10;
    const chosenUnit: PortionUnit = meta?.unit ?? getFoodBaseUnit(food);
    const chosenAmount = meta?.amount ?? roundedG;
    const added: MealEntryComponent = {
      id: safeRandomId(),
      label: food.name,
      foodItemId: food.id,
      grams: roundedG,
      ...(meta ? { unit: chosenUnit, amount: Math.round(chosenAmount * 100) / 100 } : {}),
      kcal: Math.round(food.kcalPer100g * factor),
      proteinG: Math.round(food.protein100g * factor * 10) / 10,
      carbsG: Math.round(food.carbs100g * factor * 10) / 10,
      fatG: Math.round(food.fat100g * factor * 10) / 10,
      details: scaleDetails(food.details, factor),
      source: food.source,
    };
    baseComponentRef.current.set(added.id, added);
    setComponentGramInputs((prev) => ({ ...prev, [added.id]: String(roundedG) }));
    const next = [...components, added];
    setComponents(next);
    syncTotalsFromComponents(next);
    setNewIngGrams('');
    setShowAddIngredient(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanTitle = title.trim() || 'Custom Meal';
    const finalizedComponents = components.map((c) => {
      const draft = componentGramInputs[c.id];
      if (draft === '') {
        return {
          ...c,
          grams: 0,
          kcal: 0,
          proteinG: 0,
          carbsG: 0,
          fatG: 0,
          details: undefined,
        };
      }
      return c;
    });
    const cleanKcal = Math.max(0, Math.round(parseNumericInput(kcal) ?? 0));
    const cleanP = Math.max(0, Math.round((parseNumericInput(proteinG) ?? 0) * 10) / 10);
    const cleanC = Math.max(0, Math.round((parseNumericInput(carbsG) ?? 0) * 10) / 10);
    const cleanF = Math.max(0, Math.round((parseNumericInput(fatG) ?? 0) * 10) / 10);
    const mergedDetails =
      finalizedComponents.length > 0
        ? sumDetails(finalizedComponents.map((c) => c.details))
        : mode === 'entry'
          ? initialEntry?.details
          : initialSaved?.details;

    if (mode === 'entry' && initialEntry && onSaveEntry) {
      await onSaveEntry({
        ...initialEntry,
        title: cleanTitle,
        mealType,
        dateKey: dateKey || initialEntry.dateKey,
        totalKcal: cleanKcal,
        proteinG: cleanP,
        carbsG: cleanC,
        fatG: cleanF,
        details: mergedDetails,
        components: finalizedComponents,
        notes: notes.trim() || undefined,
      });
    } else if (mode === 'saved' && onSaveSaved) {
      const now = Date.now();
      const parsedYield = parseNumericInput(yieldGrams);
      const parsedServings = parseNumericInput(defaultServings);
      await onSaveSaved({
        id: initialSaved?.id ?? safeRandomId(),
        name: cleanTitle,
        defaultMealType: mealType,
        sourceType: initialSaved?.sourceType ?? 'custom',
        totalKcal: cleanKcal,
        proteinG: cleanP,
        carbsG: cleanC,
        fatG: cleanF,
        details: mergedDetails,
        components: finalizedComponents,
        yieldGrams:
          parsedYield !== null && parsedYield > 0
            ? Math.round(parsedYield * 10) / 10
            : undefined,
        defaultServings:
          parsedServings !== null && parsedServings >= 1
            ? Math.round(parsedServings * 10) / 10
            : 1,
        notes: notes.trim() || undefined,
        createdAt: initialSaved?.createdAt ?? now,
        updatedAt: now,
      });
    }
    onClose();
  }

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
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">
            {mode === 'entry'
              ? 'Edit Logged Meal'
              : initialSaved
                ? 'Edit Saved Meal'
                : 'New Custom Meal'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="glass-btn rounded-xl p-2"
            aria-label="Close meal editor"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <input
          type="text"
          required
          placeholder="Meal name (e.g. Post-Workout Rice Bowl)"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="glass-input w-full rounded-xl px-3 py-2 text-xs"
        />

        <div className={mode === 'entry' ? 'grid grid-cols-2 gap-2' : ''}>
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
          {mode === 'entry' && (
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
          )}
        </div>

        <div className="grid grid-cols-4 gap-2">
          <div>
            <label className="text-[11px]" style={{ color: 'var(--ring-cal)' }}>
              Calories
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
              Protein (g)
            </label>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              value={proteinG}
              onChange={(e) => setProteinG(sanitizeNumericInput(e.target.value))}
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
              value={carbsG}
              onChange={(e) => setCarbsG(sanitizeNumericInput(e.target.value))}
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
              value={fatG}
              onChange={(e) => setFatG(sanitizeNumericInput(e.target.value))}
              className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
            />
          </div>
        </div>

        {mode === 'saved' && (
          <div
            className="space-y-1.5 rounded-xl p-2.5"
            style={{
              background: 'var(--glass-pill-bg)',
              border: '1px solid var(--glass-divider)',
            }}
          >
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  Total Cooked Yield (g)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="e.g. 1450"
                  value={yieldGrams}
                  onChange={(e) => setYieldGrams(sanitizeNumericInput(e.target.value))}
                  className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
                />
              </div>
              <div>
                <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  Batch Servings
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="1"
                  value={defaultServings}
                  onChange={(e) => setDefaultServings(sanitizeNumericInput(e.target.value))}
                  className="glass-input mt-0.5 w-full rounded-lg px-2 py-1.5 font-mono text-xs"
                />
              </div>
            </div>
            {(() => {
              const yg = Number(yieldGrams);
              const sv = Math.max(1, Number(defaultServings) || 1);
              const totKcal = Number(kcal) || 0;
              if (!Number.isFinite(yg) || yg <= 0) {
                return sv > 1 ? (
                  <div className="font-mono text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                    1 serving (1/{sv}): {Math.round(totKcal / sv)} kcal
                  </div>
                ) : null;
              }
              return (
                <div className="font-mono text-[10px]" style={{ color: 'var(--ring-cal)' }}>
                  {Math.round((totKcal * 100) / yg)} kcal/100g
                  {sv > 1
                    ? ` · 1 serving (${Math.round(yg / sv)}g): ${Math.round(totKcal / sv)} kcal`
                    : ''}
                </div>
              );
            })()}
          </div>
        )}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium" style={{ color: 'var(--glass-muted)' }}>
              Ingredients ({components.length})
              {components.length > 0 ? ' — edit grams to auto-scale' : ''}
            </span>
            <button
              type="button"
              onClick={() => setShowAddIngredient((v) => !v)}
              className="glass-btn flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium"
              style={{ color: 'var(--ring-cal)' }}
            >
              <Plus className="h-3.5 w-3.5" />
              {showAddIngredient ? 'Hide Picker' : 'Add Ingredient'}
            </button>
          </div>

          {showAddIngredient && (() => {
            const parsedNewIng = parseNumericInput(newIngGrams);
            const hasExplicitNewIng = Boolean(parsedNewIng && parsedNewIng > 0);
            return (
              <div className="space-y-2 rounded-xl p-2" style={{ border: '1px solid var(--glass-divider)' }}>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span style={{ color: 'var(--glass-muted)' }}>Amount for added ingredient:</span>
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      aria-label="Ingredient amount"
                      placeholder="Auto"
                      value={newIngGrams}
                      onChange={(e) => setNewIngGrams(sanitizeNumericInput(e.target.value))}
                      className="glass-input w-20 rounded-lg px-2 py-1 text-right font-mono text-xs"
                    />
                    <span style={{ color: 'var(--glass-muted)' }}>g</span>
                  </div>
                </div>
                <FoodPicker
                  grams={hasExplicitNewIng ? parsedNewIng! : 100}
                  hasExplicitAmount={hasExplicitNewIng}
                  onGramsChange={(nextG) => setNewIngGrams(String(nextG))}
                  onSelectFood={handleAddIngredientFood}
                  onCancel={() => setShowAddIngredient(false)}
                />
              </div>
            );
          })()}

          {components.length > 0 && (
            <div className="max-h-40 space-y-1.5 overflow-y-auto pr-0.5">
              {components.map((c, idx) => (
                <div
                  key={`${c.id}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-xs"
                  style={{
                    background: 'var(--glass-pill-bg)',
                    border: '1px solid var(--glass-divider)',
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{c.label}</div>
                    <div className="font-mono text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                      {c.kcal} kcal · P{c.proteinG} C{c.carbsG} F{c.fatG}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      value={
                        componentGramInputs[c.id] ??
                        numberToInputString(c.grams, { blankIfZero: true })
                      }
                      onChange={(e) => handleComponentGramChange(idx, e.target.value)}
                      className="glass-input w-16 rounded-lg px-2 py-1 text-right font-mono text-xs"
                    />
                    <span className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                      g
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveComponent(idx)}
                      className="glass-btn rounded-xl p-2 hover:text-rose-400"
                      style={{ color: 'var(--glass-muted)' }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <input
          type="text"
          placeholder="Optional notes..."
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="glass-input w-full rounded-xl px-3 py-1.5 text-xs"
        />

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="glass-btn rounded-xl px-4 py-2.5 text-sm font-medium"
          >
            Cancel
          </button>
          <button type="submit" className="glass-cta rounded-xl px-5 py-2.5 text-sm font-semibold">
            Save Changes
          </button>
        </div>
      </form>
    </div>
  );
}
