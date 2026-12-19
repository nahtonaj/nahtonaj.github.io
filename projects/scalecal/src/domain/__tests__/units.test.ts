import { describe, expect, it } from 'vitest';
import {
  detectBaseUnitFromText,
  detectBaseUnitFromUnit,
  formatFoodSummaryBasis,
  formatPortion,
  formatUnitLabel,
  fromBaseAmount,
  getFoodBaseUnit,
  getPresetsForUnit,
  normalizeNutritionToPer100,
  parseUnitFromServingText,
  scaleNutritionFromPer100,
  toBaseAmount,
} from '../units';

describe('units', () => {
  it('detects base unit g vs ml from unit tokens and serving text', () => {
    expect(detectBaseUnitFromUnit('ml')).toBe('ml');
    expect(detectBaseUnitFromUnit('fl oz')).toBe('ml');
    expect(detectBaseUnitFromUnit('fl_oz')).toBe('ml');
    expect(detectBaseUnitFromUnit('L')).toBe('ml');
    expect(detectBaseUnitFromUnit('g')).toBe('g');
    expect(detectBaseUnitFromUnit('oz')).toBe('g');

    expect(detectBaseUnitFromText('1 bottle (414 ml)')).toBe('ml');
    expect(detectBaseUnitFromText('1 can (12 fl oz)')).toBe('ml');
    expect(detectBaseUnitFromText('1 bar (60 g)')).toBe('g');
    expect(detectBaseUnitFromText('1 slice')).toBeUndefined();

    expect(getFoodBaseUnit({ servingLabel: '1 bottle (414 ml)' })).toBe('ml');
    expect(getFoodBaseUnit({ baseUnit: 'g', servingLabel: '414 ml' })).toBe('g');
    expect(getFoodBaseUnit({})).toBe('g');
  });

  it('converts fl oz, oz, cup, tbsp, tsp, and serving to and from base units', () => {
    expect(toBaseAmount(14, 'fl_oz')).toBe(414);
    expect(toBaseAmount(12, 'fl_oz')).toBe(354.9);
    expect(toBaseAmount(2, 'oz')).toBe(56.7);
    expect(toBaseAmount(1, 'cup')).toBe(236.6);
    expect(toBaseAmount(2, 'tbsp')).toBe(29.6);
    expect(toBaseAmount(1, 'tsp')).toBe(4.9);
    expect(toBaseAmount(1, 'serving', 414)).toBe(414);
    expect(toBaseAmount(1.5, 'serving', 60)).toBe(90);

    expect(fromBaseAmount(414, 'fl_oz')).toBe(14);
    expect(fromBaseAmount(414, 'serving', 414)).toBe(1);
    expect(fromBaseAmount(56.7, 'oz')).toBe(2);
  });

  it('parses unit and normalized amount from serving strings', () => {
    expect(parseUnitFromServingText('1 bottle (414 ml)')).toEqual({
      amount: 414,
      baseUnit: 'ml',
    });
    expect(parseUnitFromServingText('14 fl oz')).toEqual({
      amount: 414,
      baseUnit: 'ml',
    });
    expect(parseUnitFromServingText('2 oz')).toEqual({
      amount: 56.7,
      baseUnit: 'g',
    });
  });

  it('formats unit labels, portions, and presets concisely', () => {
    expect(formatUnitLabel('fl_oz')).toBe('fl oz');
    expect(formatUnitLabel('serving')).toBe('srv');
    expect(formatPortion(414, 'ml')).toBe('414ml');
    expect(formatPortion(100, 'g')).toBe('100g');
    expect(formatPortion(14, 'fl_oz')).toBe('14 fl oz');
    expect(formatPortion(1.5, 'serving')).toBe('1.5 srv');
    expect(getPresetsForUnit('ml')).toEqual([100, 240, 355, 414]);
    expect(getPresetsForUnit('fl_oz')).toEqual([8, 12, 14, 16]);
  });

  it('normalizes arbitrary per-serving nutrition to per-100 and round-trips accurately', () => {
    const shakeNorm = normalizeNutritionToPer100(
      {
        kcal: 170,
        protein: 26,
        carbs: 6,
        fat: 4.5,
        details: { sodiumMg: 260, calciumMg: 680 },
      },
      414,
    );
    expect(shakeNorm.kcalPer100g).toBe(41.06);
    expect(shakeNorm.protein100g).toBe(6.28);
    expect(shakeNorm.carbs100g).toBe(1.45);
    expect(shakeNorm.fat100g).toBe(1.09);

    const shakeBack = scaleNutritionFromPer100(shakeNorm, 414);
    expect(shakeBack.kcal).toBe(170);
    expect(shakeBack.protein).toBe(26);
    expect(shakeBack.carbs).toBe(6);
    expect(shakeBack.fat).toBe(4.5);
    expect(shakeBack.details?.sodiumMg).toBe(260);
    expect(shakeBack.details?.calciumMg).toBeCloseTo(680, 0);

    const barNorm = normalizeNutritionToPer100(
      { kcal: 210, protein: 20, carbs: 22, fat: 7, details: { fiberG: 10 } },
      55,
    );
    const barBack = scaleNutritionFromPer100(barNorm, 55);
    expect(barBack.kcal).toBe(210);
    expect(barBack.protein).toBe(20);
    expect(barBack.carbs).toBe(22);
    expect(barBack.fat).toBe(7);
    expect(barBack.details?.fiberG).toBe(10);

    const oilNorm = normalizeNutritionToPer100({ kcal: 120, protein: 0, carbs: 0, fat: 14 }, 15);
    const oilBack = scaleNutritionFromPer100(oilNorm, 15);
    expect(oilBack.kcal).toBe(120);
    expect(oilBack.fat).toBe(14);

    const exact100 = normalizeNutritionToPer100(
      { kcal: 165, protein: 31, carbs: 0, fat: 3.6, details: { sodiumMg: 74 } },
      100,
    );
    expect(exact100).toEqual({
      kcalPer100g: 165,
      protein100g: 31,
      carbs100g: 0,
      fat100g: 3.6,
      details: { sodiumMg: 74 },
    });

    const fallbackZero = normalizeNutritionToPer100(
      { kcal: 100, protein: 10, carbs: 5, fat: 2 },
      0,
    );
    expect(fallbackZero.kcalPer100g).toBe(100);
    expect(fallbackZero.protein100g).toBe(10);
  });

  it('summarizes food nutrition by serving size when available and falls back to 100g/ml otherwise', () => {
    const withServing = formatFoodSummaryBasis({
      kcalPer100g: 89,
      protein100g: 1.1,
      carbs100g: 22.8,
      fat100g: 0.3,
      servingGrams: 118,
      servingLabel: '1 medium (118g)',
    });
    expect(withServing).toEqual({
      hasServing: true,
      baseUnit: 'g',
      portionGrams: 118,
      portionLabel: '1 medium (118g)',
      shortPortion: '118g',
      kcal: 105,
      protein: 1.3,
      carbs: 26.9,
      fat: 0.4,
    });

    const liquidWithServing = formatFoodSummaryBasis({
      kcalPer100g: 41.06,
      protein100g: 6.28,
      carbs100g: 1.45,
      fat100g: 1.09,
      servingGrams: 414,
      baseUnit: 'ml',
    });
    expect(liquidWithServing).toEqual({
      hasServing: true,
      baseUnit: 'ml',
      portionGrams: 414,
      portionLabel: '414ml',
      shortPortion: '414ml',
      kcal: 170,
      protein: 26,
      carbs: 6,
      fat: 4.5,
    });

    const noServing = formatFoodSummaryBasis({
      kcalPer100g: 165,
      protein100g: 31,
      carbs100g: 0,
      fat100g: 3.6,
    });
    expect(noServing).toEqual({
      hasServing: false,
      baseUnit: 'g',
      portionGrams: 100,
      portionLabel: '100g',
      shortPortion: '100g',
      kcal: 165,
      protein: 31,
      carbs: 0,
      fat: 3.6,
    });
  });
});
