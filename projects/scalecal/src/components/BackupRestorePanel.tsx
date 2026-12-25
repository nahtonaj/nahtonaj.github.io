import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, ClipboardPaste, Copy, Download, Upload } from 'lucide-react';
import type { AppNotifyFn } from '../App';
import {
  type BackupImportMode,
  DEFAULT_GOALS,
  db,
  exportFullBackup,
  getLocalDateKey,
  importScaleCalData,
} from '../data/db';
import { exportEntriesToCsv, parseNutritionImport } from '../domain/vesyncImport';
import { useDbSyncRevision } from '../hooks/useDbSyncRevision';

interface BackupRestorePanelProps {
  compact?: boolean;
  onNotify?: AppNotifyFn;
  onImported?: () => void;
}

export function BackupRestorePanel({
  compact = false,
  onNotify,
  onImported,
}: BackupRestorePanelProps) {
  const dbSyncRev = useDbSyncRevision();
  const allEntries = useLiveQuery(() => db.mealEntries.toArray(), [dbSyncRev]) ?? [];
  const savedMeals = useLiveQuery(() => db.savedMeals.toArray(), [dbSyncRev]) ?? [];
  const foodItems = useLiveQuery(() => db.foodItems.toArray(), [dbSyncRev]) ?? [];
  const containers = useLiveQuery(() => db.containers.toArray(), [dbSyncRev]) ?? [];
  const goals = useLiveQuery(() => db.dailyGoals.get('default'), [dbSyncRev]) ?? DEFAULT_GOALS;

  const [importText, setImportText] = useState('');
  const [importMode, setImportMode] = useState<BackupImportMode>('merge');
  const [copiedBackup, setCopiedBackup] = useState(false);
  const [importing, setImporting] = useState(false);
  const [localNotice, setLocalNotice] = useState<string | null>(null);

  const parsedImport = useMemo(() => {
    if (!importText.trim()) return null;
    return parseNutritionImport(importText);
  }, [importText]);

  function notify(kind: 'success' | 'info' | 'error', title: string, detail?: string) {
    if (onNotify) {
      onNotify(kind, title, detail);
    } else {
      setLocalNotice(detail ? `${title} — ${detail}` : title);
      setTimeout(() => setLocalNotice(null), 4000);
    }
  }

  function downloadFile(filename: string, mime: string, content: string) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleExportJson() {
    const payload = await exportFullBackup();
    const json = JSON.stringify(payload, null, 2);
    downloadFile(`scalecal-backup-${getLocalDateKey()}.json`, 'application/json', json);
    notify(
      'success',
      'Exported full JSON backup',
      `${payload.mealEntries.length} meals, ${payload.savedMeals.length} saved, ${payload.foodItems.length} foods, ${payload.containers.length} containers`,
    );
  }

  async function handleCopyJson() {
    try {
      const payload = await exportFullBackup();
      const json = JSON.stringify(payload, null, 2);
      await navigator.clipboard.writeText(json);
      setCopiedBackup(true);
      setTimeout(() => setCopiedBackup(false), 2000);
      notify('success', 'Copied full backup JSON to clipboard');
    } catch {
      notify('error', 'Clipboard copy blocked', 'Use Export Full JSON to download the file.');
    }
  }

  function handleExportCsv() {
    const csv = exportEntriesToCsv(allEntries);
    downloadFile(`scalecal-nutrition-${getLocalDateKey()}.csv`, 'text/csv', csv);
    notify('success', `Exported ${allEntries.length} meal(s) as CSV`);
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setImportText(text);
    e.target.value = '';
  }

  async function handlePasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setImportText(text);
    } catch {
      notify('error', 'Clipboard read blocked', 'Paste JSON or CSV directly into the box below.');
    }
  }

  async function handleCommitImport() {
    if (!parsedImport || !parsedImport.ok || importing) return;
    setImporting(true);
    try {
      const mode: BackupImportMode = parsedImport.isScaleCalBackup ? importMode : 'merge';
      const summary = await importScaleCalData(
        {
          entries: parsedImport.entries,
          savedMeals: parsedImport.savedMeals,
          foodItems: parsedImport.foodItems,
          containers: parsedImport.containers,
          healthSyncOutbox: parsedImport.healthSyncOutbox,
          dailyGoals: parsedImport.dailyGoals,
          settings: parsedImport.settings,
          isScaleCalBackup: parsedImport.isScaleCalBackup,
        },
        mode,
      );
      setImportText('');
      const parts = [
        `${summary.mealEntries} meal(s)`,
        `${summary.savedMeals} saved`,
        `${summary.foodItems} food(s)`,
      ];
      if (summary.containers > 0) parts.push(`${summary.containers} container(s)`);
      if (summary.healthSyncOutbox > 0) parts.push(`${summary.healthSyncOutbox} sync item(s)`);
      if (summary.goalsRestored) parts.push('targets');
      if (summary.settingsRestored) parts.push('configs');
      notify(
        'success',
        mode === 'replace' ? 'Restored backup (replaced local data)' : 'Imported data',
        parts.join(', '),
      );
      onImported?.();
    } catch (err) {
      notify(
        'error',
        'Import failed',
        err instanceof Error ? err.message : 'Unable to save imported data.',
      );
    } finally {
      setImporting(false);
    }
  }

  const previewSummary =
    parsedImport && parsedImport.ok
      ? [
          `${parsedImport.entries.length} meal(s)`,
          `${parsedImport.savedMeals.length} saved`,
          `${parsedImport.foodItems.length} food(s)`,
          parsedImport.containers.length > 0
            ? `${parsedImport.containers.length} container(s)`
            : null,
          parsedImport.healthSyncOutbox.length > 0
            ? `${parsedImport.healthSyncOutbox.length} sync`
            : null,
          parsedImport.dailyGoals
            ? `targets (${parsedImport.dailyGoals.calories} kcal)`
            : null,
          parsedImport.settings ? 'all configs' : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '';

  return (
    <div
      className={
        compact
          ? 'space-y-2.5'
          : 'flex flex-1 min-h-0 flex-col gap-2 overflow-hidden'
      }
    >
      {localNotice && (
        <div
          className="glass-pane shrink-0 rounded-xl px-3 py-1.5 text-xs"
          style={{ color: 'var(--ring-cal)' }}
        >
          {localNotice}
        </div>
      )}

      {/* Export Backup Section */}
      <section className="glass-pane shrink-0 space-y-2 rounded-[16px] p-3">
        <div>
          <h2 className="text-xs font-semibold">Export Backup</h2>
          <p className="mt-0.5 font-mono text-[11px]" style={{ color: 'var(--glass-muted)' }}>
            {allEntries.length} meals · {savedMeals.length} saved · {foodItems.length} foods ·{' '}
            {containers.length} containers · targets ({goals.calories} kcal · P{goals.proteinG} C
            {goals.carbsG} F{goals.fatG}) · all configs
          </p>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => void handleExportJson()}
            className="glass-cta flex items-center justify-center gap-1 rounded-xl px-2 py-2 text-[11px] font-semibold"
          >
            <Download className="h-3.5 w-3.5 shrink-0" />
            <span>Export Full JSON</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopyJson()}
            className="glass-btn flex items-center justify-center gap-1 rounded-xl px-2 py-2 text-[11px] font-medium"
          >
            {copiedBackup ? (
              <Check className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ring-cal)' }} />
            ) : (
              <Copy className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ring-pro)' }} />
            )}
            <span>{copiedBackup ? 'Copied!' : 'Copy JSON'}</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="glass-btn flex items-center justify-center gap-1 rounded-xl px-2 py-2 text-[11px] font-medium"
          >
            <Download className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ring-cal)' }} />
            <span>Export CSV ({allEntries.length})</span>
          </button>
        </div>
      </section>

      {/* Import / Restore Section */}
      <section
        className={`glass-pane rounded-[16px] p-3 ${
          compact ? 'space-y-2' : 'flex flex-1 min-h-0 flex-col gap-2 overflow-hidden'
        }`}
      >
        <div className="shrink-0">
          <h2 className="text-xs font-semibold">Import / Restore Data</h2>
          <p className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--glass-muted)' }}>
            Supports <strong style={{ color: 'var(--glass-text)' }}>ScaleCal Full JSON</strong>{' '}
            (meals, saved meals, foods, containers, sync queue, targets, theme &amp; all configs) or
            VeSync / Health Connect CSV/JSON.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <label className="glass-btn flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium">
            <Upload className="h-3.5 w-3.5" style={{ color: 'var(--ring-pro)' }} />
            <span>Choose JSON / CSV File</span>
            <input
              type="file"
              accept=".json,.csv,.txt"
              onChange={handleFileSelect}
              className="hidden"
            />
          </label>
          <button
            type="button"
            onClick={() => void handlePasteFromClipboard()}
            className="glass-btn flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-medium"
          >
            <ClipboardPaste className="h-3.5 w-3.5" style={{ color: 'var(--ring-cal)' }} />
            <span>Paste</span>
          </button>
          {importText && (
            <button
              type="button"
              onClick={() => setImportText('')}
              className="ml-auto px-2 py-1 text-xs"
              style={{ color: 'var(--glass-muted)' }}
            >
              Clear
            </button>
          )}
        </div>

        <textarea
          rows={compact ? 3 : 4}
          placeholder="Paste ScaleCal backup JSON or VeSync / Health Connect CSV here..."
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
          className={`glass-input w-full rounded-xl p-2.5 font-mono text-[11px] ${
            compact ? 'resize-y' : 'flex-1 min-h-[64px] resize-none'
          }`}
        />

        {parsedImport && !parsedImport.ok && (
          <div className="shrink-0 rounded-xl border border-rose-500/30 bg-rose-500/10 p-2 text-xs text-rose-300">
            {parsedImport.error}
          </div>
        )}

        {parsedImport && parsedImport.ok && (
          <div
            className="shrink-0 space-y-2 rounded-xl p-2.5 text-xs"
            style={{
              background: 'var(--glass-pill-bg)',
              border: '1px solid var(--glass-divider)',
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold" style={{ color: 'var(--ring-cal)' }}>
                  {parsedImport.formatLabel}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--glass-muted)' }}>
                  {previewSummary}
                  {parsedImport.skippedRows > 0
                    ? ` · ${parsedImport.skippedRows} skipped`
                    : ''}
                </div>
              </div>
              <button
                type="button"
                disabled={importing}
                onClick={() => void handleCommitImport()}
                className="glass-cta shrink-0 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-60"
              >
                {importing ? 'Importing…' : 'Import Now'}
              </button>
            </div>

            {parsedImport.isScaleCalBackup && (
              <div className="flex items-center gap-1.5 text-[11px]">
                <span style={{ color: 'var(--glass-muted)' }}>Mode:</span>
                <div
                  className="inline-flex rounded-lg p-0.5"
                  style={{ background: 'var(--glass-input-bg)' }}
                >
                  <button
                    type="button"
                    onClick={() => setImportMode('merge')}
                    className="rounded-md px-2.5 py-1 font-medium transition"
                    style={
                      importMode === 'merge'
                        ? { background: 'var(--glass-cta-bg)', color: 'var(--glass-cta-text)' }
                        : { color: 'var(--glass-muted)' }
                    }
                  >
                    Merge
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportMode('replace')}
                    className="rounded-md px-2.5 py-1 font-medium transition"
                    style={
                      importMode === 'replace'
                        ? { background: '#e11d48', color: '#ffffff' }
                        : { color: 'var(--glass-muted)' }
                    }
                  >
                    Replace All
                  </button>
                </div>
                {importMode === 'replace' && (
                  <span className="truncate text-rose-300">Overwrites local data</span>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
