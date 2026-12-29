import { getBarcodeVariants, normalizeBarcode } from './barcode';
import { normalizeText } from './foodSearch';
import { checkMacroConsistency, repairPer100Macros } from './macroRepair';
import { hasAnyDetails } from './nutrients';
import type { DetailedNutrients, FoodItem } from './types';
import { detectBaseUnitFromText } from './units';

export interface DuplicateGroupReport {
  reason: 'barcode' | 'name_and_macros';
  key: string;
  winner: FoodItem;
  removed: FoodItem[];
}

export interface FoodRepairItem {
  before: FoodItem;
  after: FoodItem;
  reasons: string[];
}

export interface FoodDatabaseAuditReport {
  totalFoods: number;
  duplicateGroups: DuplicateGroupReport[];
  removedIds: string[];
  idRemap: Record<string, string>;
  repairedItems: FoodRepairItem[];
  flaggedItems: FoodItem[];
  nextFoods: FoodItem[];
}

const SOURCE_SCORE: Record<FoodItem['source'], number> = {
  custom: 40,
  gemini: 40,
  usda: 35,
  usda_fdc: 20,
  openfoodfacts: 10,
};

function cleanOffTaxonomyBrand(rawBrand: string | undefined): string | undefined {
  if (!rawBrand) return undefined;
  const first = rawBrand.split(',')[0]?.trim();
  if (!first) return undefined;
  const withoutPrefix = first.replace(/^[a-z]{2,3}:/i, '').trim();
  if (!withoutPrefix) return undefined;
  if (/^[a-z0-9-]+$/.test(withoutPrefix) && withoutPrefix.includes('-') && withoutPrefix.length > 5) {
    return withoutPrefix
      .split('-')
      .filter(Boolean)
      .map((part) => part[0].toUpperCase() + part.slice(1))
      .join(' ');
  }
  return withoutPrefix;
}

function cleanOffTaxonomyName(name: string): string {
  return name.replace(/^[a-z]{2,3}:([^—]+?)(\s+—\s+)/i, (_m, b: string, sep: string) => {
    const cleaned = cleanOffTaxonomyBrand(b);
    return cleaned ? `${cleaned}${sep}` : '';
  });
}

function scoreFoodQuality(food: FoodItem): number {
  let score = SOURCE_SCORE[food.source] ?? 0;
  if (!food.macroWarning) score += 12;
  if (typeof food.servingGrams === 'number' && food.servingGrams > 0) score += 8;
  if (hasAnyDetails(food.details)) score += 6;
  if (normalizeBarcode(food.barcode)) score += 5;
  if (food.baseUnit) score += 2;
  return score;
}

function compareWinner(a: FoodItem, b: FoodItem): number {
  const diff = scoreFoodQuality(b) - scoreFoodQuality(a);
  if (diff !== 0) return diff;
  const recencyDiff = (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
  if (recencyDiff !== 0) return recencyDiff;
  return a.id.localeCompare(b.id);
}

function mergeDetails(primary?: DetailedNutrients, fallback?: DetailedNutrients): DetailedNutrients | undefined {
  if (!primary && !fallback) return undefined;
  const merged: DetailedNutrients = { ...(fallback ?? {}), ...(primary ?? {}) };
  return hasAnyDetails(merged) ? merged : undefined;
}

function mergeWinnerWithDuplicates(winner: FoodItem, dupes: FoodItem[]): FoodItem {
  let merged: FoodItem = { ...winner };
  const ordered = [...dupes].sort((a, b) => compareWinner(a, b));

  for (const d of ordered) {
    if (!merged.barcode && d.barcode) {
      merged.barcode = normalizeBarcode(d.barcode);
    }
    if (!merged.brand && d.brand) {
      merged.brand = d.brand;
    }
    if (!(typeof merged.servingGrams === 'number' && merged.servingGrams > 0) && d.servingGrams && d.servingGrams > 0) {
      merged.servingGrams = d.servingGrams;
      if (!merged.servingLabel && d.servingLabel) {
        merged.servingLabel = d.servingLabel;
      }
    } else if (!merged.servingLabel && d.servingLabel) {
      merged.servingLabel = d.servingLabel;
    }
    if (!merged.baseUnit && d.baseUnit) {
      merged.baseUnit = d.baseUnit;
    }
    const mergedDet = mergeDetails(merged.details, d.details);
    if (mergedDet) {
      merged.details = mergedDet;
    }
    if ((d.lastUsedAt ?? 0) > (merged.lastUsedAt ?? 0)) {
      merged.lastUsedAt = d.lastUsedAt;
      if (d.lastUsedGrams !== undefined) merged.lastUsedGrams = d.lastUsedGrams;
      if (d.lastUsedUnit !== undefined) merged.lastUsedUnit = d.lastUsedUnit;
      if (d.lastUsedAmount !== undefined) merged.lastUsedAmount = d.lastUsedAmount;
    }
  }

  return merged;
}

function macrosClose(a: FoodItem, b: FoodItem): boolean {
  const kcalTol = Math.max(5, Math.max(a.kcalPer100g, b.kcalPer100g) * 0.05);
  return (
    Math.abs(a.kcalPer100g - b.kcalPer100g) <= kcalTol &&
    Math.abs(a.protein100g - b.protein100g) <= 1.5 &&
    Math.abs(a.carbs100g - b.carbs100g) <= 1.5 &&
    Math.abs(a.fat100g - b.fat100g) <= 1.5
  );
}

function repairSingleFood(food: FoodItem): { item: FoodItem; reasons: string[] } {
  let next: FoodItem = { ...food };
  const reasons: string[] = [];

  const normBc = normalizeBarcode(next.barcode);
  if (next.barcode !== normBc && normBc !== undefined) {
    next.barcode = normBc;
    reasons.push('Normalized barcode');
  }

  if (next.source === 'openfoodfacts') {
    if (next.brand && /^[a-z]{2,3}:/i.test(next.brand)) {
      const cleaned = cleanOffTaxonomyBrand(next.brand);
      if (cleaned !== next.brand) {
        next.brand = cleaned;
        reasons.push('Cleaned OFF brand prefix');
      }
    }
    if (/^[a-z]{2,3}:/i.test(next.name)) {
      const cleanedName = cleanOffTaxonomyName(next.name);
      if (cleanedName && cleanedName !== next.name) {
        next.name = cleanedName;
        reasons.push('Cleaned OFF name prefix');
      }
    }
  }

  if (!next.baseUnit) {
    const inferred = detectBaseUnitFromText(next.servingLabel);
    if (inferred === 'ml') {
      next.baseUnit = 'ml';
      reasons.push('Set liquid unit to ml');
    }
  }

  if (
    (next.source === 'openfoodfacts' || next.source === 'usda_fdc') &&
    next.servingGrams &&
    next.servingGrams > 0
  ) {
    const repaired = repairPer100Macros({
      kcal: next.kcalPer100g,
      protein: next.protein100g,
      carbs: next.carbs100g,
      fat: next.fat100g,
      servingBaseAmount: next.servingGrams,
    });
    if (repaired.repaired) {
      next.kcalPer100g = Math.round(repaired.kcal);
      next.protein100g = Math.round(repaired.protein * 10) / 10;
      next.carbs100g = Math.round(repaired.carbs * 10) / 10;
      next.fat100g = Math.round(repaired.fat * 10) / 10;
      reasons.push(repaired.repairNote ?? 'Repaired per-100g macro scaling');
    }
  }

  const nextWarning = checkMacroConsistency(
    next.kcalPer100g,
    next.protein100g,
    next.carbs100g,
    next.fat100g,
  );
  if (nextWarning !== next.macroWarning) {
    next.macroWarning = nextWarning;
    reasons.push(nextWarning ? 'Flagged macro mismatch' : 'Cleared resolved macro warning');
  }

  return { item: next, reasons };
}

/**
 * Audits a food database for exact/variant barcode duplicates, identical name+macro
 * duplicates, OFF taxonomy prefixes, missing liquid units, per-serving macro scaling
 * bugs, and remaining calorie-vs-macro mismatches.
 */
export function auditAndPlanFoodDbHygiene(foods: FoodItem[]): FoodDatabaseAuditReport {
  const repairedItems: FoodRepairItem[] = [];
  const cleanedFoods: FoodItem[] = foods.map((f) => {
    const res = repairSingleFood(f);
    if (res.reasons.length > 0) {
      repairedItems.push({ before: f, after: res.item, reasons: res.reasons });
    }
    return res.item;
  });

  // Union-Find over array indices for transitive barcode + name/macro clustering
  const n = cleanedFoods.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const groupReason = new Map<number, 'barcode' | 'name_and_macros'>();
  const groupKey = new Map<number, string>();

  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (parent[cur] !== r) {
      const p = parent[cur];
      parent[cur] = r;
      cur = p;
    }
    return r;
  };
  const union = (a: number, b: number, reason: 'barcode' | 'name_and_macros', key: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    parent[rb] = ra;
    if (!groupReason.has(ra) || reason === 'barcode') {
      groupReason.set(ra, reason);
      groupKey.set(ra, key);
    }
  };

  // Pass 1: exact / UPC-A / EAN-13 equivalent barcode variants
  const barcodeIndex = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const variants = getBarcodeVariants(cleanedFoods[i].barcode);
    for (const v of variants) {
      const existing = barcodeIndex.get(v);
      if (existing !== undefined) {
        union(existing, i, 'barcode', v);
      } else {
        barcodeIndex.set(v, i);
      }
    }
  }

  // Pass 2: exact normalized name + near-identical macro profile
  const nameBuckets = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const key = normalizeText(cleanedFoods[i].name);
    if (!key) continue;
    const bucket = nameBuckets.get(key) ?? [];
    for (const j of bucket) {
      if (macrosClose(cleanedFoods[j], cleanedFoods[i])) {
        union(j, i, 'name_and_macros', key);
      }
    }
    bucket.push(i);
    nameBuckets.set(key, bucket);
  }

  const clusters = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const arr = clusters.get(root) ?? [];
    arr.push(i);
    clusters.set(root, arr);
  }

  const duplicateGroups: DuplicateGroupReport[] = [];
  const removedIds: string[] = [];
  const idRemap: Record<string, string> = {};
  const nextFoods: FoodItem[] = [];

  for (const [root, indices] of clusters.entries()) {
    const items = indices.map((i) => cleanedFoods[i]).sort(compareWinner);
    if (items.length === 1) {
      nextFoods.push(items[0]);
      continue;
    }
    const [rawWinner, ...removed] = items;
    const mergedWinner = mergeWinnerWithDuplicates(rawWinner, removed);
    nextFoods.push(mergedWinner);

    for (const rem of removed) {
      removedIds.push(rem.id);
      idRemap[rem.id] = mergedWinner.id;
    }
    duplicateGroups.push({
      reason: groupReason.get(root) ?? 'name_and_macros',
      key: groupKey.get(root) ?? normalizeText(mergedWinner.name),
      winner: mergedWinner,
      removed,
    });
  }

  const flaggedItems = nextFoods.filter((f) => Boolean(f.macroWarning));

  return {
    totalFoods: foods.length,
    duplicateGroups,
    removedIds,
    idRemap,
    repairedItems,
    flaggedItems,
    nextFoods,
  };
}
