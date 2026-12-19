import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MEAL_TIME_WINDOWS,
  getMealTypeForTime,
  getStoredMealTimeWindows,
  setStoredMealTimeWindows,
  subscribeMealTimeWindows,
} from '../mealTimeWindows';

describe('mealTimeWindows', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    });
  });

  it('determines breakfast, lunch, dinner, and snack from default hour windows', () => {
    const atHour = (h: number) => new Date(2026, 11, 16, h, 30, 0);
    expect(getMealTypeForTime(atHour(7), DEFAULT_MEAL_TIME_WINDOWS)).toBe('breakfast');
    expect(getMealTypeForTime(atHour(12), DEFAULT_MEAL_TIME_WINDOWS)).toBe('lunch');
    expect(getMealTypeForTime(atHour(15), DEFAULT_MEAL_TIME_WINDOWS)).toBe('snack');
    expect(getMealTypeForTime(atHour(19), DEFAULT_MEAL_TIME_WINDOWS)).toBe('dinner');
    expect(getMealTypeForTime(atHour(23), DEFAULT_MEAL_TIME_WINDOWS)).toBe('snack');
    expect(getMealTypeForTime(atHour(3), DEFAULT_MEAL_TIME_WINDOWS)).toBe('snack');
  });

  it('persists custom windows and notifies subscribers', () => {
    const seen: number[] = [];
    const unsub = subscribeMealTimeWindows((w) => seen.push(w.dinnerStart));

    setStoredMealTimeWindows({
      breakfastStart: 6,
      breakfastEnd: 10,
      lunchStart: 12,
      lunchEnd: 16,
      dinnerStart: 18,
      dinnerEnd: 23,
    });

    const saved = getStoredMealTimeWindows();
    expect(saved.dinnerStart).toBe(18);
    expect(seen).toEqual([18]);
    expect(getMealTypeForTime(new Date(2026, 11, 16, 11, 0, 0), saved)).toBe('snack');
    expect(getMealTypeForTime(new Date(2026, 11, 16, 20, 0, 0), saved)).toBe('dinner');
    unsub();
  });
});
