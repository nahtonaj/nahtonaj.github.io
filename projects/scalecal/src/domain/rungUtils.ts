import type { EngineState } from './deltaEngine';
import { scaleDetails } from './nutrients';
import type { FoodItem, SessionMode, WeightDeltaEvent } from './types';

export interface LadderRung {
  id: string;
  weightG: number;
  deltaLabel: string;
  subLabel: string;
  direction: 'base' | 'add' | 'remove' | 'ghost';
  assigned: boolean;
  kind?: WeightDeltaEvent['kind'];
  afterTare?: boolean;
}

/**
 * Recalculates a locked delta event when the user edits its gram amount,
 * preserving `toPlateauG` as the physical scale anchor for subsequent pours.
 */
export function recalculateDeltaForGrams(
  delta: WeightDeltaEvent,
  nextGrams: number,
  food?: FoodItem,
): WeightDeltaEvent {
  if (!Number.isFinite(nextGrams) || nextGrams <= 0) {
    return delta;
  }

  const cleanGrams = Math.max(0.1, Math.round(nextGrams * 10) / 10);
  const signedDelta = delta.direction === 'add' ? cleanGrams : -cleanGrams;

  if (delta.kind === 'food') {
    if (food) {
      const factor = cleanGrams / 100;
      return {
        ...delta,
        consumedGrams: cleanGrams,
        deltaG: signedDelta,
        kcal: Math.round(food.kcalPer100g * factor),
        proteinG: Math.round(food.protein100g * factor * 10) / 10,
        carbsG: Math.round(food.carbs100g * factor * 10) / 10,
        fatG: Math.round(food.fat100g * factor * 10) / 10,
        details: scaleDetails(food.details, factor),
      };
    }

    const ratio = delta.consumedGrams > 0 ? cleanGrams / delta.consumedGrams : 1;
    return {
      ...delta,
      consumedGrams: cleanGrams,
      deltaG: signedDelta,
      kcal: Math.round(delta.kcal * ratio),
      proteinG: Math.round(delta.proteinG * ratio * 10) / 10,
      carbsG: Math.round(delta.carbsG * ratio * 10) / 10,
      fatG: Math.round(delta.fatG * ratio * 10) / 10,
      details: scaleDetails(delta.details, ratio),
    };
  }

  return {
    ...delta,
    consumedGrams: cleanGrams,
    deltaG: signedDelta,
    label:
      delta.kind === 'unassigned'
        ? delta.direction === 'add'
          ? `Added +${cleanGrams}g`
          : `Lifted −${cleanGrams}g`
        : delta.kind === 'container'
          ? `Container (${cleanGrams}g)`
          : delta.kind === 'packaging'
            ? `Packaging / Wrapper (${cleanGrams}g)`
            : delta.label,
  };
}

/**
 * Computes plotted step heights cumulatively from edited `consumedGrams`,
 * while anchoring the moving ghost rung against physical `toPlateauG`.
 */
export function computeLadderRungs(
  baselineG: number | null,
  deltas: WeightDeltaEvent[],
  liveGrams: number,
  engineState: EngineState,
  anchorPlateauG?: number | null,
  effectiveMode?: SessionMode,
  restartedAtZero = false,
): { rungs: LadderRung[]; showGhost: boolean } {
  const lockedDeltas = deltas.filter((d) => !d.cancelled);
  const rungs: LadderRung[] = [];
  let runningVisualG = baselineG ?? 0;

  if (baselineG !== null && baselineG > 0.5) {
    rungs.push({
      id: 'base',
      weightG: baselineG,
      deltaLabel: `${Math.round(baselineG)}g`,
      subLabel: 'Base',
      direction: 'base',
      assigned: true,
    });
  }

  for (const d of lockedDeltas) {
    if (d.afterTare) {
      runningVisualG = 0;
    }
    runningVisualG += d.direction === 'add' ? d.consumedGrams : -d.consumedGrams;
    rungs.push({
      id: d.id,
      weightG: Math.round(runningVisualG * 10) / 10,
      deltaLabel: d.direction === 'add' ? `+${d.consumedGrams}g` : `−${d.consumedGrams}g`,
      subLabel:
        d.kind === 'food'
          ? d.label.split(',')[0].slice(0, 12)
          : d.kind === 'container'
            ? 'Base'
            : d.kind === 'packaging'
              ? 'Pkg'
              : d.kind === 'unassigned'
                ? 'Pick'
                : d.kind,
      direction: d.direction,
      assigned: d.kind !== 'unassigned',
      kind: d.kind,
      afterTare: d.afterTare,
    });
  }

  const lastPhysicalG =
    anchorPlateauG !== undefined && anchorPlateauG !== null
      ? anchorPlateauG
      : lockedDeltas.length > 0
        ? lockedDeltas[lockedDeltas.length - 1].toPlateauG
        : (baselineG ?? 0);
  const liveDiff = Math.round((liveGrams - lastPhysicalG) * 10) / 10;
  const directionMatches =
    effectiveMode === 'additive'
      ? liveDiff >= 2
      : effectiveMode === 'inverse'
        ? liveDiff <= -2
        : Math.abs(liveDiff) >= 2;
  const isReturningFromLift = engineState === 'LIFT_SUSPENDED' && liveGrams > 3;
  const showGhost =
    (engineState === 'CHANGING' || engineState === 'SETTLING' || isReturningFromLift) &&
    directionMatches;

  if (showGhost) {
    const ghostBaseVisualG = restartedAtZero ? 0 : runningVisualG;
    rungs.push({
      id: 'ghost',
      weightG: Math.round((ghostBaseVisualG + liveDiff) * 10) / 10,
      deltaLabel: liveDiff > 0 ? `+${liveDiff}g` : `${liveDiff}g`,
      subLabel: engineState === 'SETTLING' ? 'Locking' : 'Weighing',
      direction: 'ghost',
      assigned: false,
      afterTare: restartedAtZero || undefined,
    });
  }

  return { rungs, showGhost };
}

/**
 * Computes the live uncommitted weight change (in grams) relative to the current
 * physical plateau/baseline so active-food Calories/Protein/Carbs/Fats update
 * in real time before a rung locks.
 */
export function computeLiveActiveDeltaGrams(
  currentGrams: number,
  anchorGrams: number | null,
  mode: SessionMode,
  engineState: EngineState,
): number {
  if (
    anchorGrams === null ||
    engineState === 'DISCONNECTED' ||
    (engineState === 'LIFT_SUSPENDED' && currentGrams <= 3) ||
    !Number.isFinite(currentGrams) ||
    !Number.isFinite(anchorGrams)
  ) {
    return 0;
  }

  const raw = Math.round((currentGrams - anchorGrams) * 10) / 10;
  if (mode === 'additive') {
    return raw >= 1 ? raw : 0;
  }
  if (mode === 'inverse') {
    return raw <= -1 ? Math.round(Math.abs(raw) * 10) / 10 : 0;
  }
  return Math.abs(raw) >= 1 ? Math.round(Math.abs(raw) * 10) / 10 : 0;
}
