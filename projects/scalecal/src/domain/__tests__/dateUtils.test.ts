import { describe, expect, it } from 'vitest';
import {
  eatenAtForDateKey,
  formatDateKeyLong,
  formatDateKeyShort,
  formatMealsHeading,
  formatRingCenterTitle,
} from '../dateUtils';

describe('dateUtils', () => {
  const today = '2026-12-18';

  it('formats Today, Tomorrow, Yesterday, same-year, and cross-year short labels', () => {
    expect(formatDateKeyShort('2026-12-18', today)).toBe('Today');
    expect(formatDateKeyShort('2026-12-19', today)).toBe('Tomorrow');
    expect(formatDateKeyShort('2026-12-17', today)).toBe('Yesterday');
    expect(formatDateKeyShort('2026-12-21', today)).toBe('Dec 21');
    expect(formatDateKeyShort('2027-01-02', today)).toBe('Jan 2, 2027');
  });

  it('formats long labels with weekday for arbitrary dates', () => {
    expect(formatDateKeyLong('2026-12-18', today)).toBe('Today');
    expect(formatDateKeyLong('2026-12-19', today)).toBe('Tomorrow');
    expect(formatDateKeyLong('2026-12-17', today)).toBe('Yesterday');
    expect(formatDateKeyLong('2026-12-21', today)).toBe('Mon, Dec 21');
    expect(formatDateKeyLong('2027-01-02', today)).toBe('Sat, Jan 2, 2027');
  });

  it('formats meals headings and ring center titles', () => {
    expect(formatMealsHeading('2026-12-18', today, 0)).toBe("Today's Meals (0)");
    expect(formatMealsHeading('2026-12-19', today, 2)).toBe("Tomorrow's Meals (2)");
    expect(formatMealsHeading('2026-12-17', today, 1)).toBe("Yesterday's Meals (1)");
    expect(formatMealsHeading('2026-12-21', today, 3)).toBe('Dec 21 Meals (3)');

    expect(formatRingCenterTitle('2026-12-18', today)).toBe('Today Calories');
    expect(formatRingCenterTitle('2026-12-19', today)).toBe('Tomorrow Calories');
    expect(formatRingCenterTitle('2026-12-21', today)).toBe('Dec 21 Calories');
  });

  it('computes eatenAt on the target local calendar day while preserving nowMs for Today', () => {
    const now = new Date(2026, 11, 18, 14, 35, 22, 123).getTime();
    expect(eatenAtForDateKey('2026-12-18', today, now)).toBe(now);

    const tomorrowTs = eatenAtForDateKey('2026-12-19', today, now);
    const tDate = new Date(tomorrowTs);
    expect(tDate.getFullYear()).toBe(2026);
    expect(tDate.getMonth()).toBe(11);
    expect(tDate.getDate()).toBe(19);
    expect(tDate.getHours()).toBe(14);
    expect(tDate.getMinutes()).toBe(35);
    expect(tDate.getSeconds()).toBe(22);

    const prevYearTs = eatenAtForDateKey('2027-01-03', today, now);
    const yDate = new Date(prevYearTs);
    expect(yDate.getFullYear()).toBe(2027);
    expect(yDate.getMonth()).toBe(0);
    expect(yDate.getDate()).toBe(3);
  });
});
