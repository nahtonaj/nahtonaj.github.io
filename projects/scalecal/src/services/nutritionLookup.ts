import { cacheFoodItem, findLocalFoodByBarcode } from '../data/db';
import { barcodesMatch, normalizeBarcode } from '../domain/barcode';
import { expandRemoteSearchQuery } from '../domain/foodSearch';
import { checkMacroConsistency, repairPer100Macros } from '../domain/macroRepair';
import { hasAnyDetails } from '../domain/nutrients';
import {
  detectBaseUnitFromText,
  detectBaseUnitFromUnit,
  parseUnitFromServingText,
} from '../domain/units';
import type { BaseUnit, DetailedNutrients, FoodItem } from '../domain/types';

export { checkMacroConsistency, repairPer100Macros };

const USDA_KEY_STORAGE = 'scalecal_usda_api_key';

export function getStoredUsdaApiKey(): string {
  if (typeof localStorage === 'undefined') return 'DEMO_KEY';
  const stored = localStorage.getItem(USDA_KEY_STORAGE)?.trim();
  return stored || 'DEMO_KEY';
}

export function setStoredUsdaApiKey(key: string): void {
  if (typeof localStorage === 'undefined') return;
  const trimmed = key.trim();
  if (!trimmed || trimmed === 'DEMO_KEY') {
    localStorage.removeItem(USDA_KEY_STORAGE);
  } else {
    localStorage.setItem(USDA_KEY_STORAGE, trimmed);
  }
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function numOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function convertUnitToGrams(amount: number, unitRaw?: string): number | undefined {
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const unit = (unitRaw ?? 'g').toLowerCase().trim().replace(/\./g, '').replace(/\s+/g, ' ');
  let grams: number;
  switch (unit) {
    case '':
    case 'g':
    case 'gr':
    case 'grm':
    case 'gram':
    case 'grams':
      grams = amount;
      break;
    case 'kg':
    case 'kilogram':
    case 'kilograms':
      grams = amount * 1000;
      break;
    case 'mg':
      grams = amount / 1000;
      break;
    case 'ml':
    case 'mlt':
    case 'milliliter':
    case 'milliliters':
      grams = amount;
      break;
    case 'cl':
      grams = amount * 10;
      break;
    case 'dl':
      grams = amount * 100;
      break;
    case 'l':
    case 'lt':
    case 'liter':
    case 'liters':
      grams = amount * 1000;
      break;
    case 'oz':
    case 'ounce':
    case 'ounces':
      grams = amount * 28.3495;
      break;
    case 'fl oz':
    case 'floz':
      grams = amount * 29.5735;
      break;
    case 'lb':
    case 'lbs':
    case 'pound':
    case 'pounds':
      grams = amount * 453.592;
      break;
    default:
      return undefined;
  }
  const rounded = round1(grams);
  return rounded > 0 ? rounded : undefined;
}

export function parseGramsFromQuantityText(text: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  const parenMatch = trimmed.match(
    /\(\s*(\d+(?:[.,]\d+)?)\s*(fl\.?\s*oz|oz|kg|mg|ml|cl|dl|g|l)\b[^)]*\)/i,
  );
  const directMatch =
    parenMatch ??
    trimmed.match(/(\d+(?:[.,]\d+)?)\s*(fl\.?\s*oz|oz|kg|mg|ml|cl|dl|g|l)\b/i);
  if (!directMatch) return undefined;

  const amount = Number(directMatch[1].replace(',', '.'));
  return convertUnitToGrams(amount, directMatch[2]);
}

export function cleanOpenFoodFactsBrand(rawBrands: unknown): string | undefined {
  const firstRaw =
    typeof rawBrands === 'string'
      ? rawBrands.split(',')[0]
      : Array.isArray(rawBrands)
        ? rawBrands.find((b) => typeof b === 'string' && b.trim())
        : undefined;
  if (typeof firstRaw !== 'string') return undefined;
  const trimmed = firstRaw.trim();
  if (!trimmed) return undefined;
  const withoutPrefix = trimmed.replace(/^[a-z]{2,3}:/i, '').trim();
  if (!withoutPrefix) return undefined;
  // Convert hyphenated lowercase taxonomy slugs (e.g. "ashfield-farm") into readable text
  if (/^[a-z0-9-]+$/.test(withoutPrefix) && withoutPrefix.includes('-') && withoutPrefix.length > 5) {
    return withoutPrefix
      .split('-')
      .filter(Boolean)
      .map((part) => part[0].toUpperCase() + part.slice(1))
      .join(' ');
  }
  return withoutPrefix;
}

export function parseOpenFoodFactsProduct(raw: Record<string, unknown>): FoodItem | null {
  const rawName = typeof raw.product_name === 'string' ? raw.product_name.trim() : '';
  if (!rawName) return null;

  const brand = cleanOpenFoodFactsBrand(raw.brands);
  const code =
    typeof raw.code === 'string'
      ? raw.code.trim()
      : typeof raw.code === 'number'
        ? String(raw.code)
        : undefined;

  const nutriments =
    raw.nutriments && typeof raw.nutriments === 'object'
      ? (raw.nutriments as Record<string, unknown>)
      : null;
  if (!nutriments) return null;

  const rawServingSize =
    typeof raw.serving_size === 'string' && raw.serving_size.trim()
      ? raw.serving_size.trim()
      : undefined;
  const rawServingQty = numOrNull(raw.serving_quantity);
  const rawServingQtyUnit =
    typeof raw.serving_quantity_unit === 'string' && raw.serving_quantity_unit.trim()
      ? raw.serving_quantity_unit.trim()
      : undefined;

  let baseUnit: BaseUnit = 'g';
  let servingGrams: number | undefined =
    rawServingQty !== null && rawServingQty > 0
      ? convertUnitToGrams(rawServingQty, rawServingQtyUnit ?? 'g')
      : undefined;
  if (rawServingQty !== null && rawServingQty > 0 && rawServingQtyUnit) {
    baseUnit = detectBaseUnitFromUnit(rawServingQtyUnit);
  }
  if (servingGrams === undefined && rawServingSize) {
    const parsedFromSize = parseUnitFromServingText(rawServingSize);
    if (parsedFromSize) {
      servingGrams = parsedFromSize.amount;
      baseUnit = parsedFromSize.baseUnit;
    }
  } else if (baseUnit === 'g' && rawServingSize) {
    const detectedFromSize = detectBaseUnitFromText(rawServingSize);
    if (detectedFromSize) baseUnit = detectedFromSize;
  }

  if (
    servingGrams === undefined &&
    rawServingSize &&
    /^1\s+(can|bottle|bar|pack|packet|pouch|container|cup|tub|carton|piece|unit|drink)\b/i.test(
      rawServingSize,
    )
  ) {
    const prodQty = numOrNull(raw.product_quantity);
    const prodUnit =
      typeof raw.product_quantity_unit === 'string' && raw.product_quantity_unit.trim()
        ? raw.product_quantity_unit.trim()
        : 'g';
    if (prodQty !== null && prodQty > 0) {
      servingGrams = convertUnitToGrams(prodQty, prodUnit);
      baseUnit = detectBaseUnitFromUnit(prodUnit);
    } else if (typeof raw.quantity === 'string' && raw.quantity.trim()) {
      const parsedFromProdQty = parseUnitFromServingText(raw.quantity);
      if (parsedFromProdQty) {
        servingGrams = parsedFromProdQty.amount;
        baseUnit = parsedFromProdQty.baseUnit;
      }
    }
  } else if (baseUnit === 'g') {
    const prodUnit =
      typeof raw.product_quantity_unit === 'string' ? raw.product_quantity_unit : undefined;
    if (prodUnit && detectBaseUnitFromUnit(prodUnit) === 'ml') {
      baseUnit = 'ml';
    } else if (typeof raw.quantity === 'string') {
      const detectedProd = detectBaseUnitFromText(raw.quantity);
      if (detectedProd === 'ml') baseUnit = 'ml';
    }
  }

  const has100gMacros =
    numOrNull(nutriments['proteins_100g']) !== null ||
    numOrNull(nutriments['carbohydrates_100g']) !== null ||
    numOrNull(nutriments['fat_100g']) !== null ||
    numOrNull(nutriments['energy-kcal_100g']) !== null ||
    numOrNull(nutriments['energy-kj_100g']) !== null ||
    numOrNull(nutriments['energy_100g']) !== null;

  const servingScale =
    !has100gMacros && servingGrams !== undefined && servingGrams > 0 ? 100 / servingGrams : null;
  const nutrimentPer100g = (key: string): number | null => {
    const v100 = numOrNull(nutriments[`${key}_100g`]);
    if (v100 !== null) return v100;
    if (servingScale !== null) {
      const vSrv = numOrNull(nutriments[`${key}_serving`]);
      if (vSrv !== null) return vSrv * servingScale;
    }
    return null;
  };

  let p = nutrimentPer100g('proteins') ?? 0;
  let c = nutrimentPer100g('carbohydrates') ?? 0;
  let f = nutrimentPer100g('fat') ?? 0;

  let kcal = nutrimentPer100g('energy-kcal');
  if (kcal === null) {
    const kj = nutrimentPer100g('energy-kj') ?? nutrimentPer100g('energy');
    if (kj !== null && kj > 0) {
      kcal = kj / 4.184;
    }
  }
  if (kcal === null && (p > 0 || c > 0 || f > 0)) {
    kcal = 4 * p + 4 * c + 9 * f;
  }

  if (kcal === null || (kcal <= 0 && p <= 0 && c <= 0 && f <= 0)) {
    return null;
  }

  if (servingGrams === undefined && kcal > 0) {
    const kcalServing = numOrNull(nutriments['energy-kcal_serving']);
    if (kcalServing !== null && kcalServing > 0) {
      const inferred = round1((kcalServing / kcal) * 100);
      if (inferred >= 1 && inferred <= 2000) {
        servingGrams = inferred;
      }
    }
  }

  if (servingGrams !== undefined && servingGrams > 0) {
    const repaired = repairPer100Macros({
      kcal,
      protein: p,
      carbs: c,
      fat: f,
      servingBaseAmount: servingGrams,
      servingValues: {
        kcal: numOrNull(nutriments['energy-kcal_serving']),
        protein: numOrNull(nutriments['proteins_serving']),
        carbs: numOrNull(nutriments['carbohydrates_serving']),
        fat: numOrNull(nutriments['fat_serving']),
      },
    });
    if (repaired.repaired) {
      kcal = repaired.kcal;
      p = repaired.protein;
      c = repaired.carbs;
      f = repaired.fat;
    }
  }

  const servingLabel =
    rawServingSize ??
    (servingGrams !== undefined ? `1 serving (${servingGrams}${baseUnit})` : undefined);

  const roundedKcal = Math.round(kcal);
  const roundedP = round1(p);
  const roundedC = round1(c);
  const roundedF = round1(f);

  const offToMg = (baseKey: string): number | undefined => {
    const val = nutrimentPer100g(baseKey);
    if (val === null) return undefined;
    const unitRaw = nutriments[`${baseKey}_unit`];
    const unit = typeof unitRaw === 'string' ? unitRaw.toLowerCase().trim() : 'g';
    if (unit === 'mg') return round1(val);
    if (unit === 'µg' || unit === 'mcg' || unit === 'ug') return round1(val / 1000);
    return round1(val * 1000);
  };

  const offToMcg = (baseKey: string): number | undefined => {
    const val = nutrimentPer100g(baseKey);
    if (val === null) return undefined;
    const unitRaw = nutriments[`${baseKey}_unit`];
    const unit = typeof unitRaw === 'string' ? unitRaw.toLowerCase().trim() : 'g';
    if (unit === 'µg' || unit === 'mcg' || unit === 'ug') return round1(val);
    if (unit === 'mg') return round1(val * 1000);
    return round1(val * 1_000_000);
  };

  const fiber = nutrimentPer100g('fiber');
  const sugar = nutrimentPer100g('sugars');
  const satFat = nutrimentPer100g('saturated-fat');
  const transFat = nutrimentPer100g('trans-fat');
  const monoFat = nutrimentPer100g('monounsaturated-fat');
  const polyFat = nutrimentPer100g('polyunsaturated-fat');

  let unsatFat: number | undefined;
  if (monoFat !== null || polyFat !== null) {
    unsatFat = round1((monoFat ?? 0) + (polyFat ?? 0));
  } else if (f > 0 && satFat !== null) {
    unsatFat = round1(Math.max(0, f - satFat - (transFat ?? 0)));
  }

  const rawDetails: DetailedNutrients = {
    ...(fiber !== null ? { fiberG: round1(fiber) } : {}),
    ...(sugar !== null ? { sugarG: round1(sugar) } : {}),
    ...(satFat !== null ? { saturatedFatG: round1(satFat) } : {}),
    ...(unsatFat !== undefined ? { unsaturatedFatG: unsatFat } : {}),
    ...(transFat !== null ? { transFatG: round1(transFat) } : {}),
    ...(offToMg('cholesterol') !== undefined ? { cholesterolMg: offToMg('cholesterol') } : {}),
    ...(offToMg('sodium') !== undefined ? { sodiumMg: offToMg('sodium') } : {}),
    ...(offToMg('potassium') !== undefined ? { potassiumMg: offToMg('potassium') } : {}),
    ...(offToMg('calcium') !== undefined ? { calciumMg: offToMg('calcium') } : {}),
    ...(offToMg('iron') !== undefined ? { ironMg: offToMg('iron') } : {}),
    ...(offToMcg('vitamin-a') !== undefined ? { vitaminAMcg: offToMcg('vitamin-a') } : {}),
    ...(offToMg('vitamin-c') !== undefined ? { vitaminCMg: offToMg('vitamin-c') } : {}),
    ...(offToMcg('vitamin-d') !== undefined ? { vitaminDMcg: offToMcg('vitamin-d') } : {}),
    ...(offToMcg('vitamin-b12') !== undefined ? { vitaminB12Mcg: offToMcg('vitamin-b12') } : {}),
  };
  const details = hasAnyDetails(rawDetails) ? rawDetails : undefined;

  const displayName = brand && !rawName.toLowerCase().includes(brand.toLowerCase())
    ? `${brand} — ${rawName}`
    : rawName;

  return {
    id: code ? `off-${code}` : `off-${displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`,
    name: displayName,
    brand,
    barcode: normalizeBarcode(code),
    category: 'Open Food Facts',
    kcalPer100g: roundedKcal,
    protein100g: roundedP,
    carbs100g: roundedC,
    fat100g: roundedF,
    servingLabel,
    servingGrams,
    ...(baseUnit === 'ml' ? { baseUnit } : {}),
    details,
    source: 'openfoodfacts',
    macroWarning: checkMacroConsistency(roundedKcal, roundedP, roundedC, roundedF),
  };
}

const OFF_FIELDS =
  'code,product_name,brands,serving_size,serving_quantity,serving_quantity_unit,product_quantity,product_quantity_unit,quantity,nutriments';

async function lookupBarcodeUsdaFdc(
  cleanBarcode: string,
  apiKey?: string,
): Promise<FoodItem | null> {
  const key = (apiKey ?? getStoredUsdaApiKey()).trim() || 'DEMO_KEY';
  const url = `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(key)}&query=${encodeURIComponent(cleanBarcode)}&pageSize=8&dataType=Branded`;
  const resp = await fetch(url);
  if (!resp.ok) {
    return null;
  }
  let data: { foods?: unknown[] };
  try {
    data = (await resp.json()) as { foods?: unknown[] };
  } catch {
    return null;
  }
  const rawFoods = Array.isArray(data.foods) ? data.foods : [];
  for (const f of rawFoods) {
    if (!f || typeof f !== 'object') continue;
    const parsed = parseUsdaFdcFood(f as Record<string, unknown>);
    if (parsed && barcodesMatch(parsed.barcode, cleanBarcode)) {
      return { ...parsed, barcode: cleanBarcode };
    }
  }
  return null;
}

export async function lookupBarcodeOpenFoodFacts(
  barcode: string,
): Promise<{ item: FoodItem | null; fromCache: boolean }> {
  const clean = normalizeBarcode(barcode) ?? barcode.trim();
  if (!clean) {
    throw new Error('Enter or scan a barcode number.');
  }

  const cached = await findLocalFoodByBarcode(clean);
  if (cached && !(cached.source === 'openfoodfacts' && !cached.servingGrams)) {
    return { item: cached, fromCache: true };
  }

  const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(clean)}.json?fields=${OFF_FIELDS}`;
  let offError: unknown = null;
  let offItem: FoodItem | null = null;
  try {
    const resp = await fetch(url);
    if (!resp.ok) {
      if (resp.status !== 404) {
        offError = new Error(`Open Food Facts returned HTTP ${resp.status}`);
      }
    } else {
      const data = (await resp.json()) as {
        status?: number;
        product?: Record<string, unknown>;
      };
      if (data.status !== 0 && data.product) {
        const parsed = parseOpenFoodFactsProduct({ code: clean, ...data.product });
        if (parsed) {
          offItem = { ...parsed, barcode: clean };
        }
      }
    }
  } catch (err) {
    offError = err;
  }

  if (offItem) {
    await cacheFoodItem(offItem);
    return { item: offItem, fromCache: false };
  }

  if (cached && offError) {
    return { item: cached, fromCache: true };
  }

  try {
    const usdaItem = await lookupBarcodeUsdaFdc(clean);
    if (usdaItem) {
      await cacheFoodItem(usdaItem);
      return { item: usdaItem, fromCache: false };
    }
  } catch {
    // Fall through to cached / miss / OFF error handling below
  }

  if (cached) {
    return { item: cached, fromCache: true };
  }
  if (offError) {
    throw offError;
  }
  return { item: null, fromCache: false };
}

export async function searchOpenFoodFacts(query: string): Promise<FoodItem[]> {
  const q = query.trim();
  if (!q) return [];

  const primaryUrl = `https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=12&fields=${OFF_FIELDS}`;
  const fallbackUrl = `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=12&fields=${OFF_FIELDS}`;

  let data: { hits?: unknown[]; products?: unknown[] } | null = null;
  try {
    const resp = await fetch(primaryUrl);
    if (resp.ok) {
      data = (await resp.json()) as { hits?: unknown[]; products?: unknown[] };
    }
  } catch {
    // Fall back to world.openfoodfacts.org CGI search
  }

  if (!data) {
    const resp = await fetch(fallbackUrl);
    if (!resp.ok) {
      throw new Error(`Open Food Facts search failed (HTTP ${resp.status})`);
    }
    data = (await resp.json()) as { hits?: unknown[]; products?: unknown[] };
  }

  const rawList = Array.isArray(data.hits)
    ? data.hits
    : Array.isArray(data.products)
      ? data.products
      : [];

  const items: FoodItem[] = [];
  for (const entry of rawList) {
    if (entry && typeof entry === 'object') {
      const parsed = parseOpenFoodFactsProduct(entry as Record<string, unknown>);
      if (parsed) items.push(parsed);
    }
  }
  return items;
}

export function parseUsdaFdcFood(raw: Record<string, unknown>): FoodItem | null {
  const fdcId = numOrNull(raw.fdcId);
  const desc = typeof raw.description === 'string' ? raw.description.trim() : '';
  if (!fdcId || !desc) return null;

  const brandRaw =
    typeof raw.brandName === 'string' && raw.brandName.trim()
      ? raw.brandName.trim()
      : typeof raw.brandOwner === 'string' && raw.brandOwner.trim()
        ? raw.brandOwner.trim()
        : undefined;

  const category =
    typeof raw.foodCategory === 'string' && raw.foodCategory.trim()
      ? raw.foodCategory.trim()
      : 'USDA FDC';

  const barcode = normalizeBarcode(
    typeof raw.gtinUpc === 'string' ? raw.gtinUpc : undefined,
  );

  const nutrients = Array.isArray(raw.foodNutrients)
    ? (raw.foodNutrients as Array<Record<string, unknown>>)
    : [];

  let kcal: number | null = null;
  let kj: number | null = null;
  let protein = 0;
  let carbs = 0;
  let fat = 0;

  let monoFat: number | undefined;
  let polyFat: number | undefined;
  const rawDetails: DetailedNutrients = {};

  for (const n of nutrients) {
    const num = n.nutrientNumber !== undefined ? String(n.nutrientNumber) : '';
    const id = numOrNull(n.nutrientId);
    const val = numOrNull(n.value);
    const unit = typeof n.unitName === 'string' ? n.unitName.toUpperCase() : '';
    if (val === null) continue;

    if (num === '208' || id === 1008 || ((num === '957' || num === '958') && unit === 'KCAL')) {
      if (kcal === null || num === '208') kcal = val;
    } else if (num === '268' || id === 1062) {
      kj = val;
    } else if (num === '203' || id === 1003) {
      protein = val;
    } else if (num === '205' || id === 1005) {
      carbs = val;
    } else if (num === '204' || id === 1004) {
      fat = val;
    } else if (num === '291' || id === 1079) {
      rawDetails.fiberG = round1(val);
    } else if (num === '269' || id === 2000) {
      rawDetails.sugarG = round1(val);
    } else if (num === '606' || id === 1258) {
      rawDetails.saturatedFatG = round1(val);
    } else if (num === '645' || id === 1292) {
      monoFat = val;
    } else if (num === '646' || id === 1293) {
      polyFat = val;
    } else if (num === '605' || id === 1257) {
      rawDetails.transFatG = round1(val);
    } else if (num === '601' || id === 1253) {
      rawDetails.cholesterolMg = round1(val);
    } else if (num === '307' || id === 1093) {
      rawDetails.sodiumMg = round1(val);
    } else if (num === '306' || id === 1092) {
      rawDetails.potassiumMg = round1(val);
    } else if (num === '301' || id === 1087) {
      rawDetails.calciumMg = round1(val);
    } else if (num === '303' || id === 1089) {
      rawDetails.ironMg = round1(val);
    } else if (num === '320' || id === 1106) {
      rawDetails.vitaminAMcg = round1(val);
    } else if (num === '401' || id === 1162) {
      rawDetails.vitaminCMg = round1(val);
    } else if (num === '328' || id === 1114) {
      rawDetails.vitaminDMcg = round1(val);
    } else if (num === '418' || id === 1178) {
      rawDetails.vitaminB12Mcg = round1(val);
    }
  }

  if (monoFat !== undefined || polyFat !== undefined) {
    rawDetails.unsaturatedFatG = round1((monoFat ?? 0) + (polyFat ?? 0));
  } else if (fat > 0 && rawDetails.saturatedFatG !== undefined) {
    rawDetails.unsaturatedFatG = round1(
      Math.max(0, fat - rawDetails.saturatedFatG - (rawDetails.transFatG ?? 0)),
    );
  }
  const details = hasAnyDetails(rawDetails) ? rawDetails : undefined;

  if (kcal === null && kj !== null) {
    kcal = kj / 4.184;
  }
  if (kcal === null && (protein > 0 || carbs > 0 || fat > 0)) {
    kcal = 4 * protein + 4 * carbs + 9 * fat;
  }
  if (kcal === null) return null;

  const displayName =
    brandRaw && !desc.toLowerCase().includes(brandRaw.toLowerCase())
      ? `${brandRaw} — ${desc}`
      : desc;

  const rawServingSize = numOrNull(raw.servingSize);
  const rawServingUnit =
    typeof raw.servingSizeUnit === 'string' && raw.servingSizeUnit.trim()
      ? raw.servingSizeUnit.trim()
      : 'g';
  const household =
    typeof raw.householdServingFullText === 'string' && raw.householdServingFullText.trim()
      ? raw.householdServingFullText.trim()
      : undefined;
  let baseUnit: BaseUnit = detectBaseUnitFromUnit(rawServingUnit);
  if (baseUnit === 'g' && household) {
    const hhUnit = detectBaseUnitFromText(household);
    if (hhUnit === 'ml') baseUnit = 'ml';
  }
  const servingGrams =
    rawServingSize !== null && rawServingSize > 0
      ? convertUnitToGrams(rawServingSize, rawServingUnit)
      : undefined;

  let fixedKcal = kcal;
  let fixedP = protein;
  let fixedC = carbs;
  let fixedF = fat;
  if (servingGrams !== undefined && servingGrams > 0) {
    const repaired = repairPer100Macros({
      kcal,
      protein,
      carbs,
      fat,
      servingBaseAmount: servingGrams,
    });
    if (repaired.repaired) {
      fixedKcal = repaired.kcal;
      fixedP = repaired.protein;
      fixedC = repaired.carbs;
      fixedF = repaired.fat;
    }
  }

  const finalRoundedKcal = Math.round(fixedKcal);
  const finalRoundedP = round1(fixedP);
  const finalRoundedC = round1(fixedC);
  const finalRoundedF = round1(fixedF);

  const servingLabel =
    household && servingGrams !== undefined
      ? /\b(g|ml|oz)\b/i.test(household)
        ? household
        : `${household} (${servingGrams}${baseUnit})`
      : household ?? (servingGrams !== undefined ? `${servingGrams}${baseUnit}` : undefined);

  return {
    id: `fdc-${fdcId}`,
    fdcId,
    name: displayName,
    brand: brandRaw,
    barcode,
    category,
    kcalPer100g: finalRoundedKcal,
    protein100g: finalRoundedP,
    carbs100g: finalRoundedC,
    fat100g: finalRoundedF,
    servingLabel,
    servingGrams,
    ...(baseUnit === 'ml' ? { baseUnit } : {}),
    details,
    source: 'usda_fdc',
    macroWarning: checkMacroConsistency(
      finalRoundedKcal,
      finalRoundedP,
      finalRoundedC,
      finalRoundedF,
    ),
  };
}

export async function searchUsdaFdc(query: string, apiKey?: string): Promise<FoodItem[]> {
  const q = query.trim();
  if (!q) return [];
  const key = (apiKey ?? getStoredUsdaApiKey()).trim() || 'DEMO_KEY';

  const url = `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(key)}&query=${encodeURIComponent(q)}&pageSize=12&dataType=${encodeURIComponent('Foundation,SR Legacy,Survey (FNDDS),Branded')}`;
  const resp = await fetch(url);
  if (!resp.ok) {
    if (resp.status === 429) {
      throw new Error(
        'USDA DEMO_KEY rate limit reached. Add a free api.data.gov key in Tools → Nutrition Databases.',
      );
    }
    throw new Error(`USDA FoodData Central returned HTTP ${resp.status}`);
  }

  let data: { foods?: unknown[] };
  try {
    data = (await resp.json()) as { foods?: unknown[] };
  } catch {
    throw new Error('USDA FoodData Central returned an unreadable response (likely rate-limited).');
  }
  const rawFoods = Array.isArray(data.foods) ? data.foods : [];
  const results: FoodItem[] = [];
  for (const f of rawFoods) {
    if (f && typeof f === 'object') {
      const parsed = parseUsdaFdcFood(f as Record<string, unknown>);
      if (parsed) results.push(parsed);
    }
  }
  return results;
}

export async function searchRemoteFoodDatabases(query: string): Promise<{
  usda: FoodItem[];
  off: FoodItem[];
  warnings: string[];
}> {
  const expanded = expandRemoteSearchQuery(query);
  if (!expanded) {
    return { usda: [], off: [], warnings: [] };
  }

  const [usdaRes, offRes] = await Promise.allSettled([
    searchUsdaFdc(expanded),
    searchOpenFoodFacts(expanded),
  ]);

  const warnings: string[] = [];
  const usda = usdaRes.status === 'fulfilled' ? usdaRes.value : [];
  if (usdaRes.status === 'rejected') {
    warnings.push(
      usdaRes.reason instanceof Error ? usdaRes.reason.message : 'USDA search unavailable',
    );
  }

  const off = offRes.status === 'fulfilled' ? offRes.value : [];
  if (offRes.status === 'rejected') {
    warnings.push(
      offRes.reason instanceof Error ? offRes.reason.message : 'Open Food Facts unavailable',
    );
  }

  return { usda, off, warnings };
}
