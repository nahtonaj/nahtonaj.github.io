import { describe, expect, it } from 'vitest';
import { extractRecentFoods, extractRecentManualEntries } from '../recentFoods';
import type { FoodItem, MealEntry } from '../types';

const CHICKEN: FoodItem = {
  id: 'usda-chicken-breast',
  name: 'Chicken Breast, grilled',
  category: 'Poultry',
  kcalPer100g: 165,
  protein100g: 31,
  carbs100g: 0,
  fat100g: 3.6,
  source: 'usda',
};

const RICE: FoodItem = {
  id: 'usda-white-rice',
  name: 'White Jasmine Rice, cooked',
  category: 'Grains',
  kcalPer100g: 130,
  protein100g: 2.7,
  carbs100g: 28.2,
  fat100g: 0.3,
  lastUsedAt: 5000,
  lastUsedGrams: 180,
  source: 'usda',
};

function makeMeal(overrides: Partial<MealEntry>): MealEntry {
  return {
    id: 'm1',
    version: 1,
    dateKey: '2026-12-16',
    eatenAt: 1000,
    mealType: 'lunch',
    title: 'Lunch',
    sourceType: 'manual',
    totalKcal: 200,
    proteinG: 20,
    carbsG: 10,
    fatG: 5,
    components: [],
    ...overrides,
  };
}

describe('recentFoods', () => {
  it('extracts most recently used foods in reverse chronological order and keeps latest lastGrams', () => {
    const entries: MealEntry[] = [
      makeMeal({
        id: 'old',
        eatenAt: 1000,
        components: [
          {
            id: 'c1',
            label: 'Chicken Breast, grilled',
            foodItemId: 'usda-chicken-breast',
            grams: 120,
            kcal: 198,
            proteinG: 37.2,
            carbsG: 0,
            fatG: 4.3,
          },
        ],
      }),
      makeMeal({
        id: 'new',
        eatenAt: 3000,
        components: [
          {
            id: 'c2',
            label: 'Chicken Breast, grilled',
            grams: 155,
            kcal: 256,
            proteinG: 48.1,
            carbsG: 0,
            fatG: 5.6,
          },
        ],
      }),
    ];

    const recents = extractRecentFoods(entries, [CHICKEN, RICE], 10);
    // RICE has lastUsedAt=5000 (newest), CHICKEN has eatenAt=3000
    expect(recents.map((r) => r.food.id)).toEqual(['usda-white-rice', 'usda-chicken-breast']);
    expect(recents[0].lastGrams).toBe(180);
    expect(recents[1].lastGrams).toBe(155);
  });

  it('synthesizes a per-100g FoodItem for logged weighed items absent from localFoods', () => {
    const entries: MealEntry[] = [
      makeMeal({
        id: 'ai-bowl',
        eatenAt: 4000,
        sourceType: 'gemini_paste',
        components: [
          {
            id: 'c-custom',
            label: 'Chipotle Carne Asada',
            grams: 150,
            kcal: 300,
            proteinG: 36,
            carbsG: 3,
            fatG: 15,
          },
        ],
      }),
    ];

    const recents = extractRecentFoods(entries, [CHICKEN], 10);
    expect(recents).toHaveLength(1);
    expect(recents[0].food.name).toBe('Chipotle Carne Asada');
    expect(recents[0].food.kcalPer100g).toBe(200);
    expect(recents[0].food.protein100g).toBe(24);
    expect(recents[0].lastGrams).toBe(150);
  });

  it('extracts deduplicated recent manual macro entries without gram-weighed foods', () => {
    const entries: MealEntry[] = [
      makeMeal({
        id: 'shake-old',
        eatenAt: 1000,
        title: 'Protein Shake',
        totalKcal: 160,
        proteinG: 30,
        carbsG: 4,
        fatG: 2.5,
        components: [
          {
            id: 's1',
            label: 'Protein Shake',
            grams: 0,
            kcal: 160,
            proteinG: 30,
            carbsG: 4,
            fatG: 2.5,
          },
        ],
      }),
      makeMeal({
        id: 'weighed',
        eatenAt: 2000,
        title: 'Chicken',
        components: [
          {
            id: 'w1',
            label: 'Chicken',
            grams: 100,
            kcal: 165,
            proteinG: 31,
            carbsG: 0,
            fatG: 3.6,
          },
        ],
      }),
      makeMeal({
        id: 'shake-new',
        eatenAt: 3000,
        title: 'Protein Shake',
        totalKcal: 160,
        proteinG: 30,
        carbsG: 4,
        fatG: 2.5,
        components: [],
      }),
      makeMeal({
        id: 'latte',
        eatenAt: 4000,
        title: 'Iced Oat Latte',
        totalKcal: 140,
        proteinG: 3,
        carbsG: 20,
        fatG: 5,
        components: [
          {
            id: 'l1',
            label: 'Iced Oat Latte',
            grams: 0,
            kcal: 140,
            proteinG: 3,
            carbsG: 20,
            fatG: 5,
          },
        ],
      }),
    ];

    const manualRecents = extractRecentManualEntries(entries, 6);
    expect(manualRecents.map((m) => m.title)).toEqual(['Iced Oat Latte', 'Protein Shake']);
    expect(manualRecents[1].eatenAt).toBe(3000);
  });

  it('preserves liquid units and custom lastAmount from meal logs and FoodItem metadata', () => {
    const shake: FoodItem = {
      id: 'off-shake',
      name: 'Fairlife Core Power Chocolate',
      category: 'Protein',
      kcalPer100g: 41,
      protein100g: 6.28,
      carbs100g: 1.5,
      fat100g: 1.1,
      servingGrams: 414,
      baseUnit: 'ml',
      source: 'openfoodfacts',
    };
    const entries: MealEntry[] = [
      makeMeal({
        id: 'm-shake',
        eatenAt: 9000,
        components: [
          {
            id: 'c-shake',
            label: 'Fairlife Core Power Chocolate',
            foodItemId: 'off-shake',
            grams: 414,
            unit: 'ml',
            amount: 414,
            kcal: 170,
            proteinG: 26,
            carbsG: 6.2,
            fatG: 4.5,
          },
        ],
      }),
    ];
    const recents = extractRecentFoods(entries, [shake], 10);
    expect(recents).toHaveLength(1);
    expect(recents[0].lastGrams).toBe(414);
    expect(recents[0].lastUnit).toBe('ml');
    expect(recents[0].lastAmount).toBe(414);
  });
});
