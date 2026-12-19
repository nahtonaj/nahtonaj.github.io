import type { WeightDeltaEvent, WeightSample } from '../domain/types';

interface StepChartProps {
  samples: WeightSample[];
  deltas: WeightDeltaEvent[];
  baselineG: number | null;
}

export function StepChart({ samples, deltas, baselineG }: StepChartProps) {
  const width = 420;
  const height = 132;
  const padL = 38;
  const padR = 12;
  const padT = 12;
  const padB = 22;

  if (samples.length < 2) {
    return (
      <div
        className="flex h-32 items-center justify-center rounded-xl text-xs"
        style={{
          background: 'var(--glass-pill-bg)',
          border: '1px solid var(--glass-divider)',
          color: 'var(--glass-muted)',
        }}
      >
        Waiting for scale weight stream...
      </div>
    );
  }

  const minTs = samples[0].timestampMs;
  const maxTs = Math.max(minTs + 5000, samples[samples.length - 1].timestampMs);

  let minG = 0;
  let maxG = 50;
  for (const s of samples) {
    if (!s.isDiscontinuity) {
      if (s.weightGrams < minG) minG = s.weightGrams;
      if (s.weightGrams > maxG) maxG = s.weightGrams;
    }
  }
  maxG = Math.ceil((maxG + 25) / 25) * 25;
  const rangeG = Math.max(10, maxG - minG);

  const toX = (ts: number) =>
    padL + ((ts - minTs) / Math.max(1, maxTs - minTs)) * (width - padL - padR);
  const toY = (g: number) =>
    height - padB - ((g - minG) / rangeG) * (height - padT - padB);

  // Build path segments split across BLE discontinuities
  const segments: Array<{ line: string; area: string }> = [];
  let points: Array<{ x: number; y: number }> = [];

  const flushSegment = () => {
    if (points.length >= 2) {
      const line = points
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(' ');
      const bottomY = toY(minG).toFixed(1);
      const area = `${line} L ${points[points.length - 1].x.toFixed(1)} ${bottomY} L ${points[0].x.toFixed(1)} ${bottomY} Z`;
      segments.push({ line, area });
    }
    points = [];
  };

  for (const s of samples) {
    if (s.isDiscontinuity) {
      flushSegment();
      continue;
    }
    points.push({ x: toX(s.timestampMs), y: toY(s.weightGrams) });
  }
  flushSegment();

  const yMid = Math.round((minG + maxG) / 2);

  return (
    <div
      className="rounded-xl p-2"
      style={{
        background: 'var(--glass-pill-bg)',
        border: '1px solid var(--glass-divider)',
      }}
    >
      <svg viewBox={`0 0 ${width} ${height}`} className="h-32 w-full overflow-visible">
        {[minG, yMid, maxG].map((tick) => {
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
                fontSize={12}
                fontFamily="monospace"
              >
                {tick}g
              </text>
            </g>
          );
        })}

        {baselineG !== null && (
          <line
            x1={padL}
            y1={toY(baselineG)}
            x2={width - padR}
            y2={toY(baselineG)}
            stroke="var(--glass-muted)"
            strokeDasharray="5 4"
            strokeOpacity={0.5}
            strokeWidth={1}
          />
        )}

        {segments.map((seg, idx) => (
          <g key={idx}>
            <path d={seg.area} fill="var(--chart-area)" />
            <path
              d={seg.line}
              fill="none"
              stroke="var(--ring-cal)"
              strokeWidth={2.2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          </g>
        ))}

        {deltas
          .filter((d) => !d.cancelled && d.timestampMs >= minTs && d.timestampMs <= maxTs)
          .map((d) => {
            const x = toX(d.timestampMs);
            const y = toY(d.toPlateauG);
            const color =
              d.kind === 'container' || d.kind === 'packaging'
                ? 'var(--glass-muted)'
                : d.direction === 'add'
                  ? 'var(--ring-cal)'
                  : 'var(--ring-carb)';
            return (
              <g key={d.id}>
                <circle cx={x} cy={y} r={4} fill={color} stroke="var(--glass-modal-bg)" strokeWidth={1.5} />
                <text
                  x={x}
                  y={Math.max(12, y - 7)}
                  textAnchor="middle"
                  fill="var(--glass-text)"
                  fontSize={12}
                  fontFamily="monospace"
                  fontWeight={600}
                >
                  {d.deltaG > 0 ? `+${d.deltaG}g` : `${d.deltaG}g`}
                </text>
              </g>
            );
          })}

        <text x={padL} y={height - 4} fill="var(--glass-muted)" fontSize={12}>
          -{Math.round((maxTs - minTs) / 1000)}s
        </text>
        <text x={width - padR} y={height - 4} textAnchor="end" fill="var(--glass-muted)" fontSize={12}>
          Now
        </text>
      </svg>
    </div>
  );
}
