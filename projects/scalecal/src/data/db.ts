import Dexie, { type EntityTable } from 'dexie';
import { getBarcodeVariants, normalizeBarcode } from '../domain/barcode';
import { auditAndPlanFoodDbHygiene, type FoodDatabaseAuditReport } from '../domain/foodDbHygiene';
import { checkMacroConsistency, repairPer100Macros } from '../domain/macroRepair';
import { isVirtualSavedMealFoodId } from '../domain/savedMealPortion';
import { getStoredMealTimeWindows, setStoredMealTimeWindows } from '../domain/mealTimeWindows';
import { getStoredAutoLockMs, setStoredAutoLockMs } from '../domain/scaleSettings';
import { getStoredGlassTheme, setStoredGlassTheme } from '../domain/themeSettings';
import type { ScaleCalBackupPayload, ScaleCalBackupSettings } from '../domain/vesyncImport';
import { exportBleScaleConfigs, importBleScaleConfigs } from '../domain/webBleEsn00Driver';
import {
  cleanOpenFoodFactsBrand,
  getStoredUsdaApiKey,
  setStoredUsdaApiKey,
} from '../services/nutritionLookup';
import type {
  ContainerPreset,
  DailyGoals,
  FoodItem,
  HealthSyncOutboxItem,
  MealEntry,
  PortionUnit,
  SavedMeal,
} from '../domain/types';
import { detectBaseUnitFromText } from '../domain/units';
import { SEED_CONTAINERS, SEED_FOOD_ITEMS } from './seedFoods';

const DB_SYNC_CHANNEL_NAME = 'scalecal-db-sync';
const DB_SYNC_STORAGE_KEY = 'scalecal_db_sync_ts';
const UNIT_MACRO_REPAIR_KEY = 'scalecal_unit_macro_repair_v1';
const SEED_SERVING_BACKFILL_KEY = 'scalecal_seed_serving_backfill_v1';
const SEED_ACCURACY_BACKFILL_KEY = 'scalecal_seed_accuracy_backfill_v2';
const SEED_HYGIENE_BACKFILL_KEY = 'scalecal_seed_hygiene_backfill_v3';

const dbChangeListeners = new Set<() => void>();
let syncChannel: BroadcastChannel | null = null;

function getSyncChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!syncChannel) {
    try {
      syncChannel = new BroadcastChannel(DB_SYNC_CHANNEL_NAME);
      syncChannel.onmessage = () => {
        for (const fn of dbChangeListeners) fn();
      };
    } catch {
      syncChannel = null;
    }
  }
  return syncChannel;
}

/**
 * Broadcasts a local database mutation within this window and across any other open
 * browser tabs / installed PWA windows on the same origin.
 */
export function notifyDbMutated(): void {
  for (const fn of dbChangeListeners) {
    try {
      fn();
    } catch {
      // Ignore subscriber errors
    }
  }
  try {
    getSyncChannel()?.postMessage({ type: 'mutated', ts: Date.now() });
  } catch {
    // Ignore BroadcastChannel errors
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DB_SYNC_STORAGE_KEY, String(Date.now()));
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/**
 * Subscribes to database mutations from this window, sibling tabs / installed PWA windows,
 * and app visibility/focus resume events.
 */
export function subscribeDbChanges(listener: () => void): () => void {
  dbChangeListeners.add(listener);
  getSyncChannel();

  const onStorage = (e: StorageEvent) => {
    if (e.key === DB_SYNC_STORAGE_KEY) {
      listener();
    }
  };
  const onVisible = () => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      listener();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', onVisible);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisible);
  }

  return () => {
    dbChangeListeners.delete(listener);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', onVisible);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisible);
    }
  };
}

export function safeRandomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function ensureDbOpen(): Promise<void> {
  if (!db.isOpen()) {
    await db.open();
  }
}

class ScaleCalDatabase extends Dexie {
  foodItems!: EntityTable<FoodItem, 'id'>;
  containers!: EntityTable<ContainerPreset, 'id'>;
  mealEntries!: EntityTable<MealEntry, 'id'>;
  savedMeals!: EntityTable<SavedMeal, 'id'>;
  dailyGoals!: EntityTable<DailyGoals, 'id'>;
  healthSyncOutbox!: EntityTable<HealthSyncOutboxItem, 'id'>;

  constructor() {
    super('ScaleCalDB');
    this.version(1).stores({
      foodItems: 'id, name, category, source',
      containers: 'id, name, tareGrams, lastUsedAt',
      mealEntries: 'id, dateKey, eatenAt, mealType',
      dailyGoals: 'id',
      healthSyncOutbox: 'id, mealEntryId, status, createdAt',
    });
    this.version(2).stores({
      foodItems: 'id, name, category, source, barcode',
      containers: 'id, name, tareGrams, lastUsedAt',
      mealEntries: 'id, dateKey, eatenAt, mealType',
      dailyGoals: 'id',
      healthSyncOutbox: 'id, mealEntryId, status, createdAt',
    });
    this.version(3).stores({
      foodItems: 'id, name, category, source, barcode',
      containers: 'id, name, tareGrams, lastUsedAt',
      mealEntries: 'id, dateKey, eatenAt, mealType',
      savedMeals: 'id, name, sourceType, updatedAt',
      dailyGoals: 'id',
      healthSyncOutbox: 'id, mealEntryId, status, createdAt',
    });

    this.on('populate', (tx) => {
      void tx.table('foodItems').bulkPut(SEED_FOOD_ITEMS);
      void tx.table('containers').bulkPut(SEED_CONTAINERS);
      void tx.table('dailyGoals').put(DEFAULT_GOALS);
    });
    this.on('versionchange', () => {
      seedWorkPromise = null;
      this.close();
    });
    this.on('blocked', () => {
      dbUpgradeBlocked = true;
    });
  }
}

export const db = new ScaleCalDatabase();

const USDA_BACKFILL_KEY = 'scalecal_usda_backfill_v3';

export const DEFAULT_GOALS: DailyGoals = {
  id: 'default',
  calories: 2200,
  proteinG: 165,
  carbsG: 220,
  fatG: 70,
};

export type SeedStatus = 'ok' | 'blocked' | 'timeout';

let seedWorkPromise: Promise<void> | null = null;
let dbUpgradeBlocked = false;

export function isDatabaseBlocked(): boolean {
  return dbUpgradeBlocked;
}

export function waitForSeedWork(): Promise<void> | null {
  return seedWorkPromise;
}

export async function ensureSeeded(timeoutMs = 8000, forceRetry = false): Promise<SeedStatus> {
  if (forceRetry) {
    seedWorkPromise = null;
    dbUpgradeBlocked = false;
    try {
      db.close();
    } catch {
      // Ignore close error on closed db
    }
  }

  if (!seedWorkPromise) {
    seedWorkPromise = (async () => {
      if (!db.isOpen()) {
        await db.open();
      }
      dbUpgradeBlocked = false;

      const foodCount = await db.foodItems.count();
      if (foodCount === 0) {
        await db.foodItems.bulkPut(SEED_FOOD_ITEMS);
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(USDA_BACKFILL_KEY, '1');
        }
      } else {
        const backfilled =
          typeof localStorage !== 'undefined' && localStorage.getItem(USDA_BACKFILL_KEY) === '1';
        if (!backfilled) {
          // Backfill detailed nutrients onto core seeded USDA foods if upgrading from v1
          const existingCore = await db.foodItems.where('source').equals('usda').toArray();
          const existingMap = new Map(existingCore.map((f) => [f.id, f]));
          const toUpdate = SEED_FOOD_ITEMS.filter((seed) => {
            const curr = existingMap.get(seed.id);
            return !curr || (seed.details && !curr.details);
          });
          if (toUpdate.length > 0) {
            await db.foodItems.bulkPut(toUpdate);
          }
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(USDA_BACKFILL_KEY, '1');
          }
        }
      }

      const containerCount = await db.containers.count();
      if (containerCount === 0) {
        await db.containers.bulkPut(SEED_CONTAINERS);
      }
      const goals = await db.dailyGoals.get('default');
      if (!goals) {
        await db.dailyGoals.put(DEFAULT_GOALS);
      }

      // One-time repair for already-cached foods (liquid baseUnit + corrupted per-100g macros)
      const repairedV1 =
        typeof localStorage !== 'undefined' &&
        localStorage.getItem(UNIT_MACRO_REPAIR_KEY) === '1';
      if (!repairedV1) {
        const allFoods = await db.foodItems.toArray();
        const seedBaseMap = new Map(
          SEED_FOOD_ITEMS.filter((s) => s.baseUnit).map((s) => [s.id, s.baseUnit]),
        );
        const dirtyFoods: FoodItem[] = [];
        for (const f of allFoods) {
          let changed = false;
          let nextFood = f;
          const inferredUnit =
            f.baseUnit ?? seedBaseMap.get(f.id) ?? detectBaseUnitFromText(f.servingLabel);
          if (!f.baseUnit && inferredUnit === 'ml') {
            nextFood = { ...nextFood, baseUnit: 'ml' };
            changed = true;
          }
          if (
            (f.source === 'openfoodfacts' || f.source === 'usda_fdc') &&
            f.servingGrams &&
            f.servingGrams > 0
          ) {
            const repaired = repairPer100Macros({
              kcal: nextFood.kcalPer100g,
              protein: nextFood.protein100g,
              carbs: nextFood.carbs100g,
              fat: nextFood.fat100g,
              servingBaseAmount: f.servingGrams,
            });
            if (repaired.repaired) {
              const rKcal = Math.round(repaired.kcal);
              const rP = Math.round(repaired.protein * 10) / 10;
              const rC = Math.round(repaired.carbs * 10) / 10;
              const rF = Math.round(repaired.fat * 10) / 10;
              nextFood = {
                ...nextFood,
                kcalPer100g: rKcal,
                protein100g: rP,
                carbs100g: rC,
                fat100g: rF,
                macroWarning: checkMacroConsistency(rKcal, rP, rC, rF),
              };
              changed = true;
            }
          }
          if (changed) {
            dirtyFoods.push(nextFood);
          }
        }
        if (dirtyFoods.length > 0) {
          await db.foodItems.bulkPut(dirtyFoods);
        }
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(UNIT_MACRO_REPAIR_KEY, '1');
        }
      }

      // One-time backfill of default USDA serving sizes for previously seeded databases
      const seedServingsBackfilled =
        typeof localStorage !== 'undefined' &&
        localStorage.getItem(SEED_SERVING_BACKFILL_KEY) === '1';
      if (!seedServingsBackfilled) {
        const existingUsda = await db.foodItems.where('source').equals('usda').toArray();
        const existingMap = new Map(existingUsda.map((f) => [f.id, f]));
        const toPatch: FoodItem[] = [];
        for (const seed of SEED_FOOD_ITEMS) {
          if (!seed.servingGrams) continue;
          const curr = existingMap.get(seed.id);
          if (curr && !curr.servingGrams) {
            toPatch.push({
              ...curr,
              servingGrams: seed.servingGrams,
              servingLabel: curr.servingLabel ?? seed.servingLabel,
            });
          }
        }
        if (toPatch.length > 0) {
          await db.foodItems.bulkPut(toPatch);
        }
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(SEED_SERVING_BACKFILL_KEY, '1');
        }
      }

      // One-time backfill of raw/dry USDA seed entries, egg label clarification, and OFF brand cleanup
      const seedAccuracyBackfilled =
        typeof localStorage !== 'undefined' &&
        localStorage.getItem(SEED_ACCURACY_BACKFILL_KEY) === '1';
      if (!seedAccuracyBackfilled) {
        const allFoods = await db.foodItems.toArray();
        const existingMap = new Map(allFoods.map((f) => [f.id, f]));
        const toPatch: FoodItem[] = [];
        for (const seed of SEED_FOOD_ITEMS) {
          const curr = existingMap.get(seed.id);
          if (!curr) {
            toPatch.push(seed);
          } else if (seed.id === 'usda-egg' && curr.name === 'Whole Egg, raw or boiled') {
            toPatch.push({ ...curr, name: seed.name });
          }
        }
        for (const f of allFoods) {
          if (f.source !== 'openfoodfacts') continue;
          const hasPrefixedBrand =
            (f.brand && /^[a-z]{2,3}:/i.test(f.brand)) || /^[a-z]{2,3}:/i.test(f.name);
          if (!hasPrefixedBrand) continue;
          const cleanedBrand = f.brand ? cleanOpenFoodFactsBrand(f.brand) : undefined;
          const cleanedName = f.name.replace(/^[a-z]{2,3}:([^—]+?)(\s+—\s+)/i, (_m, b, sep) => {
            const cb = cleanOpenFoodFactsBrand(b);
            return cb ? `${cb}${sep}` : '';
          });
          toPatch.push({
            ...f,
            brand: cleanedBrand,
            name: cleanedName || f.name,
          });
        }
        if (toPatch.length > 0) {
          await db.foodItems.bulkPut(toPatch);
        }
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(SEED_ACCURACY_BACKFILL_KEY, '1');
        }
      }

      // One-time v3 USDA accuracy refresh + safe duplicate pruning / hygiene pass
      const seedHygieneBackfilled =
        typeof localStorage !== 'undefined' &&
        localStorage.getItem(SEED_HYGIENE_BACKFILL_KEY) === '1';
      if (!seedHygieneBackfilled) {
        const allFoods = await db.foodItems.toArray();
        const existingMap = new Map(allFoods.map((f) => [f.id, f]));
        const toPut: FoodItem[] = [];
        for (const seed of SEED_FOOD_ITEMS) {
          const curr = existingMap.get(seed.id);
          if (!curr) {
            toPut.push(seed);
            continue;
          }
          if (
            seed.id === 'usda-chicken-thigh' &&
            curr.kcalPer100g === 209 &&
            curr.fat100g === 10.9
          ) {
            toPut.push({ ...seed, lastUsedAt: curr.lastUsedAt, lastUsedGrams: curr.lastUsedGrams, lastUsedUnit: curr.lastUsedUnit, lastUsedAmount: curr.lastUsedAmount });
          } else if (
            seed.id === 'usda-ground-beef-93' &&
            curr.kcalPer100g === 214 &&
            curr.fat100g === 11.7
          ) {
            toPut.push({ ...seed, lastUsedAt: curr.lastUsedAt, lastUsedGrams: curr.lastUsedGrams, lastUsedUnit: curr.lastUsedUnit, lastUsedAmount: curr.lastUsedAmount });
          } else if (seed.id === 'usda-hummus' && curr.name === 'Hummus, classic') {
            toPut.push({ ...curr, name: seed.name });
          } else if (
            seed.id === 'usda-mozzarella' &&
            curr.name === 'Mozzarella Cheese, part-skim'
          ) {
            toPut.push({ ...curr, name: seed.name });
          }
        }
        if (toPut.length > 0) {
          await db.foodItems.bulkPut(toPut);
        }
        await runFoodDatabaseHygiene();
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(SEED_HYGIENE_BACKFILL_KEY, '1');
        }
      }
    })().catch((err) => {
      seedWorkPromise = null;
      throw err;
    });
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<SeedStatus>((resolve) => {
    timer = setTimeout(() => {
      resolve(dbUpgradeBlocked ? 'blocked' : 'timeout');
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      seedWorkPromise.then(() => 'ok' as const),
      timeoutPromise,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function resetLocalDatabase(): Promise<void> {
  seedWorkPromise = null;
  dbUpgradeBlocked = false;
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(USDA_BACKFILL_KEY);
  }
  try {
    db.close();
  } catch {
    // Ignore close errors
  }
  let deleteTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      db.delete(),
      new Promise<void>((resolve) => {
        deleteTimer = setTimeout(resolve, 5000);
      }),
    ]);
  } finally {
    if (deleteTimer !== undefined) clearTimeout(deleteTimer);
  }
  const status = await ensureSeeded(8000, true);
  if (status !== 'ok') {
    throw new Error(
      status === 'blocked'
        ? 'Database reset was blocked by another open ScaleCal tab.'
        : 'Timed out reopening database after reset.',
    );
  }
}

export function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return getLocalDateKey();
  const next = new Date(y, m - 1, d + deltaDays);
  return getLocalDateKey(next);
}

export async function cacheFoodItem(item: FoodItem): Promise<void> {
  await ensureDbOpen();
  const normalizedBarcode = normalizeBarcode(item.barcode);
  await db.foodItems.put({
    ...item,
    barcode: normalizedBarcode,
  });
  notifyDbMutated();
}

export async function linkBarcodeToFoodItem(food: FoodItem, barcode: string): Promise<FoodItem> {
  const cleanBarcode = normalizeBarcode(barcode);
  if (isVirtualSavedMealFoodId(food.id) || !cleanBarcode) {
    return food;
  }
  const updated: FoodItem = { ...food, barcode: cleanBarcode };
  await cacheFoodItem(updated);
  return updated;
}

export async function markFoodItemUsed(
  food: FoodItem,
  grams?: number,
  unit?: PortionUnit,
  amount?: number,
): Promise<void> {
  if (!food.id || isVirtualSavedMealFoodId(food.id)) return;
  const roundedG =
    typeof grams === 'number' && Number.isFinite(grams) && grams > 0
      ? Math.round(grams * 10) / 10
      : undefined;
  const roundedAmount =
    typeof amount === 'number' && Number.isFinite(amount) && amount > 0
      ? Math.round(amount * 100) / 100
      : undefined;
  try {
    await ensureDbOpen();
    await db.foodItems.put({
      ...food,
      barcode: normalizeBarcode(food.barcode),
      lastUsedAt: Date.now(),
      ...(roundedG !== undefined ? { lastUsedGrams: roundedG } : {}),
      ...(unit ? { lastUsedUnit: unit } : {}),
      ...(roundedAmount !== undefined ? { lastUsedAmount: roundedAmount } : {}),
    });
    notifyDbMutated();
  } catch {
    // Recency metadata persistence must never block food selection
  }
}

export async function deleteFoodItem(id: string): Promise<void> {
  await ensureDbOpen();
  await db.foodItems.delete(id);
  notifyDbMutated();
}

export async function previewFoodDatabaseHygiene(): Promise<FoodDatabaseAuditReport> {
  await ensureDbOpen();
  const foods = await db.foodItems.toArray();
  return auditAndPlanFoodDbHygiene(foods);
}

/**
 * Safely prunes duplicate FoodItems, repairs fixable metadata/macro scaling issues,
 * and re-points any MealEntry or SavedMeal component references from pruned IDs
 * to the merged winning item inside a single transaction.
 */
export async function runFoodDatabaseHygiene(): Promise<FoodDatabaseAuditReport> {
  await ensureDbOpen();
  let report: FoodDatabaseAuditReport | null = null;
  let mutated = false;

  await db.transaction('rw', [db.foodItems, db.mealEntries, db.savedMeals], async () => {
    const foods = await db.foodItems.toArray();
    report = auditAndPlanFoodDbHygiene(foods);

    if (report.removedIds.length > 0) {
      await db.foodItems.bulkDelete(report.removedIds);
      mutated = true;
    }

    const touchedIds = new Set<string>([
      ...report.repairedItems.map((r) => r.after.id),
      ...report.duplicateGroups.map((g) => g.winner.id),
    ]);
    const winnersToPut = report.nextFoods.filter((f) => touchedIds.has(f.id));
    if (winnersToPut.length > 0) {
      await db.foodItems.bulkPut(winnersToPut);
      mutated = true;
    }

    const remapKeys = Object.keys(report.idRemap);
    if (remapKeys.length > 0) {
      const entries = await db.mealEntries.toArray();
      const updatedEntries: MealEntry[] = [];
      for (const entry of entries) {
        let changed = false;
        const comps = entry.components.map((c) => {
          if (c.foodItemId && report!.idRemap[c.foodItemId]) {
            changed = true;
            return { ...c, foodItemId: report!.idRemap[c.foodItemId] };
          }
          return c;
        });
        if (changed) updatedEntries.push({ ...entry, components: comps });
      }
      if (updatedEntries.length > 0) {
        await db.mealEntries.bulkPut(updatedEntries);
      }

      const savedMeals = await db.savedMeals.toArray();
      const updatedSaved: SavedMeal[] = [];
      for (const meal of savedMeals) {
        let changed = false;
        const comps = meal.components.map((c) => {
          if (c.foodItemId && report!.idRemap[c.foodItemId]) {
            changed = true;
            return { ...c, foodItemId: report!.idRemap[c.foodItemId] };
          }
          return c;
        });
        if (changed) updatedSaved.push({ ...meal, components: comps });
      }
      if (updatedSaved.length > 0) {
        await db.savedMeals.bulkPut(updatedSaved);
      }
    }
  });

  if (mutated) {
    notifyDbMutated();
  }
  return report!;
}

export async function saveMealTemplate(meal: SavedMeal): Promise<void> {
  await ensureDbOpen();
  await db.savedMeals.put(meal);
  notifyDbMutated();
}

export async function deleteSavedMeal(id: string): Promise<void> {
  await ensureDbOpen();
  await db.savedMeals.delete(id);
  notifyDbMutated();
}

export function mealEntryToSavedMeal(entry: MealEntry): SavedMeal {
  const now = Date.now();
  const mappedSource: SavedMeal['sourceType'] =
    entry.sourceType === 'scale_session' ||
    entry.sourceType === 'gemini_paste' ||
    entry.sourceType === 'vesync_import'
      ? entry.sourceType
      : 'custom';
  const sumGrams = entry.components.reduce(
    (s, c) => s + (Number.isFinite(c.grams) && c.grams > 0 ? c.grams : 0),
    0,
  );
  return {
    id: safeRandomId(),
    name: entry.title,
    defaultMealType: entry.mealType,
    sourceType: mappedSource,
    totalKcal: entry.totalKcal,
    proteinG: entry.proteinG,
    carbsG: entry.carbsG,
    fatG: entry.fatG,
    details: entry.details,
    components: entry.components,
    yieldGrams: sumGrams > 0 ? Math.round(sumGrams * 10) / 10 : undefined,
    defaultServings: 1,
    notes: entry.notes,
    createdAt: now,
    updatedAt: now,
  };
}

export async function updateMealEntry(entry: MealEntry): Promise<void> {
  await logMealEntry({
    ...entry,
    version: entry.version + 1,
  });
}

export async function importMealEntries(entries: MealEntry[]): Promise<number> {
  if (entries.length === 0) return 0;
  await ensureDbOpen();
  await db.mealEntries.bulkPut(entries);
  notifyDbMutated();
  return entries.length;
}

export type BackupImportMode = 'merge' | 'replace';

export interface ImportScaleCalSummary {
  mealEntries: number;
  savedMeals: number;
  foodItems: number;
  containers: number;
  healthSyncOutbox: number;
  goalsRestored: boolean;
  settingsRestored: boolean;
}

export async function exportFullBackup(): Promise<ScaleCalBackupPayload> {
  await ensureDbOpen();
  const [mealEntries, savedMeals, foodItems, containers, healthSyncOutbox, dailyGoals] =
    await Promise.all([
      db.mealEntries.toArray(),
      db.savedMeals.toArray(),
      db.foodItems.toArray(),
      db.containers.toArray(),
      db.healthSyncOutbox.toArray(),
      db.dailyGoals.get('default'),
    ]);
  const bleConfigs = exportBleScaleConfigs();
  const usdaKey = getStoredUsdaApiKey();
  return {
    app: 'scalecal',
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    mealEntries,
    savedMeals,
    foodItems,
    containers,
    healthSyncOutbox,
    dailyGoals: dailyGoals ?? DEFAULT_GOALS,
    settings: {
      theme: getStoredGlassTheme(),
      autoLockMs: getStoredAutoLockMs(),
      mealTimeWindows: getStoredMealTimeWindows(),
      ...(usdaKey && usdaKey !== 'DEMO_KEY' ? { usdaApiKey: usdaKey } : {}),
      ...(bleConfigs.knownScales.length > 0 ? { knownScales: bleConfigs.knownScales } : {}),
      ...(Object.keys(bleConfigs.tareVariants).length > 0
        ? { tareVariants: bleConfigs.tareVariants }
        : {}),
    },
  };
}

export async function importScaleCalData(
  input: {
    entries: MealEntry[];
    savedMeals: SavedMeal[];
    foodItems: FoodItem[];
    containers?: ContainerPreset[];
    healthSyncOutbox?: HealthSyncOutboxItem[];
    dailyGoals?: DailyGoals;
    settings?: ScaleCalBackupSettings;
    isScaleCalBackup?: boolean;
  },
  mode: BackupImportMode = 'merge',
): Promise<ImportScaleCalSummary> {
  await ensureDbOpen();
  const normalizedFoods = input.foodItems.map((f) => ({
    ...f,
    barcode: normalizeBarcode(f.barcode),
  }));
  const incomingContainers = input.containers ?? [];
  const incomingOutbox = input.healthSyncOutbox ?? [];

  await db.transaction(
    'rw',
    [db.mealEntries, db.savedMeals, db.foodItems, db.containers, db.dailyGoals, db.healthSyncOutbox],
    async () => {
      if (mode === 'replace' && input.isScaleCalBackup) {
        await db.mealEntries.clear();
        await db.savedMeals.clear();
        await db.foodItems.clear();
        await db.containers.clear();
        await db.healthSyncOutbox.clear();

        if (normalizedFoods.length > 0) {
          await db.foodItems.bulkPut(normalizedFoods);
        } else {
          await db.foodItems.bulkPut(SEED_FOOD_ITEMS);
        }
        if (incomingContainers.length > 0) {
          await db.containers.bulkPut(incomingContainers);
        } else {
          await db.containers.bulkPut(SEED_CONTAINERS);
        }
        if (input.entries.length > 0) {
          await db.mealEntries.bulkPut(input.entries);
        }
        if (input.savedMeals.length > 0) {
          await db.savedMeals.bulkPut(input.savedMeals);
        }
        if (incomingOutbox.length > 0) {
          await db.healthSyncOutbox.bulkPut(incomingOutbox);
        }
        if (input.dailyGoals) {
          await db.dailyGoals.put({ ...input.dailyGoals, id: 'default' });
        }
      } else {
        if (input.entries.length > 0) {
          await db.mealEntries.bulkPut(input.entries);
        }
        if (input.savedMeals.length > 0) {
          await db.savedMeals.bulkPut(input.savedMeals);
        }
        if (normalizedFoods.length > 0) {
          await db.foodItems.bulkPut(normalizedFoods);
        }
        if (incomingContainers.length > 0) {
          await db.containers.bulkPut(incomingContainers);
        }
        if (incomingOutbox.length > 0) {
          await db.healthSyncOutbox.bulkPut(incomingOutbox);
        }
        if (input.dailyGoals) {
          await db.dailyGoals.put({ ...input.dailyGoals, id: 'default' });
        }
      }
    },
  );

  let settingsRestored = false;
  if (input.settings?.theme !== undefined) {
    setStoredGlassTheme(input.settings.theme);
    settingsRestored = true;
  }
  if (input.settings?.autoLockMs !== undefined) {
    setStoredAutoLockMs(input.settings.autoLockMs);
    settingsRestored = true;
  }
  if (input.settings?.mealTimeWindows !== undefined) {
    setStoredMealTimeWindows(input.settings.mealTimeWindows);
    settingsRestored = true;
  }
  if (input.settings?.usdaApiKey !== undefined) {
    setStoredUsdaApiKey(input.settings.usdaApiKey);
    settingsRestored = true;
  } else if (mode === 'replace' && input.isScaleCalBackup && input.settings) {
    setStoredUsdaApiKey('');
    settingsRestored = true;
  }
  if (
    input.settings?.knownScales !== undefined ||
    input.settings?.tareVariants !== undefined ||
    (mode === 'replace' && input.isScaleCalBackup && input.settings)
  ) {
    importBleScaleConfigs(
      {
        knownScales: input.settings?.knownScales,
        tareVariants: input.settings?.tareVariants,
      },
      mode,
    );
    settingsRestored = true;
  }

  notifyDbMutated();

  return {
    mealEntries: input.entries.length,
    savedMeals: input.savedMeals.length,
    foodItems: normalizedFoods.length,
    containers: incomingContainers.length,
    healthSyncOutbox: incomingOutbox.length,
    goalsRestored: Boolean(input.dailyGoals),
    settingsRestored,
  };
}

export async function findLocalFoodByBarcode(barcode: string): Promise<FoodItem | undefined> {
  await ensureDbOpen();
  const variants = getBarcodeVariants(barcode);
  if (variants.length === 0) return undefined;
  const matches = await db.foodItems.where('barcode').anyOf(variants).toArray();
  if (matches.length === 0) return undefined;
  if (matches.length === 1) return matches[0];

  const rankMatch = (f: FoodItem): number => {
    const hasServing = typeof f.servingGrams === 'number' && f.servingGrams > 0 ? 10 : 0;
    const sourceBonus =
      f.source === 'custom' || f.source === 'gemini'
        ? 4
        : f.source === 'usda' || f.source === 'usda_fdc'
          ? 2
          : 1;
    return hasServing + sourceBonus;
  };
  return matches.sort((a, b) => {
    const diff = rankMatch(b) - rankMatch(a);
    if (diff !== 0) return diff;
    return (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
  })[0];
}

export async function logMealEntry(entry: MealEntry): Promise<void> {
  await ensureDbOpen();
  await db.transaction('rw', db.mealEntries, db.healthSyncOutbox, async () => {
    await db.mealEntries.put(entry);
    const outboxItem: HealthSyncOutboxItem = {
      id: `hc-${entry.id}-v${entry.version}`,
      mealEntryId: entry.id,
      operation: 'upsert',
      version: entry.version,
      payloadJson: JSON.stringify({
        clientRecordId: entry.id,
        version: entry.version,
        title: entry.title,
        mealType: entry.mealType,
        startTimeIso: new Date(entry.eatenAt - 15 * 60 * 1000).toISOString(),
        endTimeIso: new Date(entry.eatenAt).toISOString(),
        kcal: entry.totalKcal,
        proteinG: entry.proteinG,
        carbsG: entry.carbsG,
        fatG: entry.fatG,
        details: entry.details,
      }),
      status: 'pending',
      createdAt: Date.now(),
    };
    await db.healthSyncOutbox.put(outboxItem);
  });
  notifyDbMutated();
}

export async function deleteMealEntry(entry: MealEntry): Promise<void> {
  await ensureDbOpen();
  await db.transaction('rw', db.mealEntries, db.healthSyncOutbox, async () => {
    await db.mealEntries.delete(entry.id);
    const outboxItem: HealthSyncOutboxItem = {
      id: `hc-del-${entry.id}-v${entry.version + 1}`,
      mealEntryId: entry.id,
      operation: 'delete',
      version: entry.version + 1,
      payloadJson: JSON.stringify({ clientRecordId: entry.id }),
      status: 'pending',
      createdAt: Date.now(),
    };
    await db.healthSyncOutbox.put(outboxItem);
  });
  notifyDbMutated();
}
