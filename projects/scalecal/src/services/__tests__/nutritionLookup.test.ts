import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoodItem } from '../../domain/types';

const mockCacheFoodItem = vi.fn<(item: FoodItem) => Promise<void>>(async () => {});
const mockFindLocalFoodByBarcode = vi.fn<(barcode: string) => Promise<FoodItem | undefined>>(
  async () => undefined,
);

vi.mock('../../data/db', () => ({
  cacheFoodItem: (item: FoodItem) => mockCacheFoodItem(item),
  findLocalFoodByBarcode: (barcode: string) => mockFindLocalFoodByBarcode(barcode),
}));

import {
  checkMacroConsistency,
  cleanOpenFoodFactsBrand,
  convertUnitToGrams,
  lookupBarcodeOpenFoodFacts,
  parseGramsFromQuantityText,
  parseOpenFoodFactsProduct,
  parseUsdaFdcFood,
  repairPer100Macros,
} from '../nutritionLookup';

describe('nutritionLookup parsers', () => {
  it('parses Open Food Facts product with energy-kcal_100g', () => {
    const item = parseOpenFoodFactsProduct({
      code: '3017620422003',
      product_name: 'Nutella',
      brands: 'Ferrero, Nutella',
      nutriments: {
        'energy-kcal_100g': 539,
        proteins_100g: 6.3,
        carbohydrates_100g: 57.5,
        fat_100g: 30.9,
        fiber_100g: 4.1,
        sugars_100g: 56.3,
        'saturated-fat_100g': 10.6,
        'trans-fat_100g': 0.1,
        sodium_100g: 0.042,
        calcium_100g: 120,
        calcium_unit: 'mg',
        'vitamin-c_100g': 0.005,
      },
    });
    expect(item).not.toBeNull();
    expect(item?.id).toBe('off-3017620422003');
    expect(item?.name).toBe('Ferrero — Nutella');
    expect(item?.kcalPer100g).toBe(539);
    expect(item?.protein100g).toBe(6.3);
    expect(item?.carbs100g).toBe(57.5);
    expect(item?.fat100g).toBe(30.9);
    expect(item?.details?.fiberG).toBe(4.1);
    expect(item?.details?.sugarG).toBe(56.3);
    expect(item?.details?.saturatedFatG).toBe(10.6);
    expect(item?.details?.transFatG).toBe(0.1);
    expect(item?.details?.unsaturatedFatG).toBe(20.2);
    expect(item?.details?.sodiumMg).toBe(42);
    expect(item?.details?.calciumMg).toBe(120);
    expect(item?.details?.vitaminCMg).toBe(5);
    expect(item?.macroWarning).toBeUndefined();
  });

  it('converts energy-kj_100g to kcal when energy-kcal_100g is missing', () => {
    const item = parseOpenFoodFactsProduct({
      code: '123456',
      product_name: 'Oat Drink',
      nutriments: {
        'energy-kj_100g': 418.4,
        proteins_100g: 1,
        carbohydrates_100g: 15,
        fat_100g: 3,
      },
    });
    expect(item?.kcalPer100g).toBe(100);
  });

  it('returns null when product has no name or nutrition', () => {
    expect(parseOpenFoodFactsProduct({ code: '000', nutriments: {} })).toBeNull();
    expect(parseOpenFoodFactsProduct({ product_name: 'Water' })).toBeNull();
  });

  it('flags inconsistent calorie vs macro labels', () => {
    const warning = checkMacroConsistency(100, 20, 30, 15); // expected 335
    expect(warning).toContain('verify label');
  });

  it('parses USDA FDC food with standard nutrient numbers 208/203/205/204', () => {
    const item = parseUsdaFdcFood({
      fdcId: 171477,
      description: 'Chicken, broilers or fryers, breast, meat only, cooked, roasted',
      foodCategory: 'Poultry Products',
      foodNutrients: [
        { nutrientNumber: '208', unitName: 'KCAL', value: 165 },
        { nutrientNumber: '203', unitName: 'G', value: 31 },
        { nutrientNumber: '205', unitName: 'G', value: 0 },
        { nutrientNumber: '204', unitName: 'G', value: 3.6 },
        { nutrientNumber: '606', unitName: 'G', value: 1.0 },
        { nutrientNumber: '645', unitName: 'G', value: 1.2 },
        { nutrientNumber: '646', unitName: 'G', value: 0.8 },
        { nutrientNumber: '601', unitName: 'MG', value: 85 },
        { nutrientNumber: '307', unitName: 'MG', value: 74 },
        { nutrientNumber: '320', unitName: 'UG', value: 6 },
        { nutrientNumber: '418', unitName: 'UG', value: 0.3 },
      ],
    });
    expect(item?.id).toBe('fdc-171477');
    expect(item?.source).toBe('usda_fdc');
    expect(item?.kcalPer100g).toBe(165);
    expect(item?.protein100g).toBe(31);
    expect(item?.fat100g).toBe(3.6);
    expect(item?.details?.saturatedFatG).toBe(1.0);
    expect(item?.details?.unsaturatedFatG).toBe(2.0);
    expect(item?.details?.cholesterolMg).toBe(85);
    expect(item?.details?.sodiumMg).toBe(74);
    expect(item?.details?.vitaminAMcg).toBe(6);
    expect(item?.details?.vitaminB12Mcg).toBe(0.3);
  });

  it('handles USDA Atwater General Factors (957) and Branded foods', () => {
    const item = parseUsdaFdcFood({
      fdcId: 999999,
      description: 'Greek Yogurt Plain',
      brandOwner: 'Chobani',
      gtinUpc: '894700010045',
      foodNutrients: [
        { nutrientNumber: '957', unitName: 'KCAL', value: 59 },
        { nutrientId: 1003, unitName: 'G', value: 10.2 },
        { nutrientId: 1005, unitName: 'G', value: 3.6 },
        { nutrientId: 1004, unitName: 'G', value: 0.4 },
      ],
    });
    expect(item?.name).toBe('Chobani — Greek Yogurt Plain');
    expect(item?.barcode).toBe('894700010045');
    expect(item?.kcalPer100g).toBe(59);
  });

  it('parses Open Food Facts serving_quantity and serving_size in g, ml, oz, and commas', () => {
    expect(convertUnitToGrams(55, 'g')).toBe(55);
    expect(convertUnitToGrams(355, 'ml')).toBe(355);
    expect(convertUnitToGrams(2, 'oz')).toBe(56.7);
    expect(parseGramsFromQuantityText('1 bar (55 g)')).toBe(55);
    expect(parseGramsFromQuantityText('1 can (12 fl oz)')).toBe(354.9);
    expect(parseGramsFromQuantityText('30,5 g')).toBe(30.5);

    const item = parseOpenFoodFactsProduct({
      code: '0123456789012',
      product_name: 'Quest Chocolate Chip Cookie Dough Bar',
      brands: 'Quest',
      serving_size: '1 bar (60 g)',
      serving_quantity: 60,
      serving_quantity_unit: 'g',
      nutriments: {
        'energy-kcal_100g': 317,
        proteins_100g: 35,
        carbohydrates_100g: 35,
        fat_100g: 13.3,
      },
    });
    expect(item?.servingGrams).toBe(60);
    expect(item?.servingLabel).toBe('1 bar (60 g)');
  });

  it('parses grams from serving_size text or single-can product_quantity fallback', () => {
    const fromText = parseOpenFoodFactsProduct({
      code: '111222333444',
      product_name: 'Greek Yogurt Cup',
      serving_size: '1 container (150 g)',
      nutriments: {
        'energy-kcal_100g': 60,
        proteins_100g: 10,
        carbohydrates_100g: 4,
        fat_100g: 0,
      },
    });
    expect(fromText?.servingGrams).toBe(150);
    expect(fromText?.servingLabel).toBe('1 container (150 g)');

    const fromCanFallback = parseOpenFoodFactsProduct({
      code: '999888777666',
      product_name: 'Sparkling Energy',
      serving_size: '1 can',
      product_quantity: 355,
      product_quantity_unit: 'ml',
      nutriments: {
        'energy-kcal_100g': 3,
        proteins_100g: 0,
        carbohydrates_100g: 0.7,
        fat_100g: 0,
      },
    });
    expect(fromCanFallback?.servingGrams).toBe(355);
  });

  it('infers servingGrams from energy-kcal_serving and normalizes serving-only OFF entries', () => {
    const inferred = parseOpenFoodFactsProduct({
      code: '444555666777',
      product_name: 'Clif Bar',
      nutriments: {
        'energy-kcal_100g': 382,
        'energy-kcal_serving': 260,
        proteins_100g: 14.7,
        carbohydrates_100g: 64.7,
        fat_100g: 7.4,
      },
    });
    expect(inferred?.servingGrams).toBe(68.1);
    expect(inferred?.servingLabel).toBe('1 serving (68.1g)');

    const servingOnly = parseOpenFoodFactsProduct({
      code: '777666555444',
      product_name: 'Protein Shake',
      serving_size: '1 bottle (330 ml)',
      nutriments: {
        'energy-kcal_serving': 165,
        proteins_serving: 33,
        carbohydrates_serving: 6.6,
        fat_serving: 3.3,
      },
    });
    expect(servingOnly?.servingGrams).toBe(330);
    expect(servingOnly?.kcalPer100g).toBe(50);
    expect(servingOnly?.protein100g).toBe(10);
    expect(servingOnly?.carbs100g).toBe(2);
    expect(servingOnly?.fat100g).toBe(1);
  });

  it('parses USDA FDC Branded servingSize and householdServingFullText', () => {
    const item = parseUsdaFdcFood({
      fdcId: 555123,
      description: 'Cheddar Cheese Slices',
      brandName: 'Tillamook',
      servingSize: 28,
      servingSizeUnit: 'g',
      householdServingFullText: '1 slice',
      foodNutrients: [
        { nutrientNumber: '208', unitName: 'KCAL', value: 402 },
        { nutrientNumber: '203', unitName: 'G', value: 25 },
        { nutrientNumber: '205', unitName: 'G', value: 3.6 },
        { nutrientNumber: '204', unitName: 'G', value: 33 },
      ],
    });
    expect(item?.servingGrams).toBe(28);
    expect(item?.servingLabel).toBe('1 slice (28g)');
  });

  it('repairs corrupted per-serving protein entered as per-100g on a 414ml protein shake (prevents 99g bug)', () => {
    // Exact Open Food Facts payload shape observed for Core Power 414ml chocolate shake:
    // kcal/100ml = 41.06 (170/4.14), carbs/100ml = 1.93, fat/100ml = 1.09, but proteins_100g = 24
    const item = parseOpenFoodFactsProduct({
      code: '0811620020154',
      product_name: 'Core Power High Protein Milk Shake Chocolate',
      brands: 'Fairlife',
      serving_size: '1 bottle (414 ml)',
      serving_quantity: 414,
      serving_quantity_unit: 'ml',
      nutriments: {
        'energy-kcal_100g': 41.0628,
        'energy-kcal_serving': 170,
        proteins_100g: 24,
        proteins_serving: 99.4,
        carbohydrates_100g: 1.93237,
        carbohydrates_serving: 8,
        fat_100g: 1.08696,
        fat_serving: 4.5,
      },
    });
    expect(item).not.toBeNull();
    expect(item?.baseUnit).toBe('ml');
    expect(item?.servingGrams).toBe(414);
    expect(item?.protein100g).toBeCloseTo(5.8, 1);
    const proteinAt414ml = Math.round(((item!.protein100g * 414) / 100) * 10) / 10;
    expect(proteinAt414ml).toBe(24);
    expect(item?.macroWarning).toBeUndefined();
  });

  it('preserves clean 26g-protein 414ml Fairlife Core Power without mis-scaling', () => {
    const item = parseOpenFoodFactsProduct({
      code: '0811620020155',
      product_name: 'Core Power - 26',
      brands: 'Fairlife',
      serving_size: '1 Bottle (414 ml)',
      serving_quantity: 414,
      serving_quantity_unit: 'ml',
      nutriments: {
        'energy-kcal_100g': 41.0628,
        'energy-kcal_serving': 170,
        proteins_100g: 6.28019,
        proteins_serving: 26,
        carbohydrates_100g: 1.44927,
        carbohydrates_serving: 6,
        fat_100g: 1.08695,
        fat_serving: 4.5,
      },
    });
    expect(item).not.toBeNull();
    expect(item?.baseUnit).toBe('ml');
    expect(item?.servingGrams).toBe(414);
    const proteinAt414ml = Math.round(((item!.protein100g * 414) / 100) * 10) / 10;
    expect(proteinAt414ml).toBeCloseTo(26, 0);
    expect(item?.macroWarning).toBeUndefined();
  });

  it('preserves ml baseUnit for USDA FDC liquid foods and does not alter legitimate labels', () => {
    const liquid = parseUsdaFdcFood({
      fdcId: 888001,
      description: 'Vanilla Protein Shake',
      brandName: 'Fairlife',
      servingSize: 414,
      servingSizeUnit: 'ml',
      householdServingFullText: '1 bottle',
      foodNutrients: [
        { nutrientNumber: '208', unitName: 'KCAL', value: 41 },
        { nutrientNumber: '203', unitName: 'G', value: 6.28 },
        { nutrientNumber: '205', unitName: 'G', value: 1.45 },
        { nutrientNumber: '204', unitName: 'G', value: 1.09 },
      ],
    });
    expect(liquid?.baseUnit).toBe('ml');
    expect(liquid?.servingGrams).toBe(414);
    expect(liquid?.servingLabel).toBe('1 bottle (414ml)');

    // Legitimate high-fiber/low-net-carb food near 100g should remain unchanged by repairPer100Macros
    const unchanged = repairPer100Macros({
      kcal: 200,
      protein: 20,
      carbs: 15,
      fat: 7,
      servingBaseAmount: 60,
    });
    expect(unchanged.repaired).toBe(false);
  });

  it('strips Open Food Facts taxonomy prefixes (xx:, en:) from brands', () => {
    expect(cleanOpenFoodFactsBrand('xx:kirkland')).toBe('kirkland');
    expect(cleanOpenFoodFactsBrand('xx:ashfield-farm,xx:aldi')).toBe('Ashfield Farm');
    expect(cleanOpenFoodFactsBrand('en:nature-valley')).toBe('Nature Valley');
    expect(cleanOpenFoodFactsBrand(['xx:chobani'])).toBe('chobani');

    const item = parseOpenFoodFactsProduct({
      code: '009661999999',
      product_name: 'Boneless Chicken Breasts',
      brands: 'xx:butcher-s-speciality',
      serving_size: '112 g',
      nutriments: {
        'energy-kcal_100g': 115,
        proteins_100g: 22,
        carbohydrates_100g: 0,
        fat_100g: 3,
      },
    });
    expect(item?.brand).toBe('Butcher S Speciality');
    expect(item?.name).toBe('Butcher S Speciality — Boneless Chicken Breasts');
  });
});

describe('lookupBarcodeOpenFoodFacts caching and USDA fallback', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockCacheFoodItem.mockClear();
    mockFindLocalFoodByBarcode.mockReset();
    mockFindLocalFoodByBarcode.mockResolvedValue(undefined);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns local cache hits without hitting the network', async () => {
    const cachedItem: FoodItem = {
      id: 'custom-bar',
      name: 'Cached Protein Bar',
      barcode: '099988877766',
      category: 'Custom',
      kcalPer100g: 380,
      protein100g: 35,
      carbs100g: 30,
      fat100g: 12,
      servingGrams: 55,
      source: 'custom',
    };
    mockFindLocalFoodByBarcode.mockResolvedValueOnce(cachedItem);
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const res = await lookupBarcodeOpenFoodFacts('0099988877766');
    expect(res).toEqual({ item: cachedItem, fromCache: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mockCacheFoodItem).not.toHaveBeenCalled();
  });

  it('falls back to USDA FDC Branded GTIN lookup on OFF 404 (matching UPC-A/EAN-13) and caches the item', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('world.openfoodfacts.org')) {
        return new Response(null, { status: 404 });
      }
      if (url.includes('api.nal.usda.gov')) {
        return new Response(
          JSON.stringify({
            foods: [
              {
                fdcId: 555123,
                description: 'Protein Bar Chocolate',
                brandName: 'Quest',
                gtinUpc: '0088884900001',
                servingSize: 60,
                servingSizeUnit: 'g',
                foodNutrients: [
                  { nutrientNumber: '208', unitName: 'KCAL', value: 317 },
                  { nutrientNumber: '203', unitName: 'G', value: 35 },
                  { nutrientNumber: '205', unitName: 'G', value: 36.7 },
                  { nutrientNumber: '204', unitName: 'G', value: 13.3 },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(null, { status: 500 });
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const res = await lookupBarcodeOpenFoodFacts('088884900001');
    expect(res.fromCache).toBe(false);
    expect(res.item?.source).toBe('usda_fdc');
    expect(res.item?.barcode).toBe('088884900001');
    expect(res.item?.name).toBe('Quest — Protein Bar Chocolate');
    expect(mockCacheFoodItem).toHaveBeenCalledTimes(1);
    expect(mockCacheFoodItem).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'fdc-555123',
        barcode: '088884900001',
      }),
    );
  });
});
