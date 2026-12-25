import { getLocalDateKey } from '../data/db';
import { normalizeBarcode } from './barcode';
import { type MealTimeWindows, sanitizeMealTimeWindows } from './mealTimeWindows';
import { hasAnyDetails } from './nutrients';
import { clampAutoLockMs } from './scaleSettings';
import type { GlassTheme } from './themeSettings';
import type {
  ContainerPreset,
  DailyGoals,
  DetailedNutrients,
  FoodItem,
  HealthSyncOutboxItem,
  MealEntry,
  MealType,
  SavedMeal,
} from './types';
import type { Esn00TareVariant, KnownBleScale } from './webBleEsn00Driver';

export interface ScaleCalBackupSettings {
  theme?: GlassTheme;
  autoLockMs?: number;
  mealTimeWindows?: MealTimeWindows;
  usdaApiKey?: string;
  knownScales?: KnownBleScale[];
  tareVariants?: Record<string, Esn00TareVariant>;
}

export interface ScaleCalBackupPayload {
  app: 'scalecal';
  schemaVersion: 2;
  exportedAt: string;
  mealEntries: MealEntry[];
  savedMeals: SavedMeal[];
  foodItems: FoodItem[];
  containers: ContainerPreset[];
  healthSyncOutbox?: HealthSyncOutboxItem[];
  dailyGoals?: DailyGoals;
  settings?: ScaleCalBackupSettings;
}

export type ParseImportResult =
  | {
      ok: true;
      isScaleCalBackup: boolean;
      formatLabel: string;
      entries: MealEntry[];
      savedMeals: SavedMeal[];
      foodItems: FoodItem[];
      containers: ContainerPreset[];
      healthSyncOutbox: HealthSyncOutboxItem[];
      dailyGoals?: DailyGoals;
      settings?: ScaleCalBackupSettings;
      skippedRows: number;
    }
  | { ok: false; error: string };

function normalizeHeader(raw: string): string {
  return raw
    .trim()
    .replace(/\([^)]*\)/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

function parseNum(val: unknown): number | undefined {
  if (typeof val === 'number') return Number.isFinite(val) ? val : undefined;
  if (typeof val !== 'string') return undefined;
  const cleaned = val.trim().replace(/[^0-9.-]/g, '');
  if (!cleaned) return undefined;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : undefined;
}

function parseDateAndTs(val: unknown): { dateKey: string; eatenAt: number } {
  if (typeof val === 'number' && Number.isFinite(val)) {
    const ms = val < 1e12 ? val * 1000 : val;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      return { dateKey: getLocalDateKey(d), eatenAt: d.getTime() };
    }
  }
  if (typeof val === 'string' && val.trim()) {
    const s = val.trim();
    const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (ymdMatch) {
      const y = Number(ymdMatch[1]);
      const m = Number(ymdMatch[2]);
      const dNum = Number(ymdMatch[3]);
      const d = new Date(y, m - 1, dNum, 12, 0, 0);
      return { dateKey: s, eatenAt: d.getTime() };
    }
    const parsed = new Date(s);
    if (!Number.isNaN(parsed.getTime())) {
      return { dateKey: getLocalDateKey(parsed), eatenAt: parsed.getTime() };
    }
  }
  const now = new Date();
  return { dateKey: getLocalDateKey(now), eatenAt: now.getTime() };
}

function normalizeMealType(val: unknown): MealType {
  const s = typeof val === 'string' ? val.trim().toLowerCase() : '';
  if (s.includes('break')) return 'breakfast';
  if (s.includes('lunch')) return 'lunch';
  if (s.includes('din') || s.includes('supper')) return 'dinner';
  if (s.includes('snack')) return 'snack';
  return 'snack';
}

function pickValue(record: Record<string, unknown>, aliases: string[]): unknown {
  for (const key of aliases) {
    if (record[key] !== undefined && record[key] !== null && String(record[key]).trim() !== '') {
      return record[key];
    }
  }
  return undefined;
}

function recordToMealEntry(
  rawRecord: Record<string, unknown>,
  idx: number,
): MealEntry | null {
  const norm: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawRecord)) {
    norm[normalizeHeader(k)] = v;
  }

  const kcal = parseNum(
    pickValue(norm, ['calories', 'energy', 'energy_kcal', 'kcal', 'totalkcal', 'total_kcal']),
  );
  const proteinG =
    parseNum(pickValue(norm, ['protein', 'protein_g', 'proteing', 'proteins'])) ?? 0;
  const carbsG =
    parseNum(
      pickValue(norm, [
        'carbs',
        'carbohydrates',
        'carbohydrate',
        'total_carbohydrate',
        'total_carbs',
        'carbs_g',
        'carbsg',
      ]),
    ) ?? 0;
  const fatG =
    parseNum(pickValue(norm, ['fat', 'total_fat', 'fat_g', 'fatg', 'fats'])) ?? 0;

  const titleRaw = pickValue(norm, [
    'name',
    'title',
    'food',
    'food_name',
    'meal',
    'meal_name',
    'description',
    'item',
  ]);
  const title =
    typeof titleRaw === 'string' && titleRaw.trim()
      ? titleRaw.trim()
      : `VeSync Nutrition Entry ${idx + 1}`;

  if (kcal === undefined && proteinG === 0 && carbsG === 0 && fatG === 0) {
    return null;
  }

  const computedKcal =
    kcal !== undefined ? Math.round(kcal) : Math.round(proteinG * 4 + carbsG * 4 + fatG * 9);

  const dateVal = pickValue(norm, [
    'date',
    'datekey',
    'date_key',
    'start_time',
    'starttime',
    'timestamp',
    'time',
    'day',
    'eaten_at',
    'eatenat',
  ]);
  const { dateKey, eatenAt } = parseDateAndTs(dateVal);
  const mealType = normalizeMealType(
    pickValue(norm, ['meal_type', 'mealtype', 'meal_category', 'category', 'meal']),
  );
  const grams = parseNum(pickValue(norm, ['grams', 'weight', 'weight_g', 'serving_g'])) ?? 0;

  const details: DetailedNutrients = {};
  const fiber = parseNum(pickValue(norm, ['fiber', 'dietary_fiber', 'fiberg']));
  const sugar = parseNum(pickValue(norm, ['sugar', 'sugars', 'total_sugars', 'sugarg']));
  const satFat = parseNum(pickValue(norm, ['saturated_fat', 'saturatedfatg', 'sat_fat']));
  const unsatFat = parseNum(pickValue(norm, ['unsaturated_fat', 'unsaturatedfatg']));
  const transFat = parseNum(pickValue(norm, ['trans_fat', 'transfatg']));
  const chol = parseNum(pickValue(norm, ['cholesterol', 'cholesterolmg']));
  const sodium = parseNum(pickValue(norm, ['sodium', 'sodiummg']));
  const potassium = parseNum(pickValue(norm, ['potassium', 'potassiummg']));
  const calcium = parseNum(pickValue(norm, ['calcium', 'calciummg']));
  const iron = parseNum(pickValue(norm, ['iron', 'ironmg']));

  if (fiber !== undefined) details.fiberG = Math.max(0, fiber);
  if (sugar !== undefined) details.sugarG = Math.max(0, sugar);
  if (satFat !== undefined) details.saturatedFatG = Math.max(0, satFat);
  if (unsatFat !== undefined) details.unsaturatedFatG = Math.max(0, unsatFat);
  if (transFat !== undefined) details.transFatG = Math.max(0, transFat);
  if (chol !== undefined) details.cholesterolMg = Math.max(0, chol);
  if (sodium !== undefined) details.sodiumMg = Math.max(0, sodium);
  if (potassium !== undefined) details.potassiumMg = Math.max(0, potassium);
  if (calcium !== undefined) details.calciumMg = Math.max(0, calcium);
  if (iron !== undefined) details.ironMg = Math.max(0, iron);

  const cleanP = Math.round(Math.max(0, proteinG) * 10) / 10;
  const cleanC = Math.round(Math.max(0, carbsG) * 10) / 10;
  const cleanF = Math.round(Math.max(0, fatG) * 10) / 10;
  const entryDetails = hasAnyDetails(details) ? details : undefined;

  return {
    id: `imp-${dateKey}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
    version: 1,
    dateKey,
    eatenAt,
    mealType,
    title,
    sourceType: 'vesync_import',
    totalKcal: Math.max(0, computedKcal),
    proteinG: cleanP,
    carbsG: cleanC,
    fatG: cleanF,
    details: entryDetails,
    components: [
      {
        id: `imp-c-${idx}`,
        label: title,
        grams: Math.max(0, grams),
        kcal: Math.max(0, computedKcal),
        proteinG: cleanP,
        carbsG: cleanC,
        fatG: cleanF,
        details: entryDetails,
        source: 'VeSync / Health Connect Import',
      },
    ],
  };
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function isFiniteNonNeg(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0;
}

function sanitizeFoodItem(raw: unknown): FoodItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  if (
    !isNonEmptyString(f.id) ||
    !isNonEmptyString(f.name) ||
    !isFiniteNonNeg(f.kcalPer100g) ||
    !isFiniteNonNeg(f.protein100g) ||
    !isFiniteNonNeg(f.carbs100g) ||
    !isFiniteNonNeg(f.fat100g)
  ) {
    return null;
  }
  const barcode = typeof f.barcode === 'string' ? normalizeBarcode(f.barcode) : undefined;
  return {
    ...(f as unknown as FoodItem),
    id: f.id.trim(),
    name: f.name.trim(),
    barcode,
    category: isNonEmptyString(f.category) ? f.category.trim() : 'Custom',
    source: isNonEmptyString(f.source) ? (f.source as FoodItem['source']) : 'custom',
  };
}

function sanitizeSavedMeal(raw: unknown): SavedMeal | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (
    !isNonEmptyString(m.id) ||
    !isNonEmptyString(m.name) ||
    !isFiniteNonNeg(m.totalKcal) ||
    !isFiniteNonNeg(m.proteinG) ||
    !isFiniteNonNeg(m.carbsG) ||
    !isFiniteNonNeg(m.fatG)
  ) {
    return null;
  }
  const now = Date.now();
  return {
    ...(m as unknown as SavedMeal),
    id: m.id.trim(),
    name: m.name.trim(),
    defaultMealType: isNonEmptyString(m.defaultMealType)
      ? normalizeMealType(m.defaultMealType)
      : 'snack',
    sourceType: isNonEmptyString(m.sourceType)
      ? (m.sourceType as SavedMeal['sourceType'])
      : 'custom',
    components: Array.isArray(m.components) ? m.components : [],
    createdAt: isFiniteNonNeg(m.createdAt) ? m.createdAt : now,
    updatedAt: isFiniteNonNeg(m.updatedAt) ? m.updatedAt : now,
  };
}

function sanitizeMealEntry(raw: unknown): MealEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Record<string, unknown>;
  if (
    !isNonEmptyString(e.id) ||
    !isNonEmptyString(e.dateKey) ||
    !isNonEmptyString(e.title) ||
    !isFiniteNonNeg(e.totalKcal) ||
    !isFiniteNonNeg(e.proteinG) ||
    !isFiniteNonNeg(e.carbsG) ||
    !isFiniteNonNeg(e.fatG)
  ) {
    return null;
  }
  const { eatenAt: fallbackTs } = parseDateAndTs(e.dateKey);
  return {
    ...(e as unknown as MealEntry),
    id: e.id.trim(),
    version: isFiniteNonNeg(e.version) && e.version >= 1 ? Math.floor(e.version) : 1,
    dateKey: e.dateKey.trim(),
    eatenAt: isFiniteNonNeg(e.eatenAt) ? e.eatenAt : fallbackTs,
    mealType: isNonEmptyString(e.mealType) ? normalizeMealType(e.mealType) : 'snack',
    title: e.title.trim(),
    sourceType: isNonEmptyString(e.sourceType)
      ? (e.sourceType as MealEntry['sourceType'])
      : 'manual',
    components: Array.isArray(e.components) ? e.components : [],
  };
}

function sanitizeContainer(raw: unknown): ContainerPreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  if (!isNonEmptyString(c.id) || !isNonEmptyString(c.name) || !isFiniteNonNeg(c.tareGrams)) {
    return null;
  }
  return {
    id: c.id.trim(),
    name: c.name.trim(),
    tareGrams: Math.round(c.tareGrams * 10) / 10,
    toleranceGrams: isFiniteNonNeg(c.toleranceGrams) ? c.toleranceGrams : 3,
    lastUsedAt: isFiniteNonNeg(c.lastUsedAt) ? c.lastUsedAt : 0,
  };
}

function sanitizeDailyGoals(raw: unknown): DailyGoals | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const g = raw as Record<string, unknown>;
  if (
    !isFiniteNonNeg(g.calories) ||
    g.calories <= 0 ||
    !isFiniteNonNeg(g.proteinG) ||
    !isFiniteNonNeg(g.carbsG) ||
    !isFiniteNonNeg(g.fatG)
  ) {
    return undefined;
  }
  return {
    id: 'default',
    calories: Math.round(g.calories),
    proteinG: Math.round(g.proteinG),
    carbsG: Math.round(g.carbsG),
    fatG: Math.round(g.fatG),
  };
}

function sanitizeOutboxItem(raw: unknown): HealthSyncOutboxItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (
    !isNonEmptyString(o.id) ||
    !isNonEmptyString(o.mealEntryId) ||
    (o.operation !== 'upsert' && o.operation !== 'delete') ||
    !isFiniteNonNeg(o.version) ||
    typeof o.payloadJson !== 'string' ||
    (o.status !== 'pending' && o.status !== 'synced' && o.status !== 'error') ||
    !isFiniteNonNeg(o.createdAt)
  ) {
    return null;
  }
  return {
    id: o.id.trim(),
    mealEntryId: o.mealEntryId.trim(),
    operation: o.operation,
    version: Math.floor(o.version),
    payloadJson: o.payloadJson,
    status: o.status,
    createdAt: o.createdAt,
    ...(typeof o.lastError === 'string' ? { lastError: o.lastError } : {}),
  };
}

function sanitizeBackupSettings(raw: unknown): ScaleCalBackupSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as Record<string, unknown>;
  const out: ScaleCalBackupSettings = {};
  if (s.theme === 'obsidian' || s.theme === 'quartz') {
    out.theme = s.theme;
  }
  if (typeof s.autoLockMs === 'number' && Number.isFinite(s.autoLockMs)) {
    out.autoLockMs = clampAutoLockMs(s.autoLockMs);
  }
  if (s.mealTimeWindows && typeof s.mealTimeWindows === 'object') {
    out.mealTimeWindows = sanitizeMealTimeWindows(
      s.mealTimeWindows as Partial<MealTimeWindows>,
    );
  }
  if (typeof s.usdaApiKey === 'string') {
    out.usdaApiKey = s.usdaApiKey.trim();
  }
  if (Array.isArray(s.knownScales)) {
    const cleanScales: KnownBleScale[] = [];
    for (const item of s.knownScales) {
      if (item && typeof item === 'object' && isNonEmptyString((item as Record<string, unknown>).id)) {
        const rec = item as Record<string, unknown>;
        cleanScales.push({
          id: (rec.id as string).trim(),
          name: isNonEmptyString(rec.name) ? rec.name.trim() : 'Etekcity ESN00',
        });
        if (cleanScales.length >= 8) break;
      }
    }
    out.knownScales = cleanScales;
  }
  if (s.tareVariants && typeof s.tareVariants === 'object' && !Array.isArray(s.tareVariants)) {
    const cleanVariants: Record<string, Esn00TareVariant> = {};
    for (const [deviceId, val] of Object.entries(s.tareVariants as Record<string, unknown>)) {
      if (val && typeof val === 'object' && deviceId.trim()) {
        const v = val as Record<string, unknown>;
        if (
          (v.payloadByte === 0x00 || v.payloadByte === 0x01) &&
          (v.writeMode === 'withResponse' || v.writeMode === 'withoutResponse')
        ) {
          cleanVariants[deviceId.trim()] = {
            payloadByte: v.payloadByte,
            writeMode: v.writeMode,
          };
        }
      }
    }
    out.tareVariants = cleanVariants;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseNutritionImport(rawText: string): ParseImportResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: 'Paste CSV/JSON data or choose a file to import.' };
  }

  // 1. JSON formats (ScaleCal Backup OR JSON array of nutrition records)
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && !Array.isArray(parsed) && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        const isBackupObj =
          obj.app === 'scalecal' ||
          Array.isArray(obj.mealEntries) ||
          Array.isArray(obj.savedMeals) ||
          Array.isArray(obj.foodItems) ||
          Array.isArray(obj.containers) ||
          Array.isArray(obj.healthSyncOutbox) ||
          (obj.dailyGoals !== undefined && typeof obj.dailyGoals === 'object') ||
          (obj.settings !== undefined && typeof obj.settings === 'object');

        if (isBackupObj) {
          let skippedRows = 0;
          const entries: MealEntry[] = [];
          if (Array.isArray(obj.mealEntries)) {
            for (const row of obj.mealEntries) {
              const clean = sanitizeMealEntry(row);
              if (clean) entries.push(clean);
              else skippedRows++;
            }
          }
          const savedMeals: SavedMeal[] = [];
          if (Array.isArray(obj.savedMeals)) {
            for (const row of obj.savedMeals) {
              const clean = sanitizeSavedMeal(row);
              if (clean) savedMeals.push(clean);
              else skippedRows++;
            }
          }
          const foodItems: FoodItem[] = [];
          if (Array.isArray(obj.foodItems)) {
            for (const row of obj.foodItems) {
              const clean = sanitizeFoodItem(row);
              if (clean) foodItems.push(clean);
              else skippedRows++;
            }
          }
          const containers: ContainerPreset[] = [];
          if (Array.isArray(obj.containers)) {
            for (const row of obj.containers) {
              const clean = sanitizeContainer(row);
              if (clean) containers.push(clean);
              else skippedRows++;
            }
          }
          const healthSyncOutbox: HealthSyncOutboxItem[] = [];
          if (Array.isArray(obj.healthSyncOutbox)) {
            for (const row of obj.healthSyncOutbox) {
              const clean = sanitizeOutboxItem(row);
              if (clean) healthSyncOutbox.push(clean);
              else skippedRows++;
            }
          }
          const dailyGoals = sanitizeDailyGoals(obj.dailyGoals);
          const settings = sanitizeBackupSettings(obj.settings);
          return {
            ok: true,
            isScaleCalBackup: true,
            formatLabel: 'ScaleCal JSON Backup',
            entries,
            savedMeals,
            foodItems,
            containers,
            healthSyncOutbox,
            dailyGoals,
            settings,
            skippedRows,
          };
        }
        const single = recordToMealEntry(parsed as Record<string, unknown>, 0);
        if (single) {
          return {
            ok: true,
            isScaleCalBackup: false,
            formatLabel: 'JSON Nutrition Record',
            entries: [single],
            savedMeals: [],
            foodItems: [],
            containers: [],
            healthSyncOutbox: [],
            skippedRows: 0,
          };
        }
      }

      if (Array.isArray(parsed)) {
        const entries: MealEntry[] = [];
        let skipped = 0;
        parsed.forEach((row, idx) => {
          if (row && typeof row === 'object') {
            const entry = recordToMealEntry(row as Record<string, unknown>, idx);
            if (entry) entries.push(entry);
            else skipped++;
          } else {
            skipped++;
          }
        });
        if (entries.length === 0) {
          return { ok: false, error: 'JSON array contained no recognizable nutrition records.' };
        }
        return {
          ok: true,
          isScaleCalBackup: false,
          formatLabel: 'Health Connect / Nutrition JSON',
          entries,
          savedMeals: [],
          foodItems: [],
          containers: [],
          healthSyncOutbox: [],
          skippedRows: skipped,
        };
      }
    } catch (err) {
      return {
        ok: false,
        error: `Invalid JSON: ${err instanceof Error ? err.message : 'parse failed'}`,
      };
    }
  }

  // 2. CSV format (Health Connect / VeSync export, Health Sync, or generic nutrition CSV)
  const rows = parseCsvRows(trimmed);
  if (rows.length < 2) {
    return {
      ok: false,
      error: 'Expected a CSV header row plus at least one nutrition data row (or valid JSON).',
    };
  }

  const headers = rows[0];
  const entries: MealEntry[] = [];
  let skipped = 0;

  for (let r = 1; r < rows.length; r++) {
    const rec: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c++) {
      rec[headers[c]] = rows[r][c] ?? '';
    }
    const entry = recordToMealEntry(rec, r - 1);
    if (entry) {
      entries.push(entry);
    } else {
      skipped++;
    }
  }

  if (entries.length === 0) {
    return {
      ok: false,
      error:
        'Could not find nutrition columns (e.g. calories/energy, protein, carbs, fat, date) in CSV.',
    };
  }

  return {
    ok: true,
    isScaleCalBackup: false,
    formatLabel: 'VeSync / Health Connect CSV',
    entries,
    savedMeals: [],
    foodItems: [],
    containers: [],
    healthSyncOutbox: [],
    skippedRows: skipped,
  };
}

function escapeCsvCell(val: string | number | undefined): string {
  if (val === undefined || val === null) return '';
  const s = String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportEntriesToCsv(entries: MealEntry[]): string {
  const header = [
    'date',
    'mealType',
    'title',
    'kcal',
    'proteinG',
    'carbsG',
    'fatG',
    'fiberG',
    'sugarG',
    'saturatedFatG',
    'sodiumMg',
    'sourceType',
  ].join(',');

  const lines = entries.map((e) =>
    [
      escapeCsvCell(e.dateKey),
      escapeCsvCell(e.mealType),
      escapeCsvCell(e.title),
      escapeCsvCell(e.totalKcal),
      escapeCsvCell(e.proteinG),
      escapeCsvCell(e.carbsG),
      escapeCsvCell(e.fatG),
      escapeCsvCell(e.details?.fiberG),
      escapeCsvCell(e.details?.sugarG),
      escapeCsvCell(e.details?.saturatedFatG),
      escapeCsvCell(e.details?.sodiumMg),
      escapeCsvCell(e.sourceType),
    ].join(','),
  );

  return [header, ...lines].join('\n');
}
