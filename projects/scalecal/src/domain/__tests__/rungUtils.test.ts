import { describe, expect, it } from 'vitest';
import {
  computeLadderRungs,
  computeLiveActiveDeltaGrams,
  recalculateDeltaForGrams,
} from '../rungUtils';
import type { FoodItem, WeightDeltaEvent } from '../types';

const SAMPLE_BURGER: FoodItem = {
  id: 'tj-burger',
  name: "Trader Joe's Chili Lime Burger",
  category: 'Poultry',
  kcalPer100g: 140,
  protein100g: 19.0,
  carbs100g: 3.0,
  fat100g: 5.0,
  details: {
    fiberG: 1.0,
    saturatedFatG: 1.5,
  },
  source: 'gemini',
};

function makeDelta(overrides: Partial<WeightDeltaEvent> = {}): WeightDeltaEvent {
  return {
    id: 'd1',
    scaleId: 'mock-esn00-1',
    timestampMs: 1000,
    fromPlateauG: 312,
    toPlateauG: 452,
    deltaG: 140,
    consumedGrams: 140,
    direction: 'add',
    kind: 'food',
    foodItemId: 'tj-burger',
    label: SAMPLE_BURGER.name,
    kcal: 196,
    proteinG: 26.6,
    carbsG: 4.2,
    fatG: 7.0,
    details: {
      fiberG: 1.4,
      saturatedFatG: 2.1,
    },
    ...overrides,
  };
}

describe('rungUtils', () => {
  it('recalculates an assigned food rung from FoodItem while preserving physical toPlateauG', () => {
    const edited = recalculateDeltaForGrams(makeDelta(), 120, SAMPLE_BURGER);
    expect(edited.consumedGrams).toBe(120);
    expect(edited.deltaG).toBe(120);
    expect(edited.toPlateauG).toBe(452); // Physical plateau unchanged
    expect(edited.kcal).toBe(168);
    expect(edited.proteinG).toBe(22.8);
    expect(edited.carbsG).toBe(3.6);
    expect(edited.fatG).toBe(6.0);
    expect(edited.details?.fiberG).toBe(1.2);
    expect(edited.details?.saturatedFatG).toBe(1.8);
  });

  it('scales macros proportionally when FoodItem lookup is unavailable', () => {
    const edited = recalculateDeltaForGrams(makeDelta(), 70);
    expect(edited.consumedGrams).toBe(70);
    expect(edited.kcal).toBe(98);
    expect(edited.proteinG).toBe(13.3);
    expect(edited.details?.saturatedFatG).toBe(1.1);
  });

  it('updates unassigned rung labels cleanly on edit', () => {
    const unassignedAdd = makeDelta({
      kind: 'unassigned',
      foodItemId: undefined,
      label: 'Added +140g',
      kcal: 0,
    });
    expect(recalculateDeltaForGrams(unassignedAdd, 128).label).toBe('Added +128g');

    const unassignedLift = makeDelta({
      direction: 'remove',
      kind: 'unassigned',
      foodItemId: undefined,
      label: 'Lifted −50g',
      consumedGrams: 50,
    });
    expect(recalculateDeltaForGrams(unassignedLift, 32).label).toBe('Lifted −32g');
  });

  it('computes cumulative ladder heights from edited grams while anchoring ghost rung physically', () => {
    const editedRung = makeDelta({ consumedGrams: 120, toPlateauG: 452 });
    // Physical scale moves from 452g -> 502g (+50g new pour)
    const { rungs, showGhost } = computeLadderRungs(312, [editedRung], 502, 'CHANGING');

    expect(showGhost).toBe(true);
    expect(rungs).toHaveLength(3);
    expect(rungs[0].weightG).toBe(312); // Base
    expect(rungs[1].weightG).toBe(432); // 312 + 120 edited
    expect(rungs[2].deltaLabel).toBe('+50g'); // 502 - 452 physical anchor (no phantom +18g!)
    expect(rungs[2].weightG).toBe(482); // 432 visual + 50 physical delta
  });

  it('computes real-time active delta grams across auto, additive, inverse, and deadband states', () => {
    // Auto mode supports both pouring onto bowl and lifting off
    expect(computeLiveActiveDeltaGrams(355.4, 312, 'auto', 'CHANGING')).toBe(43.4);
    expect(computeLiveActiveDeltaGrams(260, 312, 'auto', 'SETTLING')).toBe(52);

    // Additive ignores negative deltas; Inverse ignores positive deltas
    expect(computeLiveActiveDeltaGrams(260, 312, 'additive', 'CHANGING')).toBe(0);
    expect(computeLiveActiveDeltaGrams(360, 312, 'additive', 'CHANGING')).toBe(48);
    expect(computeLiveActiveDeltaGrams(360, 312, 'inverse', 'CHANGING')).toBe(0);
    expect(computeLiveActiveDeltaGrams(260, 312, 'inverse', 'CHANGING')).toBe(52);

    // Deadband (< 1g) and non-weighing states return 0
    expect(computeLiveActiveDeltaGrams(312.8, 312, 'auto', 'IDLE')).toBe(0);
    expect(computeLiveActiveDeltaGrams(355, 312, 'auto', 'DISCONNECTED')).toBe(0);
    expect(computeLiveActiveDeltaGrams(0, 312, 'additive', 'LIFT_SUSPENDED')).toBe(0);
    expect(computeLiveActiveDeltaGrams(100, null, 'auto', 'IDLE')).toBe(0);
  });

  it('starts directly at Rung 1 without a Base rung when baselineG is 0', () => {
    const directFood = makeDelta({
      id: 'food-1',
      fromPlateauG: 0,
      toPlateauG: 150,
      deltaG: 150,
      consumedGrams: 150,
    });
    const { rungs } = computeLadderRungs(0, [directFood], 150, 'IDLE');
    expect(rungs).toHaveLength(1);
    expect(rungs[0].id).toBe('food-1');
    expect(rungs[0].deltaLabel).toBe('+150g');
    expect(rungs[0].weightG).toBe(150);
  });

  it('anchors ghost rung against currentPlateauG and suppresses wrong-direction ghosts', () => {
    // Lift-off rung (-140g) had toPlateauG=510, then item was put back so currentPlateauG=650
    const removeRung = makeDelta({
      id: 'rem-1',
      direction: 'remove',
      fromPlateauG: 650,
      toPlateauG: 510,
      deltaG: -140,
      consumedGrams: 140,
    });

    // At 650g in inverse mode -> anchored at 650g with no phantom +140g ghost rung
    const atPutBack = computeLadderRungs(650, [removeRung], 650, 'CHANGING', 650, 'inverse');
    expect(atPutBack.showGhost).toBe(false);

    // Lifting next 50g (650g -> 600g) in inverse mode -> shows -50g ghost rung
    const nextLift = computeLadderRungs(650, [removeRung], 600, 'CHANGING', 650, 'inverse');
    expect(nextLift.showGhost).toBe(true);
    expect(nextLift.rungs[nextLift.rungs.length - 1].deltaLabel).toBe('-50g');

    // Negative wobble during locked additive mode suppresses negative ghost rung
    const wrongDir = computeLadderRungs(200, [], 180, 'CHANGING', 200, 'additive');
    expect(wrongDir.showGhost).toBe(false);
  });

  it('restarts ladder at 0g after Tare and formats container/packaging/unassigned rung subLabels', () => {
    const chicken = makeDelta({ id: 'food-1', consumedGrams: 150, toPlateauG: 150 });
    const bowl = makeDelta({
      id: 'bowl-1',
      kind: 'container',
      foodItemId: undefined,
      label: 'Base / Bowl (200g)',
      consumedGrams: 200,
      afterTare: true,
      kcal: 0,
    });
    const pkg = makeDelta({
      id: 'pkg-1',
      kind: 'packaging',
      foodItemId: undefined,
      label: 'Packaging (25g)',
      consumedGrams: 25,
      kcal: 0,
    });

    const { rungs, showGhost } = computeLadderRungs(
      0,
      [chicken, bowl, pkg],
      100,
      'SETTLING',
      0,
      'auto',
      true,
    );
    expect(showGhost).toBe(true);
    expect(rungs).toHaveLength(4);
    expect(rungs[0].weightG).toBe(150);
    expect(rungs[1].subLabel).toBe('Base');
    expect(rungs[1].afterTare).toBe(true);
    expect(rungs[1].weightG).toBe(200);
    expect(rungs[2].subLabel).toBe('Pkg');
    expect(rungs[2].weightG).toBe(225);
    expect(rungs[3].id).toBe('ghost');
    expect(rungs[3].afterTare).toBe(true);
    expect(rungs[3].weightG).toBe(100);
  });
});
