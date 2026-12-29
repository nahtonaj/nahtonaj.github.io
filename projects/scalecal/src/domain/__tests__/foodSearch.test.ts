import { describe, expect, it } from 'vitest';
import {
  dedupeAndRankFoods,
  expandRemoteSearchQuery,
  scoreFoodMatch,
} from '../foodSearch';
import type { FoodItem } from '../types';

const TEST_FOODS: FoodItem[] = [
  {
    id: 'usda-chicken-breast',
    name: 'Chicken Breast, grilled/cooked',
    category: 'Protein',
    kcalPer100g: 165,
    protein100g: 31,
    carbs100g: 0,
    fat100g: 3.6,
    source: 'usda',
  },
  {
    id: 'usda-avocado',
    name: 'Avocado',
    category: 'Produce',
    kcalPer100g: 160,
    protein100g: 2,
    carbs100g: 8.5,
    fat100g: 14.7,
    source: 'usda',
  },
  {
    id: 'usda-peanut-butter',
    name: 'Peanut Butter, smooth',
    category: 'Fats & Spreads',
    kcalPer100g: 588,
    protein100g: 25.1,
    carbs100g: 20,
    fat100g: 50.4,
    source: 'usda',
  },
  {
    id: 'usda-olive-oil',
    name: 'Extra Virgin Olive Oil',
    category: 'Oils & Sauces',
    kcalPer100g: 884,
    protein100g: 0,
    carbs100g: 0,
    fat100g: 100,
    source: 'usda',
  },
  {
    id: 'usda-broccoli',
    name: 'Broccoli, steamed',
    category: 'Produce',
    kcalPer100g: 35,
    protein100g: 2.4,
    carbs100g: 7.2,
    fat100g: 0.4,
    source: 'usda',
  },
  {
    id: 'usda-greek-yogurt',
    name: 'Greek Yogurt, Plain Nonfat',
    category: 'Dairy',
    kcalPer100g: 59,
    protein100g: 10.2,
    carbs100g: 3.6,
    fat100g: 0.4,
    source: 'usda',
  },
  {
    id: 'usda-potato',
    name: 'Russet Potato, baked',
    category: 'Produce',
    kcalPer100g: 97,
    protein100g: 2.6,
    carbs100g: 21.4,
    fat100g: 0.1,
    source: 'usda',
  },
  {
    id: 'usda-chickpeas',
    name: 'Chickpeas, cooked/drained',
    category: 'Legumes',
    kcalPer100g: 164,
    protein100g: 8.9,
    carbs100g: 27.4,
    fat100g: 2.6,
    source: 'usda',
  },
  {
    id: 'usda-pasta',
    name: 'Pasta, cooked',
    category: 'Grains',
    kcalPer100g: 158,
    protein100g: 5.8,
    carbs100g: 30.9,
    fat100g: 0.9,
    source: 'usda',
  },
];

describe('foodSearch', () => {
  it('ranks exact and prefix matches above fuzzy or semantic matches', () => {
    const chickenBreastExact = scoreFoodMatch('chicken breast', TEST_FOODS[0]);
    const fuzzyMatch = scoreFoodMatch('chiken brest', TEST_FOODS[0]);
    expect(chickenBreastExact).not.toBeNull();
    expect(fuzzyMatch).not.toBeNull();
    expect(chickenBreastExact!.score).toBeGreaterThan(fuzzyMatch!.score);
  });

  it('matches common misspellings via fuzzy distance and bigrams', () => {
    const chiken = dedupeAndRankFoods('chiken brest', [TEST_FOODS]);
    expect(chiken[0]?.food.id).toBe('usda-chicken-breast');

    const avacado = dedupeAndRankFoods('avacado', [TEST_FOODS]);
    expect(avacado[0]?.food.id).toBe('usda-avocado');

    const brocoli = dedupeAndRankFoods('brocoli', [TEST_FOODS]);
    expect(brocoli[0]?.food.id).toBe('usda-broccoli');

    const yoghurt = dedupeAndRankFoods('yoghurt', [TEST_FOODS]);
    expect(yoghurt[0]?.food.id).toBe('usda-greek-yogurt');
  });

  it('matches shorthand and culinary synonyms semantically', () => {
    const pb = dedupeAndRankFoods('pb', [TEST_FOODS]);
    expect(pb[0]?.food.id).toBe('usda-peanut-butter');

    const guac = dedupeAndRankFoods('guac', [TEST_FOODS]);
    expect(guac[0]?.food.id).toBe('usda-avocado');

    const evoo = dedupeAndRankFoods('evoo', [TEST_FOODS]);
    expect(evoo[0]?.food.id).toBe('usda-olive-oil');

    const spud = dedupeAndRankFoods('spud', [TEST_FOODS]);
    expect(spud[0]?.food.id).toBe('usda-potato');

    const garbanzo = dedupeAndRankFoods('garbanzo', [TEST_FOODS]);
    expect(garbanzo[0]?.food.id).toBe('usda-chickpeas');

    const noodles = dedupeAndRankFoods('noodles', [TEST_FOODS]);
    expect(noodles[0]?.food.id).toBe('usda-pasta');
  });

  it('expands shorthand queries for remote USDA/OFF search', () => {
    expect(expandRemoteSearchQuery('pb')).toBe('peanut butter');
    expect(expandRemoteSearchQuery('evoo')).toBe('olive oil');
    expect(expandRemoteSearchQuery('chiken brest')).toBe('chicken breast');
  });

  it('deduplicates across local, saved meals, and remote databases preferring earlier lists', () => {
    const savedMeal: FoodItem = {
      id: 'saved-meal-chili',
      name: 'Chicken Chili Batch',
      category: 'Saved Meal',
      kcalPer100g: 120,
      protein100g: 14,
      carbs100g: 10,
      fat100g: 3,
      source: 'custom',
    };
    const remoteDuplicate: FoodItem = {
      id: 'fdc-999999',
      name: 'Chicken Breast, grilled/cooked',
      category: 'Poultry',
      kcalPer100g: 165,
      protein100g: 31,
      carbs100g: 0,
      fat100g: 3.6,
      source: 'usda_fdc',
    };
    const remoteUnique: FoodItem = {
      id: 'off-12345',
      name: 'Kirkland Grilled Chicken Strips',
      category: 'Open Food Facts',
      barcode: '009661999999',
      kcalPer100g: 130,
      protein100g: 24,
      carbs100g: 1,
      fat100g: 3,
      source: 'openfoodfacts',
    };

    const results = dedupeAndRankFoods('chicken', [
      [savedMeal],
      TEST_FOODS,
      [remoteDuplicate, remoteUnique],
    ]);

    const ids = results.map((r) => r.food.id);
    expect(ids).toContain('saved-meal-chili');
    expect(ids).toContain('usda-chicken-breast');
    expect(ids).toContain('off-12345');
    expect(ids).not.toContain('fdc-999999');
  });

  it('ranks verified USDA core chicken breast and rice ahead of unverified/raw/dry Open Food Facts exact-name entries', () => {
    const localSeeds: FoodItem[] = [
      {
        id: 'usda-chicken-breast',
        name: 'Chicken Breast, grilled/cooked',
        category: 'Protein',
        kcalPer100g: 165,
        protein100g: 31,
        carbs100g: 0,
        fat100g: 3.6,
        source: 'usda',
      },
      {
        id: 'usda-white-rice',
        name: 'White Jasmine Rice, cooked',
        category: 'Grains',
        kcalPer100g: 130,
        protein100g: 2.7,
        carbs100g: 28.2,
        fat100g: 0.3,
        source: 'usda',
      },
    ];
    const noisyOff: FoodItem[] = [
      {
        id: 'off-rice-bogus',
        name: 'Rice',
        category: 'Open Food Facts',
        kcalPer100g: 356,
        protein100g: 13.3,
        carbs100g: 77.8,
        fat100g: 0,
        source: 'openfoodfacts',
      },
      {
        id: 'off-chicken-raw',
        name: 'Chicken Breast',
        brand: 'Kirkland',
        category: 'Open Food Facts',
        kcalPer100g: 98,
        protein100g: 21.4,
        carbs100g: 0,
        fat100g: 0.9,
        source: 'openfoodfacts',
      },
      {
        id: 'off-kirkland-strips',
        name: 'Kirkland — Grilled Chicken Strips',
        brand: 'Kirkland',
        category: 'Open Food Facts',
        kcalPer100g: 130,
        protein100g: 24,
        carbs100g: 1,
        fat100g: 3,
        source: 'openfoodfacts',
      },
    ];

    const riceResults = dedupeAndRankFoods('rice', [localSeeds, noisyOff]);
    expect(riceResults[0]?.food.id).toBe('usda-white-rice');

    const chickenResults = dedupeAndRankFoods('chicken breast', [localSeeds, noisyOff]);
    expect(chickenResults[0]?.food.id).toBe('usda-chicken-breast');

    // Specific branded multi-token query still prefers the exact branded OFF hit
    const kirklandResults = dedupeAndRankFoods('kirkland strips', [localSeeds, noisyOff]);
    expect(kirklandResults[0]?.food.id).toBe('off-kirkland-strips');
  });

  it('prioritizes recently used relevant items for both empty and typed queries without letting unrelated items intrude', () => {
    const nowMs = 1_760_000_000_000;
    const foods: FoodItem[] = [
      {
        id: 'usda-white-rice',
        name: 'White Jasmine Rice, cooked',
        category: 'Grains',
        kcalPer100g: 130,
        protein100g: 2.7,
        carbs100g: 28.2,
        fat100g: 0.3,
        source: 'usda',
      },
      {
        id: 'usda-brown-rice',
        name: 'Brown Rice, cooked',
        category: 'Grains',
        kcalPer100g: 123,
        protein100g: 2.7,
        carbs100g: 25.6,
        fat100g: 1.0,
        source: 'usda',
        lastUsedAt: nowMs - 2 * 3_600_000, // 2h ago
      },
      {
        id: 'usda-chicken-breast',
        name: 'Chicken Breast, grilled/cooked',
        category: 'Protein',
        kcalPer100g: 165,
        protein100g: 31,
        carbs100g: 0,
        fat100g: 3.6,
        source: 'usda',
      },
      {
        id: 'usda-chicken-thigh',
        name: 'Chicken Thigh, boneless skinless, cooked',
        category: 'Protein',
        kcalPer100g: 179,
        protein100g: 24.8,
        carbs100g: 0,
        fat100g: 8.2,
        source: 'usda',
      },
    ];

    const recencyById = new Map<string, number>([
      ['usda-chicken-thigh', nowMs - 10 * 60_000], // 10m ago via meal history
      ['usda-chicken-breast', nowMs - 3 * 3_600_000], // 3h ago via meal history
    ]);

    // Empty query puts most recently used first
    const browse = dedupeAndRankFoods('', [foods], 10, { recencyById, nowMs });
    expect(browse.map((r) => r.food.id).slice(0, 3)).toEqual([
      'usda-chicken-thigh',
      'usda-brown-rice',
      'usda-chicken-breast',
    ]);

    // Query "rice" prioritizes recently used Brown Rice over unused White Jasmine Rice
    const rice = dedupeAndRankFoods('rice', [foods], 10, { recencyById, nowMs });
    expect(rice.map((r) => r.food.id)).toEqual(['usda-brown-rice', 'usda-white-rice']);

    // Query "chicken" breaks equal recency tier by exact timestamp (10m ago > 3h ago)
    const chicken = dedupeAndRankFoods('chicken', [foods], 10, { recencyById, nowMs });
    expect(chicken.map((r) => r.food.id)).toEqual([
      'usda-chicken-thigh',
      'usda-chicken-breast',
    ]);

    // Unrelated recent item (chicken thigh) must NOT appear in "rice" results
    expect(rice.map((r) => r.food.id)).not.toContain('usda-chicken-thigh');
  });
});
