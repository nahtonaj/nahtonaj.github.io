import { describe, expect, it } from 'vitest';
import { getLocalDateKey } from '../../data/db';
import { aggregateNutritionPeriod, aggregateNutritionWindow } from '../analytics';
import type { DailyGoals, MealEntry } from '../types';

const GOALS: DailyGoals = {
  id: 'default',
  calories: 2000,
  proteinG: 150,
  carbsG: 200,
  fatG: 65,
};

function makeEntry(
  dateKey: string,
  kcal: number,
  proteinG: number,
  carbsG: number,
  fatG: number,
  fiberG = 0,
): MealEntry {
  return {
    id: `m-${dateKey}-${Math.random()}`,
    version: 1,
    dateKey,
    eatenAt: Date.now(),
    mealType: 'lunch',
    title: 'Test Meal',
    sourceType: 'scale_session',
    totalKcal: kcal,
    proteinG,
    carbsG,
    fatG,
    details: fiberG > 0 ? { fiberG } : undefined,
    components: [],
  };
}

describe('analytics', () => {
  it('aggregates a 7D window and averages strictly across logged days', () => {
    const anchor = new Date(2026, 11, 15, 12, 0, 0); // Dec 15, 2026
    const day0 = getLocalDateKey(new Date(2026, 11, 15));
    const day2 = getLocalDateKey(new Date(2026, 11, 13));

    const entries = [
      makeEntry(day0, 1900, 140, 180, 60, 20), // within +/-10% of 2000 (goal hit)
      makeEntry(day2, 2400, 160, 260, 80, 30), // above +10% (not goal hit)
    ];

    const { buckets, summary } = aggregateNutritionWindow(entries, GOALS, 7, anchor);
    expect(buckets).toHaveLength(7);
    expect(buckets[6].dateKey).toBe(day0);
    expect(buckets[6].kcal).toBe(1900);
    expect(summary.daysLogged).toBe(2);
    expect(summary.goalHitDays).toBe(1);
    expect(summary.avgKcal).toBe(2150);
    expect(summary.avgProteinG).toBe(150);
    expect(summary.avgCarbsG).toBe(220);
    expect(summary.avgFatG).toBe(70);
    expect(summary.avgDetails?.fiberG).toBe(25);
  });

  it('returns zero averages when no entries exist in the window', () => {
    const anchor = new Date(2026, 11, 15, 12, 0, 0);
    const { buckets, summary } = aggregateNutritionWindow([], GOALS, 14, anchor);
    expect(buckets).toHaveLength(14);
    expect(summary.daysLogged).toBe(0);
    expect(summary.avgKcal).toBe(0);
    expect(summary.macroPct).toEqual({ p: 0, c: 0, f: 0 });
  });

  it('computes 7d and 30d period analytics with previous-period offset and deltas', () => {
    const anchor = new Date(2026, 11, 15, 12, 0, 0); // Dec 15, 2026
    const currDay = getLocalDateKey(new Date(2026, 11, 15)); // in current 7d (Dec 9..15)
    const prevDay = getLocalDateKey(new Date(2026, 11, 5)); // in prev 7d (Dec 2..8)

    const entries = [
      makeEntry(currDay, 2100, 160, 200, 70),
      makeEntry(prevDay, 1900, 140, 190, 60),
    ];

    const curr = aggregateNutritionPeriod(entries, GOALS, '7d', 0, anchor);
    expect(curr.granularity).toBe('day');
    expect(curr.buckets).toHaveLength(7);
    expect(curr.summary.avgKcal).toBe(2100);
    expect(curr.summary.prevAvgKcal).toBe(1900);
    expect(curr.summary.deltaKcal).toBe(200);
    expect(curr.summary.deltaProteinG).toBe(20);

    const prev = aggregateNutritionPeriod(entries, GOALS, '7d', -1, anchor);
    expect(prev.startDateKey).toBe('2026-12-02');
    expect(prev.endDateKey).toBe('2026-12-08');
    expect(prev.summary.avgKcal).toBe(1900);

    const m30 = aggregateNutritionPeriod(entries, GOALS, '30d', 0, anchor);
    expect(m30.buckets).toHaveLength(30);
    expect(m30.summary.daysLogged).toBe(2);
    expect(m30.summary.avgKcal).toBe(2000);
  });

  it('rolls up 12w weekly and 6m/12m monthly buckets using logged-day averages', () => {
    const anchor = new Date(2026, 11, 15, 12, 0, 0); // Tue Dec 15, 2026
    // Week of Dec 14..20 (Mon..Sun): log 2 days (Dec 14 = 1800, Dec 15 = 2200 => avg 2000)
    // November 2026: log 1 day (Nov 10 = 2400)
    // January 2026: log 1 day (Jan 15 = 1600) -> included in 12m, excluded from 6m
    const entries = [
      makeEntry('2026-12-14', 1800, 140, 180, 55),
      makeEntry('2026-12-15', 2200, 160, 220, 75),
      makeEntry('2026-11-10', 2400, 180, 240, 80),
      makeEntry('2026-01-15', 1600, 120, 160, 50),
    ];

    const w12 = aggregateNutritionPeriod(entries, GOALS, '12w', 0, anchor);
    expect(w12.granularity).toBe('week');
    expect(w12.buckets).toHaveLength(12);
    const currentWeek = w12.buckets[11];
    expect(currentWeek.startDateKey).toBe('2026-12-14');
    expect(currentWeek.daysLogged).toBe(2);
    expect(currentWeek.avgKcal).toBe(2000);
    expect(currentWeek.totalKcal).toBe(4000);

    const m6 = aggregateNutritionPeriod(entries, GOALS, '6m', 0, anchor);
    expect(m6.granularity).toBe('month');
    expect(m6.buckets).toHaveLength(6);
    expect(m6.buckets[4].key).toBe('2026-11');
    expect(m6.buckets[4].avgKcal).toBe(2400);
    expect(m6.buckets[5].key).toBe('2026-12');
    expect(m6.buckets[5].avgKcal).toBe(2000);
    // 6m period averages across 3 logged days (1800 + 2200 + 2400) / 3 = 2133
    expect(m6.summary.daysLogged).toBe(3);
    expect(m6.summary.avgKcal).toBe(2133);

    const y1 = aggregateNutritionPeriod(entries, GOALS, '12m', 0, anchor);
    expect(y1.granularity).toBe('month');
    expect(y1.buckets).toHaveLength(12);
    expect(y1.buckets[0].key).toBe('2026-01');
    expect(y1.buckets[0].avgKcal).toBe(1600);
    expect(y1.summary.daysLogged).toBe(4);
    expect(y1.summary.avgKcal).toBe(2000);
  });
});
