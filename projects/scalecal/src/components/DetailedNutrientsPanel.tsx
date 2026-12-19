import {
  NUTRIENT_FIELDS,
  NUTRIENT_GROUP_LABELS,
  hasAnyDetails,
  type NutrientGroup,
} from '../domain/nutrients';
import type { DetailedNutrients } from '../domain/types';

interface DetailedNutrientsPanelProps {
  details: DetailedNutrients | undefined;
  showDailyRefs?: boolean;
  compact?: boolean;
}

const GROUP_ORDER: NutrientGroup[] = ['carbs', 'fats', 'minerals', 'vitamins'];

export function DetailedNutrientsPanel({
  details,
  showDailyRefs = false,
  compact = false,
}: DetailedNutrientsPanelProps) {
  if (!hasAnyDetails(details)) {
    return (
      <p className="text-xs" style={{ color: 'var(--glass-muted)' }}>
        No detailed fiber, fat-type, mineral, or vitamin breakdown logged yet.
      </p>
    );
  }

  return (
    <div className={compact ? 'space-y-2' : 'space-y-3'}>
      {GROUP_ORDER.map((group) => {
        const fields = NUTRIENT_FIELDS.filter((f) => {
          if (f.group !== group) return false;
          const v = details?.[f.key];
          return typeof v === 'number' && Number.isFinite(v);
        });
        if (fields.length === 0) return null;

        return (
          <div key={group} className="space-y-1">
            <div
              className="text-[10px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--glass-muted)' }}
            >
              {NUTRIENT_GROUP_LABELS[group]}
            </div>
            <div className={compact ? 'flex flex-wrap gap-1.5' : 'grid grid-cols-2 gap-x-3 gap-y-1.5'}>
              {fields.map((f) => {
                const rawVal = details?.[f.key] ?? 0;
                const displayVal = rawVal >= 100 ? Math.round(rawVal) : rawVal;
                const pct =
                  showDailyRefs && f.dailyRef
                    ? Math.round((rawVal / f.dailyRef) * 100)
                    : null;

                if (compact) {
                  return (
                    <span
                      key={f.key}
                      className="rounded-md px-2 py-0.5 font-mono text-[10px]"
                      style={{
                        background: 'var(--glass-pill-bg)',
                        border: '1px solid var(--glass-divider)',
                        color: 'var(--glass-text)',
                      }}
                    >
                      <span style={{ color: 'var(--glass-muted)' }}>{f.shortLabel} </span>
                      {displayVal}
                      {f.unit}
                    </span>
                  );
                }

                const barColor = f.isLimit
                  ? pct !== null && pct > 100
                    ? 'var(--ring-fat)'
                    : 'var(--ring-carb)'
                  : 'var(--ring-cal)';

                return (
                  <div key={f.key} className="space-y-0.5">
                    <div className="flex items-baseline justify-between text-[11px]">
                      <span style={{ color: 'var(--glass-muted)' }}>{f.shortLabel}</span>
                      <span className="font-mono">
                        {displayVal}
                        {f.unit}
                        {pct !== null && (
                          <span className="ml-1 text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                            ({pct}%)
                          </span>
                        )}
                      </span>
                    </div>
                    {pct !== null && (
                      <div
                        className="h-1 overflow-hidden rounded-full"
                        style={{ background: 'var(--ring-track)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.min(100, pct)}%`, background: barColor }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
