import type { MealType } from './types';

export interface MealTimeWindows {
  breakfastStart: number;
  breakfastEnd: number;
  lunchStart: number;
  lunchEnd: number;
  dinnerStart: number;
  dinnerEnd: number;
}

export const MEAL_WINDOWS_STORAGE_KEY = 'scalecal_meal_time_windows';

export const DEFAULT_MEAL_TIME_WINDOWS: MealTimeWindows = {
  breakfastStart: 5,
  breakfastEnd: 11,
  lunchStart: 11,
  lunchEnd: 15,
  dinnerStart: 17,
  dinnerEnd: 22,
};

const windowListeners = new Set<(w: MealTimeWindows) => void>();

export function clampHour(hour: number): number {
  if (!Number.isFinite(hour)) return 0;
  return Math.max(0, Math.min(23, Math.floor(hour)));
}

function isHourInRange(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  if (start < end) {
    return hour >= start && hour < end;
  }
  // Wrap-around window (e.g. 21 -> 03)
  return hour >= start || hour < end;
}

export function sanitizeMealTimeWindows(
  partial: Partial<MealTimeWindows> | null | undefined,
): MealTimeWindows {
  if (!partial || typeof partial !== 'object') {
    return { ...DEFAULT_MEAL_TIME_WINDOWS };
  }
  return {
    breakfastStart: clampHour(partial.breakfastStart ?? DEFAULT_MEAL_TIME_WINDOWS.breakfastStart),
    breakfastEnd: clampHour(partial.breakfastEnd ?? DEFAULT_MEAL_TIME_WINDOWS.breakfastEnd),
    lunchStart: clampHour(partial.lunchStart ?? DEFAULT_MEAL_TIME_WINDOWS.lunchStart),
    lunchEnd: clampHour(partial.lunchEnd ?? DEFAULT_MEAL_TIME_WINDOWS.lunchEnd),
    dinnerStart: clampHour(partial.dinnerStart ?? DEFAULT_MEAL_TIME_WINDOWS.dinnerStart),
    dinnerEnd: clampHour(partial.dinnerEnd ?? DEFAULT_MEAL_TIME_WINDOWS.dinnerEnd),
  };
}

export function getStoredMealTimeWindows(): MealTimeWindows {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_MEAL_TIME_WINDOWS };
  try {
    const raw = localStorage.getItem(MEAL_WINDOWS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MEAL_TIME_WINDOWS };
    return sanitizeMealTimeWindows(JSON.parse(raw) as Partial<MealTimeWindows>);
  } catch {
    return { ...DEFAULT_MEAL_TIME_WINDOWS };
  }
}

export function setStoredMealTimeWindows(windows: MealTimeWindows): MealTimeWindows {
  const clean = sanitizeMealTimeWindows(windows);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(MEAL_WINDOWS_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore storage quota errors
    }
  }
  for (const fn of windowListeners) {
    try {
      fn(clean);
    } catch {
      // Ignore subscriber errors
    }
  }
  return clean;
}

export function subscribeMealTimeWindows(listener: (w: MealTimeWindows) => void): () => void {
  windowListeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === MEAL_WINDOWS_STORAGE_KEY) {
      listener(getStoredMealTimeWindows());
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }
  return () => {
    windowListeners.delete(listener);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

/**
 * Resolves the default MealType ('breakfast' | 'lunch' | 'dinner' | 'snack') for a given
 * local time using the configured Breakfast/Lunch/Dinner hour windows (falling back to 'snack').
 */
export function getMealTypeForTime(
  date: Date = new Date(),
  windows: MealTimeWindows = getStoredMealTimeWindows(),
): MealType {
  const h = date.getHours();
  if (isHourInRange(h, windows.breakfastStart, windows.breakfastEnd)) return 'breakfast';
  if (isHourInRange(h, windows.lunchStart, windows.lunchEnd)) return 'lunch';
  if (isHourInRange(h, windows.dinnerStart, windows.dinnerEnd)) return 'dinner';
  return 'snack';
}
