export interface RingMacros {
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

export interface RingGoals {
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

interface ConcentricRingsProps {
  goals: RingGoals;
  base: RingMacros;
  pending?: RingMacros;
  steps?: RingMacros[];
  settleProgress?: number;
  centerTop: string;
  centerBig: string;
  centerBottom: string;
  centerBottomTone?: 'accent' | 'danger' | 'muted';
  weighingMode?: boolean;
  hideLegend?: boolean;
  size?: number;
}

interface RingSegment {
  startPct: number;
  lengthPct: number;
  opacity: number;
  glow: boolean;
}

export function ConcentricRings({
  goals,
  base,
  pending = { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 },
  steps,
  settleProgress = 0,
  centerTop,
  centerBig,
  centerBottom,
  centerBottomTone = 'accent',
  weighingMode = false,
  hideLegend = false,
  size = 276,
}: ConcentricRingsProps) {
  const lockedSums: RingMacros = (steps ?? []).reduce(
    (acc, s) => ({
      kcal: acc.kcal + s.kcal,
      proteinG: acc.proteinG + s.proteinG,
      carbsG: acc.carbsG + s.carbsG,
      fatG: acc.fatG + s.fatG,
    }),
    { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 },
  );

  const stepSums: RingMacros = {
    kcal: lockedSums.kcal + pending.kcal,
    proteinG: lockedSums.proteinG + pending.proteinG,
    carbsG: lockedSums.carbsG + pending.carbsG,
    fatG: lockedSums.fatG + pending.fatG,
  };

  const rings = [
    {
      key: 'cal' as const,
      label: 'Calories',
      r: 99,
      sw: 9.5,
      val: base.kcal,
      add: stepSums.kcal,
      stepVals: steps?.map((s) => s.kcal),
      liveAdd: pending.kcal,
      goal: Math.max(1, goals.calories),
      color: 'var(--ring-cal)',
      glow: 'var(--ring-glow-cal)',
    },
    {
      key: 'pro' as const,
      label: 'Protein',
      r: 86,
      sw: 8.5,
      val: base.proteinG,
      add: stepSums.proteinG,
      stepVals: steps?.map((s) => s.proteinG),
      liveAdd: pending.proteinG,
      goal: Math.max(1, goals.proteinG),
      color: 'var(--ring-pro)',
      glow: 'var(--ring-glow-pro)',
    },
    {
      key: 'carb' as const,
      label: 'Carbs',
      r: 73,
      sw: 8.5,
      val: base.carbsG,
      add: stepSums.carbsG,
      stepVals: steps?.map((s) => s.carbsG),
      liveAdd: pending.carbsG,
      goal: Math.max(1, goals.carbsG),
      color: 'var(--ring-carb)',
      glow: 'var(--ring-glow-carb)',
    },
    {
      key: 'fat' as const,
      label: 'Fats',
      r: 60,
      sw: 8.5,
      val: base.fatG,
      add: stepSums.fatG,
      stepVals: steps?.map((s) => s.fatG),
      liveAdd: pending.fatG,
      goal: Math.max(1, goals.fatG),
      color: 'var(--ring-fat)',
      glow: 'var(--ring-glow-fat)',
    },
  ];

  const bottomColor =
    centerBottomTone === 'danger'
      ? '#fb7185'
      : centerBottomTone === 'muted'
        ? 'var(--glass-muted)'
        : 'var(--ring-cal)';

  const gapPct = 2.5 / 360; // crisp 2.5° ladder notch between locked steps
  const lockRingR = 49;
  const lockRingCirc = 2 * Math.PI * lockRingR;
  const showSettleArc = settleProgress > 0.02 && settleProgress < 1;

  return (
    <div className="space-y-1.5">
      <div className="flex justify-center">
        <svg
          width={size}
          height={size}
          viewBox="0 0 224 224"
          className="h-auto max-w-full overflow-visible select-none"
          style={{ maxHeight: weighingMode ? '22dvh' : '27dvh' }}
        >
          {rings.map((ring) => {
            const circ = 2 * Math.PI * ring.r;
            const basePct = Math.min(1, Math.max(0, ring.val / ring.goal));
            const segments: RingSegment[] = [];

            const lockedList = (ring.stepVals ?? []).filter((v) => v > 0);
            if (lockedList.length > 0 || ring.liveAdd > 0) {
              let cursor = basePct;
              lockedList.forEach((sv, idx) => {
                if (sv <= 0 || cursor >= 0.995) return;
                const rawLen = Math.min(1 - cursor, sv / ring.goal);
                const startWithGap = Math.min(1, cursor + (cursor > 0 ? gapPct : 0));
                const len = Math.max(
                  0.008,
                  Math.min(1 - startWithGap, rawLen - (cursor > 0 ? gapPct : 0)),
                );
                if (len > 0.002) {
                  const isNewest = idx === lockedList.length - 1 && ring.liveAdd <= 0;
                  segments.push({
                    startPct: startWithGap,
                    lengthPct: len,
                    opacity: isNewest ? 1 : 0.78,
                    glow: isNewest,
                  });
                }
                cursor = Math.min(1, cursor + rawLen);
              });

              if (ring.liveAdd > 0 && cursor < 0.995) {
                const rawLive = Math.min(1 - cursor, ring.liveAdd / ring.goal);
                const startWithGap = Math.min(1, cursor + (cursor > 0 ? gapPct : 0));
                const len = Math.max(
                  0.008,
                  Math.min(1 - startWithGap, rawLive - (cursor > 0 ? gapPct : 0)),
                );
                if (len > 0.002) {
                  segments.push({
                    startPct: startWithGap,
                    lengthPct: len,
                    opacity: 1,
                    glow: true,
                  });
                }
              }
            }

            const baseOffset = circ * (1 - basePct);

            return (
              <g key={ring.key}>
                <circle
                  cx={112}
                  cy={112}
                  r={ring.r}
                  fill="none"
                  stroke="var(--ring-track)"
                  strokeWidth={ring.sw}
                />
                <circle
                  cx={112}
                  cy={112}
                  r={ring.r}
                  fill="none"
                  stroke={ring.color}
                  strokeWidth={ring.sw}
                  className="ring-arc"
                  style={{
                    opacity: weighingMode && ring.add > 0 ? 0.32 : 1,
                    filter:
                      basePct > 0.002 && !(weighingMode && ring.add > 0)
                        ? ring.glow
                        : undefined,
                  }}
                  strokeDasharray={circ.toFixed(2)}
                  strokeDashoffset={baseOffset.toFixed(2)}
                  strokeLinecap="round"
                  transform="rotate(-90 112 112)"
                />
                {segments.map((seg, idx) => (
                  <circle
                    key={idx}
                    cx={112}
                    cy={112}
                    r={ring.r}
                    fill="none"
                    stroke={ring.color}
                    strokeWidth={ring.sw}
                    className="ring-arc"
                    style={{
                      opacity: seg.opacity,
                      filter: seg.glow ? ring.glow : undefined,
                    }}
                    strokeDasharray={circ.toFixed(2)}
                    strokeDashoffset={(circ * (1 - seg.lengthPct)).toFixed(2)}
                    strokeLinecap="butt"
                    transform={`rotate(${(-90 + seg.startPct * 360).toFixed(2)} 112 112)`}
                  />
                ))}
              </g>
            );
          })}

          {/* Inner plateau lock-engagement arc (visible during 0.8s settle hold) */}
          {showSettleArc && (
            <circle
              cx={112}
              cy={112}
              r={lockRingR}
              fill="none"
              stroke="var(--ring-cal)"
              strokeWidth={2}
              strokeOpacity={0.85}
              style={{ filter: 'var(--ring-glow-cal)' }}
              strokeDasharray={lockRingCirc.toFixed(2)}
              strokeDashoffset={(lockRingCirc * (1 - settleProgress)).toFixed(2)}
              strokeLinecap="round"
              transform="rotate(-90 112 112)"
            />
          )}

          <text
            x={112}
            y={86}
            textAnchor="middle"
            fill={weighingMode ? 'var(--ring-cal)' : 'var(--glass-muted)'}
            fontSize={12.5}
            fontWeight={500}
          >
            {centerTop}
          </text>
          <text
            x={112}
            y={121}
            textAnchor="middle"
            fill="var(--glass-text)"
            fontSize={33}
            fontWeight={600}
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {centerBig}
          </text>
          <text
            x={112}
            y={142}
            textAnchor="middle"
            fill={bottomColor}
            fontSize={13}
            fontWeight={500}
          >
            {centerBottom}
          </text>
        </svg>
      </div>

      {/* 4-column legend matching outer -> inner ring order (shows remaining to goal) */}
      {!hideLegend && (
        <div
          className="grid grid-cols-4 gap-1.5 pt-1.5 text-center"
          style={{ borderTop: '1px solid var(--glass-divider)' }}
        >
          {rings.map((ring) => {
            const isCal = ring.key === 'cal';
            const unit = isCal ? '' : 'g';
            const effectiveTotal = Math.round(ring.val + (weighingMode ? ring.add : 0));
            const remaining = Math.round(ring.goal - (ring.val + (weighingMode ? ring.add : 0)));
            const isOver = remaining < 0;
            const primary =
              weighingMode && ring.add > 0
                ? `+${Math.round(ring.add)}${unit} · ${effectiveTotal.toLocaleString()}${unit}`
                : `${effectiveTotal.toLocaleString()}/${Math.round(ring.goal).toLocaleString()}${unit}`;
            const remainderLabel = isOver
              ? `${Math.abs(remaining).toLocaleString()}${unit} over`
              : `${remaining.toLocaleString()}${unit} left`;

            return (
              <div key={ring.key}>
                <div
                  className="flex items-center justify-center gap-1 text-[11px] font-medium"
                  style={{ color: 'var(--glass-muted)' }}
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ background: ring.color, boxShadow: `0 0 6px ${ring.color}` }}
                  />
                  <span>{ring.label}</span>
                </div>
                <div
                  className="mt-0.5 font-mono text-[11px] font-medium tabular-nums"
                  style={{ color: 'var(--glass-text)' }}
                >
                  {primary}
                </div>
                <div
                  className="font-mono text-xs font-semibold tabular-nums"
                  style={{ color: isOver ? '#fb7185' : ring.color }}
                >
                  {remainderLabel}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
