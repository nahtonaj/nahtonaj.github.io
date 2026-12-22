import { describe, expect, it } from 'vitest';
import {
  SAMPLE_CHIPOTLE_DESCRIPTION,
  SAMPLE_CHIPOTLE_GEMINI_JSON,
  SAMPLE_GEMINI_FOOD_JSON,
  buildGeminiPrompt,
  buildSingleFoodGeminiPrompt,
  parseGeminiFoodItemOutput,
  parseGeminiOutput,
} from '../geminiEstimator';

describe('geminiEstimator', () => {
  it('builds a weight-anchored prompt with container info and standard-portion guidance', () => {
    const prompt = buildGeminiPrompt({
      description: SAMPLE_CHIPOTLE_DESCRIPTION,
      grossWeightG: 645,
      containerPreset: {
        id: 'c1',
        name: 'Chipotle Fiber Bowl',
        tareGrams: 30,
        toleranceGrams: 3,
        lastUsedAt: 0,
      },
    });
    expect(prompt).toContain('645 g');
    expect(prompt).toContain('Chipotle Fiber Bowl');
    expect(prompt).toContain('30 g');
    expect(prompt).toContain('standard portion sizes converted to grams');
    expect(prompt).toContain('"schemaVersion": 2');
    expect(prompt).toContain('saturatedFatG');
    expect(prompt).toContain('vitaminB12Mcg');
    expect(prompt).toContain('Cross-reference nutritional facts using live web search');
    expect(prompt).toContain('USDA FoodData Central');
    expect(prompt).toContain('Open Food Facts');
    expect(prompt).toContain('rather than estimating from memory');
    expect(prompt).toContain('~4*P + 4*C + 9*F');
  });

  it('extracts JSON wrapped in prose and markdown fences with trailing commas', () => {
    const wrapped = `Sure! Here is the breakdown based on Chipotle's nutrition calculator:\n\n\`\`\`json\n${SAMPLE_CHIPOTLE_GEMINI_JSON}\n\`\`\`\n\nHope that helps!`;

    const res = parseGeminiOutput(wrapped);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.grossWeightG).toBe(645);
      expect(res.data.container.estimatedTareG).toBe(30);
      expect(res.data.netFoodWeightG).toBe(615);
      expect(res.data.components.length).toBeGreaterThan(3);
      expect(res.data.components[1].details?.saturatedFatG).toBe(6);
      expect(res.data.components[2].details?.fiberG).toBe(7);
    }
  });

  it('remains backward compatible with schemaVersion 1 outputs lacking details', () => {
    const legacy = JSON.stringify({
      schemaVersion: 1,
      title: 'Simple Rice Bowl',
      grossWeightG: 300,
      container: { label: 'Plate', estimatedTareG: 0 },
      netFoodWeightG: 300,
      components: [
        { name: 'Rice', estimatedGrams: 300, kcal: 390, proteinG: 8, carbsG: 84, fatG: 1 },
      ],
      totalKcal: 390,
      kcalRangeLow: 360,
      kcalRangeHigh: 420,
      assumptions: [],
      citations: [],
    });
    const res = parseGeminiOutput(legacy);
    expect(res.ok).toBe(true);
  });

  it('returns clear error and repair prompt when JSON is invalid', () => {
    const res = parseGeminiOutput('Just plain text without JSON');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('No JSON object');
      expect(res.repairPrompt).toContain('schemaVersion 2');
    }
  });

  it('builds a single-food standard-portion prompt with 100g fallback instruction', () => {
    const prompt = buildSingleFoodGeminiPrompt({
      query: 'Oikos Triple Zero',
      barcode: '036632037718',
    });
    expect(prompt).toContain('Oikos Triple Zero');
    expect(prompt).toContain('036632037718');
    expect(prompt).toContain('STANDARD PORTION SIZE converted to grams');
    expect(prompt).toContain('servingGrams');
    expect(prompt).toContain('servingLabel');
    expect(prompt).toContain('"servingGrams": 100');
    expect(prompt).toContain('Cross-reference nutritional facts using live web search');
    expect(prompt).toContain('USDA FoodData Central');
    expect(prompt).toContain('Open Food Facts');
    expect(prompt).toContain('~4*P + 4*C + 9*F');
    expect(prompt).toContain('"assumptions"');
  });

  it('parses standard-portion SAMPLE_GEMINI_FOOD_JSON (150g) and normalizes to per-100g FoodItem', () => {
    const wrapped = `Here is the serving nutrition:\n\`\`\`json\n${SAMPLE_GEMINI_FOOD_JSON}\n\`\`\``;
    const res = parseGeminiFoodItemOutput(wrapped);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.item.source).toBe('gemini');
      expect(res.item.name).toBe('Oikos Triple Zero Vanilla Greek Yogurt');
      expect(res.item.barcode).toBe('036632037718');
      expect(res.item.servingLabel).toBe('1 container (150g)');
      expect(res.item.servingGrams).toBe(150);
      expect(res.item.kcalPer100g).toBe(60);
      expect(res.item.protein100g).toBe(10);
      expect(res.item.carbs100g).toBe(4.7);
      expect(res.item.details?.fiberG).toBe(2);
    }
  });

  it('remains backward compatible with legacy per-100g FoodItem JSON and 100g serving fallback', () => {
    const legacyPer100g = JSON.stringify({
      schemaVersion: 2,
      name: 'Chicken Breast (cooked)',
      kcalPer100g: 165,
      protein100g: 31,
      carbs100g: 0,
      fat100g: 3.6,
      details: { sodiumMg: 74 },
    });
    const resLegacy = parseGeminiFoodItemOutput(legacyPer100g);
    expect(resLegacy.ok).toBe(true);
    if (resLegacy.ok) {
      expect(resLegacy.item.kcalPer100g).toBe(165);
      expect(resLegacy.item.protein100g).toBe(31);
    }

    const fallback100 = JSON.stringify({
      name: 'Loose Brown Rice, cooked',
      servingLabel: '100 g',
      servingGrams: 100,
      kcal: 123,
      proteinG: 2.7,
      carbsG: 25.6,
      fatG: 1.0,
    });
    const res100 = parseGeminiFoodItemOutput(fallback100);
    expect(res100.ok).toBe(true);
    if (res100.ok) {
      expect(res100.item.servingGrams).toBe(100);
      expect(res100.item.kcalPer100g).toBe(123);
    }
  });

  it('converts a multi-component GeminiEstimate into a normalized per-100g FoodItem', () => {
    const res = parseGeminiFoodItemOutput(SAMPLE_CHIPOTLE_GEMINI_JSON, '123456789012');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.item.source).toBe('gemini');
      expect(res.item.barcode).toBe('123456789012');
      // 965 kcal across 615g net ~= 156.9 kcal / 100g
      expect(res.item.kcalPer100g).toBeCloseTo(156.9, 1);
      expect(res.item.servingGrams).toBe(615);
      expect(res.item.servingLabel).toBe('1 meal (615g)');
      expect(res.item.details?.fiberG).toBeGreaterThan(0);
    }
  });

  it('returns clear error and repair prompt when single-food Gemini output is invalid', () => {
    const res = parseGeminiFoodItemOutput('Not JSON at all');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('No JSON object');
      expect(res.repairPrompt).toContain('servingGrams');
    }
  });

  it('includes locked rung delta context in single-food prompt when provided', () => {
    const prompt = buildSingleFoodGeminiPrompt({
      query: 'Chicken thigh',
      deltaGrams: 140,
      deltaDirection: 'add',
    });
    expect(prompt).toContain('+140 g');
    expect(prompt).toContain('140 g');
  });

  it('normalizes portion-scoped Gemini JSON using fallbackDeltaGrams into per-100g values', () => {
    const portionJson = JSON.stringify({
      name: 'Chicken Thigh',
      kcal: 280,
      proteinG: 35,
      carbsG: 0,
      fatG: 14,
    });
    const res = parseGeminiFoodItemOutput(portionJson, undefined, 140);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.item.name).toBe('Chicken Thigh');
      expect(res.item.servingGrams).toBe(140);
      expect(res.item.kcalPer100g).toBe(200);
      expect(res.item.protein100g).toBe(25);
      expect(res.item.fat100g).toBe(10);
    }
  });

  it('preserves ml baseUnit when Gemini returns liquid servingUnit or ml label', () => {
    const liquidJson = JSON.stringify({
      name: 'Core Power Elite Vanilla',
      servingLabel: '1 bottle (414 ml)',
      servingUnit: 'ml',
      servingGrams: 414,
      kcal: 230,
      proteinG: 42,
      carbsG: 8,
      fatG: 3.5,
    });
    const res = parseGeminiFoodItemOutput(liquidJson);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.item.baseUnit).toBe('ml');
      expect(res.item.servingGrams).toBe(414);
      expect(res.item.protein100g).toBe(10.1);
    }
  });

  it('preserves optional servingGrams and servingUnit on legacy per-100g JSON', () => {
    const legacyWithServing = JSON.stringify({
      name: 'Protein Pudding Cup',
      servingLabel: '1 cup (140g)',
      servingGrams: 140,
      servingUnit: 'g',
      kcalPer100g: 100,
      protein100g: 14.3,
      carbs100g: 7.1,
      fat100g: 1.4,
    });
    const res = parseGeminiFoodItemOutput(legacyWithServing);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.item.servingGrams).toBe(140);
      expect(res.item.servingLabel).toBe('1 cup (140g)');
    }
  });

  it('prefers normalized scanned fallbackBarcode over missing, placeholder, or mismatched AI barcode', () => {
    const omitted = parseGeminiFoodItemOutput(
      JSON.stringify({ name: 'Energy Drink', servingGrams: 355, servingUnit: 'ml', kcal: 15, proteinG: 0, carbsG: 4, fatG: 0 }),
      '099-988 877766',
    );
    expect(omitted.ok && omitted.item.barcode).toBe('099988877766');

    const placeholder = parseGeminiFoodItemOutput(
      JSON.stringify({ name: 'Energy Drink', barcode: 'unknown', servingGrams: 355, kcal: 15, proteinG: 0, carbsG: 4, fatG: 0 }),
      '099988877766',
    );
    expect(placeholder.ok && placeholder.item.barcode).toBe('099988877766');

    const wrongDigits = parseGeminiFoodItemOutput(
      JSON.stringify({ name: 'Energy Drink', barcode: '111122223333', servingGrams: 355, kcal: 15, proteinG: 0, carbsG: 4, fatG: 0 }),
      '099988877766',
    );
    expect(wrongDigits.ok && wrongDigits.item.barcode).toBe('099988877766');

    const aiNormalized = parseGeminiFoodItemOutput(
      JSON.stringify({ name: 'Energy Drink', barcode: '0 999-888-77766', servingGrams: 355, kcal: 15, proteinG: 0, carbsG: 4, fatG: 0 }),
    );
    expect(aiNormalized.ok && aiNormalized.item.barcode).toBe('099988877766');
  });

  it('builds a portion-breakdown multi-item meal prompt without a fake 500g scale weight', () => {
    const prompt = buildGeminiPrompt({
      description: '2 scrambled eggs, 2 slices sourdough toast, 1 tbsp butter, 240ml orange juice',
    });
    expect(prompt).not.toContain('500 g');
    expect(prompt).not.toContain('Measured gross weight on scale');
    expect(prompt).toContain('EVERY distinct food item listed separately');
    expect(prompt).toContain('portionLabel');
    expect(prompt).toContain('servingUnit');
    expect(prompt).toContain('exact sum of component estimatedGrams');
    expect(prompt).toContain('"schemaVersion": 2');
    expect(prompt).toContain('Cross-reference nutritional facts using live web search');
    expect(prompt).toContain('Open Food Facts');
    expect(prompt).toContain('~4*P + 4*C + 9*F');
  });

  it('includes total servings note when building a batch meal prompt', () => {
    const prompt = buildGeminiPrompt({
      description: 'Turkey chili: 1 lb turkey, 2 cans black beans, 1 can diced tomatoes',
      servings: 4,
    });
    expect(prompt).toContain('Total servings in this meal/batch: 4');
    expect(prompt).toContain('across all 4 servings combined');
  });

  it('parses portion-based multi-item meal JSON even when grossWeightG/container/netFoodWeightG are omitted', () => {
    const portionMeal = JSON.stringify({
      schemaVersion: 2,
      title: 'Eggs, Toast & OJ Breakfast',
      components: [
        {
          name: 'Scrambled Eggs',
          portionLabel: '2 large eggs',
          servingUnit: 'g',
          estimatedGrams: 100,
          kcal: 148,
          proteinG: 10,
          carbsG: 1.6,
          fatG: 11,
        },
        {
          name: 'Sourdough Toast',
          portionLabel: '2 slices',
          servingUnit: 'g',
          estimatedGrams: 90,
          kcal: 245,
          proteinG: 9,
          carbsG: 48,
          fatG: 1.5,
        },
        {
          name: 'Orange Juice',
          portionLabel: '1 cup',
          servingUnit: 'ml',
          estimatedGrams: 240,
          kcal: 110,
          proteinG: 1.7,
          carbsG: 26,
          fatG: 0.5,
        },
      ],
    });
    const res = parseGeminiOutput(portionMeal);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.container.estimatedTareG).toBe(0);
      expect(res.data.netFoodWeightG).toBe(430);
      expect(res.data.grossWeightG).toBe(430);
      expect(res.data.totalKcal).toBe(503);
      expect(res.data.components[0].portionLabel).toBe('2 large eggs');
      expect(res.data.components[2].servingUnit).toBe('ml');
      expect(res.warnings).toEqual([]);
    }
  });
});
