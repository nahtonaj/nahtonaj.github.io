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

  it('parses full ScaleCal v2 backup including foods, saved meals, containers, goals, and settings', () => {
    const backup = JSON.stringify({
      app: 'scalecal',
      schemaVersion: 2,
      exportedAt: '2026-12-25T12:00:00.000Z',
      mealEntries: [
        {
          id: 'e1',
          version: 1,
          dateKey: '2026-12-25',
          eatenAt: 1735128000000,
          mealType: 'lunch',
          title: 'Chicken Bowl',
          sourceType: 'manual',
          totalKcal: 500,
          proteinG: 45,
          carbsG: 50,
          fatG: 12,
          components: [],
        },
      ],
      savedMeals: [
        {
          id: 'sm1',
          name: 'Prep Chili',
          defaultMealType: 'dinner',
          sourceType: 'custom',
          totalKcal: 1200,
          proteinG: 96,
          carbsG: 110,
          fatG: 36,
          components: [],
          defaultServings: 4,
        },
      ],
      foodItems: [
        {
          id: 'f1',
          name: 'My Whey Isolate',
          barcode: '0 123-456-789012',
          category: 'Supplements',
          kcalPer100g: 380,
          protein100g: 85,
          carbs100g: 5,
          fat100g: 2,
          servingGrams: 30,
          servingLabel: '1 scoop (30g)',
          source: 'custom',
        },
      ],
      containers: [
        {
          id: 'c1',
          name: 'Glass Meal Box',
          tareGrams: 310,
          toleranceGrams: 4,
          lastUsedAt: 1735128000000,
        },
      ],
      dailyGoals: {
        id: 'default',
        calories: 2500,
        proteinG: 185,
        carbsG: 260,
        fatG: 75,
      },
      settings: {
        theme: 'quartz',
        autoLockMs: 999999,
        usdaApiKey: '  MY_CUSTOM_KEY  ',
        knownScales: [{ id: 'scale-1', name: 'Kitchen ESN00' }],
        tareVariants: {
          'scale-1': { payloadByte: 0x01, writeMode: 'withResponse' },
          'bad-scale': { payloadByte: 99, writeMode: 'withResponse' },
        },
        mealTimeWindows: {
          breakfastStart: 5,
          lunchStart: 11,
          dinnerStart: 17,
          dinnerEnd: 22,
        },
      },
      healthSyncOutbox: [
        {
          id: 'hc-1',
          mealEntryId: 'e1',
          operation: 'upsert',
          version: 1,
          payloadJson: '{"kcal":500}',
          status: 'pending',
          createdAt: 1735128000000,
        },
      ],
    });

    const res = parseNutritionImport(backup);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.isScaleCalBackup).toBe(true);
      expect(res.formatLabel).toBe('ScaleCal JSON Backup');
      expect(res.entries).toHaveLength(1);
      expect(res.savedMeals).toHaveLength(1);
      expect(res.savedMeals[0].name).toBe('Prep Chili');
      expect(res.foodItems).toHaveLength(1);
      expect(res.foodItems[0].barcode).toBe('0123456789012');
      expect(res.containers).toHaveLength(1);
      expect(res.containers[0].name).toBe('Glass Meal Box');
      expect(res.healthSyncOutbox).toHaveLength(1);
      expect(res.healthSyncOutbox[0].id).toBe('hc-1');
      expect(res.dailyGoals?.calories).toBe(2500);
      expect(res.settings?.theme).toBe('quartz');
      expect(res.settings?.autoLockMs).toBe(120_000);
      expect(res.settings?.usdaApiKey).toBe('MY_CUSTOM_KEY');
      expect(res.settings?.knownScales).toEqual([{ id: 'scale-1', name: 'Kitchen ESN00' }]);
      expect(res.settings?.tareVariants).toEqual({
        'scale-1': { payloadByte: 0x01, writeMode: 'withResponse' },
      });
      expect(res.settings?.mealTimeWindows?.dinnerStart).toBe(17);
      expect(res.skippedRows).toBe(0);
    }
  });

  it('skips malformed rows inside a ScaleCal backup without failing valid records', () => {
    const backup = JSON.stringify({
      app: 'scalecal',
      mealEntries: [{ id: 'bad' }],
      savedMeals: [null, { id: 'sm1', name: 'Valid Meal', totalKcal: 300, proteinG: 20, carbsG: 30, fatG: 10 }],
      foodItems: [{ id: '', name: 'No ID', kcalPer100g: 100, protein100g: 1, carbs100g: 1, fat100g: 1 }],
      containers: [{ id: 'c1', name: 'Bowl', tareGrams: -5 }],
    });

    const res = parseNutritionImport(backup);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.isScaleCalBackup).toBe(true);
      expect(res.entries).toHaveLength(0);
      expect(res.savedMeals).toHaveLength(1);
      expect(res.foodItems).toHaveLength(0);
      expect(res.containers).toHaveLength(0);
      expect(res.skippedRows).toBe(4);
    }
  });
});
