import type { EngineState } from '../domain/deltaEngine';
import { computeLadderRungs } from '../domain/rungUtils';
import type { SessionMode, WeightDeltaEvent } from '../domain/types';

interface StepLadderProps {
  baselineG: number | null;
  deltas: WeightDeltaEvent[];
  liveGrams: number;
  engineState: EngineState;
  settleProgress: number;
  autoLockMs?: number;
  currentPlateauG?: number | null;
  effectiveMode?: SessionMode;
  compact?: boolean;
  stateLabel?: string;
  stateTone?: 'accent' | 'muted' | 'danger';
  liveDeltaG?: number;
  liveDeltaDirection?: 'add' | 'remove';
  liveActiveMacros?: {
    kcal: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
  };
  matchedContainerName?: string | null;
  restartedAtZero?: boolean;
  canManualLock?: boolean;
  manualLockLabel?: string;
  onManualLock?: () => void;
  onSaveBaseline?: () => void;
  onSelectDelta?: (deltaId: string) => void;
}

export function StepLadder({
  baselineG,
  deltas,
  liveGrams,
  engineState,
  settleProgress,
  autoLockMs = 30000,
  currentPlateauG = null,
  effectiveMode,
  compact = false,
  stateLabel,
  stateTone = 'accent',
  liveDeltaG = 0,
  liveDeltaDirection = 'add',
  liveActiveMacros,
  matchedContainerName,
  restartedAtZero = false,
  canManualLock = false,
  manualLockLabel,
  onManualLock,
  onSaveBaseline,
  onSelectDelta,
}: StepLadderProps) {
  const lockedDeltas = deltas.filter((d) => !d.cancelled);
  const deltaById = new Map(lockedDeltas.map((d) => [d.id, d]));

  const stateColor =
    stateTone === 'danger'
      ? '#fb7185'
      : stateTone === 'accent'
        ? 'var(--ring-cal)'
        : 'var(--glass-muted)';

  const headerBar = (
    <div
      className="flex flex-wrap items-center justify-between gap-2 px-1 pb-1.5"
      style={{ borderBottom: '1px solid var(--glass-divider)' }}
    >
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-mono text-2xl font-bold tabular-nums">{liveGrams.toFixed(1)}g</span>
        {liveDeltaG >= 1 && (
          <span
            className="rounded-md px-2 py-0.5 font-mono text-sm font-semibold tabular-nums"
            style={{
              background: 'var(--glass-pane-bg)',
              color: liveDeltaDirection === 'remove' ? 'var(--ring-carb)' : 'var(--ring-cal)',
            }}
          >
            {liveDeltaDirection === 'remove' ? '−' : '+'}
            {liveDeltaG.toFixed(1)}g
          </span>
        )}
        {liveActiveMacros && liveActiveMacros.kcal > 0 && liveDeltaG >= 1 && (
          <span className="font-mono text-xs font-semibold tabular-nums" style={{ color: 'var(--ring-pro)' }}>
            +{Math.round(liveActiveMacros.kcal)} kcal · P{liveActiveMacros.proteinG}g C{liveActiveMacros.carbsG}g F{liveActiveMacros.fatG}g
          </span>
        )}
        {stateLabel && (
          <span className="text-xs font-medium" style={{ color: stateColor }}>
            {stateLabel}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--glass-muted)' }}>
        {baselineG !== null && baselineG > 0.5 ? (
          <button
            type="button"
            disabled={!onSaveBaseline}
            onClick={() => onSaveBaseline?.()}
            className="font-medium hover:underline disabled:no-underline"
            title={matchedContainerName ?? (onSaveBaseline ? 'Tap to save stack preset' : undefined)}
          >
            {matchedContainerName
              ? `${matchedContainerName} (${baselineG}g)`
              : effectiveMode === 'inverse'
                ? `Stack ${baselineG}g`
                : `Synced ${baselineG}g`}
          </button>
        ) : (
          <span style={restartedAtZero ? { color: 'var(--ring-pro)', fontWeight: 600 } : undefined}>
            {restartedAtZero ? 'Tared · 0.0g' : 'Weight Rungs'}
          </span>
        )}
        {canManualLock && onManualLock && (
          <button
            type="button"
            onClick={onManualLock}
            className="glass-cta rounded-xl px-3 py-1.5 font-mono text-xs font-semibold"
          >
            {manualLockLabel ?? '+ Lock Rung'}
          </button>
        )}
      </div>
    </div>
  );

  const hasActiveGhost =
    (engineState === 'CHANGING' ||
      engineState === 'SETTLING' ||
      (engineState === 'LIFT_SUSPENDED' && liveGrams > 3)) &&
    Math.abs(liveGrams - (currentPlateauG ?? baselineG ?? 0)) >= 2;
  const emptyAfterBase =
    (baselineG === null || baselineG <= 0.5) && lockedDeltas.length === 0 && !hasActiveGhost;
  if (emptyAfterBase) {
    return (
      <div
        className="shrink-0 space-y-1.5 rounded-xl p-1.5"
        style={{
          background: 'var(--glass-pill-bg)',
          border: '1px solid var(--glass-divider)',
        }}
      >
        {headerBar}
        <div
          className={`flex ${compact ? 'h-9' : 'h-14'} items-center justify-center px-3 text-center text-xs`}
          style={{ color: 'var(--glass-muted)' }}
        >
          Place anything on the scale — pick Food or Base / Packaging per rung, or tap Tare.
        </div>
      </div>
    );
  }

  const { rungs, showGhost } = computeLadderRungs(
    baselineG,
    deltas,
    liveGrams,
    engineState,
    currentPlateauG,
    effectiveMode,
    restartedAtZero,
  );

  const width = 420;
  const height = compact ? 92 : 132;
  const padL = 42;
  const padR = 14;
  const padT = compact ? 18 : 24;
  const padB = compact ? 22 : 28;

  const weights = rungs.map((r) => r.weightG);
  const minG = Math.floor((Math.min(0, ...weights) - 10) / 50) * 50;
  const maxG = Math.max(minG + 100, Math.ceil((Math.max(...weights) + 45) / 50) * 50);
  const rangeG = Math.max(50, maxG - minG);

  const count = rungs.length;
  const usableW = width - padL - padR;
  const stepW = usableW / Math.max(1, count);
  const toY = (g: number) =>
    height - padB - ((g - minG) / rangeG) * (height - padT - padB);

  return (
    <div
      className="shrink-0 space-y-1 rounded-xl p-1.5"
      style={{
        background: 'var(--glass-pill-bg)',
        border: '1px solid var(--glass-divider)',
      }}
    >
      {headerBar}
      <svg viewBox={`0 0 ${width} ${height}`} className={compact ? 'h-[92px] w-full overflow-visible' : 'h-32 w-full overflow-visible'}>
        {/* Horizontal axis ticks */}
        {[minG, Math.round((minG + maxG) / 2), maxG].map((tick) => {
          const y = toY(tick);
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="var(--glass-divider)"
                strokeDasharray="3 3"
              />
              <text
                x={padL - 5}
                y={y + 4}
                textAnchor="end"
                fill="var(--glass-muted)"
                fontSize={12.5}
                fontFamily="monospace"
              >
                {tick}g
              </text>
            </g>
          );
        })}

        {/* Ladder steps (risers + flat rung platforms) */}
        {rungs.map((rung, idx) => {
          const x1 = padL + idx * stepW;
          const x2 = x1 + stepW;
          const y = toY(rung.weightG);
          const prevY = idx > 0 ? toY(rungs[idx - 1].weightG) : y;
          const bottomY = toY(minG);

          const isNeutralKind = rung.kind === 'container' || rung.kind === 'packaging';
          const isUnassignedKind = rung.kind === 'unassigned';
          const isGhost = rung.direction === 'ghost';
          const strokeColor =
            rung.direction === 'base' || isNeutralKind
              ? 'var(--glass-muted)'
              : isUnassignedKind
                ? 'var(--ring-carb)'
                : rung.direction === 'remove'
                  ? 'var(--ring-carb)'
                  : 'var(--ring-cal)';

          const matchedDelta = deltaById.get(rung.id);
          const rungLabelTop =
            matchedDelta && matchedDelta.kind === 'food' && matchedDelta.kcal > 0
              ? `${rung.deltaLabel} · ${matchedDelta.kcal}`
              : rung.deltaLabel;

          return (
            <g
              key={rung.id}
              onClick={() => {
                if (rung.id !== 'base' && rung.id !== 'ghost' && onSelectDelta) {
                  onSelectDelta(rung.id);
                }
              }}
              className={rung.id !== 'base' && rung.id !== 'ghost' ? 'cursor-pointer' : undefined}
            >
              {/* Soft step column fill */}
              <rect
                x={x1 + 1}
                y={y}
                width={Math.max(4, stepW - 2)}
                height={Math.max(2, bottomY - y)}
                fill={
                  isGhost
                    ? 'transparent'
                    : isNeutralKind || rung.direction === 'base'
                      ? 'rgba(148, 163, 184, 0.06)'
                      : rung.direction === 'remove' || isUnassignedKind
                        ? 'rgba(251, 191, 36, 0.08)'
                        : 'var(--chart-area)'
                }
              />

              {/* Tare restart divider OR vertical riser from previous plateau */}
              {idx > 0 && rung.afterTare ? (
                <g>
                  <line
                    x1={x1}
                    y1={padT - 4}
                    x2={x1}
                    y2={bottomY}
                    stroke="var(--ring-pro)"
                    strokeWidth={1.5}
                    strokeDasharray="3 3"
                    strokeOpacity={0.85}
                  />
                  <text
                    x={x1 + 3}
                    y={padT + 6}
                    fontSize={9}
                    fontFamily="monospace"
                    fill="var(--ring-pro)"
                  >
                    TARE
                  </text>
                </g>
              ) : (
                idx > 0 && (
                  <line
                    x1={x1}
                    y1={prevY}
                    x2={x1}
                    y2={y}
                    stroke={strokeColor}
                    strokeWidth={2}
                    strokeDasharray={isGhost ? '4 3' : undefined}
                    strokeOpacity={isGhost ? 0.65 : 0.9}
                  />
                )
              )}

              {/* Horizontal locked rung platform */}
              <line
                x1={x1}
                y1={y}
                x2={x2}
                y2={y}
                stroke={strokeColor}
                strokeWidth={2.8}
                strokeDasharray={isGhost ? '4 3' : undefined}
                strokeOpacity={isGhost ? 0.75 : 1}
                strokeLinecap="round"
              />

              <circle
                cx={(x1 + x2) / 2}
                cy={y}
                r={3.5}
                fill={strokeColor}
                opacity={isGhost ? 0.7 : 1}
              />

              {/* Delta (+ kcal) badge above platform */}
              <text
                x={(x1 + x2) / 2}
                y={Math.max(14, y - 8)}
                textAnchor="middle"
                fill={isGhost ? 'var(--glass-muted)' : 'var(--glass-text)'}
                fontSize={13}
                fontFamily="monospace"
                fontWeight={700}
              >
                {rungLabelTop}
              </text>

              {/* Bottom rung label */}
              <text
                x={(x1 + x2) / 2}
                y={height - 6}
                textAnchor="middle"
                fill={rung.assigned || rung.direction === 'base' ? 'var(--glass-muted)' : 'var(--ring-cal)'}
                fontSize={12.5}
              >
                {rung.subLabel}
              </text>
            </g>
          );
        })}
      </svg>

      {/* Compact plateau lock progress bar */}
      {showGhost && (
        <div className="flex items-center gap-2 px-1">
          <span className="font-mono text-xs" style={{ color: 'var(--glass-muted)' }}>
            {engineState === 'SETTLING' || (engineState === 'LIFT_SUSPENDED' && liveGrams > 3)
              ? autoLockMs >= 2000
                ? `Auto-locking in ${Math.max(1, Math.ceil(((1 - settleProgress) * autoLockMs) / 1000))}s...`
                : 'Locking rung...'
              : 'Pouring / Moving...'}
          </span>
          <div
            className="h-1 flex-1 overflow-hidden rounded-full"
            style={{ background: 'var(--ring-track)' }}
          >
            <div
              className="h-full rounded-full transition-all duration-100"
              style={{
                width: `${Math.round(settleProgress * 100)}%`,
                background: 'var(--ring-cal)',
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
