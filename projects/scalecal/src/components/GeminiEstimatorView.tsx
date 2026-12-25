import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Bookmark,
  Check,
  ClipboardPaste,
  Copy,
  ExternalLink,
  Scale,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { db, logMealEntry, safeRandomId, saveMealTemplate } from '../data/db';
import type { AppNotifyFn } from '../App';
import { eatenAtForDateKey, formatDateKeyShort } from '../domain/dateUtils';
import {
  buildGeminiPrompt,
  openGeminiPopup,
  parseGeminiOutput,
} from '../domain/geminiEstimator';
import { hasAnyDetails, scaleDetails, sumDetails } from '../domain/nutrients';
import { getMealTypeForTime } from '../domain/mealTimeWindows';
import { sanitizeNumericInput } from '../domain/numberInput';
import type {
  DailyGoals,
  GeminiComponent,
  GeminiEstimate,
  MealEntry,
  MealType,
} from '../domain/types';
import { ConcentricRings, type RingMacros } from './ConcentricRings';
import { DetailedNutrientsPanel } from './DetailedNutrientsPanel';

interface GeminiEstimatorViewProps {
  selectedDateKey: string;
  todayDateKey: string;
  liveScaleWeightG: number | null;
  goals: DailyGoals;
  todayTotals: RingMacros;
  onNotify?: AppNotifyFn;
  onMealLogged: (loggedDateKey?: string) => void;
}

export function GeminiEstimatorView({
  selectedDateKey,
  todayDateKey,
  liveScaleWeightG,
  goals,
  todayTotals,
  onNotify,
  onMealLogged,
}: GeminiEstimatorViewProps) {
  const containers = useLiveQuery(() => db.containers.toArray(), []) ?? [];
  const [description, setDescription] = useState('');
  const [grossWeightInput, setGrossWeightInput] = useState('');
  const [servingsInput, setServingsInput] = useState('1');
  const [selectedContainerId, setSelectedContainerId] = useState<string>('');
  const [stepTab, setStepTab] = useState<'prompt' | 'paste'>('prompt');
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [pastedText, setPastedText] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [repairPrompt, setRepairPrompt] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [estimate, setEstimate] = useState<GeminiEstimate | null>(null);
  const [tareG, setTareG] = useState<number>(0);
  const [components, setComponents] = useState<GeminiComponent[]>([]);
  const [mealType, setMealType] = useState<MealType>(() => getMealTypeForTime());
  const [targetDateKey, setTargetDateKey] = useState(selectedDateKey);
  const [savedMealFeedback, setSavedMealFeedback] = useState(false);

  useEffect(() => {
    setTargetDateKey(selectedDateKey);
  }, [selectedDateKey]);

  useEffect(() => {
    if (liveScaleWeightG !== null && liveScaleWeightG > 10 && description === '') {
      setGrossWeightInput(String(Math.round(liveScaleWeightG)));
    }
  }, [liveScaleWeightG, description]);

  const selectedContainer = containers.find((c) => c.id === selectedContainerId) ?? null;
  const parsedGrossG = Number(grossWeightInput);
  const grossG =
    grossWeightInput.trim() !== '' && Number.isFinite(parsedGrossG) && parsedGrossG > 0
      ? parsedGrossG
      : undefined;
  const parsedServings = Number(servingsInput);
  const servings =
    servingsInput.trim() !== '' && Number.isFinite(parsedServings) && parsedServings >= 1
      ? Math.round(parsedServings * 10) / 10
      : 1;
  const generatedPrompt = buildGeminiPrompt({
    description:
      description.trim() ||
      (grossG
        ? 'Meal on kitchen scale (list every distinct item)'
        : 'Meal broken down into individual items with standard portion sizes'),
    grossWeightG: grossG,
    containerPreset: selectedContainer,
    servings: servings > 1 ? servings : undefined,
  });

  async function handleCopyAndOpenGemini() {
    try {
      await navigator.clipboard.writeText(generatedPrompt);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2500);
    } catch {
      // Clipboard write may require secure context fallback
    }
    openGeminiPopup();
  }

  function applyParsedText(raw: string) {
    setPastedText(raw);
    const res = parseGeminiOutput(raw);
    if (!res.ok) {
      setParseError(res.error);
      setRepairPrompt(res.repairPrompt);
      setEstimate(null);
      setWarnings([]);
      return;
    }
    setParseError(null);
    setRepairPrompt(null);
    setWarnings(res.warnings);
    setEstimate(res.data);
    setTareG(res.data.container.estimatedTareG);
    setComponents(res.data.components);
  }

  async function handlePasteFromClipboard() {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) {
        applyParsedText(clip);
      }
    } catch {
      setParseError(
        'Clipboard read was blocked by browser permissions. Paste AI output into the box below.',
      );
    }
  }

  function handleComponentGramChange(index: number, newGrams: number) {
    setComponents((prev) =>
      prev.map((c, idx) => {
        if (idx !== index) return c;
        const baseG = Math.max(1, c.estimatedGrams);
        const ratio = newGrams / baseG;
        return {
          ...c,
          estimatedGrams: Math.round(newGrams),
          kcal: Math.round(c.kcal * ratio),
          proteinG: Math.round(c.proteinG * ratio * 10) / 10,
          carbsG: Math.round(c.carbsG * ratio * 10) / 10,
          fatG: Math.round(c.fatG * ratio * 10) / 10,
          details: scaleDetails(c.details, ratio),
        };
      }),
    );
  }

  const showTareSlider = Boolean(estimate && (estimate.container.estimatedTareG > 0 || tareG > 0 || grossG));
  const computedTotals = components.reduce(
    (acc, c) => ({
      grams: acc.grams + c.estimatedGrams,
      kcal: acc.kcal + c.kcal,
      proteinG: acc.proteinG + c.proteinG,
      carbsG: acc.carbsG + c.carbsG,
      fatG: acc.fatG + c.fatG,
    }),
    { grams: 0, kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 },
  );
  const computedDetails = sumDetails(components.map((c) => c.details));
  const netFoodG = estimate
    ? showTareSlider
      ? Math.max(1, Math.round(estimate.grossWeightG - tareG))
      : Math.max(1, Math.round(computedTotals.grams))
    : 0;
  const componentDisplayLabel = (c: GeminiComponent) => {
    const cleanName = c.name.trim();
    const portion = c.portionLabel?.trim();
    if (portion && !cleanName.toLowerCase().includes(portion.toLowerCase())) {
      return `${cleanName} — ${portion}`;
    }
    return cleanName;
  };
  const estimateNotes = estimate
    ? showTareSlider
      ? `${estimate.grossWeightG}g gross − ${tareG}g (${estimate.container.label}) = ${netFoodG}g net food`
      : `Portion breakdown: ${components.length} item${components.length === 1 ? '' : 's'} (${Math.round(computedTotals.grams)}g total)${servings > 1 ? ` · ${servings} servings` : ''}`
    : undefined;

  async function handleLogEstimate() {
    if (!estimate) return;
    const entry: MealEntry = {
      id: safeRandomId(),
      version: 1,
      dateKey: targetDateKey,
      eatenAt: eatenAtForDateKey(targetDateKey, todayDateKey),
      mealType,
      title: estimate.title,
      sourceType: 'gemini_paste',
      totalKcal: Math.round(computedTotals.kcal),
      proteinG: Math.round(computedTotals.proteinG * 10) / 10,
      carbsG: Math.round(computedTotals.carbsG * 10) / 10,
      fatG: Math.round(computedTotals.fatG * 10) / 10,
      details: computedDetails,
      components: components.map((c) => ({
        id: safeRandomId(),
        label: componentDisplayLabel(c),
        grams: c.estimatedGrams,
        unit: c.servingUnit ?? 'g',
        amount: c.estimatedGrams,
        kcal: c.kcal,
        proteinG: c.proteinG,
        carbsG: c.carbsG,
        fatG: c.fatG,
        details: c.details,
        source: c.source,
      })),
      notes: estimateNotes,
    };
    await logMealEntry(entry);
    const label = formatDateKeyShort(targetDateKey, todayDateKey);
    const suffix = targetDateKey !== todayDateKey ? ` for ${label}` : '';
    onNotify?.('success', `Added ${entry.title}${suffix}`, `+${entry.totalKcal} kcal`);
    onMealLogged(targetDateKey);
  }

  async function handleSaveAsMeal() {
    if (!estimate) return;
    const now = Date.now();
    await saveMealTemplate({
      id: safeRandomId(),
      name: estimate.title,
      defaultMealType: mealType,
      sourceType: 'gemini_paste',
      totalKcal: Math.round(computedTotals.kcal),
      proteinG: Math.round(computedTotals.proteinG * 10) / 10,
      carbsG: Math.round(computedTotals.carbsG * 10) / 10,
      fatG: Math.round(computedTotals.fatG * 10) / 10,
      details: computedDetails,
      components: components.map((c) => ({
        id: safeRandomId(),
        label: componentDisplayLabel(c),
        grams: c.estimatedGrams,
        unit: c.servingUnit ?? 'g',
        amount: c.estimatedGrams,
        kcal: c.kcal,
        proteinG: c.proteinG,
        carbsG: c.carbsG,
        fatG: c.fatG,
        details: c.details,
        source: c.source,
      })),
      yieldGrams: netFoodG > 0 ? Math.round(netFoodG * 10) / 10 : undefined,
      defaultServings: servings > 1 ? servings : 1,
      notes: estimateNotes,
      createdAt: now,
      updatedAt: now,
    });
    setSavedMealFeedback(true);
    setTimeout(() => setSavedMealFeedback(false), 2000);
    onNotify?.(
      'success',
      `Saved "${estimate.title}"`,
      servings > 1 ? `Added to Saved Meals (${servings} servings)` : 'Added to Saved Meals',
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden">
      {/* Compact 2-Step Segmented Switcher */}
      <div
        className="grid shrink-0 grid-cols-2 rounded-xl p-1 text-xs"
        style={{ background: 'var(--glass-pill-bg)', border: '1px solid var(--glass-divider)' }}
      >
        <button
          type="button"
          onClick={() => setStepTab('prompt')}
          className="rounded-lg py-2.5 font-medium transition"
          style={
            stepTab === 'prompt'
              ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
              : { color: 'var(--glass-muted)' }
          }
        >
          1. Meal Prompt
        </button>
        <button
          type="button"
          onClick={() => setStepTab('paste')}
          className="rounded-lg py-2.5 font-medium transition"
          style={
            stepTab === 'paste'
              ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
              : { color: 'var(--glass-muted)' }
          }
        >
          2. Paste &amp; Log {estimate ? `(${Math.round(computedTotals.kcal)} kcal)` : ''}
        </button>
      </div>

      {/* Step 1: Describe Meal & Optional Scale Weight */}
      {stepTab === 'prompt' && (
        <section className="glass-pane flex flex-1 min-h-0 flex-col space-y-2.5 overflow-hidden rounded-[16px] p-3.5">
          <div className="flex shrink-0 items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4" style={{ color: 'var(--ring-pro)' }} />
              <h2 className="text-sm font-semibold">Create Meal with AI</h2>
            </div>
            <span
              className="rounded-full px-2 py-0.5 text-[10px] font-medium"
              style={{
                background: 'var(--glass-pill-bg)',
                border: '1px solid var(--glass-divider)',
                color: grossG ? 'var(--ring-cal)' : 'var(--ring-pro)',
              }}
            >
              {grossG ? `Scale: ${grossG}g` : 'Portion breakdown'}
            </span>
          </div>

          <textarea
            rows={4}
            placeholder="Describe your meal or batch (e.g. 2 scrambled eggs, 2 slices sourdough toast with 1 tbsp butter, 1 cup berries — or Chipotle bowl on scale)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="glass-input shrink-0 min-h-[104px] w-full rounded-xl px-3.5 py-2.5 text-base leading-snug"
          />

          <div className="grid shrink-0 grid-cols-3 gap-2">
            <div>
              <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                Weight (g, opt.)
              </label>
              <div className="mt-1 flex gap-1">
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="Portions"
                  value={grossWeightInput}
                  onChange={(e) => setGrossWeightInput(sanitizeNumericInput(e.target.value))}
                  className="glass-input w-full min-w-0 rounded-xl px-2.5 py-1.5 font-mono text-xs"
                />
                {liveScaleWeightG !== null && liveScaleWeightG > 0 && (
                  <button
                    type="button"
                    title="Use live scale weight"
                    onClick={() => setGrossWeightInput(String(Math.round(liveScaleWeightG)))}
                    className="glass-btn shrink-0 rounded-xl px-2 py-1.5"
                    style={{ color: 'var(--ring-cal)' }}
                  >
                    <Scale className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div>
              <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                Container
              </label>
              <select
                value={selectedContainerId}
                onChange={(e) => setSelectedContainerId(e.target.value)}
                className="glass-input mt-1 w-full rounded-xl px-2 py-1.5 text-xs"
              >
                <option value="">{grossG ? 'Estimate tare' : 'None'}</option>
                {containers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.tareGrams}g)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                Servings
              </label>
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-label="Meal servings"
                placeholder="1"
                value={servingsInput}
                onChange={(e) => setServingsInput(sanitizeNumericInput(e.target.value))}
                className="glass-input mt-1 w-full rounded-xl px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void handleCopyAndOpenGemini();
                setStepTab('paste');
              }}
              className="glass-cta flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold"
            >
              {copiedPrompt ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {copiedPrompt ? 'Copied! Opening AI…' : 'Copy Prompt & Open AI'}
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setShowPromptPreview((v) => !v)}
              className="glass-btn rounded-xl px-4 py-2.5 text-sm font-medium"
            >
              {showPromptPreview ? 'Hide' : 'Preview'}
            </button>
          </div>

          {showPromptPreview && (
            <pre
              className="flex-1 min-h-0 overflow-auto whitespace-pre-wrap rounded-xl p-2.5 text-[11px]"
              style={{
                background: 'var(--glass-pill-bg)',
                border: '1px solid var(--glass-divider)',
                color: 'var(--glass-muted)',
              }}
            >
              {generatedPrompt}
            </pre>
          )}
        </section>
      )}

      {/* Step 2: Paste Gemini Response & Review Breakdown */}
      {stepTab === 'paste' && (
        <div className="flex flex-1 min-h-0 flex-col gap-2 overflow-hidden">
          <section
            className={`glass-pane shrink-0 rounded-[16px] ${
              estimate ? 'space-y-1.5 p-2' : 'space-y-2 p-3'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold">Paste AI JSON Output</h2>
              <button
                type="button"
                onClick={handlePasteFromClipboard}
                className={`glass-btn flex items-center gap-1.5 rounded-xl text-xs font-medium ${
                  estimate ? 'px-2.5 py-1.5' : 'px-3.5 py-2'
                }`}
              >
                <ClipboardPaste className="h-4 w-4" style={{ color: 'var(--ring-pro)' }} />
                Paste
              </button>
            </div>

            <textarea
              rows={estimate ? 1 : 4}
              placeholder="Paste AI JSON response here..."
              value={pastedText}
              onChange={(e) => applyParsedText(e.target.value)}
              className="glass-input w-full rounded-xl p-2 font-mono text-[11px]"
            />

            {parseError && (
              <div className="space-y-1.5 rounded-xl border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-300">
                <p>{parseError}</p>
                {repairPrompt && (
                  <button
                    type="button"
                    onClick={() => navigator.clipboard.writeText(repairPrompt)}
                    className="flex items-center gap-1.5 rounded-xl bg-rose-500/20 px-3 py-2 text-xs font-medium hover:bg-rose-500/30"
                  >
                    <Wrench className="h-3.5 w-3.5" />
                    Copy Repair Prompt
                  </button>
                )}
              </div>
            )}

            {warnings.length > 0 && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-300">
                {warnings.map((w, i) => (
                  <div key={i}>{w}</div>
                ))}
              </div>
            )}
          </section>

          {estimate && (
            <section className="glass-pane flex flex-1 min-h-0 flex-col gap-2 overflow-hidden rounded-[16px] p-3">
              <div className="flex shrink-0 items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold">{estimate.title}</h3>
                  <p className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                    Net {netFoodG}g • {estimate.kcalRangeLow}–{estimate.kcalRangeHigh} kcal
                  </p>
                  <p className="mt-0.5 font-mono text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                    P {Math.round(computedTotals.proteinG)}g · C {Math.round(computedTotals.carbsG)}g · F{' '}
                    {Math.round(computedTotals.fatG)}g
                  </p>
                </div>
                <div className="shrink-0">
                  <ConcentricRings
                    goals={goals}
                    base={todayTotals}
                    pending={computedTotals}
                    centerTop="Estimate"
                    centerBig={String(Math.round(computedTotals.kcal))}
                    centerBottom={`Net ${netFoodG}g`}
                    centerBottomTone="accent"
                    weighingMode
                    hideLegend
                    size={96}
                  />
                </div>
              </div>

              <div className="flex-1 min-h-0 space-y-2 overflow-y-auto pr-0.5">
                {/* Container Tare Deduction Slider (weight-anchored meals) */}
                {showTareSlider ? (
                  <div
                    className="rounded-xl p-2.5"
                    style={{
                      background: 'var(--glass-pill-bg)',
                      border: '1px solid var(--glass-divider)',
                    }}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span style={{ color: 'var(--glass-muted)' }}>
                        Tare ({estimate.container.label})
                      </span>
                      <span className="font-mono">
                        {estimate.grossWeightG}g − {tareG}g ={' '}
                        <strong style={{ color: 'var(--ring-cal)' }}>{netFoodG}g net</strong>
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.min(500, Math.max(0, estimate.grossWeightG - 10))}
                      value={tareG}
                      onChange={(e) => setTareG(Number(e.target.value))}
                      className="mt-1.5 w-full accent-emerald-500"
                    />
                  </div>
                ) : (
                  <div
                    className="flex items-center justify-between rounded-xl px-2.5 py-1.5 text-xs"
                    style={{
                      background: 'var(--glass-pill-bg)',
                      border: '1px solid var(--glass-divider)',
                      color: 'var(--glass-muted)',
                    }}
                  >
                    <span>
                      Portion breakdown • {components.length} item{components.length === 1 ? '' : 's'}
                      {servings > 1 ? ` • ${servings} srv` : ''}
                    </span>
                    <span className="font-mono" style={{ color: 'var(--ring-cal)' }}>
                      {Math.round(computedTotals.grams)}g total
                    </span>
                  </div>
                )}

                {/* Per-Component Sliders */}
                {components.map((c, idx) => {
                  const unitLabel = c.servingUnit === 'ml' ? 'ml' : 'g';
                  return (
                    <div
                      key={`${c.name}-${idx}`}
                      className="rounded-xl p-2"
                      style={{
                        background: 'var(--glass-pill-bg)',
                        border: '1px solid var(--glass-divider)',
                      }}
                    >
                      <div className="flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <span className="font-medium">{c.name}</span>
                          {c.portionLabel && (
                            <span
                              className="ml-1.5 text-[11px]"
                              style={{ color: 'var(--ring-pro)' }}
                            >
                              {c.portionLabel}
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono" style={{ color: 'var(--glass-muted)' }}>
                          {c.estimatedGrams}
                          {unitLabel} • {c.kcal} kcal
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-3">
                        <input
                          type="range"
                          min={0}
                          max={Math.max(250, c.estimatedGrams * 2)}
                          value={c.estimatedGrams}
                          onChange={(e) => handleComponentGramChange(idx, Number(e.target.value))}
                          className="flex-1 accent-sky-400"
                        />
                        <span
                          className="w-28 text-right font-mono text-[10px]"
                          style={{ color: 'var(--glass-muted)' }}
                        >
                          P{Math.round(c.proteinG)} C{Math.round(c.carbsG)} F{Math.round(c.fatG)}
                        </span>
                      </div>
                    </div>
                  );
                })}

                {hasAnyDetails(computedDetails) && (
                  <div
                    className="rounded-xl p-2.5"
                    style={{
                      background: 'var(--glass-pill-bg)',
                      border: '1px solid var(--glass-divider)',
                    }}
                  >
                    <DetailedNutrientsPanel details={computedDetails} compact />
                  </div>
                )}

                {estimate.assumptions.length > 0 && (
                  <div className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                    <span className="font-semibold" style={{ color: 'var(--glass-text)' }}>
                      Assumptions:{' '}
                    </span>
                    {estimate.assumptions.join(' • ')}
                  </div>
                )}

                {estimate.citations.length > 0 && (
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    {estimate.citations.map((url) => (
                      <a
                        key={url}
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        className="underline"
                        style={{ color: 'var(--ring-pro)' }}
                      >
                        {url}
                      </a>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5 pt-1">
                <select
                  value={mealType}
                  onChange={(e) => setMealType(e.target.value as MealType)}
                  className="glass-input rounded-xl px-2 py-2 text-xs"
                >
                  <option value="breakfast">Breakfast</option>
                  <option value="lunch">Lunch</option>
                  <option value="dinner">Dinner</option>
                  <option value="snack">Snack</option>
                </select>
                <input
                  type="date"
                  aria-label="AI meal date"
                  value={targetDateKey}
                  onChange={(e) => {
                    if (e.target.value) setTargetDateKey(e.target.value);
                  }}
                  className="glass-input rounded-xl px-2 py-2 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={handleSaveAsMeal}
                  title="Save to Saved Meals"
                  className="glass-btn flex shrink-0 items-center gap-1 rounded-xl px-3 py-2 text-xs font-medium"
                  style={{ color: 'var(--ring-pro)' }}
                >
                  <Bookmark className="h-4 w-4" />
                  {savedMealFeedback ? 'Saved!' : servings > 1 ? `Save (${servings} srv)` : 'Save'}
                </button>
                <button
                  type="button"
                  onClick={handleLogEstimate}
                  className="glass-cta flex-1 rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  Log {Math.round(computedTotals.kcal)} kcal
                </button>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
