import { describe, expect, it } from 'vitest';
import { SEED_FOOD_ITEMS } from '../../data/seedFoods';
import { auditAndPlanFoodDbHygiene } from '../foodDbHygiene';
import type { FoodItem } from '../types';

describe('foodDbHygiene & SEED_FOOD_ITEMS integrity', () => {
  it('ships a clean, duplicate-free, macro-consistent USDA seed database', () => {
    const report = auditAndPlanFoodDbHygiene(SEED_FOOD_ITEMS);
    expect(report.duplicateGroups).toEqual([]);
    expect(report.removedIds).toEqual([]);
    expect(report.repairedItems).toEqual([]);
    expect(report.flaggedItems).toEqual([]);

    for (const f of SEED_FOOD_ITEMS) {
      const exp = 4 * f.protein100g + 4 * f.carbs100g + 9 * f.fat100g;
      const pctErr = exp > 0 ? Math.abs(f.kcalPer100g - exp) / exp : 0;
      if (Math.abs(f.kcalPer100g - exp) > 10) {
        expect(pctErr).toBeLessThanOrEqual(0.15);
      }
      if (f.details) {
        const sat = f.details.saturatedFatG ?? 0;
        const unsat = f.details.unsaturatedFatG ?? 0;
        const trans = f.details.transFatG ?? 0;
        expect(sat + unsat + trans).toBeLessThanOrEqual(f.fat100g + 0.35);
        expect(f.details.fiberG ?? 0).toBeLessThanOrEqual(f.carbs100g + 0.1);
        expect(f.details.sugarG ?? 0).toBeLessThanOrEqual(f.carbs100g + 0.1);
      }
    }

    const byId = new Map(SEED_FOOD_ITEMS.map((f) => [f.id, f]));
    expect(byId.get('usda-chicken-breast')?.kcalPer100g).toBe(165);
    expect(byId.get('usda-chicken-breast-raw')?.kcalPer100g).toBe(120);
    expect(byId.get('usda-chicken-thigh')?.kcalPer100g).toBe(179);
    expect(byId.get('usda-ground-beef-93')?.kcalPer100g).toBe(209);
    expect(byId.get('usda-white-rice')?.kcalPer100g).toBe(130);
    expect(byId.get('usda-white-rice-dry')?.kcalPer100g).toBe(365);
    expect(byId.get('usda-hummus')?.kcalPer100g).toBe(166);
    expect(byId.get('usda-hummus-commercial')?.kcalPer100g).toBe(237);
  });

  it('merges barcode duplicates across UPC-A / EAN-13 variants, preserves metadata, and remaps IDs', () => {
    const foods: FoodItem[] = [
      {
        id: 'off-shake-bad',
        name: 'Core Power Shake',
        brand: 'xx:fairlife',
        barcode: '00811620020154',
        category: 'Open Food Facts',
        kcalPer100g: 41,
        protein100g: 24, // corrupted per-serving value stored as per-100ml
        carbs100g: 1.9,
        fat100g: 1.1,
        servingGrams: 414,
        servingLabel: '1 bottle (414 ml)',
        source: 'openfoodfacts',
        lastUsedAt: 5000,
      },
      {
        id: 'gemini-shake-good',
        name: 'Fairlife Core Power 26g Chocolate',
        barcode: '811620020154',
        category: 'AI',
        kcalPer100g: 41.1,
        protein100g: 6.28,
        carbs100g: 1.45,
        fat100g: 1.09,
        baseUnit: 'ml',
        details: { calciumMg: 150 },
        source: 'gemini',
        lastUsedAt: 1000,
      },
    ];

    const report = auditAndPlanFoodDbHygiene(foods);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].reason).toBe('barcode');
    expect(report.removedIds).toEqual(['off-shake-bad']);
    expect(report.idRemap).toEqual({ 'off-shake-bad': 'gemini-shake-good' });

    const winner = report.duplicateGroups[0].winner;
    expect(winner.id).toBe('gemini-shake-good');
    expect(winner.servingGrams).toBe(414);
    expect(winner.servingLabel).toBe('1 bottle (414 ml)');
    expect(winner.details?.calciumMg).toBe(150);
    expect(winner.lastUsedAt).toBe(5000);
    expect(winner.macroWarning).toBeUndefined();

    // OFF duplicate also gets repaired before merge
    const offRepair = report.repairedItems.find((r) => r.before.id === 'off-shake-bad');
    expect(offRepair?.after.brand).toBe('fairlife');
    expect(offRepair?.after.baseUnit).toBe('ml');
    expect(offRepair?.after.protein100g).toBeCloseTo(5.8, 1);
  });

  it('deduplicates identical name + macro entries while keeping distinct variants separate', () => {
    const foods: FoodItem[] = [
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
        id: 'fdc-dup-chicken',
        name: 'chicken breast grilled cooked',
        category: 'Poultry',
        kcalPer100g: 166,
        protein100g: 30.8,
        carbs100g: 0,
        fat100g: 3.5,
        source: 'usda_fdc',
        lastUsedAt: 9999,
      },
      {
        id: 'usda-chicken-breast-raw',
        name: 'Chicken Breast, boneless skinless, raw',
        category: 'Protein',
        kcalPer100g: 120,
        protein100g: 22.5,
        carbs100g: 0,
        fat100g: 2.6,
        source: 'usda',
      },
      {
        id: 'custom-weird',
        name: 'Mystery Bar',
        category: 'Custom',
        kcalPer100g: 100,
        protein100g: 25,
        carbs100g: 25,
        fat100g: 10,
        source: 'custom',
      },
    ];

    const report = auditAndPlanFoodDbHygiene(foods);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].winner.id).toBe('usda-chicken-breast');
    expect(report.duplicateGroups[0].winner.lastUsedAt).toBe(9999);
    expect(report.removedIds).toEqual(['fdc-dup-chicken']);
    expect(report.nextFoods.map((f) => f.id).sort()).toEqual([
      'custom-weird',
      'usda-chicken-breast',
      'usda-chicken-breast-raw',
    ]);
    expect(report.flaggedItems.map((f) => f.id)).toEqual(['custom-weird']);
  });
});
