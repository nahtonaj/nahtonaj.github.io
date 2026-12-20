export type ScaleUnit = 'g' | 'oz' | 'lb:oz' | 'ml' | 'fl_oz';

export type BaseUnit = 'g' | 'ml';

export type PortionUnit =
  | 'g'
  | 'ml'
  | 'oz'
  | 'fl_oz'
  | 'cup'
  | 'tbsp'
  | 'tsp'
  | 'serving';

export interface WeightSample {
  scaleId: string;
  timestampMs: number;
  weightGrams: number;
  rawUnit: ScaleUnit;
  isStable: boolean;
  isDiscontinuity?: boolean;
  isTareEvent?: boolean;
  itemPresent?: boolean;
  rawHex?: string;
}

export interface ScaleInfo {
  id: string;
  name: string;
  kind: 'mock' | 'ble';
  connected: boolean;
}

export type SessionMode = 'additive' | 'inverse' | 'auto';

export type DeltaKind = 'food' | 'container' | 'packaging' | 'discarded' | 'unassigned';

export type DeltaDirection = 'add' | 'remove';

export interface DetailedNutrients {
  fiberG?: number;
  sugarG?: number;
  saturatedFatG?: number;
  unsaturatedFatG?: number;
  transFatG?: number;
  cholesterolMg?: number;
  sodiumMg?: number;
  potassiumMg?: number;
  calciumMg?: number;
  ironMg?: number;
  vitaminAMcg?: number;
  vitaminCMg?: number;
  vitaminDMcg?: number;
  vitaminB12Mcg?: number;
}

export interface WeightDeltaEvent {
  id: string;
  scaleId: string;
  timestampMs: number;
  fromPlateauG: number;
  toPlateauG: number;
  deltaG: number;
  consumedGrams: number;
  direction: DeltaDirection;
  kind: DeltaKind;
  foodItemId?: string;
  label: string;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  details?: DetailedNutrients;
  isInitialPlacement?: boolean;
  afterTare?: boolean;
  cancelled?: boolean;
  mergedIntoId?: string;
}

export interface FoodItem {
  id: string;
  name: string;
  brand?: string;
  barcode?: string;
  fdcId?: number;
  category: string;
  kcalPer100g: number;
  protein100g: number;
  carbs100g: number;
  fat100g: number;
  servingLabel?: string;
  servingGrams?: number;
  baseUnit?: BaseUnit;
  details?: DetailedNutrients;
  source: 'usda' | 'usda_fdc' | 'openfoodfacts' | 'gemini' | 'custom';
  macroWarning?: string;
  lastUsedAt?: number;
  lastUsedGrams?: number;
  lastUsedUnit?: PortionUnit;
  lastUsedAmount?: number;
}

export interface ContainerPreset {
  id: string;
  name: string;
  tareGrams: number;
  toleranceGrams: number;
  lastUsedAt: number;
}

export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export interface MealEntryComponent {
  id: string;
  label: string;
  foodItemId?: string;
  grams: number;
  unit?: PortionUnit;
  amount?: number;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  details?: DetailedNutrients;
  source?: string;
}

export interface MealEntry {
  id: string;
  version: number;
  dateKey: string; // YYYY-MM-DD local date
  eatenAt: number;
  mealType: MealType;
  title: string;
  sourceType: 'manual' | 'scale_session' | 'gemini_paste' | 'saved_meal' | 'vesync_import';
  totalKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  details?: DetailedNutrients;
  components: MealEntryComponent[];
  notes?: string;
}

export interface SavedMeal {
  id: string;
  name: string;
  defaultMealType: MealType;
  sourceType: 'scale_session' | 'gemini_paste' | 'custom' | 'vesync_import';
  totalKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  details?: DetailedNutrients;
  components: MealEntryComponent[];
  yieldGrams?: number;
  defaultServings?: number;
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

export interface DailyGoals {
  id: 'default';
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

export interface GeminiComponent {
  name: string;
  portionLabel?: string;
  servingUnit?: 'g' | 'ml';
  estimatedGrams: number;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  details?: DetailedNutrients;
  source?: string;
}

export interface GeminiEstimate {
  schemaVersion: 1 | 2;
  title: string;
  grossWeightG: number;
  container: {
    label: string;
    estimatedTareG: number;
  };
  netFoodWeightG: number;
  components: GeminiComponent[];
  totalKcal: number;
  kcalRangeLow: number;
  kcalRangeHigh: number;
  assumptions: string[];
  citations: string[];
}

export interface HealthSyncOutboxItem {
  id: string;
  mealEntryId: string;
  operation: 'upsert' | 'delete';
  version: number;
  payloadJson: string;
  status: 'pending' | 'synced' | 'error';
  createdAt: number;
  lastError?: string;
}
