import { scaleDetails } from './nutrients';
import { getFoodBaseUnit } from './units';
import type { FoodItem, MealEntry, MealType, PortionUnit } from './types';

export interface RecentFoodEntry {
  food: FoodItem;
  lastUsedAt: number;
  lastGrams?: number;
  lastUnit?: PortionUnit;
  lastAmount?: number;
}

export interface RecentManualEntry {
  key: string;
  title: string;
  totalKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  mealType: MealType;
  eatenAt: number;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function synthesizeFoodFromComponent(
  label: string,
  grams: number,
  kcal: number,
  proteinG: number,
  carbsG: number,
  fatG: number,
  foodItemId: string | undefined,
  details: FoodItem['details'],
  unit?: PortionUnit,
): FoodItem {
  const factor100 = 100 / grams;
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  const isLiquid = unit === 'ml' || unit === 'fl_oz' || unit === 'cup' || unit === 'tbsp' || unit === 'tsp';
  return {
    id: foodItemId || `recent-${slug || 'item'}`,
    name: label,
    category: 'Recent',
    kcalPer100g: Math.round(kcal * factor100),
    protein100g: round1(proteinG * factor100),
    carbs100g: round1(carbsG * factor100),
    fat100g: round1(fatG * factor100),
    ...(isLiquid ? { baseUnit: 'ml' as const } : {}),
    details: scaleDetails(details, factor100),
    source: 'custom',
  };
}

/**
 * Extracts a deduplicated most-recently-used list of weighable/searchable foods
 * from meal log history and persisted `FoodItem.lastUsedAt` timestamps.
 */
export function extractRecentFoods(
  mealEntries: MealEntry[],
  localFoods: FoodItem[],
  limit = 12,
): RecentFoodEntry[] {
  const byId = new Map<string, FoodItem>();
  const byLowerName = new Map<string, FoodItem>();
  for (const food of localFoods) {
    byId.set(food.id, food);
    byLowerName.set(food.name.trim().toLowerCase(), food);
  }

  const recentMap = new Map<string, RecentFoodEntry>();
  const sortedEntries = [...mealEntries].sort((a, b) => b.eatenAt - a.eatenAt);

  for (const entry of sortedEntries) {
    for (const comp of entry.components) {
      let matched: FoodItem | undefined;
      if (comp.foodItemId) {
        matched = byId.get(comp.foodItemId);
      }
      if (!matched && comp.label) {
        matched = byLowerName.get(comp.label.trim().toLowerCase());
      }
      if (
        !matched &&
        comp.grams > 0 &&
        (comp.kcal > 0 || comp.proteinG > 0 || comp.carbsG > 0 || comp.fatG > 0)
      ) {
        matched = synthesizeFoodFromComponent(
          comp.label,
          comp.grams,
          comp.kcal,
          comp.proteinG,
          comp.carbsG,
          comp.fatG,
          comp.foodItemId,
          comp.details,
          comp.unit,
        );
      }
      if (!matched) continue;

      const existing = recentMap.get(matched.id);
      const lastGrams =
        comp.grams > 0 ? round1(comp.grams) : matched.servingGrams;
      const lastUnit: PortionUnit =
        comp.unit ?? matched.lastUsedUnit ?? getFoodBaseUnit(matched);
      const lastAmount =
        typeof comp.amount === 'number' && comp.amount > 0
          ? round1(comp.amount)
          : comp.grams > 0
            ? round1(comp.grams)
            : matched.lastUsedAmount ?? matched.servingGrams;
      if (!existing || entry.eatenAt > existing.lastUsedAt) {
        recentMap.set(matched.id, {
          food: matched,
          lastUsedAt: entry.eatenAt,
          lastGrams,
          lastUnit,
          lastAmount,
        });
      }
    }
  }

  for (const food of localFoods) {
    if (!food.lastUsedAt || food.lastUsedAt <= 0) continue;
    const existing = recentMap.get(food.id);
    if (!existing || food.lastUsedAt > existing.lastUsedAt) {
      const fallbackGrams = food.lastUsedGrams ?? food.servingGrams ?? existing?.lastGrams;
      const lastUnit: PortionUnit =
        food.lastUsedUnit ?? existing?.lastUnit ?? getFoodBaseUnit(food);
      const lastAmount =
        food.lastUsedAmount ?? food.lastUsedGrams ?? food.servingGrams ?? existing?.lastAmount;
      recentMap.set(food.id, {
        food,
        lastUsedAt: food.lastUsedAt,
        lastGrams: fallbackGrams,
        lastUnit,
        lastAmount,
      });
    }
  }

  return Array.from(recentMap.values())
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    .slice(0, limit);
}

/**
 * Extracts deduplicated recent manual macro entries (no per-100g gram weight)
 * for quick reuse in the Manual Macros tab.
 */
export function extractRecentManualEntries(
  mealEntries: MealEntry[],
  limit = 6,
): RecentManualEntry[] {
  const sorted = [...mealEntries]
    .filter(
      (e) =>
        e.sourceType === 'manual' &&
        (e.components.length === 0 ||
          (e.components.length === 1 && e.components[0].grams === 0)),
    )
    .sort((a, b) => b.eatenAt - a.eatenAt);

  const seen = new Set<string>();
  const out: RecentManualEntry[] = [];

  for (const e of sorted) {
    const cleanTitle = e.title.trim() || 'Manual Entry';
    const key = `${cleanTitle.toLowerCase()}|${Math.round(e.totalKcal)}|${round1(e.proteinG)}|${round1(e.carbsG)}|${round1(e.fatG)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      title: cleanTitle,
      totalKcal: Math.round(e.totalKcal),
      proteinG: round1(e.proteinG),
      carbsG: round1(e.carbsG),
      fatG: round1(e.fatG),
      mealType: e.mealType,
      eatenAt: e.eatenAt,
    });
    if (out.length >= limit) break;
  }

  return out;
}
