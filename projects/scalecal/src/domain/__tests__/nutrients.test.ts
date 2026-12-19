import { describe, expect, it } from 'vitest';
import { hasAnyDetails, scaleDetails, sumDetails } from '../nutrients';

describe('nutrients helpers', () => {
  it('scales detailed nutrients proportionally and rounds to 1 decimal', () => {
    const scaled = scaleDetails(
      {
        fiberG: 8.7,
        saturatedFatG: 1.5,
        unsaturatedFatG: 10.2,
        transFatG: 0,
        sodiumMg: 420,
        vitaminCMg: 24.4,
      },
      0.5,
    );
    expect(scaled).toEqual({
      fiberG: 4.4,
      saturatedFatG: 0.8,
      unsaturatedFatG: 5.1,
      transFatG: 0,
      sodiumMg: 210,
      vitaminCMg: 12.2,
    });
  });

  it('sums detailed nutrients across multiple items and ignores undefined entries', () => {
    const total = sumDetails([
      undefined,
      { fiberG: 2, saturatedFatG: 1.5, sodiumMg: 120, vitaminDMcg: 1.2 },
      { fiberG: 4.5, unsaturatedFatG: 6, sodiumMg: 80, vitaminB12Mcg: 0.6 },
    ]);
    expect(total).toEqual({
      fiberG: 6.5,
      saturatedFatG: 1.5,
      unsaturatedFatG: 6,
      sodiumMg: 200,
      vitaminDMcg: 1.2,
      vitaminB12Mcg: 0.6,
    });
    expect(sumDetails([undefined, {}])).toBeUndefined();
    expect(hasAnyDetails(total)).toBe(true);
    expect(hasAnyDetails({})).toBe(false);
  });
});
