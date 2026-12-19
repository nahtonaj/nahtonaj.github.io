import { shiftDateKey } from '../data/db';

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

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function parseDateKeyParts(dateKey: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

/**
 * Formats a YYYY-MM-DD key relative to today (Today / Tomorrow / Yesterday / "Dec 21" / "Jan 2, 2027").
 */
export function formatDateKeyShort(dateKey: string, todayKey: string): string {
  if (dateKey === todayKey) return 'Today';
  if (dateKey === shiftDateKey(todayKey, 1)) return 'Tomorrow';
  if (dateKey === shiftDateKey(todayKey, -1)) return 'Yesterday';

  const parts = parseDateKeyParts(dateKey);
  if (!parts) return dateKey;
  const todayParts = parseDateKeyParts(todayKey);
  const label = `${MONTH_SHORT[parts.m - 1]} ${parts.d}`;
  if (todayParts && parts.y !== todayParts.y) {
    return `${label}, ${parts.y}`;
  }
  return label;
}

/**
 * Formats a YYYY-MM-DD key with weekday for headers/tooltips ("Today", "Tomorrow", "Mon, Dec 21").
 */
export function formatDateKeyLong(dateKey: string, todayKey: string): string {
  if (dateKey === todayKey) return 'Today';
  if (dateKey === shiftDateKey(todayKey, 1)) return 'Tomorrow';
  if (dateKey === shiftDateKey(todayKey, -1)) return 'Yesterday';

  const parts = parseDateKeyParts(dateKey);
  if (!parts) return dateKey;
  const date = new Date(parts.y, parts.m - 1, parts.d);
  const wd = WEEKDAY_SHORT[date.getDay()];
  const todayParts = parseDateKeyParts(todayKey);
  const monthDay = `${MONTH_SHORT[parts.m - 1]} ${parts.d}`;
  if (todayParts && parts.y !== todayParts.y) {
    return `${wd}, ${monthDay}, ${parts.y}`;
  }
  return `${wd}, ${monthDay}`;
}

export function formatMealsHeading(dateKey: string, todayKey: string, count: number): string {
  const short = formatDateKeyShort(dateKey, todayKey);
  if (short === 'Today' || short === 'Tomorrow' || short === 'Yesterday') {
    return `${short}'s Meals (${count})`;
  }
  return `${short} Meals (${count})`;
}

export function formatRingCenterTitle(dateKey: string, todayKey: string): string {
  if (dateKey === todayKey) return 'Today Calories';
  return `${formatDateKeyShort(dateKey, todayKey)} Calories`;
}

/**
 * Returns a local-timezone epoch timestamp on `dateKey`.
 * For Today, preserves exact `nowMs`; for another day, keeps the current local time-of-day
 * so meals sort chronologically and carry the target calendar date in Health Connect exports.
 */
export function eatenAtForDateKey(dateKey: string, todayKey: string, nowMs = Date.now()): number {
  if (dateKey === todayKey) return nowMs;
  const parts = parseDateKeyParts(dateKey);
  if (!parts) return nowMs;
  const now = new Date(nowMs);
  return new Date(
    parts.y,
    parts.m - 1,
    parts.d,
    now.getHours(),
    now.getMinutes(),
    now.getSeconds(),
    now.getMilliseconds(),
  ).getTime();
}
