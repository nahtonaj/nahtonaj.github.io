import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Barcode,
  Camera,
  Check,
  ClipboardPaste,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react';
import { cacheFoodItem, db, markFoodItemUsed, safeRandomId } from '../data/db';
import { normalizeBarcode } from '../domain/barcode';
import {
  type SearchSourceFilter,
  dedupeAndRankFoods,
  matchesSourceFilter,
} from '../domain/foodSearch';
import {
  buildSingleFoodGeminiPrompt,
  openGeminiPopup,
  parseGeminiFoodItemOutput,
} from '../domain/geminiEstimator';
import { checkMacroConsistency } from '../domain/macroRepair';
import { parseNumericInput, sanitizeNumericInput } from '../domain/numberInput';
import { NUTRIENT_FIELDS, hasAnyDetails } from '../domain/nutrients';
import { type RecentFoodEntry, extractRecentFoods } from '../domain/recentFoods';
import { isVirtualSavedMealFoodId, savedMealToFoodItem } from '../domain/savedMealPortion';
import {
  formatPortion,
  getFoodBaseUnit,
  normalizeNutritionToPer100,
  scaleNutritionFromPer100,
  toBaseAmount,
} from '../domain/units';
import type { BaseUnit, DetailedNutrients, FoodItem, PortionUnit } from '../domain/types';
import { useDbSyncRevision } from '../hooks/useDbSyncRevision';
import {
  lookupBarcodeOpenFoodFacts,
  searchRemoteFoodDatabases,
} from '../services/nutritionLookup';
import { BarcodeScannerModal } from './BarcodeScannerModal';

export type FoodPickerTab = 'search' | 'barcode' | 'gemini' | 'custom';
type CustomBasis = 'serving' | 'per100';

function convertCustomNumeric(raw: string, scale: number, decimals: 0 | 1 | 2): string {
  if (raw.trim() === '') return '';
  const n = parseNumericInput(raw);
  if (n === null) return raw;
  const mult = decimals === 0 ? 1 : decimals === 1 ? 10 : 100;
  return String(Math.round(n * scale * mult) / mult);
}

interface FoodPickerProps {
  grams: number;
  amount?: number;
  unit?: PortionUnit;
  hasExplicitAmount?: boolean;
  deltaGrams?: number;
  deltaDirection?: 'add' | 'remove';
  promptWeightGrams?: number;
  initialTab?: FoodPickerTab;
  initialQuery?: string;
  initialBarcode?: string;
  autoScanBarcode?: boolean;
  barcodeScanTrigger?: number;
  hideTabBar?: boolean;
  fullHeight?: boolean;
  usingScale?: boolean;
  onSelectFood: (
    food: FoodItem,
    gramsOverride?: number,
    meta?: { amount: number; unit: PortionUnit },
  ) => void | Promise<void>;
  onGramsChange?: (grams: number) => void;
  onAmountChange?: (amount: number, unit?: PortionUnit) => void;
  onCancel?: () => void;
}

export function FoodPicker({
  grams,
  amount,
  unit = 'g',
  hasExplicitAmount = true,
  deltaGrams,
  deltaDirection,
  promptWeightGrams,
  initialTab = 'search',
  initialQuery = '',
  initialBarcode,
  autoScanBarcode = false,
  barcodeScanTrigger = 0,
  hideTabBar = false,
  fullHeight = false,
  usingScale = false,
  onSelectFood,
  onGramsChange,
  onAmountChange,
  onCancel,
}: FoodPickerProps) {
  const showSuggestedServing = !usingScale && !deltaGrams;
  const dbSyncRev = useDbSyncRevision();
  const localFoods = useLiveQuery(() => db.foodItems.toArray(), [dbSyncRev]) ?? [];
  const savedMeals =
    useLiveQuery(() => db.savedMeals.orderBy('updatedAt').reverse().toArray(), [dbSyncRev]) ?? [];
  const recentMealEntries =
    useLiveQuery(
      () => db.mealEntries.orderBy('eatenAt').reverse().limit(150).toArray(),
      [dbSyncRev],
    ) ?? [];
  const activeAmount = typeof amount === 'number' && amount > 0 ? amount : grams;
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  useEffect(() => {
    const syncOnline = () => setIsOnline(navigator.onLine);
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    return () => {
      window.removeEventListener('online', syncOnline);
      window.removeEventListener('offline', syncOnline);
    };
  }, []);

  const [tab, setTab] = useState<FoodPickerTab>(initialTab);
  const [query, setQuery] = useState(initialQuery);
  const [sourceFilter, setSourceFilter] = useState<SearchSourceFilter | 'recent'>('all');
  const [remoteUsda, setRemoteUsda] = useState<FoodItem[]>([]);
  const [remoteOff, setRemoteOff] = useState<FoodItem[]>([]);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteWarnings, setRemoteWarnings] = useState<string[]>([]);

  const normalizedInitialBarcode = normalizeBarcode(initialBarcode) ?? '';
  const [barcodeInput, setBarcodeInput] = useState(normalizedInitialBarcode);
  const [pendingBarcode, setPendingBarcode] = useState(normalizedInitialBarcode);
  const [barcodeResult, setBarcodeResult] = useState<FoodItem[]>([]);
  const [barcodeLoading, setBarcodeLoading] = useState(false);
  const [barcodeError, setBarcodeError] = useState<string | null>(null);
  const [barcodeGramsOverride, setBarcodeGramsOverride] = useState<number | null>(null);
  const [showScanner, setShowScanner] = useState(
    Boolean(autoScanBarcode && initialTab === 'barcode'),
  );
  const selectingRef = useRef(false);
  const autoFilledFromLookupRef = useRef(false);

  useEffect(() => {
    setTab(initialTab);
    if (autoScanBarcode && initialTab === 'barcode') {
      setShowScanner(true);
    }
  }, [initialTab, autoScanBarcode, barcodeScanTrigger]);

  const [geminiQuery, setGeminiQuery] = useState(initialQuery);
  const [geminiBarcode, setGeminiBarcode] = useState(normalizedInitialBarcode);
  const [geminiRawText, setGeminiRawText] = useState('');
  const [geminiCopied, setGeminiCopied] = useState(false);
  const [geminiGramsOverride, setGeminiGramsOverride] = useState<number | null>(null);
  const [savedGeminiItem, setSavedGeminiItem] = useState<{ key: string; item: FoodItem } | null>(
    null,
  );
  const [persistedGeminiKey, setPersistedGeminiKey] = useState<string | null>(null);
  const lastSyncedGeminiKeyRef = useRef<string | null>(null);
  const lastSavedGeminiKeyRef = useRef<string | null>(null);

  const [customName, setCustomName] = useState('');
  const [customBarcode, setCustomBarcode] = useState(normalizedInitialBarcode);
  const [customBaseUnit, setCustomBaseUnit] = useState<BaseUnit>('g');

  useEffect(() => {
    const next = normalizeBarcode(initialBarcode) ?? '';
    if (!next) return;
    setBarcodeInput(next);
    setPendingBarcode(next);
    setGeminiBarcode(next);
    setCustomBarcode(next);
  }, [initialBarcode]);
  const [customServingGrams, setCustomServingGrams] = useState('');
  const [customServingLabel, setCustomServingLabel] = useState('');
  const [customBasis, setCustomBasis] = useState<CustomBasis>('serving');
  const [customKcal, setCustomKcal] = useState('');
  const [customP, setCustomP] = useState('');
  const [customC, setCustomC] = useState('');
  const [customF, setCustomF] = useState('');
  const [showCustomDetails, setShowCustomDetails] = useState(false);
  const [customDetails, setCustomDetails] = useState<Record<string, string>>({});

  // Live debounced semantic + multi-database remote search (USDA FDC + Open Food Facts)
  useEffect(() => {
    if (tab !== 'search') return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setRemoteUsda([]);
      setRemoteOff([]);
      setRemoteWarnings([]);
      setRemoteLoading(false);
      return;
    }
    if (!isOnline) {
      setRemoteUsda([]);
      setRemoteOff([]);
      setRemoteWarnings(['Offline — showing local & saved matches.']);
      setRemoteLoading(false);
      return;
    }

    let cancelled = false;
    setRemoteLoading(true);
    const timer = setTimeout(() => {
      searchRemoteFoodDatabases(trimmed)
        .then((res) => {
          if (cancelled) return;
          setRemoteUsda(res.usda);
          setRemoteOff(res.off);
          setRemoteWarnings(res.warnings);
        })
        .catch(() => {
          if (!cancelled) {
            setRemoteWarnings(['Remote databases unavailable; showing local & saved matches.']);
          }
        })
        .finally(() => {
          if (!cancelled) setRemoteLoading(false);
        });
    }, 380);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, tab, isOnline]);

  const allRecentFoods = useMemo(
    () => extractRecentFoods(recentMealEntries, localFoods, 200),
    [recentMealEntries, localFoods],
  );
  const recentFoods = useMemo(() => allRecentFoods.slice(0, 12), [allRecentFoods]);
  const recentFoodIds = useMemo(
    () => new Set(recentFoods.map((r) => r.food.id)),
    [recentFoods],
  );
  const recentById = useMemo(
    () => new Map(allRecentFoods.map((r) => [r.food.id, r])),
    [allRecentFoods],
  );
  const recencyById = useMemo(
    () => new Map(allRecentFoods.map((r) => [r.food.id, r.lastUsedAt])),
    [allRecentFoods],
  );

  const savedMealFoods = useMemo(() => {
    const out: FoodItem[] = [];
    for (const m of savedMeals) {
      const f = savedMealToFoodItem(m);
      if (f) out.push(f);
    }
    return out;
  }, [savedMeals]);

  const rankedAll = useMemo(() => {
    return dedupeAndRankFoods(query, [savedMealFoods, localFoods, remoteUsda, remoteOff], 50, {
      recencyById,
    });
  }, [query, savedMealFoods, localFoods, remoteUsda, remoteOff, recencyById]);

  const visibleRanked = useMemo(() => {
    if (sourceFilter === 'recent') {
      const list = allRecentFoods.map((r) => r.food);
      return dedupeAndRankFoods(query, [list], 20, { recencyById });
    }
    return rankedAll.filter((r) => matchesSourceFilter(r.food, sourceFilter)).slice(0, 35);
  }, [rankedAll, sourceFilter, allRecentFoods, query, recencyById]);

  const trimmedQuery = query.trim();
  const topScore = visibleRanked[0]?.score ?? 0;
  const shouldPromoteGemini =
    trimmedQuery.length >= 2 &&
    !remoteLoading &&
    (visibleRanked.length === 0 || topScore < 55);

  async function handleBarcodeLookup(code: string) {
    const clean = normalizeBarcode(code) ?? code.trim();
    if (!clean) return;
    setTab('barcode');
    setBarcodeInput(clean);
    setShowScanner(false);
    setBarcodeLoading(true);
    setBarcodeError(null);
    try {
      const { item } = await lookupBarcodeOpenFoodFacts(clean);
      if (!item) {
        if (autoFilledFromLookupRef.current) {
          autoFilledFromLookupRef.current = false;
          onAmountChange?.(0, 'g');
        }
        setBarcodeResult([]);
        setBarcodeGramsOverride(null);
        setPendingBarcode(clean);
        setBarcodeError(
          `No product found in local cache, Open Food Facts, or USDA FDC for barcode ${clean}.`,
        );
      } else {
        setPendingBarcode('');
        setBarcodeResult([item]);
        if (showSuggestedServing) {
          if (item.servingGrams && item.servingGrams > 0) {
            setBarcodeGramsOverride(item.servingGrams);
            const itemBaseUnit = getFoodBaseUnit(item);
            if (onAmountChange) {
              autoFilledFromLookupRef.current = true;
              onAmountChange(item.servingGrams, itemBaseUnit);
            } else {
              onGramsChange?.(item.servingGrams);
            }
          } else {
            if (autoFilledFromLookupRef.current) {
              autoFilledFromLookupRef.current = false;
              onAmountChange?.(0, 'g');
            }
            setBarcodeGramsOverride(null);
          }
        }
      }
    } catch (err) {
      setPendingBarcode(clean);
      setBarcodeError(err instanceof Error ? err.message : 'Barcode lookup failed');
    } finally {
      setBarcodeLoading(false);
    }
  }

  function openGeminiQuickAction(opts?: { query?: string; barcode?: string }) {
    const nextCode = normalizeBarcode(opts?.barcode ?? barcodeInput) ?? '';
    setGeminiQuery(opts?.query ?? trimmedQuery);
    setGeminiBarcode(nextCode);
    if (nextCode) {
      setPendingBarcode(nextCode);
    }
    setTab('gemini');
  }

  const geminiParse = useMemo(() => {
    if (!geminiRawText.trim()) return null;
    return parseGeminiFoodItemOutput(
      geminiRawText,
      geminiBarcode || pendingBarcode,
      deltaGrams ?? promptWeightGrams,
    );
  }, [geminiRawText, geminiBarcode, pendingBarcode, deltaGrams, promptWeightGrams]);

  useEffect(() => {
    if (!geminiParse || !geminiParse.ok) {
      lastSyncedGeminiKeyRef.current = null;
      lastSavedGeminiKeyRef.current = null;
      setSavedGeminiItem(null);
      setPersistedGeminiKey(null);
      setGeminiGramsOverride(null);
      return;
    }
    const targetBarcode =
      normalizeBarcode(geminiParse.item.barcode) ??
      normalizeBarcode(geminiBarcode) ??
      normalizeBarcode(pendingBarcode);
    const itemToSave: FoodItem = targetBarcode
      ? { ...geminiParse.item, barcode: targetBarcode }
      : geminiParse.item;
    const saveKey = `${itemToSave.name}|${itemToSave.barcode ?? ''}|${itemToSave.kcalPer100g}|${itemToSave.servingGrams ?? ''}|${itemToSave.baseUnit ?? ''}`;

    if (lastSavedGeminiKeyRef.current !== saveKey) {
      lastSavedGeminiKeyRef.current = saveKey;
      setSavedGeminiItem({ key: saveKey, item: itemToSave });
      void cacheFoodItem(itemToSave)
        .then(() => {
          setPersistedGeminiKey(saveKey);
          if (targetBarcode) {
            setPendingBarcode((curr) => (curr && curr === targetBarcode ? '' : curr));
          }
        })
        .catch(() => {
          lastSavedGeminiKeyRef.current = null;
        });
    }

    const syncKey = `${itemToSave.name}|${itemToSave.servingGrams ?? ''}|${itemToSave.kcalPer100g}|${itemToSave.baseUnit ?? ''}`;
    if (lastSyncedGeminiKeyRef.current === syncKey) return;
    lastSyncedGeminiKeyRef.current = syncKey;

    if (showSuggestedServing && itemToSave.servingGrams && itemToSave.servingGrams > 0) {
      setGeminiGramsOverride(itemToSave.servingGrams);
      const itemBaseUnit = getFoodBaseUnit(itemToSave);
      if (onAmountChange) {
        autoFilledFromLookupRef.current = true;
        onAmountChange(itemToSave.servingGrams, itemBaseUnit);
      } else {
        onGramsChange?.(itemToSave.servingGrams);
      }
    } else {
      setGeminiGramsOverride(null);
    }
  }, [geminiParse, geminiBarcode, pendingBarcode, showSuggestedServing, onAmountChange, onGramsChange]);

  async function handleCopyAndOpenGeminiPopup() {
    const prompt = buildSingleFoodGeminiPrompt({
      query: geminiQuery,
      barcode: geminiBarcode,
      deltaGrams: deltaGrams ?? promptWeightGrams,
      deltaDirection,
    });
    try {
      await navigator.clipboard.writeText(prompt);
      setGeminiCopied(true);
      setTimeout(() => setGeminiCopied(false), 2500);
    } catch {
      // Clipboard may be unavailable in non-secure contexts
    }
    openGeminiPopup();
  }

  async function handlePasteGeminiFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setGeminiRawText(text);
    } catch {
      // Clipboard read may require permission
    }
  }

  async function handleChooseFood(
    food: FoodItem,
    gramsOverride?: number,
    meta?: { amount: number; unit: PortionUnit },
  ) {
    if (selectingRef.current) return;
    selectingRef.current = true;
    const unlockTimer = setTimeout(() => {
      selectingRef.current = false;
    }, 1500);
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    const chosenUnit: PortionUnit =
      meta?.unit ?? (gramsOverride !== undefined ? getFoodBaseUnit(food) : unit);
    const chosenAmount: number =
      meta?.amount ?? (gramsOverride !== undefined ? gramsOverride : activeAmount);
    const resolvedBaseGrams =
      gramsOverride ?? toBaseAmount(chosenAmount, chosenUnit, food.servingGrams);
    const barcodeToLink =
      pendingBarcode && !isVirtualSavedMealFoodId(food.id)
        ? normalizeBarcode(pendingBarcode)
        : undefined;
    const resolvedFood: FoodItem = barcodeToLink
      ? { ...food, barcode: barcodeToLink }
      : food;
    if (barcodeToLink) {
      setPendingBarcode('');
    }
    try {
      // Never block UI selection on IndexedDB persistence (prevents permanent freezes if IDB stalls on mobile).
      if (!isVirtualSavedMealFoodId(resolvedFood.id)) {
        void markFoodItemUsed(resolvedFood, resolvedBaseGrams, chosenUnit, chosenAmount).catch(
          () => {},
        );
      }
      await onSelectFood(resolvedFood, resolvedBaseGrams, {
        amount: chosenAmount,
        unit: chosenUnit,
      });
    } finally {
      clearTimeout(unlockTimer);
      selectingRef.current = false;
    }
  }

  const parsedCustomSrv = parseNumericInput(customServingGrams);
  const customBasisAmount =
    customBasis === 'serving' && parsedCustomSrv && parsedCustomSrv > 0 ? parsedCustomSrv : 100;

  function handleSwitchCustomBasis(nextBasis: CustomBasis) {
    if (nextBasis === customBasis) return;
    if (parsedCustomSrv && parsedCustomSrv > 0 && Math.abs(parsedCustomSrv - 100) >= 0.01) {
      const toPer100 = nextBasis === 'per100';
      const scale = toPer100 ? 100 / parsedCustomSrv : parsedCustomSrv / 100;
      setCustomKcal((v) => convertCustomNumeric(v, scale, toPer100 ? 2 : 0));
      setCustomP((v) => convertCustomNumeric(v, scale, toPer100 ? 2 : 1));
      setCustomC((v) => convertCustomNumeric(v, scale, toPer100 ? 2 : 1));
      setCustomF((v) => convertCustomNumeric(v, scale, toPer100 ? 2 : 1));
      setCustomDetails((prev) => {
        const next: Record<string, string> = {};
        for (const [k, val] of Object.entries(prev)) {
          next[k] = convertCustomNumeric(val, scale, toPer100 ? 2 : 1);
        }
        return next;
      });
    }
    setCustomBasis(nextBasis);
  }

  async function handleCreateCustom() {
    if (!customName.trim()) return;

    const parsedDetails: DetailedNutrients = {};
    for (const field of NUTRIENT_FIELDS) {
      const raw = customDetails[field.key];
      if (raw !== undefined) {
        const num = parseNumericInput(raw);
        if (num !== null) {
          parsedDetails[field.key] = num;
        }
      }
    }

    const rawKcal = Math.max(0, parseNumericInput(customKcal) ?? 0);
    const rawP = Math.max(0, parseNumericInput(customP) ?? 0);
    const rawC = Math.max(0, parseNumericInput(customC) ?? 0);
    const rawF = Math.max(0, parseNumericInput(customF) ?? 0);
    const normalized = normalizeNutritionToPer100(
      {
        kcal: rawKcal,
        protein: rawP,
        carbs: rawC,
        fat: rawF,
        details: hasAnyDetails(parsedDetails) ? parsedDetails : undefined,
      },
      customBasisAmount,
    );
    const resolvedServingGrams =
      parsedCustomSrv && parsedCustomSrv > 0 ? Math.round(parsedCustomSrv * 10) / 10 : undefined;

    const resolvedBarcode =
      normalizeBarcode(customBarcode) ?? normalizeBarcode(pendingBarcode);
    const item: FoodItem = {
      id: `custom-${safeRandomId()}`,
      name: customName.trim(),
      category: 'Custom',
      kcalPer100g: normalized.kcalPer100g,
      protein100g: normalized.protein100g,
      carbs100g: normalized.carbs100g,
      fat100g: normalized.fat100g,
      ...(resolvedBarcode ? { barcode: resolvedBarcode } : {}),
      ...(resolvedServingGrams ? { servingGrams: resolvedServingGrams } : {}),
      ...(customServingLabel.trim() ? { servingLabel: customServingLabel.trim() } : {}),
      ...(customBaseUnit === 'ml' ? { baseUnit: 'ml' as const } : {}),
      macroWarning: checkMacroConsistency(
        normalized.kcalPer100g,
        normalized.protein100g,
        normalized.carbs100g,
        normalized.fat100g,
      ),
      details: normalized.details,
      source: 'custom',
    };
    let cacheTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        cacheFoodItem(item),
        new Promise<void>((resolve) => {
          cacheTimer = setTimeout(resolve, 300);
        }),
      ]);
    } catch {
      // Allow selection even if caching fails
    } finally {
      if (cacheTimer !== undefined) clearTimeout(cacheTimer);
    }

    let selectUnit: PortionUnit;
    let selectAmount: number;
    let selectGrams: number;
    if (typeof deltaGrams === 'number' && deltaGrams > 0) {
      selectUnit = customBaseUnit;
      selectAmount = deltaGrams;
      selectGrams = deltaGrams;
    } else if (
      showSuggestedServing &&
      item.servingGrams &&
      item.servingGrams > 0 &&
      (!hasExplicitAmount || customBaseUnit !== unit)
    ) {
      selectUnit = customBaseUnit;
      selectAmount = item.servingGrams;
      selectGrams = item.servingGrams;
    } else if (!hasExplicitAmount && showSuggestedServing) {
      selectUnit = customBaseUnit;
      selectAmount = 100;
      selectGrams = 100;
    } else {
      selectUnit = unit;
      selectAmount = activeAmount;
      selectGrams = toBaseAmount(activeAmount, unit, item.servingGrams);
    }

    await onSelectFood(item, selectGrams, { amount: selectAmount, unit: selectUnit });
    if (!isVirtualSavedMealFoodId(item.id)) {
      void markFoodItemUsed(item, selectGrams, selectUnit, selectAmount).catch(() => {});
    }
    setCustomName('');
    setCustomBarcode('');
    setPendingBarcode('');
    setCustomServingGrams('');
    setCustomServingLabel('');
    setCustomKcal('');
    setCustomP('');
    setCustomC('');
    setCustomF('');
    setCustomDetails({});
  }

  function renderRecentFoodRow(entry: RecentFoodEntry, matchReason?: string) {
    const f = entry.food;
    const baseUnit = getFoodBaseUnit(f);
    const lastUnit: PortionUnit = entry.lastUnit ?? baseUnit;
    const lastAmt = entry.lastAmount ?? entry.lastGrams ?? f.servingGrams ?? 0;
    const lastBaseG = lastAmt > 0 ? toBaseAmount(lastAmt, lastUnit, f.servingGrams) : 0;

    let tapUnit: PortionUnit;
    let tapAmount: number;
    let previewBaseG: number;
    if (typeof deltaGrams === 'number' && deltaGrams > 0) {
      tapUnit = baseUnit;
      tapAmount = deltaGrams;
      previewBaseG = deltaGrams;
    } else if (!hasExplicitAmount && showSuggestedServing) {
      if (lastAmt > 0) {
        tapUnit = lastUnit;
        tapAmount = lastAmt;
        previewBaseG = lastBaseG;
      } else if (f.servingGrams && f.servingGrams > 0) {
        tapUnit = baseUnit;
        tapAmount = f.servingGrams;
        previewBaseG = f.servingGrams;
      } else {
        tapUnit = baseUnit;
        tapAmount = 100;
        previewBaseG = 100;
      }
    } else {
      tapUnit = unit;
      tapAmount = activeAmount;
      previewBaseG = toBaseAmount(activeAmount, unit, f.servingGrams);
    }

    const factor = previewBaseG / 100;
    const scaledKcal = Math.round(f.kcalPer100g * factor);
    const scaledP = Math.round(f.protein100g * factor * 10) / 10;
    const scaledC = Math.round(f.carbs100g * factor * 10) / 10;
    const scaledF = Math.round(f.fat100g * factor * 10) / 10;

    const lastPortionLabel = lastAmt > 0 ? formatPortion(lastAmt, lastUnit) : '';
    const showQuickLastGrams =
      showSuggestedServing &&
      lastAmt > 0 &&
      (lastUnit !== tapUnit || Math.abs(lastBaseG - previewBaseG) >= 0.5);

    return (
      <div
        key={`recent-${f.id}`}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          void handleChooseFood(f, previewBaseG, { amount: tapAmount, unit: tapUnit });
        }}
        className="glass-btn flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3.5 py-3"
      >
        <button
          type="button"
          onClick={() => handleChooseFood(f, previewBaseG, { amount: tapAmount, unit: tapUnit })}
          className="min-w-0 flex-1 text-left"
        >
          <div className="truncate text-base font-semibold leading-snug">{f.name}</div>
          <div
            className="mt-1 flex flex-wrap items-center gap-1.5 text-xs"
            style={{ color: 'var(--glass-muted)' }}
          >
            <span
              className="rounded px-1.5 py-0.5 text-[10px] uppercase"
              style={{ background: 'var(--glass-pill-bg)' }}
            >
              {f.source === 'usda_fdc'
                ? 'USDA FDC'
                : f.source === 'openfoodfacts'
                  ? 'OFF'
                  : f.source === 'gemini'
                    ? 'AI'
                    : f.source}
            </span>
            <span>· per {formatPortion(tapAmount, tapUnit)}</span>
            {matchReason && (
              <span
                className="rounded px-1.5 py-0.5 text-[10px] capitalize"
                style={{
                  background: 'var(--glass-pill-bg)',
                  color: matchReason === 'semantic' ? 'var(--ring-pro)' : 'var(--ring-carb)',
                }}
              >
                {matchReason}
              </span>
            )}
          </div>
        </button>
        <div className="flex shrink-0 items-center gap-2.5">
          {showQuickLastGrams && (
            <button
              type="button"
              title={`Use previous portion (${lastPortionLabel})`}
              onClick={() =>
                handleChooseFood(f, lastBaseG, { amount: lastAmt, unit: lastUnit })
              }
              className="rounded-xl px-3 py-2 font-mono text-xs font-semibold transition"
              style={{
                background: 'var(--glass-cta-bg)',
                color: 'var(--glass-cta-text)',
              }}
            >
              Use {lastPortionLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => handleChooseFood(f, previewBaseG, { amount: tapAmount, unit: tapUnit })}
            className="text-right"
          >
            <div className="font-mono text-base font-bold" style={{ color: 'var(--ring-cal)' }}>
              {scaledKcal} kcal
            </div>
            <div className="font-mono text-xs" style={{ color: 'var(--glass-muted)' }}>
              P{scaledP} · C{scaledC} · F{scaledF}
            </div>
          </button>
        </div>
      </div>
    );
  }

  function renderFoodRow(f: FoodItem, matchReason?: string) {
    const baseUnit = getFoodBaseUnit(f);
    let tapUnit: PortionUnit;
    let tapAmount: number;
    let previewBaseG: number;
    if (typeof deltaGrams === 'number' && deltaGrams > 0) {
      tapUnit = baseUnit;
      tapAmount = deltaGrams;
      previewBaseG = deltaGrams;
    } else if (!hasExplicitAmount && showSuggestedServing) {
      if (f.servingGrams && f.servingGrams > 0) {
        tapUnit = baseUnit;
        tapAmount = f.servingGrams;
        previewBaseG = f.servingGrams;
      } else {
        tapUnit = baseUnit;
        tapAmount = 100;
        previewBaseG = 100;
      }
    } else {
      tapUnit = unit;
      tapAmount = activeAmount;
      previewBaseG = toBaseAmount(activeAmount, unit, f.servingGrams);
    }

    const factor = previewBaseG / 100;
    const scaledKcal = Math.round(f.kcalPer100g * factor);
    const scaledP = Math.round(f.protein100g * factor * 10) / 10;
    const scaledC = Math.round(f.carbs100g * factor * 10) / 10;
    const scaledF = Math.round(f.fat100g * factor * 10) / 10;
    const srvG = f.servingGrams;
    const showQuickServing =
      showSuggestedServing &&
      typeof srvG === 'number' &&
      srvG > 0 &&
      (baseUnit !== tapUnit || Math.abs(srvG - previewBaseG) >= 0.5);
    const srvLabel = showQuickServing ? formatPortion(srvG, baseUnit) : '';
    const isAutoServingPreview = Boolean(
      !hasExplicitAmount && showSuggestedServing && srvG && srvG > 0,
    );

    return (
      <div
        key={f.id}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          void handleChooseFood(f, previewBaseG, { amount: tapAmount, unit: tapUnit });
        }}
        className="glass-btn flex w-full cursor-pointer items-center gap-3 rounded-xl px-3.5 py-3"
      >
        <button
          type="button"
          onClick={() => handleChooseFood(f, previewBaseG, { amount: tapAmount, unit: tapUnit })}
          className="min-w-0 flex-1 text-left"
        >
          <div className="truncate text-base font-semibold leading-snug">{f.name}</div>
          <div
            className="mt-1 flex flex-wrap items-center gap-1.5 text-xs"
            style={{ color: 'var(--glass-muted)' }}
          >
            <span
              className="rounded px-1.5 py-0.5 text-[10px] uppercase"
              style={{ background: 'var(--glass-pill-bg)' }}
            >
              {isVirtualSavedMealFoodId(f.id)
                ? 'Saved Meal'
                : f.source === 'usda_fdc'
                  ? 'USDA FDC'
                  : f.source === 'openfoodfacts'
                    ? 'OFF'
                    : f.source === 'gemini'
                      ? 'AI'
                      : f.source}
            </span>
            {isAutoServingPreview && srvG ? (
              <span style={{ color: 'var(--ring-pro)' }}>
                · {f.servingLabel ?? formatPortion(srvG, baseUnit)}
              </span>
            ) : (
              <>
                <span>· per {formatPortion(tapAmount, tapUnit)}</span>
                {showSuggestedServing && (f.servingLabel || f.servingGrams) && (
                  <span style={{ color: 'var(--ring-pro)' }}>
                    · {f.servingLabel ?? `1 srv (${formatPortion(f.servingGrams ?? 100, baseUnit)})`}
                  </span>
                )}
              </>
            )}
            {(matchReason === 'semantic' || matchReason === 'fuzzy') && (
              <span
                className="rounded px-1.5 py-0.5 text-[10px] capitalize"
                style={{
                  background: 'var(--glass-pill-bg)',
                  color: matchReason === 'semantic' ? 'var(--ring-pro)' : 'var(--ring-carb)',
                }}
              >
                {matchReason}
              </span>
            )}
          </div>
          {f.macroWarning && (
            <div className="mt-1 flex items-center gap-1 text-xs text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{f.macroWarning}</span>
            </div>
          )}
        </button>
        <div className="flex shrink-0 items-center gap-2.5">
          {showQuickServing && srvG && (
            <button
              type="button"
              title={`Use 1 serving (${srvLabel})`}
              onClick={() => handleChooseFood(f, srvG, { amount: srvG, unit: baseUnit })}
              className="rounded-xl px-3 py-2 font-mono text-xs font-semibold transition"
              style={{
                background: 'var(--glass-cta-bg)',
                color: 'var(--glass-cta-text)',
              }}
            >
              1 srv ({srvLabel})
            </button>
          )}
          <button
            type="button"
            onClick={() => handleChooseFood(f, previewBaseG, { amount: tapAmount, unit: tapUnit })}
            className="text-right"
          >
            <div className="font-mono text-base font-bold" style={{ color: 'var(--ring-cal)' }}>
              {scaledKcal} kcal
            </div>
            <div className="font-mono text-xs" style={{ color: 'var(--glass-muted)' }}>
              P{scaledP} · C{scaledC} · F{scaledF}
            </div>
          </button>
        </div>
      </div>
    );
  }

  function renderGeminiQuickCard(prominent: boolean) {
    return (
      <button
        type="button"
        onClick={() => openGeminiQuickAction({ query: trimmedQuery })}
        className="flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left text-xs transition"
        style={{
          background: prominent ? 'var(--glass-pane-bg)' : 'transparent',
          border: '1px solid var(--glass-divider)',
          color: 'var(--ring-cal)',
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="h-4 w-4 shrink-0" style={{ color: 'var(--ring-pro)' }} />
          <span className="truncate font-medium">
            {prominent
              ? `Ask AI for "${trimmedQuery}"`
              : `Can't find it? Ask AI for "${trimmedQuery}"`}
          </span>
        </div>
        <span className="shrink-0 text-xs font-semibold">Estimate →</span>
      </button>
    );
  }

  return (
    <div
      className={
        fullHeight
          ? 'flex flex-1 min-h-0 flex-col gap-2.5 overflow-hidden rounded-xl p-2.5'
          : 'space-y-2.5 rounded-xl p-2.5'
      }
      style={{
        background: 'var(--glass-pill-bg)',
        border: '1px solid var(--glass-divider)',
      }}
    >
      {/* Unified 4-Tab Bar (pure large icon buttons) */}
      {!hideTabBar && (
        <div className="flex shrink-0 items-center gap-2">
          <div className="grid flex-1 grid-cols-4 gap-2">
            {(
              [
                ['search', 'Search', Search],
                ['barcode', 'Barcode', Barcode],
                ['gemini', 'Ask AI', Sparkles],
                ['custom', 'Custom', Plus],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                aria-label={label}
                title={label}
                onClick={() => {
                  setTab(id);
                  if (id === 'barcode') {
                    setShowScanner(true);
                  }
                }}
                className="flex min-h-[48px] items-center justify-center rounded-xl p-2.5 transition"
                style={
                  tab === id
                    ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                    : { background: 'var(--glass-btn-bg)', color: 'var(--glass-muted)' }
                }
              >
                <Icon className="h-6 w-6" />
              </button>
            ))}
          </div>

          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-xl px-3 py-3 text-xs font-medium"
              style={{ color: 'var(--glass-muted)' }}
            >
              Close
            </button>
          )}
        </div>
      )}

      {/* UNIFIED MULTI-DB SEMANTIC & FUZZY SEARCH */}
      {tab === 'search' && (
        <div className={fullHeight ? 'flex flex-1 min-h-0 flex-col gap-2 overflow-hidden' : 'space-y-2'}>
          {hideTabBar && tab !== initialTab && (
            <button
              type="button"
              onClick={() => setTab(initialTab)}
              className="self-start text-xs font-medium underline"
              style={{ color: 'var(--ring-pro)' }}
            >
              ← Back to {initialTab === 'barcode' ? 'Barcode' : initialTab}
            </button>
          )}
          {pendingBarcode && (
            <div
              className="flex shrink-0 items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs"
              style={{
                background: 'var(--glass-pane-bg)',
                border: '1px solid var(--glass-divider)',
                color: 'var(--ring-cal)',
              }}
            >
              <span className="truncate font-medium">
                Linking barcode #{pendingBarcode} — tap a food to save it
              </span>
              <button
                type="button"
                onClick={() => setPendingBarcode('')}
                className="shrink-0 font-medium underline"
                style={{ color: 'var(--glass-muted)' }}
              >
                Clear
              </button>
            </div>
          )}
          <div className="flex shrink-0 gap-1.5">
            <input
              type="text"
              placeholder="Search all DBs (fuzzy & semantic: chiken, pb, guac)..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="glass-input flex-1 rounded-xl px-3 py-2.5 text-sm"
            />
            <button
              type="button"
              title="Scan barcode with camera"
              onClick={() => setShowScanner(true)}
              className="glass-btn flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-medium"
              style={{ color: 'var(--ring-cal)' }}
            >
              <Camera className="h-4 w-4" />
              <span>Scan</span>
            </button>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap gap-1 text-[10px]">
              {(
                [
                  ...(recentFoods.length > 0 ? ([['recent', 'Recent']] as const) : []),
                  ['all', 'All DBs'],
                  ['meals', 'Meals'],
                  ['local', 'Local'],
                  ['usda_fdc', 'USDA'],
                  ['openfoodfacts', 'OFF'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSourceFilter(id)}
                  className="rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
                  style={
                    sourceFilter === id
                      ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                      : { background: 'var(--glass-btn-bg)', color: 'var(--glass-muted)' }
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            {remoteLoading && (
              <span
                className="flex items-center gap-1 text-[10px]"
                style={{ color: 'var(--ring-pro)' }}
              >
                <Loader2 className="h-3 w-3 animate-spin" />
                USDA &amp; OFF…
              </span>
            )}
          </div>

          {shouldPromoteGemini && <div className="shrink-0">{renderGeminiQuickCard(true)}</div>}

          {remoteWarnings.length > 0 && (
            <div className="shrink-0 text-[10px]" style={{ color: 'var(--glass-muted)' }}>
              {remoteWarnings[0]}
            </div>
          )}

          <div
            className={
              fullHeight
                ? 'flex-1 min-h-0 space-y-1.5 overflow-y-auto pr-0.5'
                : 'max-h-56 space-y-1.5 overflow-y-auto'
            }
          >
            {sourceFilter === 'recent' ? (
              visibleRanked.length === 0 ? (
                <div
                  className="rounded-xl p-2.5 text-center text-[11px]"
                  style={{ color: 'var(--glass-muted)' }}
                >
                  No recently used foods match &ldquo;{trimmedQuery}&rdquo;.
                </div>
              ) : (
                visibleRanked.map((r) => {
                  const recentEntry = recentById.get(r.food.id);
                  return recentEntry
                    ? renderRecentFoodRow(recentEntry, r.matchReason)
                    : renderFoodRow(r.food, r.matchReason);
                })
              )
            ) : trimmedQuery === '' && sourceFilter === 'all' && recentFoods.length > 0 ? (
              <>
                <div
                  className="flex items-center gap-1.5 px-1 pt-0.5 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--ring-cal)' }}
                >
                  <Clock className="h-3.5 w-3.5" />
                  <span>Recently Used ({recentFoods.length})</span>
                </div>
                {recentFoods.map((entry) => renderRecentFoodRow(entry))}
                <div
                  className="px-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--glass-muted)' }}
                >
                  All Foods
                </div>
                {visibleRanked
                  .filter((r) => !recentFoodIds.has(r.food.id))
                  .map((r) => renderFoodRow(r.food, r.matchReason))}
              </>
            ) : (
              <>
                {visibleRanked.map((r) => renderFoodRow(r.food, r.matchReason))}
                {visibleRanked.length === 0 && !remoteLoading && (
                  <div
                    className="rounded-xl p-2.5 text-center text-[11px]"
                    style={{ color: 'var(--glass-muted)' }}
                  >
                    {trimmedQuery
                      ? `No matches found across Local, Meals, USDA, or Open Food Facts for "${trimmedQuery}".`
                      : 'Type to search across all databases with typo & synonym matching.'}
                  </div>
                )}
              </>
            )}
            {trimmedQuery.length >= 2 && !shouldPromoteGemini && renderGeminiQuickCard(false)}
          </div>
        </div>
      )}

      {/* BARCODE TAB */}
      {tab === 'barcode' && (
        <div className={fullHeight ? 'flex flex-1 min-h-0 flex-col gap-2 overflow-hidden' : 'space-y-2'}>
          <div className="flex shrink-0 gap-1.5">
            <input
              type="text"
              inputMode="numeric"
              placeholder="Enter UPC / EAN barcode..."
              value={barcodeInput}
              onChange={(e) => setBarcodeInput(e.target.value)}
              className="glass-input flex-1 rounded-xl px-3 py-2.5 font-mono text-xs"
            />
            <button
              type="button"
              disabled={barcodeLoading}
              onClick={() => handleBarcodeLookup(barcodeInput)}
              className="glass-cta rounded-xl px-4 py-2.5 text-xs font-semibold"
            >
              {barcodeLoading ? '...' : 'Lookup'}
            </button>
            <button
              type="button"
              onClick={() => setShowScanner(true)}
              className="glass-btn flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-medium"
              style={{ color: 'var(--ring-cal)' }}
            >
              <Camera className="h-4 w-4" />
              Scan
            </button>
          </div>
          {barcodeError && (() => {
            const missingCode = normalizeBarcode(barcodeInput) ?? barcodeInput.trim();
            return (
              <div className="space-y-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-[11px] text-rose-300">
                <div>{barcodeError}</div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => openGeminiQuickAction({ query: '', barcode: missingCode })}
                    className="glass-btn flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium"
                    style={{ color: 'var(--ring-cal)' }}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Ask AI →
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingBarcode(missingCode);
                      setTab('search');
                    }}
                    className="glass-btn flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium"
                    style={{ color: 'var(--ring-pro)' }}
                  >
                    <Search className="h-3.5 w-3.5" />
                    Search &amp; Link →
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingBarcode(missingCode);
                      setCustomBarcode(missingCode);
                      setTab('custom');
                    }}
                    className="glass-btn flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium"
                    style={{ color: 'var(--glass-text)' }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Create Custom →
                  </button>
                </div>
              </div>
            );
          })()}
          {barcodeResult.length > 0 && (
            <div
              className={
                fullHeight
                  ? 'flex-1 min-h-0 space-y-2 overflow-y-auto pr-0.5'
                  : 'max-h-72 space-y-2 overflow-y-auto'
              }
            >
              {barcodeResult.map((f) => {
                const baseUnit = getFoodBaseUnit(f);
                const hasCustomParentControl = Boolean(onAmountChange || onGramsChange);
                const effectiveGrams =
                  typeof deltaGrams === 'number' && deltaGrams > 0
                    ? deltaGrams
                    : hasCustomParentControl
                      ? toBaseAmount(activeAmount, unit, f.servingGrams)
                      : barcodeGramsOverride ?? (showSuggestedServing ? f.servingGrams : undefined) ?? grams;
                const displayUnit: PortionUnit =
                  typeof deltaGrams === 'number' && deltaGrams > 0
                    ? baseUnit
                    : hasCustomParentControl
                      ? unit
                      : baseUnit;
                const displayAmt =
                  typeof deltaGrams === 'number' && deltaGrams > 0
                    ? deltaGrams
                    : hasCustomParentControl
                      ? activeAmount
                      : effectiveGrams;
                const factor = effectiveGrams / 100;
                const scaledKcal = Math.round(f.kcalPer100g * factor);
                const scaledP = Math.round(f.protein100g * factor * 10) / 10;
                const scaledC = Math.round(f.carbs100g * factor * 10) / 10;
                const scaledF = Math.round(f.fat100g * factor * 10) / 10;

                return (
                  <div
                    key={f.id}
                    className="space-y-2.5 rounded-xl p-3"
                    style={{
                      background: 'var(--glass-pane-bg)',
                      border: '1px solid var(--glass-divider)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold leading-snug">{f.name}</div>
                        <div
                          className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs"
                          style={{ color: f.servingGrams ? 'var(--ring-pro)' : 'var(--glass-muted)' }}
                        >
                          <span>
                            {f.servingGrams
                              ? `Serving: ${f.servingLabel ?? formatPortion(f.servingGrams, baseUnit)}`
                              : `No serving size in database — using ${formatPortion(displayAmt, displayUnit)}`}
                          </span>
                          {f.barcode && (
                            <span className="font-mono text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                              · #{f.barcode}
                            </span>
                          )}
                        </div>
                      </div>
                      <span
                        className="shrink-0 rounded px-1.5 py-0.5 text-[10px] uppercase"
                        style={{ background: 'var(--glass-pill-bg)', color: 'var(--glass-muted)' }}
                      >
                        {f.source === 'openfoodfacts'
                          ? 'OFF'
                          : f.source === 'usda_fdc'
                            ? 'USDA FDC'
                            : f.source === 'gemini'
                              ? 'AI'
                              : f.source}
                      </span>
                    </div>

                    {showSuggestedServing && f.servingGrams && f.servingGrams > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {[0.5, 1, 1.5, 2].map((mult) => {
                          const nextG = Math.round(f.servingGrams! * mult * 10) / 10;
                          const active = Math.abs(effectiveGrams - nextG) < 0.2;
                          return (
                            <button
                              key={mult}
                              type="button"
                              onClick={() => {
                                if (onAmountChange) {
                                  onAmountChange(nextG, baseUnit);
                                } else if (onGramsChange) {
                                  onGramsChange(nextG);
                                } else {
                                  setBarcodeGramsOverride(nextG);
                                }
                              }}
                              className="rounded-xl px-3 py-1.5 font-mono text-xs font-medium transition"
                              style={
                                active
                                  ? {
                                      background: 'var(--glass-cta-bg)',
                                      color: 'var(--glass-cta-text)',
                                    }
                                  : {
                                      background: 'var(--glass-btn-bg)',
                                      border: '1px solid var(--glass-divider)',
                                      color: 'var(--glass-text)',
                                    }
                              }
                            >
                              {mult} srv ({formatPortion(nextG, baseUnit)})
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div
                      className="flex items-center justify-between gap-2 rounded-xl px-3 py-2"
                      style={{
                        background: 'var(--glass-pill-bg)',
                        border: '1px solid var(--glass-divider)',
                      }}
                    >
                      <div>
                        <div
                          className="font-mono text-sm font-semibold"
                          style={{ color: 'var(--ring-cal)' }}
                        >
                          {scaledKcal} kcal ({formatPortion(displayAmt, displayUnit)})
                        </div>
                        <div className="font-mono text-xs" style={{ color: 'var(--glass-muted)' }}>
                          P {scaledP}g · C {scaledC}g · F {scaledF}g
                        </div>
                      </div>
                      <div
                        className="text-right font-mono text-[10px]"
                        style={{ color: 'var(--glass-muted)' }}
                      >
                        <div>
                          {f.kcalPer100g} /100{baseUnit}
                        </div>
                        <div>
                          P{f.protein100g} C{f.carbs100g} F{f.fat100g}
                        </div>
                      </div>
                    </div>

                    {f.macroWarning && (
                      <div className="flex items-center gap-1.5 text-[11px] text-amber-400">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>{f.macroWarning}</span>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        handleChooseFood(f, effectiveGrams, {
                          amount: displayAmt,
                          unit: displayUnit,
                        })
                      }
                      className="glass-cta w-full rounded-xl py-2.5 text-sm font-semibold"
                    >
                      Select {formatPortion(displayAmt, displayUnit)} ({scaledKcal} kcal)
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ASK GEMINI (POPUP) TAB */}
      {tab === 'gemini' && (
        <div
          className={
            fullHeight
              ? 'flex-1 min-h-0 space-y-2 overflow-y-auto pr-0.5'
              : 'space-y-2'
          }
        >
          {hideTabBar && tab !== initialTab && (
            <button
              type="button"
              onClick={() => setTab(initialTab)}
              className="text-xs font-medium underline"
              style={{ color: 'var(--ring-pro)' }}
            >
              ← Back to {initialTab === 'barcode' ? 'Barcode' : initialTab}
            </button>
          )}
          {typeof deltaGrams === 'number' && deltaGrams > 0 && (
            <div
              className="flex items-center justify-between rounded-lg px-2.5 py-1 text-[11px]"
              style={{
                background: 'var(--glass-pane-bg)',
                border: '1px solid var(--glass-divider)',
                color: 'var(--ring-cal)',
              }}
            >
              <span>Includes locked delta in prompt</span>
              <span className="font-mono font-semibold">
                {deltaDirection === 'remove' ? '−' : '+'}
                {deltaGrams}g
              </span>
            </div>
          )}

          <div className="space-y-2">
            <textarea
              rows={3}
              aria-label="Food or product name for AI"
              placeholder="Food / product name, brand, or meal details..."
              value={geminiQuery}
              onChange={(e) => setGeminiQuery(e.target.value)}
              className="glass-input min-h-[88px] w-full resize-none rounded-xl px-3.5 py-2.5 text-base leading-snug"
            />
            <div className="flex gap-1.5">
              <input
                type="text"
                inputMode="numeric"
                placeholder="Barcode (optional)"
                value={geminiBarcode}
                onChange={(e) => setGeminiBarcode(e.target.value)}
                className="glass-input min-w-0 flex-1 rounded-xl px-3 py-2.5 font-mono text-sm"
              />
              <button
                type="button"
                title="Scan barcode"
                onClick={() => setShowScanner(true)}
                className="glass-btn rounded-xl px-3.5 py-2.5"
                style={{ color: 'var(--ring-cal)' }}
              >
                <Camera className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={handleCopyAndOpenGeminiPopup}
              className="glass-cta flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-3 text-sm font-semibold"
            >
              {geminiCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {geminiCopied ? 'Prompt Copied! Opening AI…' : 'Copy Prompt & Open AI'}
              <ExternalLink className="h-3.5 w-3.5 opacity-80" />
            </button>
            <button
              type="button"
              onClick={handlePasteGeminiFromClipboard}
              className="glass-btn flex items-center gap-1.5 rounded-xl px-3.5 py-3 text-sm font-medium"
            >
              <ClipboardPaste className="h-4 w-4" />
              Paste
            </button>
          </div>

          <textarea
            rows={4}
            placeholder="Paste AI JSON response here..."
            value={geminiRawText}
            onChange={(e) => setGeminiRawText(e.target.value)}
            className="glass-input w-full rounded-xl p-2.5 font-mono text-xs"
          />

          {geminiParse && !geminiParse.ok && (
            <div className="space-y-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] text-rose-300">
              <div>{geminiParse.error}</div>
              <button
                type="button"
                onClick={() => navigator.clipboard.writeText(geminiParse.repairPrompt).catch(() => {})}
                className="glass-btn rounded-lg px-3 py-1.5 text-xs font-medium"
              >
                Copy Repair Prompt
              </button>
            </div>
          )}

          {geminiParse && geminiParse.ok && (() => {
            const currentTargetBarcode =
              normalizeBarcode(geminiParse.item.barcode) ??
              normalizeBarcode(geminiBarcode) ??
              normalizeBarcode(pendingBarcode);
            const currentSaveKey = `${geminiParse.item.name}|${currentTargetBarcode ?? ''}|${geminiParse.item.kcalPer100g}|${geminiParse.item.servingGrams ?? ''}|${geminiParse.item.baseUnit ?? ''}`;
            const item =
              savedGeminiItem?.key === currentSaveKey
                ? savedGeminiItem.item
                : currentTargetBarcode
                  ? { ...geminiParse.item, barcode: currentTargetBarcode }
                  : geminiParse.item;
            const isPersisted = persistedGeminiKey === currentSaveKey;
            const itemBaseUnit = getFoodBaseUnit(item);
            const hasCustomParentControl = Boolean(onAmountChange || onGramsChange);
            const effectiveGrams =
              typeof deltaGrams === 'number' && deltaGrams > 0
                ? deltaGrams
                : hasCustomParentControl
                  ? toBaseAmount(activeAmount, unit, item.servingGrams)
                  : geminiGramsOverride ?? (showSuggestedServing ? item.servingGrams : undefined) ?? grams;
            const displayUnit: PortionUnit =
              typeof deltaGrams === 'number' && deltaGrams > 0
                ? itemBaseUnit
                : hasCustomParentControl
                  ? unit
                  : itemBaseUnit;
            const displayAmt =
              typeof deltaGrams === 'number' && deltaGrams > 0
                ? deltaGrams
                : hasCustomParentControl
                  ? activeAmount
                  : effectiveGrams;
            const factor = effectiveGrams / 100;
            const scaledKcal = Math.round(item.kcalPer100g * factor);
            const scaledP = Math.round(item.protein100g * factor * 10) / 10;
            const scaledC = Math.round(item.carbs100g * factor * 10) / 10;
            const scaledF = Math.round(item.fat100g * factor * 10) / 10;

            return (
              <div
                className="space-y-2.5 rounded-xl p-3"
                style={{
                  background: 'var(--glass-pane-bg)',
                  border: '1px solid var(--glass-divider)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold leading-snug">{item.name}</div>
                    {item.servingGrams && (
                      <div className="mt-0.5 text-xs" style={{ color: 'var(--ring-pro)' }}>
                        Standard portion:{' '}
                        {item.servingLabel ?? formatPortion(item.servingGrams, itemBaseUnit)}
                      </div>
                    )}
                    <div className="mt-0.5 font-mono text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                      {item.kcalPer100g} kcal/100{itemBaseUnit} · P{item.protein100g} C
                      {item.carbs100g} F{item.fat100g}
                      {item.barcode ? ` · #${item.barcode}` : ''}
                    </div>
                    {isPersisted && (
                      <div
                        className="mt-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium"
                        style={{
                          background: 'var(--glass-pill-bg)',
                          color: 'var(--ring-pro)',
                        }}
                      >
                        <Check className="h-3 w-3" />
                        <span>
                          Saved to Food DB{item.barcode ? ` · #${item.barcode}` : ''}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {showSuggestedServing && item.servingGrams && item.servingGrams > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {[0.5, 1, 1.5, 2].map((mult) => {
                      const nextG = Math.round(item.servingGrams! * mult * 10) / 10;
                      const active = Math.abs(effectiveGrams - nextG) < 0.2;
                      return (
                        <button
                          key={mult}
                          type="button"
                          onClick={() => {
                            if (onAmountChange) {
                              onAmountChange(nextG, itemBaseUnit);
                            } else if (onGramsChange) {
                              onGramsChange(nextG);
                            } else {
                              setGeminiGramsOverride(nextG);
                            }
                          }}
                          className="rounded-xl px-3 py-1.5 font-mono text-xs font-medium transition"
                          style={
                            active
                              ? {
                                  background: 'var(--glass-cta-bg)',
                                  color: 'var(--glass-cta-text)',
                                }
                              : {
                                  background: 'var(--glass-btn-bg)',
                                  border: '1px solid var(--glass-divider)',
                                  color: 'var(--glass-text)',
                                }
                          }
                        >
                          {mult} srv ({formatPortion(nextG, itemBaseUnit)})
                        </button>
                      );
                    })}
                  </div>
                )}

                <div
                  className="flex items-center justify-between gap-2 rounded-xl px-3 py-2"
                  style={{
                    background: 'var(--glass-pill-bg)',
                    border: '1px solid var(--glass-divider)',
                  }}
                >
                  <div>
                    <div
                      className="font-mono text-sm font-semibold"
                      style={{ color: 'var(--ring-cal)' }}
                    >
                      {scaledKcal} kcal ({formatPortion(displayAmt, displayUnit)})
                    </div>
                    <div className="font-mono text-xs" style={{ color: 'var(--glass-muted)' }}>
                      P {scaledP}g · C {scaledC}g · F {scaledF}g
                    </div>
                  </div>
                  <div
                    className="text-right font-mono text-[10px]"
                    style={{ color: 'var(--glass-muted)' }}
                  >
                    <div>
                      {item.kcalPer100g} /100{itemBaseUnit}
                    </div>
                    <div>
                      P{item.protein100g} C{item.carbs100g} F{item.fat100g}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    handleChooseFood(item, effectiveGrams, {
                      amount: displayAmt,
                      unit: displayUnit,
                    })
                  }
                  className="glass-cta w-full rounded-xl py-2.5 text-sm font-semibold"
                >
                  Save &amp; Select {formatPortion(displayAmt, displayUnit)} ({scaledKcal} kcal)
                </button>
              </div>
            );
          })()}
        </div>
      )}

      {/* CUSTOM FOOD TAB */}
      {tab === 'custom' && (() => {
        const rawCKcal = Math.max(0, parseNumericInput(customKcal) ?? 0);
        const rawCP = Math.max(0, parseNumericInput(customP) ?? 0);
        const rawCC = Math.max(0, parseNumericInput(customC) ?? 0);
        const rawCF = Math.max(0, parseNumericInput(customF) ?? 0);
        const hasCustomMacro = rawCKcal > 0 || rawCP > 0 || rawCC > 0 || rawCF > 0;
        const showCustomConv =
          Boolean(parsedCustomSrv && parsedCustomSrv > 0 && Math.abs(parsedCustomSrv - 100) >= 0.1) &&
          hasCustomMacro;
        const customNormPreview =
          showCustomConv && customBasis === 'serving' && parsedCustomSrv
            ? normalizeNutritionToPer100(
                { kcal: rawCKcal, protein: rawCP, carbs: rawCC, fat: rawCF },
                parsedCustomSrv,
              )
            : null;
        const customScaledPreview =
          showCustomConv && customBasis === 'per100' && parsedCustomSrv
            ? scaleNutritionFromPer100(
                {
                  kcalPer100g: rawCKcal,
                  protein100g: rawCP,
                  carbs100g: rawCC,
                  fat100g: rawCF,
                },
                parsedCustomSrv,
              )
            : null;

        return (
          <div
            className={
              fullHeight
                ? 'flex-1 min-h-0 space-y-2 overflow-y-auto pr-0.5'
                : 'space-y-2'
            }
          >
            {hideTabBar && tab !== initialTab && (
              <button
                type="button"
                onClick={() => setTab(initialTab)}
                className="text-xs font-medium underline"
                style={{ color: 'var(--ring-pro)' }}
              >
                ← Back to {initialTab === 'barcode' ? 'Barcode' : initialTab}
              </button>
            )}
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                placeholder="Custom food name"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                className="glass-input min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-xs"
              />
              <div
                className="inline-flex shrink-0 rounded-lg p-0.5 text-[11px]"
                style={{ background: 'var(--glass-btn-bg)' }}
              >
                {(['g', 'ml'] as const).map((u) => (
                  <button
                    key={u}
                    type="button"
                    aria-label={u === 'g' ? 'Custom unit grams' : 'Custom unit milliliters'}
                    onClick={() => setCustomBaseUnit(u)}
                    className="rounded-md px-2 py-1 font-mono font-medium"
                    style={
                      customBaseUnit === u
                        ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                        : { color: 'var(--glass-muted)' }
                    }
                  >
                    {u}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder={`Serving size (${customBaseUnit})`}
                value={customServingGrams}
                onChange={(e) => setCustomServingGrams(sanitizeNumericInput(e.target.value))}
                className="glass-input rounded-lg px-2.5 py-1.5 font-mono text-xs"
              />
              <input
                type="text"
                placeholder="Serving label (e.g. 1 bar, 1 scoop)"
                value={customServingLabel}
                onChange={(e) => setCustomServingLabel(e.target.value)}
                className="glass-input rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>

            <input
              type="text"
              inputMode="numeric"
              placeholder="Barcode (optional)"
              value={customBarcode}
              onChange={(e) => setCustomBarcode(e.target.value)}
              className="glass-input w-full rounded-lg px-2.5 py-1.5 font-mono text-xs"
            />

            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span style={{ color: 'var(--glass-muted)' }}>Values entered</span>
              <div
                className="inline-flex rounded-lg p-0.5"
                style={{ background: 'var(--glass-btn-bg)' }}
              >
                <button
                  type="button"
                  onClick={() => handleSwitchCustomBasis('serving')}
                  className="rounded-md px-2 py-1 font-mono font-medium transition"
                  style={
                    customBasis === 'serving'
                      ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                      : { color: 'var(--glass-muted)' }
                  }
                >
                  Per serving ({parsedCustomSrv && parsedCustomSrv > 0 ? parsedCustomSrv : 100}
                  {customBaseUnit})
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchCustomBasis('per100')}
                  className="rounded-md px-2 py-1 font-mono font-medium transition"
                  style={
                    customBasis === 'per100'
                      ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                      : { color: 'var(--glass-muted)' }
                  }
                >
                  Per 100{customBaseUnit}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder={`kcal/${customBasisAmount}${customBaseUnit}`}
                value={customKcal}
                onChange={(e) => setCustomKcal(sanitizeNumericInput(e.target.value))}
                className="glass-input rounded-lg px-2 py-1 font-mono text-xs"
              />
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder={`P/${customBasisAmount}${customBaseUnit}`}
                value={customP}
                onChange={(e) => setCustomP(sanitizeNumericInput(e.target.value))}
                className="glass-input rounded-lg px-2 py-1 font-mono text-xs"
              />
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder={`C/${customBasisAmount}${customBaseUnit}`}
                value={customC}
                onChange={(e) => setCustomC(sanitizeNumericInput(e.target.value))}
                className="glass-input rounded-lg px-2 py-1 font-mono text-xs"
              />
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder={`F/${customBasisAmount}${customBaseUnit}`}
                value={customF}
                onChange={(e) => setCustomF(sanitizeNumericInput(e.target.value))}
                className="glass-input rounded-lg px-2 py-1 font-mono text-xs"
              />
            </div>

            {customNormPreview && (
              <div className="font-mono text-[10px]" style={{ color: 'var(--glass-muted)' }}>
                Normalized: {Math.round(customNormPreview.kcalPer100g * 10) / 10} kcal/100
                {customBaseUnit} · P{Math.round(customNormPreview.protein100g * 10) / 10} C
                {Math.round(customNormPreview.carbs100g * 10) / 10} F
                {Math.round(customNormPreview.fat100g * 10) / 10}
              </div>
            )}
            {customScaledPreview && parsedCustomSrv && (
              <div className="font-mono text-[10px]" style={{ color: 'var(--ring-pro)' }}>
                Per serving ({parsedCustomSrv}
                {customBaseUnit}): {customScaledPreview.kcal} kcal · P{customScaledPreview.protein}g C
                {customScaledPreview.carbs}g F{customScaledPreview.fat}g
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowCustomDetails((v) => !v)}
              className="text-[11px] underline"
              style={{ color: 'var(--ring-pro)' }}
            >
              {showCustomDetails
                ? `Hide Fiber, Fats & Vitamins (per ${customBasisAmount}${customBaseUnit})`
                : `+ Add Fiber, Fats, Minerals & Vitamins (per ${customBasisAmount}${customBaseUnit})`}
            </button>

            {showCustomDetails && (
              <div
                className="grid grid-cols-3 gap-1.5 rounded-lg p-2"
                style={{ border: '1px solid var(--glass-divider)' }}
              >
                {NUTRIENT_FIELDS.map((field) => (
                  <input
                    key={field.key}
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder={`${field.shortLabel} (${field.unit})`}
                    value={customDetails[field.key] ?? ''}
                    onChange={(e) =>
                      setCustomDetails((prev) => ({
                        ...prev,
                        [field.key]: sanitizeNumericInput(e.target.value),
                      }))
                    }
                    className="glass-input rounded px-2 py-1 font-mono text-[10px]"
                  />
                ))}
              </div>
            )}

            <button
              type="button"
              disabled={!customName.trim()}
              onClick={() => void handleCreateCustom()}
              className="glass-cta w-full rounded-xl py-2.5 text-sm font-semibold disabled:opacity-50"
            >
              Save Custom Food &amp; Select
            </button>
          </div>
        );
      })()}

      {showScanner && (
        <BarcodeScannerModal
          onDetected={handleBarcodeLookup}
          onClose={() => setShowScanner(false)}
        />
      )}
    </div>
  );
}
