export function checkMacroConsistency(
  kcal: number,
  proteinG: number,
  carbsG: number,
  fatG: number,
): string | undefined {
  const expected = 4 * proteinG + 4 * carbsG + 9 * fatG;
  if (expected > 20 && kcal > 0 && Math.abs(kcal - expected) / expected > 0.25) {
    return `Reported ${Math.round(kcal)} kcal differs from 4P+4C+9F (~${Math.round(expected)} kcal) — verify label`;
  }
  return undefined;
}

export interface RepairPer100MacrosInput {
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  servingBaseAmount?: number;
  servingValues?: {
    kcal?: number | null;
    protein?: number | null;
    carbs?: number | null;
    fat?: number | null;
  };
}

export interface RepairPer100MacrosResult {
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  repaired: boolean;
  repairNote?: string;
}

function atwaterRelError(kcal: number, p: number, c: number, f: number): number {
  const expected = 4 * p + 4 * c + 9 * f;
  if (kcal <= 0 && expected <= 0) return 0;
  return Math.abs(expected - kcal) / Math.max(kcal, expected, 1);
}

/**
 * Repairs crowd-sourced OFF/USDA entries where per-serving nutrition was accidentally
 * entered into per-100g/100ml fields (for example, entering 26g bottle protein as 26g/100ml
 * on a 414ml shake, which would otherwise scale to 108g protein).
 */
export function repairPer100Macros(input: RepairPer100MacrosInput): RepairPer100MacrosResult {
  const { kcal, protein, carbs, fat, servingBaseAmount, servingValues } = input;
  const unchanged: RepairPer100MacrosResult = {
    kcal,
    protein,
    carbs,
    fat,
    repaired: false,
  };
  if (
    !servingBaseAmount ||
    !Number.isFinite(servingBaseAmount) ||
    servingBaseAmount <= 0 ||
    Math.abs(servingBaseAmount - 100) < 15
  ) {
    return unchanged;
  }

  const expected0 = 4 * protein + 4 * carbs + 9 * fat;
  const err0 = atwaterRelError(kcal, protein, carbs, fat);
  if (err0 <= 0.3 || Math.abs(expected0 - kcal) <= 15) {
    return unchanged;
  }

  const s = servingBaseAmount / 100;
  const candidates: Array<{
    kcal: number;
    protein: number;
    carbs: number;
    fat: number;
    note: string;
  }> = [];

  if (
    servingValues &&
    servingValues.kcal != null &&
    servingValues.kcal >= 0 &&
    servingValues.protein != null &&
    servingValues.protein >= 0 &&
    servingValues.carbs != null &&
    servingValues.carbs >= 0 &&
    servingValues.fat != null &&
    servingValues.fat >= 0
  ) {
    const srvErr = atwaterRelError(
      servingValues.kcal,
      servingValues.protein,
      servingValues.carbs,
      servingValues.fat,
    );
    if (srvErr < 0.15) {
      candidates.push({
        kcal: servingValues.kcal / s,
        protein: servingValues.protein / s,
        carbs: servingValues.carbs / s,
        fat: servingValues.fat / s,
        note: 'Normalized from per-serving values',
      });
    }
  }

  if (protein > 0) {
    candidates.push({
      kcal,
      protein: protein / s,
      carbs,
      fat,
      note: 'Normalized protein from per-serving to per-100',
    });
  }
  if (carbs > 0) {
    candidates.push({
      kcal,
      protein,
      carbs: carbs / s,
      fat,
      note: 'Normalized carbs from per-serving to per-100',
    });
  }
  if (fat > 0) {
    candidates.push({
      kcal,
      protein,
      carbs,
      fat: fat / s,
      note: 'Normalized fat from per-serving to per-100',
    });
  }

  candidates.push({
    kcal,
    protein: protein / s,
    carbs: carbs / s,
    fat: fat / s,
    note: 'Normalized macros from per-serving to per-100',
  });

  if (kcal > 0) {
    candidates.push({
      kcal: kcal / s,
      protein,
      carbs,
      fat,
      note: 'Normalized calories from per-serving to per-100',
    });
  }

  let best: (typeof candidates)[number] | null = null;
  let bestErr = Number.POSITIVE_INFINITY;
  for (const cand of candidates) {
    const err = atwaterRelError(cand.kcal, cand.protein, cand.carbs, cand.fat);
    if (err < 0.15 && err < err0 * 0.4 && err < bestErr) {
      bestErr = err;
      best = cand;
    }
  }

  if (!best) return unchanged;
  return {
    kcal: best.kcal,
    protein: best.protein,
    carbs: best.carbs,
    fat: best.fat,
    repaired: true,
    repairNote: best.note,
  };
}
