import { barcodesMatch, getBarcodeVariants, normalizeBarcode } from './barcode';
import { isVirtualSavedMealFoodId } from './savedMealPortion';
import type { FoodItem } from './types';

export type SearchSourceFilter =
  | 'all'
  | 'meals'
  | 'local'
  | 'usda_fdc'
  | 'openfoodfacts'
  | 'custom';

export type SearchMatchReason = 'exact' | 'prefix' | 'fuzzy' | 'semantic' | 'barcode';

export interface RankedFoodResult {
  food: FoodItem;
  score: number;
  matchReason?: SearchMatchReason;
}

const SEMANTIC_GROUPS: string[][] = [
  ['peanut butter', 'pb', 'nut butter', 'almond butter'],
  ['avocado', 'guac', 'guacamole'],
  ['olive oil', 'evoo', 'cooking oil', 'oil'],
  ['chicken', 'poultry', 'chkn', 'breast', 'thigh', 'rotisserie', 'tendies', 'tender'],
  ['beef', 'steak', 'burger', 'mince', 'ground beef', 'patty'],
  ['salmon', 'fish', 'seafood', 'fillet', 'omega'],
  ['egg', 'eggs', 'egg white', 'omelette', 'omelet', 'scrambled'],
  ['greek yogurt', 'yogurt', 'yoghurt', 'skyr', 'chobani', 'fage', 'dairy'],
  ['cottage cheese', 'curds', 'cheese', 'cheddar', 'mozzarella', 'parmesan'],
  ['whey', 'protein powder', 'protein shake', 'isolate', 'scoop', 'casein'],
  ['rice', 'jasmine', 'basmati', 'white rice', 'brown rice', 'grain'],
  ['pasta', 'noodles', 'spaghetti', 'macaroni', 'penne'],
  ['oats', 'oatmeal', 'porridge', 'granola', 'cereal'],
  ['bread', 'sourdough', 'toast', 'loaf', 'bun', 'bagel'],
  ['potato', 'spud', 'russet', 'sweet potato', 'yam', 'fries'],
  ['beans', 'black beans', 'legumes', 'chickpeas', 'garbanzo', 'hummus', 'lentil'],
  ['broccoli', 'veggie', 'vegetable', 'greens', 'spinach', 'salad', 'lettuce', 'kale'],
  ['berries', 'blueberries', 'strawberries', 'fruit', 'apple', 'banana'],
  ['almonds', 'nuts', 'chia', 'seeds', 'walnut', 'cashew'],
  ['salsa', 'sauce', 'teriyaki', 'mayo', 'mayonnaise', 'dressing', 'condiment'],
  ['honey', 'maple syrup', 'syrup', 'sweetener', 'sugar'],
  ['tortilla chips', 'chips', 'nachos', 'snack'],
  ['tofu', 'soy', 'plant protein', 'vegan', 'edamame'],
  ['milk', 'dairy', 'butter'],
];

const SHORTHAND_EXPANSIONS: Array<[RegExp, string]> = [
  [/\bpb\b/gi, 'peanut butter'],
  [/\bevoo\b/gi, 'olive oil'],
  [/\bguac\b/gi, 'avocado'],
  [/\bchkn\b/gi, 'chicken'],
  [/\bchiken\b/gi, 'chicken'],
  [/\bbrest\b/gi, 'breast'],
  [/\byoghurt\b/gi, 'yogurt'],
  [/\bavacado\b/gi, 'avocado'],
  [/\bbrocoli\b/gi, 'broccoli'],
  [/\bgarbanzo\b/gi, 'chickpeas'],
  [/\bspud\b/gi, 'potato'],
];

export function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function singularizeWord(w: string): string {
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith('es') && w.length > 4 && /(sh|ch|x|z|s)es$/.test(w)) {
    return w.slice(0, -2);
  }
  if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function tokenize(s: string): string[] {
  const norm = normalizeText(s);
  if (!norm) return [];
  return norm.split(' ').map(singularizeWord).filter(Boolean);
}

// Precompute normalized semantic group sets & term->groupIndices map
const NORMALIZED_GROUPS: Array<Set<string>> = SEMANTIC_GROUPS.map((group) => {
  const set = new Set<string>();
  for (const phrase of group) {
    const norm = normalizeText(phrase);
    if (norm) set.add(norm);
    for (const tok of tokenize(phrase)) {
      if (tok.length >= 2) set.add(tok);
    }
  }
  return set;
});

function getSemanticGroupIds(text: string, tokens: string[]): Set<number> {
  const ids = new Set<number>();
  const norm = normalizeText(text);
  for (let i = 0; i < NORMALIZED_GROUPS.length; i++) {
    const group = NORMALIZED_GROUPS[i];
    if (norm && group.has(norm)) {
      ids.add(i);
      continue;
    }
    for (const tok of tokens) {
      if (group.has(tok)) {
        ids.add(i);
        break;
      }
    }
  }
  return ids;
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  const alen = a.length;
  const blen = b.length;
  if (alen === 0) return blen;
  if (blen === 0) return alen;

  let prev = new Array<number>(blen + 1);
  let curr = new Array<number>(blen + 1);
  for (let j = 0; j <= blen; j++) prev[j] = j;

  for (let i = 1; i <= alen; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= blen; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[blen];
}

export function bigramSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const aBigrams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    aBigrams.set(bg, (aBigrams.get(bg) ?? 0) + 1);
  }
  let matches = 0;
  let bTotal = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    bTotal++;
    const count = aBigrams.get(bg) ?? 0;
    if (count > 0) {
      matches++;
      aBigrams.set(bg, count - 1);
    }
  }
  const aTotal = a.length - 1;
  return (2 * matches) / (aTotal + bTotal);
}

function isFuzzyTokenMatch(qTok: string, candTok: string): { matched: boolean; weight: number } {
  const maxLen = Math.max(qTok.length, candTok.length);
  if (maxLen < 3) return { matched: false, weight: 0 };
  const dist = levenshteinDistance(qTok, candTok);
  const sim = bigramSimilarity(qTok, candTok);

  if (qTok.length >= 4 && dist <= 1) {
    return { matched: true, weight: Math.max(0.7, sim) };
  }
  if (qTok.length >= 6 && dist <= 2) {
    return { matched: true, weight: Math.max(0.55, sim) };
  }
  if (sim >= 0.45) {
    return { matched: true, weight: sim };
  }
  return { matched: false, weight: 0 };
}

function sourcePriorityBonus(food: FoodItem): number {
  let bonus = 0;
  if (isVirtualSavedMealFoodId(food.id) || food.source === 'custom' || food.source === 'gemini') {
    bonus = 12;
  } else if (food.source === 'usda') {
    bonus = 10;
  } else if (food.source === 'usda_fdc') {
    bonus = 4;
  } else if (food.source === 'openfoodfacts' && !food.brand) {
    // Unbranded crowd-sourced OFF entries are frequently incomplete/dry/raw duplicates
    bonus = -6;
  }
  if (food.macroWarning) {
    bonus -= 12;
  }
  return bonus;
}

function isTrustedFoodSource(food: FoodItem): boolean {
  return (
    isVirtualSavedMealFoodId(food.id) ||
    food.source === 'usda' ||
    food.source === 'custom' ||
    food.source === 'gemini'
  );
}

interface InternalRankedResult extends RankedFoodResult {
  rawScore: number;
  allTokensMatched: boolean;
  recencyTs: number;
}

export interface DedupeAndRankOptions {
  /** Optional map of foodId -> most recent usage epoch ms (e.g. from meal history). */
  recencyById?: Map<string, number>;
  /** Reference epoch ms for deterministic tests (defaults to Date.now()). */
  nowMs?: number;
}

function getEffectiveRecencyTs(food: FoodItem, recencyById?: Map<string, number>): number {
  const fromFood =
    typeof food.lastUsedAt === 'number' && Number.isFinite(food.lastUsedAt) && food.lastUsedAt > 0
      ? food.lastUsedAt
      : 0;
  const fromMap = recencyById?.get(food.id) ?? 0;
  return Math.max(fromFood, Number.isFinite(fromMap) && fromMap > 0 ? fromMap : 0);
}

function recencyPriorityBonus(recencyTs: number, nowMs: number): number {
  if (recencyTs <= 0) return 0;
  const ageHours = Math.max(0, (nowMs - recencyTs) / 3_600_000);
  if (ageHours <= 24) return 14;
  if (ageHours <= 24 * 3) return 11;
  if (ageHours <= 24 * 7) return 8;
  if (ageHours <= 24 * 30) return 5;
  return 2;
}

export function expandRemoteSearchQuery(query: string): string {
  let expanded = query.trim();
  if (!expanded) return '';
  for (const [pattern, replacement] of SHORTHAND_EXPANSIONS) {
    expanded = expanded.replace(pattern, replacement);
  }
  return expanded.replace(/\s+/g, ' ').trim();
}

function scoreFoodMatchInternal(
  query: string,
  food: FoodItem,
  options?: DedupeAndRankOptions,
): InternalRankedResult | null {
  const nowMs = options?.nowMs ?? Date.now();
  const recencyTs = getEffectiveRecencyTs(food, options?.recencyById);
  const recencyBonus = recencyPriorityBonus(recencyTs, nowMs);

  const rawQuery = query.trim();
  if (!rawQuery) {
    const rawScore = 50 + sourcePriorityBonus(food) + recencyBonus;
    return {
      food,
      score: Math.min(100, Math.round(rawScore)),
      rawScore,
      allTokensMatched: false,
      recencyTs,
    };
  }

  const normQuery = normalizeText(rawQuery);
  const compactDigits = rawQuery.replace(/[\s-]+/g, '');
  const normFoodBarcode = normalizeBarcode(food.barcode);
  if (normFoodBarcode && /^\d{4,}$/.test(compactDigits)) {
    if (barcodesMatch(normFoodBarcode, compactDigits)) {
      return {
        food,
        score: 100,
        rawScore: 1000 + recencyBonus,
        matchReason: 'barcode',
        allTokensMatched: true,
        recencyTs,
      };
    }
    if (normFoodBarcode.startsWith(compactDigits)) {
      return {
        food,
        score: 94,
        rawScore: 940 + recencyBonus,
        matchReason: 'barcode',
        allTokensMatched: true,
        recencyTs,
      };
    }
  }

  const haystackRaw = [food.name, food.brand ?? '', food.category].join(' ');
  const normName = normalizeText(food.name);
  const normHaystack = normalizeText(haystackRaw);
  const qTokens = tokenize(rawQuery);
  const hayTokens = tokenize(haystackRaw);

  let score = 0;
  let reason: SearchMatchReason | undefined;
  let exactOrPrefixHits = 0;
  let fuzzyHits = 0;
  let semanticHits = 0;

  if (normQuery && normName === normQuery) {
    score = 95;
    reason = 'exact';
  } else if (normQuery && normName.startsWith(normQuery)) {
    score = 86;
    reason = 'prefix';
  } else if (normQuery && normHaystack.includes(normQuery)) {
    score = 72;
    reason = 'exact';
  }

  if (qTokens.length > 0 && hayTokens.length > 0) {
    let tokenScore = 0;

    const queryGroupIds = getSemanticGroupIds(rawQuery, qTokens);
    const hayGroupIds = getSemanticGroupIds(haystackRaw, hayTokens);

    for (const qt of qTokens) {
      let bestForToken = 0;
      let tokType: 'exact' | 'prefix' | 'fuzzy' | null = null;

      for (const ht of hayTokens) {
        if (ht === qt) {
          if (24 > bestForToken) {
            bestForToken = 24;
            tokType = 'exact';
          }
          break;
        }
        if (ht.startsWith(qt) || (ht.length >= 4 && qt.startsWith(ht))) {
          if (18 > bestForToken) {
            bestForToken = 18;
            tokType = 'prefix';
          }
        } else {
          const fuzzy = isFuzzyTokenMatch(qt, ht);
          if (fuzzy.matched) {
            const val = 14 * fuzzy.weight;
            if (val > bestForToken) {
              bestForToken = val;
              tokType = 'fuzzy';
            }
          }
        }
      }

      if (tokType === 'exact' || tokType === 'prefix') {
        exactOrPrefixHits++;
      } else if (tokType === 'fuzzy') {
        fuzzyHits++;
      }
      tokenScore += bestForToken;
    }

    // Semantic concept overlap check (boosts matches like pb -> Peanut Butter, guac -> Avocado)
    for (const gid of queryGroupIds) {
      if (hayGroupIds.has(gid)) {
        semanticHits++;
      }
    }
    if (semanticHits > 0) {
      // Give semantic group hits stronger weight when raw tokens didn't literally match (e.g. evoo -> olive oil)
      const bonus = exactOrPrefixHits === 0 ? Math.min(34, semanticHits * 18) : Math.min(18, semanticHits * 9);
      tokenScore += bonus;
    }

    // Multi-token coverage bonus if all query tokens matched directly or semantically
    const coveredCount = Math.min(qTokens.length, exactOrPrefixHits + fuzzyHits + semanticHits);
    const coverageRatio = coveredCount / qTokens.length;
    const avgPerToken = (tokenScore / Math.max(1, qTokens.length)) * (0.65 + 0.35 * coverageRatio);
    const scaledTokenScore = Math.min(92, avgPerToken * 2.5);

    if (scaledTokenScore > score) {
      score = scaledTokenScore;
      if (!reason) {
        if (exactOrPrefixHits > 0 && fuzzyHits === 0 && semanticHits === 0) {
          reason = exactOrPrefixHits === qTokens.length ? 'exact' : 'prefix';
        } else if (semanticHits > 0 && exactOrPrefixHits === 0) {
          reason = 'semantic';
        } else if (fuzzyHits > 0) {
          reason = 'fuzzy';
        } else {
          reason = 'semantic';
        }
      }
    } else if (semanticHits > 0 && !reason) {
      reason = 'semantic';
    }
  }

  if (score < 12) {
    return null;
  }

  const allTokensMatched =
    qTokens.length > 0 && exactOrPrefixHits >= qTokens.length && !food.macroWarning;
  const trustedExactBoost = allTokensMatched && isTrustedFoodSource(food) ? 18 : 0;
  const rawScore = score + sourcePriorityBonus(food) + trustedExactBoost + recencyBonus;
  return {
    food,
    score: Math.min(100, Math.round(rawScore)),
    rawScore,
    matchReason: reason,
    allTokensMatched,
    recencyTs,
  };
}

export function scoreFoodMatch(query: string, food: FoodItem): RankedFoodResult | null {
  const internal = scoreFoodMatchInternal(query, food);
  if (!internal) return null;
  return {
    food: internal.food,
    score: internal.score,
    matchReason: internal.matchReason,
  };
}

export function matchesSourceFilter(food: FoodItem, filter: SearchSourceFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'meals') return isVirtualSavedMealFoodId(food.id);
  if (filter === 'local') {
    return (
      !isVirtualSavedMealFoodId(food.id) &&
      (food.source === 'usda' || food.source === 'custom' || food.source === 'gemini' || food.source === 'usda_fdc' || food.source === 'openfoodfacts')
    );
  }
  if (filter === 'custom') {
    return !isVirtualSavedMealFoodId(food.id) && (food.source === 'custom' || food.source === 'gemini');
  }
  return food.source === filter;
}

/**
 * Deduplicates foods across local/saved/remote lists (preferring earlier lists)
 * and ranks matches using exact, prefix, fuzzy, semantic, source trust, and recency scoring.
 */
export function dedupeAndRankFoods(
  query: string,
  lists: FoodItem[][],
  limit = 40,
  options?: DedupeAndRankOptions,
): RankedFoodResult[] {
  const seenIds = new Set<string>();
  const seenBarcodes = new Set<string>();
  const seenSignatures = new Set<string>();
  const merged: FoodItem[] = [];

  for (const list of lists) {
    for (const item of list) {
      if (seenIds.has(item.id)) continue;
      const barcodeVariants = getBarcodeVariants(item.barcode);
      if (barcodeVariants.some((v) => seenBarcodes.has(v))) continue;
      const sig = `${normalizeText(item.name)}|${Math.round(item.kcalPer100g)}`;
      if (seenSignatures.has(sig)) continue;

      seenIds.add(item.id);
      for (const v of barcodeVariants) seenBarcodes.add(v);
      seenSignatures.add(sig);
      merged.push(item);
    }
  }

  const nowMs = options?.nowMs ?? Date.now();
  const trimmed = query.trim();
  if (!trimmed) {
    return merged
      .map((food) => {
        const recencyTs = getEffectiveRecencyTs(food, options?.recencyById);
        const bonus = sourcePriorityBonus(food) + recencyPriorityBonus(recencyTs, nowMs);
        return { food, recencyTs, bonus };
      })
      .sort((a, b) => {
        if (b.recencyTs !== a.recencyTs) return b.recencyTs - a.recencyTs;
        return b.bonus - a.bonus;
      })
      .slice(0, limit)
      .map(({ food, bonus }) => ({ food, score: Math.min(100, Math.round(50 + bonus)) }));
  }

  const ranked: InternalRankedResult[] = [];
  for (const food of merged) {
    const hit = scoreFoodMatchInternal(trimmed, food, options);
    if (hit) ranked.push(hit);
  }

  ranked.sort((a, b) => {
    if (b.rawScore !== a.rawScore) return b.rawScore - a.rawScore;
    if (b.recencyTs !== a.recencyTs) return b.recencyTs - a.recencyTs;
    return sourcePriorityBonus(b.food) - sourcePriorityBonus(a.food);
  });

  return ranked
    .slice(0, limit)
    .map(({ food, score, matchReason }) => ({ food, score, matchReason }));
}
