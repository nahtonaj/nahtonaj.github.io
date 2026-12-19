import { scaleDetails } from './nutrients';
import type { FoodItem, MealEntry, MealType, SavedMeal } from './types';

export const VIRTUAL_SAVED_MEAL_PREFIX = 'saved-meal-';

export function isVirtualSavedMealFoodId(id: string): boolean {
  return id.startsWith(VIRTUAL_SAVED_MEAL_PREFIX);
}

/**
 * Returns the batch's total cooked/finished weight in grams if known.
 * Prefers explicit `yieldGrams` (accounts for moisture loss/gain during cooking)
 * and falls back to the sum of positive ingredient component weights.
 */
export function getSavedMealYieldGrams(meal?: SavedMeal): number | undefined {
  if (!meal) return undefined;
  if (typeof meal.yieldGrams === 'number' && Number.isFinite(meal.yieldGrams) && meal.yieldGrams > 0) {
    return Math.round(meal.yieldGrams * 10) / 10;
  }
  const sum = meal.components.reduce(
    (acc, c) => acc + (Number.isFinite(c.grams) && c.grams > 0 ? c.grams : 0),
    0,
  );
  return sum > 0 ? Math.round(sum * 10) / 10 : undefined;
}

export type PortionSplitMode = 'servings' | 'grams' | 'percent';

export interface PortionRatioParams {
  mode: PortionSplitMode;
  servingsTaken?: number;
  totalServings?: number;
  portionGrams?: number;
  yieldGrams?: number;
  percent?: number;
}

export function computePortionRatio(params: PortionRatioParams): number {
  let ratio = 0;
  if (params.mode === 'servings') {
    const taken = params.servingsTaken ?? 0;
    const total = params.totalServings ?? 0;
    if (Number.isFinite(taken) && Number.isFinite(total) && taken > 0 && total > 0) {
      ratio = taken / total;
    }
  } else if (params.mode === 'grams') {
    const portion = params.portionGrams ?? 0;
    const yieldG = params.yieldGrams ?? 0;
    if (Number.isFinite(portion) && Number.isFinite(yieldG) && portion > 0 && yieldG > 0) {
      ratio = portion / yieldG;
    }
  } else if (params.mode === 'percent') {
    const pct = params.percent ?? 0;
    if (Number.isFinite(pct) && pct > 0) {
      ratio = pct / 100;
    }
  }
  if (!Number.isFinite(ratio) || ratio < 0) return 0;
  return ratio;
}

export interface ScaleSavedMealOptions {
  ratio: number;
  dateKey: string;
  mealType: MealType;
  labelSuffix?: string;
  portionGrams?: number;
  yieldGrams?: number;
}

export function scaleSavedMealPortion(
  meal: SavedMeal,
  opts: ScaleSavedMealOptions,
): MealEntry {
  const ratio = Number.isFinite(opts.ratio) ? Math.max(0, opts.ratio) : 0;
  const pct = Math.round(ratio * 1000) / 10;

  let splitNote: string | undefined;
  if (Math.abs(ratio - 1) > 0.0001) {
    if (
      typeof opts.portionGrams === 'number' &&
      opts.portionGrams > 0 &&
      typeof opts.yieldGrams === 'number' &&
      opts.yieldGrams > 0
    ) {
      splitNote = `Split ${Math.round(opts.portionGrams * 10) / 10}g / ${Math.round(opts.yieldGrams * 10) / 10}g (${pct}%)`;
    } else if (opts.labelSuffix) {
      splitNote = `Split ${opts.labelSuffix} (${pct}% of batch)`;
    } else {
      splitNote = `Split ${pct}% of batch`;
    }
  }

  const combinedNotes = [meal.notes, splitNote].filter(Boolean).join(' · ') || undefined;

  return {
    id: crypto.randomUUID(),
    version: 1,
    dateKey: opts.dateKey,
    eatenAt: Date.now(),
    mealType: opts.mealType,
    title: opts.labelSuffix ? `${meal.name} (${opts.labelSuffix})` : meal.name,
    sourceType: 'saved_meal',
    totalKcal: Math.round(meal.totalKcal * ratio),
    proteinG: Math.round(meal.proteinG * ratio * 10) / 10,
    carbsG: Math.round(meal.carbsG * ratio * 10) / 10,
    fatG: Math.round(meal.fatG * ratio * 10) / 10,
    details: scaleDetails(meal.details, ratio),
    components: meal.components.map((c) => ({
      ...c,
      id: crypto.randomUUID(),
      grams: Math.round(c.grams * ratio * 10) / 10,
      kcal: Math.round(c.kcal * ratio),
      proteinG: Math.round(c.proteinG * ratio * 10) / 10,
      carbsG: Math.round(c.carbsG * ratio * 10) / 10,
      fatG: Math.round(c.fatG * ratio * 10) / 10,
      details: scaleDetails(c.details, ratio),
    })),
    notes: combinedNotes,
  };
}

/**
 * Converts a `SavedMeal` with a known cooked/total batch weight into a per-100g
 * `FoodItem` so it can be weighed on the ESN00 scale (and pushed to its LCD).
 */
export function savedMealToFoodItem(
  meal: SavedMeal,
  overrideYieldGrams?: number,
): FoodItem | null {
  const yieldG =
    typeof overrideYieldGrams === 'number' &&
    Number.isFinite(overrideYieldGrams) &&
    overrideYieldGrams > 0
      ? Math.round(overrideYieldGrams * 10) / 10
      : getSavedMealYieldGrams(meal);

  if (!yieldG || yieldG <= 0) {
    return null;
  }

  const servings =
    typeof meal.defaultServings === 'number' &&
    Number.isFinite(meal.defaultServings) &&
    meal.defaultServings > 0
      ? meal.defaultServings
      : 1;
  const servingGrams = Math.round((yieldG / servings) * 10) / 10;
  const servingLabel =
    servings > 1
      ? `1 serving (1/${servings} · ${servingGrams}g)`
      : `1 batch (${servingGrams}g)`;

  const factor = 100 / yieldG;
  return {
    id: `${VIRTUAL_SAVED_MEAL_PREFIX}${meal.id}`,
    name: meal.name,
    category: 'Saved Meal',
    kcalPer100g: Math.round(meal.totalKcal * factor * 10) / 10,
    protein100g: Math.round(meal.proteinG * factor * 10) / 10,
    carbs100g: Math.round(meal.carbsG * factor * 10) / 10,
    fat100g: Math.round(meal.fatG * factor * 10) / 10,
    servingGrams,
    servingLabel,
    details: scaleDetails(meal.details, factor),
    source: 'custom',
  };
}
