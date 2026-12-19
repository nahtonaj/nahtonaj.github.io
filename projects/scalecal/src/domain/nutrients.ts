import type { DetailedNutrients } from './types';

export type NutrientGroup = 'carbs' | 'fats' | 'minerals' | 'vitamins';

export interface NutrientFieldMeta {
  key: keyof DetailedNutrients;
  label: string;
  shortLabel: string;
  unit: 'g' | 'mg' | 'mcg';
  group: NutrientGroup;
  dailyRef?: number;
  isLimit?: boolean;
}

export const NUTRIENT_FIELDS: NutrientFieldMeta[] = [
  { key: 'fiberG', label: 'Dietary Fiber', shortLabel: 'Fiber', unit: 'g', group: 'carbs', dailyRef: 28 },
  { key: 'sugarG', label: 'Total Sugars', shortLabel: 'Sugar', unit: 'g', group: 'carbs', dailyRef: 50, isLimit: true },
  { key: 'saturatedFatG', label: 'Saturated Fat', shortLabel: 'Sat Fat', unit: 'g', group: 'fats', dailyRef: 20, isLimit: true },
  { key: 'unsaturatedFatG', label: 'Unsaturated Fat', shortLabel: 'Unsat Fat', unit: 'g', group: 'fats' },
  { key: 'transFatG', label: 'Trans Fat', shortLabel: 'Trans Fat', unit: 'g', group: 'fats', isLimit: true },
  { key: 'cholesterolMg', label: 'Cholesterol', shortLabel: 'Cholest', unit: 'mg', group: 'fats', dailyRef: 300, isLimit: true },
  { key: 'sodiumMg', label: 'Sodium', shortLabel: 'Sodium', unit: 'mg', group: 'minerals', dailyRef: 2300, isLimit: true },
  { key: 'potassiumMg', label: 'Potassium', shortLabel: 'Potassium', unit: 'mg', group: 'minerals', dailyRef: 3400 },
  { key: 'calciumMg', label: 'Calcium', shortLabel: 'Calcium', unit: 'mg', group: 'minerals', dailyRef: 1000 },
  { key: 'ironMg', label: 'Iron', shortLabel: 'Iron', unit: 'mg', group: 'minerals', dailyRef: 18 },
  { key: 'vitaminAMcg', label: 'Vitamin A', shortLabel: 'Vit A', unit: 'mcg', group: 'vitamins', dailyRef: 900 },
  { key: 'vitaminCMg', label: 'Vitamin C', shortLabel: 'Vit C', unit: 'mg', group: 'vitamins', dailyRef: 90 },
  { key: 'vitaminDMcg', label: 'Vitamin D', shortLabel: 'Vit D', unit: 'mcg', group: 'vitamins', dailyRef: 20 },
  { key: 'vitaminB12Mcg', label: 'Vitamin B12', shortLabel: 'Vit B12', unit: 'mcg', group: 'vitamins', dailyRef: 2.4 },
];

export const NUTRIENT_GROUP_LABELS: Record<NutrientGroup, string> = {
  carbs: 'Carbohydrates & Fiber',
  fats: 'Fats & Cholesterol',
  minerals: 'Minerals',
  vitamins: 'Vitamins',
};

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

export function hasAnyDetails(details: DetailedNutrients | undefined): boolean {
  if (!details) return false;
  return NUTRIENT_FIELDS.some((f) => {
    const val = details[f.key];
    return typeof val === 'number' && Number.isFinite(val);
  });
}

export function scaleDetails(
  details: DetailedNutrients | undefined,
  factor: number,
): DetailedNutrients | undefined {
  if (!details) return undefined;
  const out: DetailedNutrients = {};
  let hasAny = false;

  for (const { key } of NUTRIENT_FIELDS) {
    const val = details[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      out[key] = round1(Math.max(0, val * factor));
      hasAny = true;
    }
  }

  return hasAny ? out : undefined;
}

export function sumDetails(
  items: Array<DetailedNutrients | undefined>,
): DetailedNutrients | undefined {
  const out: DetailedNutrients = {};
  let hasAny = false;

  for (const item of items) {
    if (!item) continue;
    for (const { key } of NUTRIENT_FIELDS) {
      const val = item[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        out[key] = round1((out[key] ?? 0) + val);
        hasAny = true;
      }
    }
  }

  return hasAny ? out : undefined;
}
