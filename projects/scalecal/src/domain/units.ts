import { hasAnyDetails, scaleDetails } from './nutrients';
import type { BaseUnit, DetailedNutrients, FoodItem, PortionUnit } from './types';

/** Conversion factors from a portion unit into the normalized base amount (1 g or 1 ml). */
export const UNIT_TO_BASE: Record<Exclude<PortionUnit, 'serving'>, number> = {
  g: 1,
  ml: 1,
  oz: 28.3495,
  fl_oz: 29.5735,
  cup: 236.588,
  tbsp: 14.7868,
  tsp: 4.9289,
};

export interface PortionUnitOption {
  id: PortionUnit;
  shortLabel: string;
  label: string;
}

export const PORTION_UNITS: PortionUnitOption[] = [
  { id: 'g', shortLabel: 'g', label: 'g (grams)' },
  { id: 'ml', shortLabel: 'ml', label: 'ml (milliliters)' },
  { id: 'oz', shortLabel: 'oz', label: 'oz (weight)' },
  { id: 'fl_oz', shortLabel: 'fl oz', label: 'fl oz (fluid oz)' },
  { id: 'cup', shortLabel: 'cup', label: 'cup (237 ml)' },
  { id: 'tbsp', shortLabel: 'tbsp', label: 'tbsp (14.8 ml)' },
  { id: 'tsp', shortLabel: 'tsp', label: 'tsp (4.9 ml)' },
  { id: 'serving', shortLabel: 'srv', label: 'srv (serving)' },
];

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

/**
 * Infers the normalized base unit ('ml' vs 'g') from a single unit token.
 */
export function detectBaseUnitFromUnit(unitRaw?: string): BaseUnit {
  const unit = (unitRaw ?? 'g')
    .toLowerCase()
    .trim()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ');
  switch (unit) {
    case 'ml':
    case 'mlt':
    case 'milliliter':
    case 'milliliters':
    case 'cl':
    case 'dl':
    case 'l':
    case 'lt':
    case 'liter':
    case 'liters':
    case 'fl oz':
    case 'floz':
    case 'fl_oz':
    case 'cup':
    case 'cups':
    case 'tbsp':
    case 'tsp':
      return 'ml';
    default:
      return 'g';
  }
}

/**
 * Extracts a physical base amount and base unit ('g' or 'ml') from quantity strings
 * such as "1 bottle (414 ml)" or "12 fl oz".
 */
export function parseUnitFromServingText(
  text?: string,
): { amount: number; baseUnit: BaseUnit } | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  const parenMatch = trimmed.match(
    /\(\s*(\d+(?:[.,]\d+)?)\s*(fl\.?\s*oz|oz|kg|mg|ml|cl|dl|g|l)\b[^)]*\)/i,
  );
  const directMatch =
    parenMatch ??
    trimmed.match(/(\d+(?:[.,]\d+)?)\s*(fl\.?\s*oz|oz|kg|mg|ml|cl|dl|g|l)\b/i);
  if (!directMatch) return undefined;

  const rawNum = Number(directMatch[1].replace(',', '.'));
  if (!Number.isFinite(rawNum) || rawNum <= 0) return undefined;

  const rawUnit = directMatch[2];
  const baseUnit = detectBaseUnitFromUnit(rawUnit);
  const factor = convertUnitTokenToBaseFactor(rawUnit);
  if (!factor) return undefined;

  const amount = round1(rawNum * factor);
  return amount > 0 ? { amount, baseUnit } : undefined;
}

function convertUnitTokenToBaseFactor(unitRaw?: string): number | undefined {
  const unit = (unitRaw ?? 'g')
    .toLowerCase()
    .trim()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ');
  switch (unit) {
    case '':
    case 'g':
    case 'gr':
    case 'grm':
    case 'gram':
    case 'grams':
      return 1;
    case 'kg':
    case 'kilogram':
    case 'kilograms':
      return 1000;
    case 'mg':
      return 0.001;
    case 'ml':
    case 'mlt':
    case 'milliliter':
    case 'milliliters':
      return 1;
    case 'cl':
      return 10;
    case 'dl':
      return 100;
    case 'l':
    case 'lt':
    case 'liter':
    case 'liters':
      return 1000;
    case 'oz':
    case 'ounce':
    case 'ounces':
      return UNIT_TO_BASE.oz;
    case 'fl oz':
    case 'floz':
      return UNIT_TO_BASE.fl_oz;
    case 'lb':
    case 'lbs':
    case 'pound':
    case 'pounds':
      return 453.592;
    default:
      return undefined;
  }
}

/**
 * Detects whether a free-form serving description refers to liquid ('ml') or solid ('g').
 */
export function detectBaseUnitFromText(text?: string): BaseUnit | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  const parenMatch = trimmed.match(
    /\(\s*\d+(?:[.,]\d+)?\s*(fl\.?\s*oz|oz|kg|mg|ml|cl|dl|g|l)\b[^)]*\)/i,
  );
  if (parenMatch) {
    return detectBaseUnitFromUnit(parenMatch[1]);
  }
  const directMatch = trimmed.match(
    /\b\d+(?:[.,]\d+)?\s*(fl\.?\s*oz|floz|oz|kg|mg|ml|cl|dl|g|l|cup|cups|tbsp|tsp)\b/i,
  );
  if (directMatch) {
    return detectBaseUnitFromUnit(directMatch[1]);
  }
  return undefined;
}

/**
 * Resolves the normalized base unit ('g' or 'ml') for a food item.
 */
export function getFoodBaseUnit(food: Pick<FoodItem, 'baseUnit' | 'servingLabel'>): BaseUnit {
  if (food.baseUnit === 'ml' || food.baseUnit === 'g') {
    return food.baseUnit;
  }
  return detectBaseUnitFromText(food.servingLabel) ?? 'g';
}

/**
 * Converts a user-entered amount in any PortionUnit into normalized base units (grams or ml).
 */
export function toBaseAmount(
  amount: number,
  unit: PortionUnit,
  servingBaseAmount?: number,
): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (unit === 'serving') {
    const srvSize = servingBaseAmount && servingBaseAmount > 0 ? servingBaseAmount : 100;
    return Math.max(0.1, round1(amount * srvSize));
  }
  return Math.max(0.1, round1(amount * UNIT_TO_BASE[unit]));
}

/**
 * Converts a base amount (grams or ml) back to a display unit.
 */
export function fromBaseAmount(
  baseAmount: number,
  unit: PortionUnit,
  servingBaseAmount?: number,
): number {
  if (!Number.isFinite(baseAmount) || baseAmount <= 0) return 0;
  if (unit === 'serving') {
    const srvSize = servingBaseAmount && servingBaseAmount > 0 ? servingBaseAmount : 100;
    return round2(baseAmount / srvSize);
  }
  const raw = baseAmount / UNIT_TO_BASE[unit];
  return unit === 'cup' || unit === 'tbsp' || unit === 'tsp' ? round2(raw) : round1(raw);
}

/** Returns the short human-readable unit suffix. */
export function formatUnitLabel(unit: PortionUnit): string {
  switch (unit) {
    case 'fl_oz':
      return 'fl oz';
    case 'serving':
      return 'srv';
    default:
      return unit;
  }
}

/** Formats an amount + unit concisely, e.g. "414ml", "100g", "14 fl oz", "1 srv". */
export function formatPortion(amount: number, unit: PortionUnit = 'g'): string {
  const clean = unit === 'cup' || unit === 'tbsp' || unit === 'tsp' || unit === 'serving'
    ? round2(amount)
    : round1(amount);
  const label = formatUnitLabel(unit);
  if (unit === 'g' || unit === 'ml') {
    return `${clean}${label}`;
  }
  return `${clean} ${label}`;
}

/** Quick preset buttons tailored for the selected unit. */
export function getPresetsForUnit(unit: PortionUnit): number[] {
  switch (unit) {
    case 'g':
      return [50, 100, 150, 200];
    case 'ml':
      return [100, 240, 355, 414];
    case 'oz':
      return [1, 2, 4, 6];
    case 'fl_oz':
      return [8, 12, 14, 16];
    case 'cup':
      return [0.5, 1, 1.5, 2];
    case 'tbsp':
      return [1, 2, 3, 4];
    case 'tsp':
      return [1, 2, 3];
    case 'serving':
      return [0.5, 1, 1.5, 2];
  }
}

export interface NutritionValuesInput {
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  details?: DetailedNutrients;
}

export interface NormalizedPer100Nutrition {
  kcalPer100g: number;
  protein100g: number;
  carbs100g: number;
  fat100g: number;
  details?: DetailedNutrients;
}

/**
 * Normalizes calorie, macro, and micronutrient values entered on an arbitrary
 * portion basis (e.g., 414ml bottle or 55g bar) into internal per-100g/ml storage.
 * Uses 2 decimal places so scaling 1 serving back matches label values accurately.
 */
export function normalizeNutritionToPer100(
  values: NutritionValuesInput,
  basisAmount: number,
): NormalizedPer100Nutrition {
  const safeBasis = Number.isFinite(basisAmount) && basisAmount > 0 ? basisAmount : 100;
  const clean = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
  const rawKcal = clean(values.kcal);
  const rawP = clean(values.protein);
  const rawC = clean(values.carbs);
  const rawF = clean(values.fat);

  if (Math.abs(safeBasis - 100) < 0.001) {
    return {
      kcalPer100g: round2(rawKcal),
      protein100g: round2(rawP),
      carbs100g: round2(rawC),
      fat100g: round2(rawF),
      details: hasAnyDetails(values.details) ? { ...values.details } : undefined,
    };
  }

  const factor = 100 / safeBasis;
  return {
    kcalPer100g: round2(rawKcal * factor),
    protein100g: round2(rawP * factor),
    carbs100g: round2(rawC * factor),
    fat100g: round2(rawF * factor),
    details: scaleDetails(values.details, factor),
  };
}

/**
 * Scales per-100g/ml food nutrition to a specific gram/ml portion amount.
 */
export function scaleNutritionFromPer100(
  food: Pick<FoodItem, 'kcalPer100g' | 'protein100g' | 'carbs100g' | 'fat100g' | 'details'>,
  portionAmount: number,
): {
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  details?: DetailedNutrients;
} {
  const safePortion = Number.isFinite(portionAmount) && portionAmount > 0 ? portionAmount : 0;
  const factor = safePortion / 100;
  return {
    kcal: Math.round(food.kcalPer100g * factor),
    protein: round1(food.protein100g * factor),
    carbs: round1(food.carbs100g * factor),
    fat: round1(food.fat100g * factor),
    details: scaleDetails(food.details, factor),
  };
}

export interface FoodSummaryBasis {
  hasServing: boolean;
  baseUnit: BaseUnit;
  portionGrams: number;
  portionLabel: string;
  shortPortion: string;
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
}

/**
 * Resolves the display nutrition summary for a food item using its serving size
 * when available, falling back to per-100g/ml only when no serving size exists.
 */
export function formatFoodSummaryBasis(
  food: Pick<
    FoodItem,
    'kcalPer100g' | 'protein100g' | 'carbs100g' | 'fat100g' | 'servingGrams' | 'servingLabel' | 'baseUnit'
  >,
): FoodSummaryBasis {
  const baseUnit = getFoodBaseUnit(food);
  if (typeof food.servingGrams === 'number' && Number.isFinite(food.servingGrams) && food.servingGrams > 0) {
    const shortPortion = formatPortion(food.servingGrams, baseUnit);
    const scaled = scaleNutritionFromPer100(food, food.servingGrams);
    return {
      hasServing: true,
      baseUnit,
      portionGrams: food.servingGrams,
      portionLabel: food.servingLabel ?? shortPortion,
      shortPortion,
      kcal: scaled.kcal,
      protein: scaled.protein,
      carbs: scaled.carbs,
      fat: scaled.fat,
    };
  }

  const shortPortion = `100${baseUnit}`;
  return {
    hasServing: false,
    baseUnit,
    portionGrams: 100,
    portionLabel: shortPortion,
    shortPortion,
    kcal: Math.round(food.kcalPer100g),
    protein: round1(food.protein100g),
    carbs: round1(food.carbs100g),
    fat: round1(food.fat100g),
  };
}
