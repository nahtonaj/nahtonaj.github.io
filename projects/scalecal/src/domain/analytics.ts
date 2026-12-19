import { getLocalDateKey } from '../data/db';
import { scaleDetails, sumDetails } from './nutrients';
import type { DailyGoals, DetailedNutrients, MealEntry } from './types';

export interface DayBucket {
  dateKey: string;
  shortLabel: string;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  mealCount: number;
  details?: DetailedNutrients;
}

export interface AnalyticsSummary {
  daysLogged: number;
  goalHitDays: number;
  avgKcal: number;
  avgProteinG: number;
  avgCarbsG: number;
  avgFatG: number;
  macroPct: { p: number; c: number; f: number };
  avgDetails?: DetailedNutrients;
}

export type AnalyticsPeriod = '7d' | '30d' | '12w' | '6m' | '12m';
export type AnalyticsMetric = 'kcal' | 'proteinG' | 'carbsG' | 'fatG' | 'split';

export interface PeriodBucket {
  key: string;
  startDateKey: string;
  endDateKey: string;
  shortLabel: string;
  rangeLabel: string;
  avgKcal: number;
  avgProteinG: number;
  avgCarbsG: number;
  avgFatG: number;
  totalKcal: number;
  daysLogged: number;
  totalDays: number;
  mealCount: number;
  details?: DetailedNutrients;
}

export interface PeriodAnalyticsSummary extends AnalyticsSummary {
  totalDays: number;
  prevAvgKcal: number | null;
  deltaKcal: number | null;
  deltaProteinG: number | null;
}

export interface PeriodAnalyticsResult {
  period: AnalyticsPeriod;
  granularity: 'day' | 'week' | 'month';
  rangeLabel: string;
  startDateKey: string;
  endDateKey: string;
  buckets: PeriodBucket[];
  summary: PeriodAnalyticsSummary;
}

interface DayRollup {
  dateKey: string;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  mealCount: number;
  details?: DetailedNutrients;
}

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function buildDailyMap(entries: MealEntry[]): Map<string, DayRollup> {
  const byDate = new Map<string, MealEntry[]>();
  for (const e of entries) {
    const list = byDate.get(e.dateKey);
    if (list) list.push(e);
    else byDate.set(e.dateKey, [e]);
  }

  const map = new Map<string, DayRollup>();
  for (const [dateKey, dayEntries] of byDate.entries()) {
    let kcal = 0;
    let proteinG = 0;
    let carbsG = 0;
    let fatG = 0;
    for (const item of dayEntries) {
      kcal += item.totalKcal;
      proteinG += item.proteinG;
      carbsG += item.carbsG;
      fatG += item.fatG;
    }
    map.set(dateKey, {
      dateKey,
      kcal: Math.round(kcal),
      proteinG: Math.round(proteinG * 10) / 10,
      carbsG: Math.round(carbsG * 10) / 10,
      fatG: Math.round(fatG * 10) / 10,
      mealCount: dayEntries.length,
      details: dayEntries.length > 0 ? sumDetails(dayEntries.map((x) => x.details)) : undefined,
    });
  }
  return map;
}

function formatDateSpan(start: Date, end: Date): string {
  const sM = MONTH_SHORT[start.getMonth()];
  const eM = MONTH_SHORT[end.getMonth()];
  const sY = start.getFullYear();
  const eY = end.getFullYear();
  if (sY === eY && sM === eM && start.getDate() === end.getDate()) {
    return `${sM} ${start.getDate()}, ${sY}`;
  }
  if (sY === eY && sM === eM) {
    return `${sM} ${start.getDate()}–${end.getDate()}, ${sY}`;
  }
  if (sY === eY) {
    return `${sM} ${start.getDate()} – ${eM} ${end.getDate()}, ${sY}`;
  }
  return `${sM} ${start.getDate()} '${String(sY).slice(2)} – ${eM} ${end.getDate()} '${String(eY).slice(2)}`;
}

function summarizeMacroPct(avgProteinG: number, avgCarbsG: number, avgFatG: number) {
  const pKcal = avgProteinG * 4;
  const cKcal = avgCarbsG * 4;
  const fKcal = avgFatG * 9;
  const sum = pKcal + cKcal + fKcal;
  if (sum <= 0) return { p: 0, c: 0, f: 0 };
  const p = Math.round((pKcal / sum) * 100);
  const c = Math.round((cKcal / sum) * 100);
  return { p, c, f: Math.max(0, 100 - p - c) };
}

/**
 * Aggregates logged meals into contiguous daily buckets ending at `anchorDate`
 * and computes averages strictly over days that have >= 1 logged meal.
 */
export function aggregateNutritionWindow(
  entries: MealEntry[],
  goals: DailyGoals,
  numDays: 7 | 14 | 30,
  anchorDate: Date = new Date(),
): { buckets: DayBucket[]; summary: AnalyticsSummary } {
  const byDate = buildDailyMap(entries);

  const buckets: DayBucket[] = [];
  const baseYear = anchorDate.getFullYear();
  const baseMonth = anchorDate.getMonth();
  const baseDay = anchorDate.getDate();

  for (let offset = numDays - 1; offset >= 0; offset--) {
    const d = new Date(baseYear, baseMonth, baseDay - offset);
    const dateKey = getLocalDateKey(d);
    const shortLabel = `${d.getMonth() + 1}/${d.getDate()}`;
    const rollup = byDate.get(dateKey);

    buckets.push(
      rollup
        ? {
            dateKey,
            shortLabel,
            kcal: rollup.kcal,
            proteinG: rollup.proteinG,
            carbsG: rollup.carbsG,
            fatG: rollup.fatG,
            mealCount: rollup.mealCount,
            details: rollup.details,
          }
        : {
            dateKey,
            shortLabel,
            kcal: 0,
            proteinG: 0,
            carbsG: 0,
            fatG: 0,
            mealCount: 0,
            details: undefined,
          },
    );
  }

  const loggedBuckets = buckets.filter((b) => b.mealCount > 0);
  const daysLogged = loggedBuckets.length;

  if (daysLogged === 0) {
    return {
      buckets,
      summary: {
        daysLogged: 0,
        goalHitDays: 0,
        avgKcal: 0,
        avgProteinG: 0,
        avgCarbsG: 0,
        avgFatG: 0,
        macroPct: { p: 0, c: 0, f: 0 },
        avgDetails: undefined,
      },
    };
  }

  const calGoal = Math.max(1, goals.calories);
  const goalHitDays = loggedBuckets.filter(
    (b) => b.kcal >= calGoal * 0.9 && b.kcal <= calGoal * 1.1,
  ).length;

  const totalKcal = loggedBuckets.reduce((s, b) => s + b.kcal, 0);
  const totalP = loggedBuckets.reduce((s, b) => s + b.proteinG, 0);
  const totalC = loggedBuckets.reduce((s, b) => s + b.carbsG, 0);
  const totalF = loggedBuckets.reduce((s, b) => s + b.fatG, 0);

  const avgKcal = Math.round(totalKcal / daysLogged);
  const avgProteinG = Math.round((totalP / daysLogged) * 10) / 10;
  const avgCarbsG = Math.round((totalC / daysLogged) * 10) / 10;
  const avgFatG = Math.round((totalF / daysLogged) * 10) / 10;

  const combinedDetails = sumDetails(loggedBuckets.map((b) => b.details));
  const avgDetails = scaleDetails(combinedDetails, 1 / daysLogged);

  return {
    buckets,
    summary: {
      daysLogged,
      goalHitDays,
      avgKcal,
      avgProteinG,
      avgCarbsG,
      avgFatG,
      macroPct: summarizeMacroPct(avgProteinG, avgCarbsG, avgFatG),
      avgDetails,
    },
  };
}

function buildPeriodBucketsCore(
  dayMap: Map<string, DayRollup>,
  goals: DailyGoals,
  period: AnalyticsPeriod,
  offset: number,
  now: Date,
): {
  granularity: 'day' | 'week' | 'month';
  rangeLabel: string;
  startDateKey: string;
  endDateKey: string;
  buckets: PeriodBucket[];
  summary: AnalyticsSummary & { totalDays: number };
} {
  const baseY = now.getFullYear();
  const baseM = now.getMonth();
  const baseD = now.getDate();

  interface BucketSpec {
    key: string;
    start: Date;
    end: Date;
    shortLabel: string;
    rangeLabel: string;
  }

  const specs: BucketSpec[] = [];
  let granularity: 'day' | 'week' | 'month' = 'day';

  if (period === '7d' || period === '30d') {
    granularity = 'day';
    const numDays = period === '7d' ? 7 : 30;
    const endAnchor = new Date(baseY, baseM, baseD + offset * numDays);
    for (let i = numDays - 1; i >= 0; i--) {
      const d = new Date(
        endAnchor.getFullYear(),
        endAnchor.getMonth(),
        endAnchor.getDate() - i,
      );
      const dk = getLocalDateKey(d);
      specs.push({
        key: dk,
        start: d,
        end: d,
        shortLabel: `${d.getMonth() + 1}/${d.getDate()}`,
        rangeLabel: `${MONTH_SHORT[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`,
      });
    }
  } else if (period === '12w') {
    granularity = 'week';
    // Monday-anchored weeks
    const dayOfWeek = (now.getDay() + 6) % 7;
    const currentMon = new Date(baseY, baseM, baseD - dayOfWeek);
    const endMon = new Date(
      currentMon.getFullYear(),
      currentMon.getMonth(),
      currentMon.getDate() + offset * 12 * 7,
    );
    for (let i = 11; i >= 0; i--) {
      const wStart = new Date(endMon.getFullYear(), endMon.getMonth(), endMon.getDate() - i * 7);
      const wEnd = new Date(wStart.getFullYear(), wStart.getMonth(), wStart.getDate() + 6);
      specs.push({
        key: `w-${getLocalDateKey(wStart)}`,
        start: wStart,
        end: wEnd,
        shortLabel: `${wStart.getMonth() + 1}/${wStart.getDate()}`,
        rangeLabel: formatDateSpan(wStart, wEnd),
      });
    }
  } else {
    granularity = 'month';
    const count = period === '6m' ? 6 : 12;
    const endMonth = new Date(baseY, baseM + offset * count, 1);
    for (let i = count - 1; i >= 0; i--) {
      const mStart = new Date(endMonth.getFullYear(), endMonth.getMonth() - i, 1);
      const mEnd = new Date(mStart.getFullYear(), mStart.getMonth() + 1, 0);
      const shortYear = String(mStart.getFullYear()).slice(2);
      specs.push({
        key: `${mStart.getFullYear()}-${String(mStart.getMonth() + 1).padStart(2, '0')}`,
        start: mStart,
        end: mEnd,
        shortLabel:
          mStart.getMonth() === 0
            ? `${MONTH_SHORT[0]} '${shortYear}`
            : MONTH_SHORT[mStart.getMonth()],
        rangeLabel: `${MONTH_SHORT[mStart.getMonth()]} ${mStart.getFullYear()}`,
      });
    }
  }

  const calGoal = Math.max(1, goals.calories);
  let periodLoggedDays = 0;
  let periodTotalDays = 0;
  let periodGoalHitDays = 0;
  let periodTotalKcal = 0;
  let periodTotalP = 0;
  let periodTotalC = 0;
  let periodTotalF = 0;
  const periodDayDetails: Array<DetailedNutrients | undefined> = [];

  const buckets: PeriodBucket[] = specs.map((spec) => {
    let totalDays = 0;
    let daysLogged = 0;
    let totalKcal = 0;
    let totalP = 0;
    let totalC = 0;
    let totalF = 0;
    let mealCount = 0;
    const bucketDetails: Array<DetailedNutrients | undefined> = [];

    const cursor = new Date(
      spec.start.getFullYear(),
      spec.start.getMonth(),
      spec.start.getDate(),
    );
    while (cursor <= spec.end) {
      totalDays++;
      const dk = getLocalDateKey(cursor);
      const rollup = dayMap.get(dk);
      if (rollup && rollup.mealCount > 0) {
        daysLogged++;
        totalKcal += rollup.kcal;
        totalP += rollup.proteinG;
        totalC += rollup.carbsG;
        totalF += rollup.fatG;
        mealCount += rollup.mealCount;
        bucketDetails.push(rollup.details);

        periodLoggedDays++;
        periodTotalKcal += rollup.kcal;
        periodTotalP += rollup.proteinG;
        periodTotalC += rollup.carbsG;
        periodTotalF += rollup.fatG;
        if (rollup.kcal >= calGoal * 0.9 && rollup.kcal <= calGoal * 1.1) {
          periodGoalHitDays++;
        }
        periodDayDetails.push(rollup.details);
      }
      cursor.setDate(cursor.getDate() + 1);
    }

    periodTotalDays += totalDays;

    return {
      key: spec.key,
      startDateKey: getLocalDateKey(spec.start),
      endDateKey: getLocalDateKey(spec.end),
      shortLabel: spec.shortLabel,
      rangeLabel: spec.rangeLabel,
      avgKcal: daysLogged > 0 ? Math.round(totalKcal / daysLogged) : 0,
      avgProteinG: daysLogged > 0 ? Math.round((totalP / daysLogged) * 10) / 10 : 0,
      avgCarbsG: daysLogged > 0 ? Math.round((totalC / daysLogged) * 10) / 10 : 0,
      avgFatG: daysLogged > 0 ? Math.round((totalF / daysLogged) * 10) / 10 : 0,
      totalKcal: Math.round(totalKcal),
      daysLogged,
      totalDays,
      mealCount,
      details:
        daysLogged > 0 ? scaleDetails(sumDetails(bucketDetails), 1 / daysLogged) : undefined,
    };
  });

  const firstSpec = specs[0];
  const lastSpec = specs[specs.length - 1];
  const rangeLabel =
    granularity === 'month'
      ? `${MONTH_SHORT[firstSpec.start.getMonth()]} '${String(firstSpec.start.getFullYear()).slice(2)} – ${MONTH_SHORT[lastSpec.end.getMonth()]} '${String(lastSpec.end.getFullYear()).slice(2)}`
      : formatDateSpan(firstSpec.start, lastSpec.end);

  if (periodLoggedDays === 0) {
    return {
      granularity,
      rangeLabel,
      startDateKey: getLocalDateKey(firstSpec.start),
      endDateKey: getLocalDateKey(lastSpec.end),
      buckets,
      summary: {
        daysLogged: 0,
        totalDays: periodTotalDays,
        goalHitDays: 0,
        avgKcal: 0,
        avgProteinG: 0,
        avgCarbsG: 0,
        avgFatG: 0,
        macroPct: { p: 0, c: 0, f: 0 },
        avgDetails: undefined,
      },
    };
  }

  const avgKcal = Math.round(periodTotalKcal / periodLoggedDays);
  const avgProteinG = Math.round((periodTotalP / periodLoggedDays) * 10) / 10;
  const avgCarbsG = Math.round((periodTotalC / periodLoggedDays) * 10) / 10;
  const avgFatG = Math.round((periodTotalF / periodLoggedDays) * 10) / 10;

  return {
    granularity,
    rangeLabel,
    startDateKey: getLocalDateKey(firstSpec.start),
    endDateKey: getLocalDateKey(lastSpec.end),
    buckets,
    summary: {
      daysLogged: periodLoggedDays,
      totalDays: periodTotalDays,
      goalHitDays: periodGoalHitDays,
      avgKcal,
      avgProteinG,
      avgCarbsG,
      avgFatG,
      macroPct: summarizeMacroPct(avgProteinG, avgCarbsG, avgFatG),
      avgDetails: scaleDetails(sumDetails(periodDayDetails), 1 / periodLoggedDays),
    },
  };
}

/**
 * Multi-scale nutrition aggregator across days (`7d`, `30d`), weeks (`12w`),
 * and months (`6m`, `12m`), with period stepping (`periodOffset <= 0`)
 * and comparison against the immediately preceding period.
 */
export function aggregateNutritionPeriod(
  entries: MealEntry[],
  goals: DailyGoals,
  period: AnalyticsPeriod,
  periodOffset = 0,
  now: Date = new Date(),
): PeriodAnalyticsResult {
  const safeOffset = Math.min(0, Math.trunc(periodOffset));
  const dayMap = buildDailyMap(entries);
  const current = buildPeriodBucketsCore(dayMap, goals, period, safeOffset, now);
  const previous = buildPeriodBucketsCore(dayMap, goals, period, safeOffset - 1, now);

  const hasPrev = previous.summary.daysLogged > 0;
  const hasCurr = current.summary.daysLogged > 0;

  return {
    period,
    granularity: current.granularity,
    rangeLabel: current.rangeLabel,
    startDateKey: current.startDateKey,
    endDateKey: current.endDateKey,
    buckets: current.buckets,
    summary: {
      ...current.summary,
      prevAvgKcal: hasPrev ? previous.summary.avgKcal : null,
      deltaKcal: hasPrev && hasCurr ? current.summary.avgKcal - previous.summary.avgKcal : null,
      deltaProteinG:
        hasPrev && hasCurr
          ? Math.round((current.summary.avgProteinG - previous.summary.avgProteinG) * 10) / 10
          : null,
    },
  };
}
