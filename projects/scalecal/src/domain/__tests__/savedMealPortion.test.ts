import { describe, expect, it } from 'vitest';
import { ESN00_PACKET_TYPE, encodeEsn00SetNutritionPacket } from '../esn00Parser';
import {
  computePortionRatio,
  getSavedMealYieldGrams,
  isVirtualSavedMealFoodId,
  savedMealToFoodItem,
  scaleSavedMealPortion,
} from '../savedMealPortion';
import type { SavedMeal } from '../types';

const SAMPLE_BATCH: SavedMeal = {
  id: 'batch-chili-1',
  name: 'Turkey Chili Pot',
  defaultMealType: 'dinner',
  sourceType: 'scale_session',
  totalKcal: 2000,
  proteinG: 180,
  carbsG: 160,
  fatG: 60,
  yieldGrams: 1600,
  defaultServings: 4,
  details: {
    fiberG: 40,
    sodiumMg: 2400,
    vitaminCMg: 80,
  },
  components: [
    {
      id: 'c1',
      label: 'Ground Turkey (raw)',
      grams: 900,
      kcal: 1350,
      proteinG: 150,
      carbsG: 0,
      fatG: 54,
      details: { sodiumMg: 700 },
    },
    {
      id: 'c2',
      label: 'Kidney Beans + Tomatoes',
      grams: 950,
      kcal: 650,
      proteinG: 30,
      carbsG: 160,
      fatG: 6,
      details: { fiberG: 40, sodiumMg: 1700, vitaminCMg: 80 },
    },
  ],
  createdAt: 1000,
  updatedAt: 2000,
};

describe('savedMealPortion', () => {
  it('prefers explicit cooked yieldGrams over raw component sum and falls back when unset', () => {
    // Raw sum is 900 + 950 = 1850g, explicit cooked yieldGrams is 1600g
    expect(getSavedMealYieldGrams(SAMPLE_BATCH)).toBe(1600);

    const withoutExplicit: SavedMeal = { ...SAMPLE_BATCH, yieldGrams: undefined };
    expect(getSavedMealYieldGrams(withoutExplicit)).toBe(1850);

    const noWeight: SavedMeal = {
      ...SAMPLE_BATCH,
      yieldGrams: undefined,
      components: [],
    };
    expect(getSavedMealYieldGrams(noWeight)).toBeUndefined();
  });

  it('computes portion ratios for servings, grams, and percent modes', () => {
    expect(computePortionRatio({ mode: 'servings', servingsTaken: 1, totalServings: 4 })).toBe(0.25);
    expect(
      computePortionRatio({ mode: 'servings', servingsTaken: 1.5, totalServings: 5 }),
    ).toBeCloseTo(0.3, 5);
    expect(
      computePortionRatio({ mode: 'grams', portionGrams: 400, yieldGrams: 1600 }),
    ).toBe(0.25);
    expect(computePortionRatio({ mode: 'percent', percent: 33 })).toBeCloseTo(0.33, 5);
    expect(computePortionRatio({ mode: 'grams', portionGrams: 400, yieldGrams: 0 })).toBe(0);
    expect(computePortionRatio({ mode: 'servings', servingsTaken: -1, totalServings: 4 })).toBe(0);
  });

  it('proportionally scales macros, components, and DetailedNutrients', () => {
    const entry = scaleSavedMealPortion(SAMPLE_BATCH, {
      ratio: 0.25,
      dateKey: '2026-12-15',
      mealType: 'lunch',
      labelSuffix: '400g',
      portionGrams: 400,
      yieldGrams: 1600,
    });

    expect(entry.title).toBe('Turkey Chili Pot (400g)');
    expect(entry.dateKey).toBe('2026-12-15');
    expect(entry.mealType).toBe('lunch');
    expect(entry.sourceType).toBe('saved_meal');
    expect(entry.totalKcal).toBe(500);
    expect(entry.proteinG).toBe(45);
    expect(entry.carbsG).toBe(40);
    expect(entry.fatG).toBe(15);
    expect(entry.details?.fiberG).toBe(10);
    expect(entry.details?.sodiumMg).toBe(600);
    expect(entry.details?.vitaminCMg).toBe(20);
    expect(entry.components).toHaveLength(2);
    expect(entry.components[0].grams).toBe(225);
    expect(entry.components[0].kcal).toBe(338);
    expect(entry.components[0].id).not.toBe('c1');
    expect(entry.notes).toContain('400g / 1600g (25%)');
  });

  it('converts a saved meal into a per-100g FoodItem and encodes cleanly for ESN00 LCD', () => {
    const food = savedMealToFoodItem(SAMPLE_BATCH);
    expect(food).not.toBeNull();
    expect(food?.id).toBe('saved-meal-batch-chili-1');
    expect(isVirtualSavedMealFoodId(food!.id)).toBe(true);
    // 2000 kcal / 1600g * 100 = 125 kcal/100g
    expect(food?.kcalPer100g).toBe(125);
    expect(food?.protein100g).toBe(11.3);
    expect(food?.carbs100g).toBe(10);
    expect(food?.fat100g).toBe(3.8);
    expect(food?.details?.fiberG).toBe(2.5);
    expect(food?.details?.sodiumMg).toBe(150);
    expect(food?.servingGrams).toBe(400);
    expect(food?.servingLabel).toBe('1 serving (1/4 · 400g)');

    // Single-serving / omitted defaultServings uses full batch yield
    const singleBatchFood = savedMealToFoodItem({ ...SAMPLE_BATCH, defaultServings: undefined });
    expect(singleBatchFood?.servingGrams).toBe(1600);
    expect(singleBatchFood?.servingLabel).toBe('1 batch (1600g)');

    // Override yield (e.g. reduced to 1000g)
    const denseFood = savedMealToFoodItem(SAMPLE_BATCH, 1000);
    expect(denseFood?.kcalPer100g).toBe(200);
    expect(denseFood?.servingGrams).toBe(250);
    expect(denseFood?.servingLabel).toBe('1 serving (1/4 · 250g)');

    // Verify ESN00 0xC2 packet encodes without error
    const packet = encodeEsn00SetNutritionPacket(food!);
    expect(packet.length).toBe(43);
    expect(packet[4]).toBe(ESN00_PACKET_TYPE.SET_NUTRITION);
    // calories = 125 * 10 = 1250 = 0x0004e2
    expect([packet[6], packet[7], packet[8]]).toEqual([0x00, 0x04, 0xe2]);

    // Meal with no yield returns null
    const noYield: SavedMeal = { ...SAMPLE_BATCH, yieldGrams: undefined, components: [] };
    expect(savedMealToFoodItem(noYield)).toBeNull();
  });
});
