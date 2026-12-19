import { describe, expect, it } from 'vitest';
import { exportEntriesToCsv, parseNutritionImport } from '../vesyncImport';

describe('vesyncImport', () => {
  it('parses VeSync/Health Connect CSV with quoted commas and unit headers', () => {
    const csv = [
      'Start Time,Meal Name,Meal Type,Energy (kcal),Protein (g),Total Carbohydrate (g),Total Fat (g),Dietary Fiber (g),Sodium (mg)',
      '2026-12-14T12:30:00Z,"Chicken, Rice & Avocado",Lunch,620,48.5,55,21,8.5,540',
      '2026-12-15,"Greek Yogurt Bowl",Breakfast,310,28,24,9,3,95',
    ].join('\n');

    const res = parseNutritionImport(csv);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.entries).toHaveLength(2);
      expect(res.entries[0].title).toBe('Chicken, Rice & Avocado');
      expect(res.entries[0].sourceType).toBe('vesync_import');
      expect(res.entries[0].mealType).toBe('lunch');
      expect(res.entries[0].totalKcal).toBe(620);
      expect(res.entries[0].proteinG).toBe(48.5);
      expect(res.entries[0].details?.fiberG).toBe(8.5);
      expect(res.entries[0].details?.sodiumMg).toBe(540);
      expect(res.entries[1].dateKey).toBe('2026-12-15');
    }
  });

  it('imports ScaleCal JSON backup cleanly', () => {
    const backup = JSON.stringify({
      mealEntries: [
        {
          id: 'e1',
          version: 1,
          dateKey: '2026-12-10',
          eatenAt: 1700000000000,
          mealType: 'dinner',
          title: 'Salmon & Sweet Potato',
          sourceType: 'scale_session',
          totalKcal: 540,
          proteinG: 42,
          carbsG: 45,
          fatG: 18,
          components: [],
        },
      ],
      savedMeals: [],
      foodItems: [],
    });

    const res = parseNutritionImport(backup);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.formatLabel).toBe('ScaleCal JSON Backup');
      expect(res.entries).toHaveLength(1);
      expect(res.entries[0].title).toBe('Salmon & Sweet Potato');
    }
  });

  it('round-trips exported CSV through parseNutritionImport', () => {
    const csv = exportEntriesToCsv([
      {
        id: 'x1',
        version: 1,
        dateKey: '2026-12-15',
        eatenAt: Date.now(),
        mealType: 'snack',
        title: 'Almonds, Roasted',
        sourceType: 'manual',
        totalKcal: 170,
        proteinG: 6,
        carbsG: 6,
        fatG: 15,
        details: { fiberG: 3.5 },
        components: [],
      },
    ]);

    const res = parseNutritionImport(csv);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.entries[0].title).toBe('Almonds, Roasted');
      expect(res.entries[0].totalKcal).toBe(170);
      expect(res.entries[0].details?.fiberG).toBe(3.5);
    }
  });

  it('returns clear error for invalid text', () => {
    const res = parseNutritionImport('just one header line');
    expect(res.ok).toBe(false);
  });
});
