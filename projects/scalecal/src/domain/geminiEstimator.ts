import { z } from 'zod';
import { normalizeBarcode } from './barcode';
import { scaleDetails, sumDetails } from './nutrients';
import { detectBaseUnitFromText } from './units';
import type { ContainerPreset, FoodItem, GeminiEstimate } from './types';

export const DetailedNutrientsSchema = z.object({
  fiberG: z.number().nonnegative().optional(),
  sugarG: z.number().nonnegative().optional(),
  saturatedFatG: z.number().nonnegative().optional(),
  unsaturatedFatG: z.number().nonnegative().optional(),
  transFatG: z.number().nonnegative().optional(),
  cholesterolMg: z.number().nonnegative().optional(),
  sodiumMg: z.number().nonnegative().optional(),
  potassiumMg: z.number().nonnegative().optional(),
  calciumMg: z.number().nonnegative().optional(),
  ironMg: z.number().nonnegative().optional(),
  vitaminAMcg: z.number().nonnegative().optional(),
  vitaminCMg: z.number().nonnegative().optional(),
  vitaminDMcg: z.number().nonnegative().optional(),
  vitaminB12Mcg: z.number().nonnegative().optional(),
});

export const GeminiComponentSchema = z.object({
  name: z.string().min(1),
  portionLabel: z.string().optional(),
  servingUnit: z.enum(['g', 'ml']).optional(),
  estimatedGrams: z.number().nonnegative(),
  kcal: z.number().nonnegative(),
  proteinG: z.number().nonnegative(),
  carbsG: z.number().nonnegative(),
  fatG: z.number().nonnegative(),
  details: DetailedNutrientsSchema.optional(),
  source: z.string().optional(),
});

const GeminiEstimateRawSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]).default(2),
  title: z.string().min(1),
  grossWeightG: z.number().positive().optional(),
  container: z
    .object({
      label: z.string().min(1),
      estimatedTareG: z.number().nonnegative(),
    })
    .optional(),
  netFoodWeightG: z.number().positive().optional(),
  components: z.array(GeminiComponentSchema).min(1),
  totalKcal: z.number().nonnegative().optional(),
  kcalRangeLow: z.number().nonnegative().optional(),
  kcalRangeHigh: z.number().nonnegative().optional(),
  assumptions: z.array(z.string()).default([]),
  citations: z.array(z.string()).default([]),
});

export const GeminiEstimateSchema = GeminiEstimateRawSchema.transform((raw): GeminiEstimate => {
  const componentGramSum = Math.max(
    1,
    Math.round(raw.components.reduce((acc, c) => acc + c.estimatedGrams, 0) * 10) / 10,
  );
  const componentKcalSum = Math.round(raw.components.reduce((acc, c) => acc + c.kcal, 0));
  const container = raw.container ?? {
    label: 'No container (portion estimate)',
    estimatedTareG: 0,
  };
  const netFoodWeightG = raw.netFoodWeightG ?? componentGramSum;
  const grossWeightG =
    raw.grossWeightG ?? Math.round((netFoodWeightG + container.estimatedTareG) * 10) / 10;
  const totalKcal = raw.totalKcal ?? componentKcalSum;
  const kcalRangeLow = raw.kcalRangeLow ?? Math.round(totalKcal * 0.9);
  const kcalRangeHigh = raw.kcalRangeHigh ?? Math.round(totalKcal * 1.1);
  return {
    schemaVersion: raw.schemaVersion,
    title: raw.title,
    grossWeightG,
    container,
    netFoodWeightG,
    components: raw.components,
    totalKcal,
    kcalRangeLow,
    kcalRangeHigh,
    assumptions: raw.assumptions,
    citations: raw.citations,
  };
});

const CROSS_REFERENCE_GUIDANCE =
  'Cross-reference nutritional facts using live web search against authoritative online resources — official brand/manufacturer Nutrition Facts labels, restaurant nutrition calculators, USDA FoodData Central (fdc.nal.usda.gov), or Open Food Facts — rather than estimating from memory. Verify calories align with macros (~4*P + 4*C + 9*F), include every verified URL in "citations" (and source name per item where applicable), and flag any discrepancies or unverified estimates in "assumptions".';

export interface PromptInput {
  description: string;
  grossWeightG?: number | null;
  containerPreset?: ContainerPreset | null;
  servings?: number | null;
}

export function buildGeminiPrompt(input: PromptInput): string {
  const hasWeight =
    typeof input.grossWeightG === 'number' &&
    Number.isFinite(input.grossWeightG) &&
    input.grossWeightG > 0;
  const hasMultipleServings =
    typeof input.servings === 'number' && Number.isFinite(input.servings) && input.servings > 1;
  const servingsLine = hasMultipleServings
    ? `Total servings in this meal/batch: ${input.servings} (report total amounts across all ${input.servings} servings combined; ScaleCal handles splitting servings).`
    : null;

  if (!hasWeight) {
    const containerLine = input.containerPreset
      ? `Optional container reference: "${input.containerPreset.name}" = ${input.containerPreset.tareGrams} g tare (food weights below should still be net edible portions).`
      : `No scale weight provided — set "container": { "label": "No container (portion estimate)", "estimatedTareG": 0 }.`;

    return [
      `Create a complete meal breakdown with EVERY distinct food item listed separately, broken down by its described or standard portion size converted to grams (or ml for liquids). ${CROSS_REFERENCE_GUIDANCE}`,
      ``,
      `Meal description: ${input.description.trim()}`,
      servingsLine,
      containerLine,
      ``,
      `Requirements:`,
      `1. Cross-reference each item's nutrition facts (calories, protein, carbs, fat, micronutrients, and standard serving weight) against authoritative online sources (brand/manufacturer Nutrition Facts, restaurant calculators, USDA FoodData Central, or Open Food Facts) rather than relying on memory. Verify kcal matches macros (~4*P + 4*C + 9*F), cite source names in each component's "source", and list all source URLs in "citations".`,
      `2. Break the meal into multiple separate "components" — one entry per distinct food item or ingredient (never lump the whole meal into one row).`,
      `3. For each component, set "portionLabel" to the human-readable portion (e.g., "2 large eggs", "1 cup cooked", "1 tbsp"), set "estimatedGrams" to that portion converted to grams (or ml for liquids with "servingUnit": "ml"), and compute kcal, proteinG, carbsG, fatG, and details for THAT exact portion.`,
      `4. Respect portion modifiers (e.g. "double", "half", "light", "extra", "no"). When no portion is specified for an item, use its standard serving size converted to grams (or 100 g if none exists).`,
      `5. Set "netFoodWeightG" to the exact sum of component estimatedGrams, "grossWeightG" to netFoodWeightG + container.estimatedTareG, and "totalKcal" to the exact sum of component kcal.`,
      `6. Include per-component "details" with fiber, sugar, saturated/unsaturated/trans fats, cholesterol, sodium, potassium, calcium, iron, and vitamins A (mcg RAE), C (mg), D (mcg), B12 (mcg). Omit any unknown micronutrient key rather than guessing wildly.`,
      `7. Note any conflicting online sources or fallback assumptions in "assumptions". Respond with ONLY a single fenced JSON code block matching this exact schema (no extra commentary outside the code block):`,
      ``,
      '```json',
      `{`,
      `  "schemaVersion": 2,`,
      `  "title": "Short meal title",`,
      `  "grossWeightG": 340,`,
      `  "container": { "label": "No container (portion estimate)", "estimatedTareG": 0 },`,
      `  "netFoodWeightG": 340,`,
      `  "components": [`,
      `    {`,
      `      "name": "Scrambled Eggs",`,
      `      "portionLabel": "2 large eggs",`,
      `      "servingUnit": "g",`,
      `      "estimatedGrams": 100,`,
      `      "kcal": 148,`,
      `      "proteinG": 10,`,
      `      "carbsG": 1.6,`,
      `      "fatG": 11,`,
      `      "details": {`,
      `        "fiberG": 0,`,
      `        "sugarG": 1.1,`,
      `        "saturatedFatG": 3.3,`,
      `        "unsaturatedFatG": 5.8,`,
      `        "transFatG": 0,`,
      `        "cholesterolMg": 277,`,
      `        "sodiumMg": 145,`,
      `        "potassiumMg": 132,`,
      `        "calciumMg": 56,`,
      `        "ironMg": 1.6,`,
      `        "vitaminAMcg": 160,`,
      `        "vitaminDMcg": 2.0,`,
      `        "vitaminB12Mcg": 0.9`,
      `      },`,
      `      "source": "USDA FoodData Central"`,
      `    },`,
      `    {`,
      `      "name": "Sourdough Toast",`,
      `      "portionLabel": "2 slices",`,
      `      "servingUnit": "g",`,
      `      "estimatedGrams": 90,`,
      `      "kcal": 245,`,
      `      "proteinG": 9,`,
      `      "carbsG": 48,`,
      `      "fatG": 1.5,`,
      `      "source": "USDA FoodData Central"`,
      `    }`,
      `  ],`,
      `  "totalKcal": 393,`,
      `  "kcalRangeLow": 355,`,
      `  "kcalRangeHigh": 435,`,
      `  "assumptions": ["Used standard large eggs (~50 g each) and medium sourdough slices (~45 g each)"],`,
      `  "citations": ["https://..."]`,
      `}`,
      '```',
    ]
      .filter((line): line is string => line !== null)
      .join('\n');
  }

  const grossWeightG = input.grossWeightG as number;
  const containerLine = input.containerPreset
    ? `Known container tare weight: "${input.containerPreset.name}" = ${input.containerPreset.tareGrams} g.`
    : `Estimate the packaging/container tare weight if mentioned (e.g., paper/fiber bowl ~28-35g, plastic lid ~10-15g; 0g if plated without container).`;

  return [
    `Estimate calories, macros (protein, carbs, fat), and detailed micronutrients (fiber, sugar, saturated/unsaturated/trans fats, cholesterol, sodium, potassium, calcium, iron, vitamins A/C/D/B12) for this meal using web search for official restaurant/brand standard portion sizes converted to grams (or USDA per-100g values when no standard portion size exists). ${CROSS_REFERENCE_GUIDANCE}`,
    ``,
    `Meal description: ${input.description.trim()}`,
    `Measured gross weight on scale: ${grossWeightG} g`,
    servingsLine,
    containerLine,
    ``,
    `Requirements:`,
    `1. Cross-reference every component's nutrition facts (calories, macros, micronutrients, and portion weights) against authoritative online sources (brand/manufacturer Nutrition Facts, restaurant calculators, USDA FoodData Central, or Open Food Facts) rather than relying on memory. Verify kcal matches macros (~4*P + 4*C + 9*F), cite source names in each component's "source", and list all source URLs in "citations".`,
    `2. Compute netFoodWeightG = grossWeightG - container.estimatedTareG.`,
    `3. Break the meal into separate "components" (one per distinct food item/ingredient) with a concise "portionLabel" (e.g., "1 scoop", "2 slices", "1 tbsp") and respect portion modifiers (e.g. "double", "light", "extra", "no").`,
    `4. Proportionally scale component estimatedGrams so they sum closely to netFoodWeightG.`,
    `5. Include per-component "details" with fiber, sugar, saturated/unsaturated/trans fats, cholesterol, sodium, potassium, calcium, iron, and vitamins A (mcg RAE), C (mg), D (mcg), B12 (mcg). Omit any unknown micronutrient key rather than guessing wildly.`,
    `6. Note any conflicting online sources or fallback assumptions in "assumptions". Respond with ONLY a single fenced JSON code block matching this exact schema (no extra commentary outside the code block):`,
    ``,
    '```json',
    `{`,
    `  "schemaVersion": 2,`,
    `  "title": "Short meal title",`,
    `  "grossWeightG": ${grossWeightG},`,
    `  "container": { "label": "Container name", "estimatedTareG": 30 },`,
    `  "netFoodWeightG": ${Math.max(1, grossWeightG - (input.containerPreset?.tareGrams ?? 30))},`,
    `  "components": [`,
    `    {`,
    `      "name": "Ingredient",`,
    `      "portionLabel": "1 scoop (~150 g)",`,
    `      "servingUnit": "g",`,
    `      "estimatedGrams": 150,`,
    `      "kcal": 210,`,
    `      "proteinG": 18,`,
    `      "carbsG": 20,`,
    `      "fatG": 5,`,
    `      "details": {`,
    `        "fiberG": 4,`,
    `        "sugarG": 2,`,
    `        "saturatedFatG": 1.2,`,
    `        "unsaturatedFatG": 3.5,`,
    `        "transFatG": 0,`,
    `        "cholesterolMg": 45,`,
    `        "sodiumMg": 320,`,
    `        "potassiumMg": 380,`,
    `        "calciumMg": 40,`,
    `        "ironMg": 1.8,`,
    `        "vitaminAMcg": 85,`,
    `        "vitaminCMg": 12,`,
    `        "vitaminDMcg": 0.5,`,
    `        "vitaminB12Mcg": 0.4`,
    `      },`,
    `      "source": "Official nutrition or USDA"`,
    `    }`,
    `  ],`,
    `  "totalKcal": 210,`,
    `  "kcalRangeLow": 190,`,
    `  "kcalRangeHigh": 235,`,
    `  "assumptions": ["Any key portion assumption"],`,
    `  "citations": ["https://..."]`,
    `}`,
    '```',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export type ParseGeminiResult =
  | { ok: true; data: GeminiEstimate; warnings: string[] }
  | { ok: false; error: string; repairPrompt: string };

function extractJsonCandidate(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // Prefer fenced ```json ... ``` or ``` ... ``` blocks
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    return fenceMatch[1].trim();
  }

  // Fallback: slice from first { to last }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }

  return null;
}

function stripTrailingCommas(jsonStr: string): string {
  return jsonStr.replace(/,\s*([}\]])/g, '$1');
}

export function parseGeminiOutput(rawText: string): ParseGeminiResult {
  const candidate = extractJsonCandidate(rawText);
  if (!candidate) {
    return {
      ok: false,
      error: 'No JSON object found in pasted text. Make sure Gemini returned a JSON block.',
      repairPrompt: buildRepairPrompt(rawText, 'Missing JSON object'),
    };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(stripTrailingCommas(candidate));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid JSON syntax';
    return {
      ok: false,
      error: `JSON syntax error: ${msg}`,
      repairPrompt: buildRepairPrompt(rawText, msg),
    };
  }

  const result = GeminiEstimateSchema.safeParse(parsedRaw);
  if (!result.success) {
    const issueSummary = result.error.issues
      .slice(0, 4)
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('; ');
    return {
      ok: false,
      error: `Schema validation failed: ${issueSummary}`,
      repairPrompt: buildRepairPrompt(rawText, issueSummary),
    };
  }

  const data = result.data;
  const warnings: string[] = [];
  const componentGramSum = data.components.reduce((acc, c) => acc + c.estimatedGrams, 0);
  if (Math.abs(componentGramSum - data.netFoodWeightG) > 15) {
    warnings.push(
      `Component weights sum to ${Math.round(componentGramSum)} g vs netFoodWeightG ${Math.round(data.netFoodWeightG)} g.`,
    );
  }
  const componentKcalSum = data.components.reduce((acc, c) => acc + c.kcal, 0);
  if (
    Math.abs(componentKcalSum - data.totalKcal) > 25 &&
    Math.abs(componentKcalSum - data.totalKcal) > data.totalKcal * 0.1
  ) {
    warnings.push(
      `Component calories sum to ${Math.round(componentKcalSum)} kcal vs totalKcal ${Math.round(data.totalKcal)} kcal.`,
    );
  }

  return { ok: true, data, warnings };
}

function buildRepairPrompt(previousOutput: string, reason: string): string {
  return [
    `Your previous JSON output had a formatting/schema error (${reason}).`,
    `Please return ONLY a single valid \`\`\`json\`\`\` block matching schemaVersion 2 with a "title", "components" array (each item with name, optional portionLabel, optional servingUnit ["g"|"ml"], estimatedGrams, kcal, proteinG, carbsG, fatG, details), optional container.estimatedTareG / grossWeightG / netFoodWeightG (matching component sum when no scale weight was provided), totalKcal, kcalRangeLow, kcalRangeHigh, assumptions, and citations.`,
    ``,
    `Previous text to fix:`,
    previousOutput.slice(0, 1200),
  ].join('\n');
}

export const SAMPLE_CHIPOTLE_DESCRIPTION =
  'Chipotle bowl with brown rice, double chicken, black beans, fajita veggies, roasted chili-corn salsa, shredded cheese, and light sour cream — 645 g including the paper bowl';

export const SAMPLE_CHIPOTLE_GEMINI_JSON = JSON.stringify(
  {
    schemaVersion: 2,
    title: 'Chipotle Bowl (Double Chicken)',
    grossWeightG: 645,
    container: {
      label: 'Chipotle fiber paper bowl (no lid)',
      estimatedTareG: 30,
    },
    netFoodWeightG: 615,
    components: [
      {
        name: 'Cilantro-Lime Brown Rice',
        estimatedGrams: 120,
        kcal: 210,
        proteinG: 4,
        carbsG: 36,
        fatG: 6,
        details: {
          fiberG: 2,
          sugarG: 0,
          saturatedFatG: 1,
          unsaturatedFatG: 5,
          transFatG: 0,
          cholesterolMg: 0,
          sodiumMg: 190,
          potassiumMg: 110,
          calciumMg: 12,
          ironMg: 0.7,
        },
        source: 'Chipotle Nutrition Calculator',
      },
      {
        name: 'Chicken (Double Portion)',
        estimatedGrams: 190,
        kcal: 360,
        proteinG: 64,
        carbsG: 0,
        fatG: 14,
        details: {
          fiberG: 0,
          sugarG: 0,
          saturatedFatG: 6,
          unsaturatedFatG: 7.5,
          transFatG: 0,
          cholesterolMg: 250,
          sodiumMg: 620,
          potassiumMg: 510,
          calciumMg: 25,
          ironMg: 1.8,
          vitaminAMcg: 25,
          vitaminB12Mcg: 0.6,
        },
        source: 'Chipotle Nutrition Calculator',
      },
      {
        name: 'Black Beans',
        estimatedGrams: 110,
        kcal: 130,
        proteinG: 8,
        carbsG: 22,
        fatG: 1.5,
        details: {
          fiberG: 7,
          sugarG: 1,
          saturatedFatG: 0,
          unsaturatedFatG: 1.2,
          transFatG: 0,
          cholesterolMg: 0,
          sodiumMg: 210,
          potassiumMg: 390,
          calciumMg: 32,
          ironMg: 2.3,
        },
        source: 'Chipotle Nutrition Calculator',
      },
      {
        name: 'Fajita Veggies',
        estimatedGrams: 65,
        kcal: 20,
        proteinG: 1,
        carbsG: 4,
        fatG: 0,
        details: {
          fiberG: 1.5,
          sugarG: 2,
          saturatedFatG: 0,
          unsaturatedFatG: 0,
          transFatG: 0,
          cholesterolMg: 0,
          sodiumMg: 150,
          potassiumMg: 140,
          calciumMg: 14,
          ironMg: 0.3,
          vitaminAMcg: 65,
          vitaminCMg: 42,
        },
        source: 'Chipotle Nutrition Calculator',
      },
      {
        name: 'Roasted Chili-Corn Salsa',
        estimatedGrams: 75,
        kcal: 80,
        proteinG: 3,
        carbsG: 16,
        fatG: 1.5,
        details: {
          fiberG: 2,
          sugarG: 3,
          saturatedFatG: 0,
          unsaturatedFatG: 1.2,
          transFatG: 0,
          cholesterolMg: 0,
          sodiumMg: 330,
          potassiumMg: 180,
          calciumMg: 8,
          ironMg: 0.4,
          vitaminAMcg: 20,
          vitaminCMg: 10,
        },
        source: 'Chipotle Nutrition Calculator',
      },
      {
        name: 'Monterey Jack Cheese',
        estimatedGrams: 28,
        kcal: 110,
        proteinG: 6,
        carbsG: 1,
        fatG: 8.5,
        details: {
          fiberG: 0,
          sugarG: 0,
          saturatedFatG: 5,
          unsaturatedFatG: 2.8,
          transFatG: 0.3,
          cholesterolMg: 30,
          sodiumMg: 190,
          potassiumMg: 25,
          calciumMg: 200,
          ironMg: 0.1,
          vitaminAMcg: 70,
          vitaminDMcg: 0.2,
          vitaminB12Mcg: 0.3,
        },
        source: 'Chipotle Nutrition Calculator',
      },
      {
        name: 'Light Sour Cream (half scoop)',
        estimatedGrams: 27,
        kcal: 55,
        proteinG: 1,
        carbsG: 1,
        fatG: 4.5,
        details: {
          fiberG: 0,
          sugarG: 1,
          saturatedFatG: 3,
          unsaturatedFatG: 1.3,
          transFatG: 0.1,
          cholesterolMg: 18,
          sodiumMg: 20,
          potassiumMg: 38,
          calciumMg: 32,
          vitaminAMcg: 40,
          vitaminB12Mcg: 0.1,
        },
        source: 'Chipotle Nutrition Calculator',
      },
    ],
    totalKcal: 965,
    kcalRangeLow: 885,
    kcalRangeHigh: 1055,
    assumptions: [
      'Estimated Chipotle compostable fiber bowl tare at 30 g (without foil lid)',
      'Scaled double chicken (~190 g) and light sour cream (~27 g) to match 615 g net food weight',
    ],
    citations: ['https://www.chipotle.com/nutrition-calculator'],
  },
  null,
  2,
);

export const GeminiFoodItemSchema = z.object({
  schemaVersion: z.number().optional(),
  name: z.string().min(1),
  brand: z.string().optional(),
  barcode: z.string().optional(),
  category: z.string().optional(),
  servingLabel: z.string().optional(),
  servingGrams: z.number().positive().optional(),
  servingMl: z.number().positive().optional(),
  servingUnit: z.enum(['g', 'ml']).optional(),
  kcalPer100g: z.number().nonnegative(),
  protein100g: z.number().nonnegative(),
  carbs100g: z.number().nonnegative(),
  fat100g: z.number().nonnegative(),
  details: DetailedNutrientsSchema.optional(),
  assumptions: z.array(z.string()).optional(),
  citations: z.array(z.string()).optional(),
});

export type GeminiFoodItemPayload = z.infer<typeof GeminiFoodItemSchema>;

export function openGeminiPopup(url = 'https://gemini.google.com/app'): Window | null {
  if (typeof window === 'undefined') return null;
  const width = 480;
  const height = 760;
  const left = Math.max(0, Math.round(window.screenX + window.outerWidth - width - 24));
  const top = Math.max(0, Math.round(window.screenY + 48));
  const features = `popup=yes,width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`;
  const popup = window.open(url, 'scalecal_gemini', features);
  if (!popup) {
    return window.open(url, '_blank', 'noopener,noreferrer');
  }
  try {
    popup.focus();
  } catch {
    // Ignore cross-origin focus errors
  }
  return popup;
}

export function buildSingleFoodGeminiPrompt(params: {
  query?: string;
  barcode?: string;
  deltaGrams?: number;
  deltaDirection?: 'add' | 'remove';
}): string {
  const query = params.query?.trim();
  const barcode = params.barcode?.trim();
  const hasDelta = typeof params.deltaGrams === 'number' && params.deltaGrams > 0;
  const deltaSign = params.deltaDirection === 'remove' ? '−' : '+';
  const targetLines = [
    query ? `- Food / Product query: ${query}` : null,
    barcode ? `- Barcode (UPC/EAN): ${barcode}` : null,
    hasDelta ? `- Locked scale delta (weighed portion): ${deltaSign}${params.deltaGrams} g` : null,
  ]
    .filter(Boolean)
    .join('\n');

  return [
    `You are a nutrition database assistant. Identify this food or packaged product and return its nutrition values by its STANDARD PORTION SIZE converted to grams (or for 100 g if the item has no standard portion size). ${CROSS_REFERENCE_GUIDANCE}`,
    '',
    'Target item:',
    targetLines || '- Food item (identify from name/barcode)',
    '',
    'Instructions:',
    '1. Cross-reference this exact product (including barcode if given) using live web search against authoritative online sources — official brand/manufacturer Nutrition Facts label, restaurant nutrition calculator, Open Food Facts, or USDA FoodData Central (fdc.nal.usda.gov) — rather than guessing from memory. Verify kcal matches macros (~4*P + 4*C + 9*F), include verified URL(s) in "citations", and note any discrepancy or fallback in "assumptions".',
    '2. If the product/food has a standard serving or portion size (label serving, 1 container, 1 scoop, 1 bar, 1 bottle, 1 piece, 1 cup, etc.), convert that portion weight to grams ("servingGrams", or for liquids/drinks set "servingUnit": "ml" with the ml volume in "servingGrams", plus a concise "servingLabel" like "1 bottle (414 ml)") and return all nutrient fields for THAT standard serving.',
    '3. If no standard portion size exists (for example bulk/loose meat, produce, or grains without a defined serving), set "servingGrams": 100, "servingLabel": "100 g", and return values per 100 g.',
    hasDelta
      ? `4. Context: the user weighed ${params.deltaGrams} g on their kitchen scale. Still report the item's standard serving ("servingGrams" and matching nutrients, or 100 g if none); ScaleCal will automatically normalize and scale to ${params.deltaGrams} g.`
      : '4. Report kcal, proteinG, carbsG, fatG, and details strictly matching the weight in "servingGrams" (ScaleCal will auto-normalize per-100g values).',
    '5. Include detailed fats, fiber, sugar, sodium, cholesterol, and vitamins/minerals for that serving when known (omit unknown fields rather than inventing wild numbers).',
    '6. Respond with ONLY valid JSON matching this schema (no markdown commentary outside the JSON block):',
    '',
    '```json',
    '{',
    '  "schemaVersion": 2,',
    '  "name": "Oikos Triple Zero Vanilla Greek Yogurt",',
    '  "brand": "Oikos",',
    barcode ? `  "barcode": "${barcode}",` : '  "barcode": "",',
    '  "category": "Dairy & Eggs",',
    '  "servingLabel": "1 container (150g)",',
    '  "servingGrams": 150,',
    '  "kcal": 90,',
    '  "proteinG": 15.0,',
    '  "carbsG": 7.0,',
    '  "fatG": 0,',
    '  "details": {',
    '    "fiberG": 3.0,',
    '    "sugarG": 5.0,',
    '    "saturatedFatG": 0,',
    '    "unsaturatedFatG": 0,',
    '    "transFatG": 0,',
    '    "cholesterolMg": 4.5,',
    '    "sodiumMg": 64.5,',
    '    "potassiumMg": 220.5,',
    '    "calciumMg": 150,',
    '    "ironMg": 0.15,',
    '    "vitaminDMcg": 1.95,',
    '    "vitaminB12Mcg": 0.75',
    '  },',
    '  "assumptions": ["Any source discrepancy or fallback assumption"],',
    '  "citations": ["https://..."]',
    '}',
    '```',
  ].join('\n');
}

export const GeminiPortionTotalsSchema = z.object({
  schemaVersion: z.number().optional(),
  name: z.string().min(1),
  brand: z.string().optional(),
  barcode: z.string().optional(),
  category: z.string().optional(),
  servingLabel: z.string().optional(),
  servingGrams: z.number().positive().optional(),
  servingMl: z.number().positive().optional(),
  servingUnit: z.enum(['g', 'ml']).optional(),
  grams: z.number().positive().optional(),
  portionGrams: z.number().positive().optional(),
  kcal: z.number().nonnegative(),
  proteinG: z.number().nonnegative(),
  carbsG: z.number().nonnegative(),
  fatG: z.number().nonnegative(),
  details: DetailedNutrientsSchema.optional(),
  assumptions: z.array(z.string()).optional(),
  citations: z.array(z.string()).optional(),
});

export type ParseGeminiFoodItemResult =
  | { ok: true; item: FoodItem; notes: string[] }
  | { ok: false; error: string; repairPrompt: string };

export function parseGeminiFoodItemOutput(
  rawText: string,
  fallbackBarcode?: string,
  fallbackDeltaGrams?: number,
): ParseGeminiFoodItemResult {
  const cleanBarcode = normalizeBarcode(fallbackBarcode);
  const candidate = extractJsonCandidate(rawText);
  if (!candidate) {
    return {
      ok: false,
      error: 'No JSON object found in pasted output. Ask Gemini to reply with raw JSON only.',
      repairPrompt:
        'Please reformat your previous response as ONLY a single valid JSON object matching the standard-portion FoodItem schema (name, servingLabel, servingGrams [or 100 if none], kcal, proteinG, carbsG, fatG, details). No extra prose.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripTrailingCommas(candidate));
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON syntax: ${err instanceof Error ? err.message : 'parse failed'}`,
      repairPrompt: `Your JSON had a syntax error (${err instanceof Error ? err.message : 'invalid JSON'}). Please fix and return ONLY valid JSON.`,
    };
  }

  // Primary format: standard portion size converted to grams/ml (falling back to 100g / weighed delta if omitted)
  const portionResult = GeminiPortionTotalsSchema.safeParse(parsed);
  if (portionResult.success) {
    const pData = portionResult.data;
    const portionG =
      pData.servingGrams ?? pData.servingMl ?? pData.grams ?? pData.portionGrams ?? fallbackDeltaGrams;
    const inferredBaseUnit =
      pData.servingUnit ??
      (pData.servingMl ? 'ml' : detectBaseUnitFromText(pData.servingLabel)) ??
      'g';
    if (portionG && portionG > 0) {
      const factor = 100 / portionG;
      const roundedPortionG = Math.round(portionG * 10) / 10;
      const item: FoodItem = {
        id: `gemini_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: pData.name.trim(),
        brand: pData.brand?.trim() || undefined,
        barcode: cleanBarcode ?? normalizeBarcode(pData.barcode),
        category: pData.category?.trim() || 'Gemini Import',
        kcalPer100g: Math.round(pData.kcal * factor * 10) / 10,
        protein100g: Math.round(pData.proteinG * factor * 10) / 10,
        carbs100g: Math.round(pData.carbsG * factor * 10) / 10,
        fat100g: Math.round(pData.fatG * factor * 10) / 10,
        servingLabel: pData.servingLabel?.trim() || `${roundedPortionG}${inferredBaseUnit}`,
        servingGrams: roundedPortionG,
        ...(inferredBaseUnit === 'ml' ? { baseUnit: 'ml' as const } : {}),
        details: scaleDetails(pData.details, factor),
        source: 'gemini',
      };
      return {
        ok: true,
        item,
        notes: [
          `Normalized ${pData.servingLabel?.trim() ? `${pData.servingLabel.trim()} (${roundedPortionG}${inferredBaseUnit})` : `${roundedPortionG}${inferredBaseUnit}`} to per-100${inferredBaseUnit} FoodItem`,
          ...(pData.assumptions ?? []),
          ...(pData.citations?.length ? [`Sources: ${pData.citations.join(', ')}`] : []),
        ],
      };
    }
  }

  // Backward-compatible fallback: per-100g schema (kcalPer100g, protein100g, carbs100g, fat100g)
  const singleResult = GeminiFoodItemSchema.safeParse(parsed);
  if (singleResult.success) {
    const data = singleResult.data;
    const barcode = cleanBarcode ?? normalizeBarcode(data.barcode);
    const rawSrv = data.servingGrams ?? data.servingMl;
    const roundedSrv = rawSrv && rawSrv > 0 ? Math.round(rawSrv * 10) / 10 : undefined;
    const inferredBaseUnit =
      data.servingUnit ??
      (data.servingMl ? 'ml' : detectBaseUnitFromText(data.servingLabel)) ??
      'g';
    const item: FoodItem = {
      id: `gemini_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: data.name.trim(),
      brand: data.brand?.trim() || undefined,
      barcode,
      category: data.category?.trim() || 'Gemini Import',
      kcalPer100g: Math.round(data.kcalPer100g * 10) / 10,
      protein100g: Math.round(data.protein100g * 10) / 10,
      carbs100g: Math.round(data.carbs100g * 10) / 10,
      fat100g: Math.round(data.fat100g * 10) / 10,
      ...(roundedSrv !== undefined
        ? {
            servingGrams: roundedSrv,
            servingLabel: data.servingLabel?.trim() || `${roundedSrv}${inferredBaseUnit}`,
          }
        : data.servingLabel?.trim()
          ? { servingLabel: data.servingLabel.trim() }
          : {}),
      ...(inferredBaseUnit === 'ml' ? { baseUnit: 'ml' as const } : {}),
      details: data.details,
      source: 'gemini',
    };
    const notes = [
      ...(data.assumptions ?? []),
      ...(data.citations?.length ? [`Sources: ${data.citations.join(', ')}`] : []),
    ];
    return { ok: true, item, notes };
  }

  // Fallback: also accept a multi-component GeminiEstimate JSON and normalize to per-100g FoodItem
  const mealResult = GeminiEstimateSchema.safeParse(parsed);
  if (mealResult.success && mealResult.data.netFoodWeightG > 0) {
    const meal = mealResult.data;
    const factor = 100 / meal.netFoodWeightG;
    const roundedNetG = Math.round(meal.netFoodWeightG * 10) / 10;
    const proteinSum = meal.components.reduce((s, c) => s + c.proteinG, 0);
    const carbsSum = meal.components.reduce((s, c) => s + c.carbsG, 0);
    const fatSum = meal.components.reduce((s, c) => s + c.fatG, 0);
    const mergedDetails = sumDetails(meal.components.map((c) => c.details));
    const item: FoodItem = {
      id: `gemini_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: meal.title.trim(),
      barcode: cleanBarcode,
      category: 'Gemini Import',
      kcalPer100g: Math.round(meal.totalKcal * factor * 10) / 10,
      protein100g: Math.round(proteinSum * factor * 10) / 10,
      carbs100g: Math.round(carbsSum * factor * 10) / 10,
      fat100g: Math.round(fatSum * factor * 10) / 10,
      servingLabel: `1 meal (${roundedNetG}g)`,
      servingGrams: roundedNetG,
      details: scaleDetails(mergedDetails, factor),
      source: 'gemini',
    };
    return {
      ok: true,
      item,
      notes: [
        `Normalized ${meal.netFoodWeightG} g meal estimate to per-100g FoodItem`,
        ...(meal.assumptions ?? []),
      ],
    };
  }

  const issueList = !portionResult.success
    ? portionResult.error.issues
    : !singleResult.success
      ? singleResult.error.issues
      : [{ path: ['servingGrams'], message: 'Missing servingGrams (or weighed grams)' }];
  const issueText = issueList
    .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
    .join('; ');
  return {
    ok: false,
    error: `JSON does not match food portion schema (${issueText})`,
    repairPrompt: `Please return ONLY valid JSON with name, servingLabel, servingGrams (or 100 if no standard portion), kcal, proteinG, carbsG, fatG, details. Issues to fix: ${issueText}`,
  };
}

export const SAMPLE_GEMINI_FOOD_JSON = JSON.stringify(
  {
    schemaVersion: 2,
    name: 'Oikos Triple Zero Vanilla Greek Yogurt',
    brand: 'Oikos',
    barcode: '036632037718',
    category: 'Dairy & Eggs',
    servingLabel: '1 container (150g)',
    servingGrams: 150,
    kcal: 90,
    proteinG: 15.0,
    carbsG: 7.0,
    fatG: 0.0,
    details: {
      fiberG: 3.0,
      sugarG: 5.0,
      saturatedFatG: 0,
      unsaturatedFatG: 0,
      transFatG: 0,
      cholesterolMg: 4.5,
      sodiumMg: 64.5,
      potassiumMg: 220.5,
      calciumMg: 150,
      ironMg: 0.15,
      vitaminDMcg: 1.95,
      vitaminB12Mcg: 0.75,
    },
    citations: ['https://www.oikosyogurt.com/'],
  },
  null,
  2,
);
