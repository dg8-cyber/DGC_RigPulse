import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  CheckSquare,
  ChevronRight,
  File,
  Folder,
  FolderOpen,
  HardDrive,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { usePersonalOffReason } from '../lib/account';
import { cn } from '../lib/cn';
import { ApiRequestError, apiGet, apiPost } from '../lib/api';
import { formatBytes, formatRelativeDate, freeSpaceTone } from '../lib/format';
import { getPcChecksSnapshot, recordPcCheckResult } from '../lib/pcChecks';
import type {
  CleanerScanResult,
  CleanerTarget,
  StorageAnalysisResult,
  StorageOverview,
} from '../types/rigpulse';
import { PersonalOffNote } from './AccountNotice';

type CleanerTab = 'caches' | 'storage';
type CategoryFilter = 'all' | 'system' | 'gpu' | 'browser' | 'dev';

const CATEGORY_FILTERS: Array<{ id: CategoryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'system', label: 'Windows System' },
  { id: 'gpu', label: 'Graphics Cache' },
  { id: 'browser', label: 'Browsers' },
  { id: 'dev', label: 'Developer Tools' },
];

interface TargetCleanOutcome {
  id: string;
  name: string;
  ok: boolean;
  error?: string | null;
  warning?: string | null;
  remaining?: number | null;
  accessDeniedCount?: number;
  bytesFreed: number;
  filesDeleted: number;
  skipped: number;
}

interface CleanOutcome {
  totalBytesFreed: number;
  totalFilesDeleted: number;
  totalSkipped: number;
  outcomes?: TargetCleanOutcome[];
}

function reconcileAdminSelection(
  prev: Set<string>,
  targets: CleanerTarget[],
  isAdmin: boolean
): Set<string> | null {
  let changed = false;
  const next = new Set(prev);
  for (const t of targets) {
    if (!t.requiresAdmin) continue;
    if (
      isAdmin &&
      t.ok !== false &&
      !t.blockedReason &&
      t.risk === 'safe' &&
      t.bytes > 0 &&
      !next.has(t.id)
    ) {
      next.add(t.id);
      changed = true;
    } else if (!isAdmin && next.has(t.id)) {
      next.delete(t.id);
      changed = true;
    }
  }
  return changed ? next : null;
}

function buildPathBreadcrumbs(fullPath: string): Array<{ label: string; path: string }> {
  const normalized = fullPath.replace(/\//g, '\\').replace(/\\+$/, '');
  const match = normalized.match(/^([A-Za-z]:)(?:\\(.*))?$/);
  if (!match) {
    return [{ label: fullPath, path: fullPath }];
  }
  const drive = `${match[1].toUpperCase()}\\`;
  const rest = match[2] ? match[2].split('\\').filter(Boolean) : [];
  const crumbs: Array<{ label: string; path: string }> = [{ label: drive, path: drive }];
  let acc = drive;
  for (const part of rest) {
    acc = acc.endsWith('\\') ? `${acc}${part}` : `${acc}\\${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

const FREE_SPACE_BAR = {
  emerald: 'bg-emerald-accent',
  amber: 'bg-amber-accent',
  coral: 'bg-coral-accent',
} as const;

const FREE_SPACE_TEXT = {
  emerald: 'text-emerald-strong dark:text-emerald-accent',
  amber: 'text-amber-strong dark:text-amber-accent',
  coral: 'text-coral-accent',
} as const;

export function CleanerView({
  isAdmin,
  initialTab = 'caches',
}: {
  isAdmin: boolean;
  initialTab?: CleanerTab;
}) {
  const personalOffReason = usePersonalOffReason();
  const [activeTab, setActiveTab] = useState<CleanerTab>(initialTab);

  // Cache cleaner state (hydrate from Overview PC check when already scanned)
  const initialJunk = getPcChecksSnapshot().answers.junk;
  const [scanState, setScanState] = useState<
    | { status: 'loading' }
    | { status: 'error'; error: string }
    | { status: 'ready'; data: CleanerScanResult }
  >(() => (initialJunk ? { status: 'ready', data: initialJunk } : { status: 'loading' }));

  const [filter, setFilter] = useState<CategoryFilter>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => {
    const defaults = new Set<string>();
    if (initialJunk) {
      for (const t of initialJunk.targets) {
        if (
          t.ok !== false &&
          !t.blockedReason &&
          t.risk === 'safe' &&
          t.bytes > 0 &&
          (!t.requiresAdmin || isAdmin)
        ) {
          defaults.add(t.id);
        }
      }
    }
    return defaults;
  });
  const [showPaths, setShowPaths] = useState(false);
  const [showEmptyTargets, setShowEmptyTargets] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [lastOutcome, setLastOutcome] = useState<CleanOutcome | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Disk Space Explorer state (read-only)
  const [storageOverview, setStorageOverview] = useState<StorageOverview | null>(null);
  const [storageOverviewLoading, setStorageOverviewLoading] = useState(false);
  const [storageOverviewError, setStorageOverviewError] = useState<string | null>(null);
  const [storageAnalysis, setStorageAnalysis] = useState<StorageAnalysisResult | null>(null);
  const [storageAnalyzingPath, setStorageAnalyzingPath] = useState<string | null>(null);
  const [storageAnalyzeError, setStorageAnalyzeError] = useState<string | null>(null);
  const [storageFailedPath, setStorageFailedPath] = useState<string | null>(null);
  const [explorerBanner, setExplorerBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null
  );

  const isAdminRef = useRef(isAdmin);
  isAdminRef.current = isAdmin;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const scanSeqRef = useRef(0);
  const scanAbortRef = useRef<AbortController | null>(null);
  const scanAttemptedRef = useRef(Boolean(initialJunk));
  const scanCompletedRef = useRef(Boolean(initialJunk));
  const storageOverviewSeqRef = useRef(0);
  const storageOverviewAbortRef = useRef<AbortController | null>(null);
  const storageAnalyzeAbortRef = useRef<AbortController | null>(null);
  const storageAnalyzeSeqRef = useRef(0);
  const cleaningRef = useRef(false);
  const mountedRef = useRef(true);

  const runScan = useCallback(async (signal?: AbortSignal) => {
    let effectiveSignal = signal;
    if (!effectiveSignal) {
      scanAbortRef.current?.abort();
      const controller = new AbortController();
      scanAbortRef.current = controller;
      effectiveSignal = controller.signal;
    }
    const seq = ++scanSeqRef.current;
    setScanState({ status: 'loading' });
    setConfirming(false);
    setActionError(null);
    try {
      const data = await apiGet<CleanerScanResult & { ok: true }>('/api/cleaner/scan', effectiveSignal);
      if (effectiveSignal.aborted || !mountedRef.current || seq !== scanSeqRef.current) return;
      scanCompletedRef.current = true;
      setScanState({ status: 'ready', data });
      recordPcCheckResult('cleaner', { junk: data });
      // Auto-select safe, non-zero, non-blocked targets
      const defaults = new Set<string>();
      for (const t of data.targets) {
        if (
          t.ok !== false &&
          !t.blockedReason &&
          t.risk === 'safe' &&
          t.bytes > 0 &&
          (!t.requiresAdmin || isAdminRef.current)
        ) {
          defaults.add(t.id);
        }
      }
      setSelectedIds(defaults);
    } catch (err) {
      if (effectiveSignal.aborted || !mountedRef.current || seq !== scanSeqRef.current) return;
      scanCompletedRef.current = true;
      setScanState({
        status: 'error',
        error: err instanceof Error ? err.message : 'Cache scan failed.',
      });
    }
  }, []);

  const runStorageAnalyze = useCallback(async (targetPath: string) => {
    storageAnalyzeAbortRef.current?.abort();
    const controller = new AbortController();
    storageAnalyzeAbortRef.current = controller;
    const seq = ++storageAnalyzeSeqRef.current;
    setStorageAnalyzingPath(targetPath);
    setStorageAnalyzeError(null);
    setStorageFailedPath(null);
    setExplorerBanner(null);
    try {
      const res = await apiGet<StorageAnalysisResult>(
        `/api/storage/analyze?path=${encodeURIComponent(targetPath)}`,
        controller.signal
      );
      if (controller.signal.aborted || !mountedRef.current || seq !== storageAnalyzeSeqRef.current) {
        return;
      }
      setStorageAnalysis(res);
      setStorageAnalyzeError(null);
      setStorageFailedPath(null);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current || seq !== storageAnalyzeSeqRef.current) {
        return;
      }
      setStorageFailedPath(targetPath);
      setStorageAnalyzeError(
        err instanceof Error ? err.message : `Failed to inspect ${targetPath}.`
      );
    } finally {
      if (mountedRef.current && seq === storageAnalyzeSeqRef.current) {
        setStorageAnalyzingPath(null);
      }
    }
  }, []);

  const loadStorageOverview = useCallback(
    async (autoAnalyzeFirst = false) => {
      storageOverviewAbortRef.current?.abort();
      const controller = new AbortController();
      storageOverviewAbortRef.current = controller;
      const seq = ++storageOverviewSeqRef.current;
      setStorageOverviewLoading(true);
      setStorageOverviewError(null);
      try {
        const res = await apiGet<StorageOverview>('/api/storage/overview', controller.signal);
        if (controller.signal.aborted || !mountedRef.current || seq !== storageOverviewSeqRef.current) return;
        setStorageOverview(res);
        setStorageOverviewError(null);
        if (autoAnalyzeFirst) {
          const defaultShortcut =
            res.shortcuts.find((s) => s.id === 'user-profile') ??
            res.shortcuts[0] ??
            null;
          const initialPath = defaultShortcut?.path ?? res.drives[0]?.rootPath ?? null;
          if (initialPath) {
            void runStorageAnalyze(initialPath);
          }
        }
      } catch (err) {
        if (controller.signal.aborted || !mountedRef.current || seq !== storageOverviewSeqRef.current) return;
        setStorageOverviewError(
          err instanceof Error ? err.message : 'Failed to load local drives and storage overview.'
        );
      } finally {
        if (mountedRef.current && seq === storageOverviewSeqRef.current) {
          setStorageOverviewLoading(false);
        }
      }
    },
    [runStorageAnalyze]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (!scanCompletedRef.current) {
        scanAttemptedRef.current = false;
      }
      scanAbortRef.current?.abort();
      storageOverviewAbortRef.current?.abort();
      storageAnalyzeAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (activeTab === 'caches' && !scanAttemptedRef.current) {
      scanAttemptedRef.current = true;
      void runScan();
    }
  }, [activeTab, runScan]);

  useEffect(() => {
    if (
      activeTab === 'storage' &&
      !storageOverview &&
      !storageOverviewLoading &&
      !storageOverviewError
    ) {
      void loadStorageOverview(true);
    }
  }, [activeTab, storageOverview, storageOverviewLoading, storageOverviewError, loadStorageOverview]);

  // Update admin-gated default selections when privilege state settles without re-scanning disk
  useEffect(() => {
    if (scanState.status !== 'ready') return;
    const next = reconcileAdminSelection(selectedIdsRef.current, scanState.data.targets, isAdmin);
    if (!next) return;
    setSelectedIds(next);
    setConfirming(false);
  }, [isAdmin, scanState]);

  function toggleTarget(id: string) {
    if (cleaning || cleaningRef.current) return;
    setConfirming(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleClean() {
    if (selectedIds.size === 0 || cleaning || cleaningRef.current) return;
    cleaningRef.current = true;
    setCleaning(true);
    setActionError(null);
    setLastOutcome(null);
    try {
      const res = await apiPost<CleanOutcome & { ok: true }>('/api/cleaner/clean', {
        targetIds: Array.from(selectedIds),
      });
      if (!mountedRef.current) return;
      setLastOutcome(res);
      setConfirming(false);
      await runScan();
    } catch (err) {
      if (!mountedRef.current) return;
      if (
        err instanceof ApiRequestError &&
        err.payload &&
        Array.isArray(err.payload.outcomes)
      ) {
        const payload = err.payload;
        setLastOutcome({
          totalBytesFreed: Number(payload.totalBytesFreed) || 0,
          totalFilesDeleted: Number(payload.totalFilesDeleted) || 0,
          totalSkipped: Number(payload.totalSkipped) || 0,
          outcomes: payload.outcomes as TargetCleanOutcome[],
        });
        setConfirming(false);
        await runScan();
      } else {
        setActionError(err instanceof Error ? err.message : 'Cleanup failed.');
      }
    } finally {
      cleaningRef.current = false;
      if (mountedRef.current) setCleaning(false);
    }
  }

  function handleStopStorageScan() {
    storageAnalyzeAbortRef.current?.abort();
    storageAnalyzeSeqRef.current += 1;
    setStorageAnalyzingPath(null);
  }

  async function handleOpenExplorer(targetPath: string, selectFile = false) {
    setExplorerBanner(null);
    try {
      await apiPost<{ ok: true; openedPath: string }>('/api/storage/open-explorer', {
        path: targetPath,
        selectFile,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setExplorerBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not open File Explorer.',
      });
    }
  }

  const targets = scanState.status === 'ready' ? scanState.data.targets : [];
  const filtered =
    filter === 'all' ? targets : targets.filter((t) => t.category === filter);

  const isTargetCleanable = (t: CleanerTarget) =>
    t.ok !== false && !t.blockedReason && t.exists && t.bytes > 0 && !(t.requiresAdmin && !isAdmin);

  const activeTargets = filtered.filter((t) => t.ok === false || (t.exists && t.bytes > 0));
  const emptyTargets = filtered.filter((t) => t.ok !== false && (!t.exists || t.bytes === 0));
  // "Review first" items are only cleaned when someone picks them one by one.
  const safeVisible = filtered.filter((t) => isTargetCleanable(t) && t.risk === 'safe');
  const allSafeSelected = safeVisible.length > 0 && safeVisible.every((t) => selectedIds.has(t.id));

  function handleSelectToggleAll() {
    if (cleaning || cleaningRef.current) return;
    setConfirming(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSafeSelected) {
        for (const t of filtered) next.delete(t.id);
      } else {
        for (const t of safeVisible) next.add(t.id);
      }
      return next;
    });
  }

  const selectedBytes = targets
    .filter((t) => selectedIds.has(t.id))
    .reduce((sum, t) => sum + t.bytes, 0);
  const visibleSelectedCount = filtered.filter((t) => selectedIds.has(t.id)).length;
  const hiddenSelectedCount = Math.max(0, selectedIds.size - visibleSelectedCount);

  const breadcrumbs = useMemo(() => {
    const activePath = storageAnalyzingPath || storageAnalysis?.rootPath;
    return activePath ? buildPathBreadcrumbs(activePath) : [];
  }, [storageAnalyzingPath, storageAnalysis?.rootPath]);

  return (
    <div className="flex flex-col gap-6">
      {/* Header & Summary Card */}
      <section className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-6 sm:flex-row sm:items-center">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
            {activeTab === 'caches' ? 'Smart Deep Cleaner' : 'Disk Space Explorer'}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            {activeTab === 'caches'
              ? 'Preview before deleting. Only safe temporary files and app caches are included—never passwords, cookies, logins, or personal folders.'
              : 'Read-only storage breakdown. See which folders and files use the most space and open them in File Explorer—this view never deletes anything.'}
          </p>
        </div>

        {activeTab === 'caches' ? (
          <div className="flex shrink-0 items-center gap-4">
            <div className="shrink-0 text-right">
              <div className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                Reclaimable Found
              </div>
              <div className="whitespace-nowrap font-display text-2xl font-bold text-ink numeric-kpi">
                {scanState.status === 'ready'
                  ? formatBytes(scanState.data.totalReclaimableBytes)
                  : '—'}
              </div>
            </div>
            <button
              type="button"
              disabled={scanState.status === 'loading' || cleaning}
              onClick={() => {
                setLastOutcome(null);
                void runScan();
              }}
              className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-border bg-elevated px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-50"
            >
              <RefreshCw size={14} className={cn(scanState.status === 'loading' && 'animate-spin')} />
              Rescan
            </button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-4">
            <div className="shrink-0 text-right">
              <div className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                Measured Folder
              </div>
              <div className="whitespace-nowrap font-display text-2xl font-bold text-ink numeric-kpi">
                {storageAnalysis ? formatBytes(storageAnalysis.totalBytes) : '—'}
              </div>
            </div>
            <button
              type="button"
              disabled={storageOverviewLoading || Boolean(storageAnalyzingPath)}
              onClick={() => {
                void loadStorageOverview(false);
                const refreshTarget = storageAnalysis?.rootPath ?? storageFailedPath;
                if (refreshTarget) {
                  void runStorageAnalyze(refreshTarget);
                }
              }}
              className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-border bg-elevated px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-50"
            >
              <RefreshCw
                size={14}
                className={cn((storageOverviewLoading || Boolean(storageAnalyzingPath)) && 'animate-spin')}
              />
              Refresh
            </button>
          </div>
        )}
      </section>

      {/* Primary Sub-Navigation */}
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setActiveTab('caches')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors',
            activeTab === 'caches'
              ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
              : 'border border-border bg-card text-ink-secondary hover:text-ink'
          )}
        >
          <Trash2 size={14} />
          Cache Cleaner
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('storage')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors',
            activeTab === 'storage'
              ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
              : 'border border-border bg-card text-ink-secondary hover:text-ink'
          )}
        >
          <HardDrive size={14} />
          Disk Space Explorer
        </button>
      </div>

      <PersonalOffNote>
        {activeTab === 'caches'
          ? `Personal temporary files, browser and app caches, and the Recycle Bin are not shown ${personalOffReason}.`
          : `Shortcuts to personal folders are not shown ${personalOffReason}. You can still open any folder from its drive.`}
      </PersonalOffNote>

      {activeTab === 'caches' ? (
        <>
          {lastOutcome &&
            (() => {
              const outcomes = lastOutcome.outcomes ?? [];
              const failedOutcomes = outcomes.filter((o) => !o.ok);
              const warningOutcomes = outcomes.filter((o) => o.ok && Boolean(o.warning));
              const hasIssues = failedOutcomes.length > 0 || warningOutcomes.length > 0;
              return (
                <div
                  role="status"
                  className={cn(
                    'flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium',
                    hasIssues
                      ? 'border-amber-accent/40 bg-amber-accent/10 text-ink'
                      : 'border-emerald-accent/30 bg-emerald-accent/10 text-emerald-strong dark:text-emerald-accent'
                  )}
                >
                  <div className="min-w-0">
                    <div>
                      {hasIssues ? 'Cleanup finished with warnings: freed ' : 'Cleanup finished: freed '}
                      <span className="font-mono font-bold numeric-table">
                        {formatBytes(lastOutcome.totalBytesFreed)}
                      </span>{' '}
                      ({lastOutcome.totalFilesDeleted.toLocaleString()} files removed,{' '}
                      {lastOutcome.totalSkipped.toLocaleString()} recent or in-use skipped).
                    </div>
                    {failedOutcomes.length > 0 && (
                      <ul className="mt-2 space-y-1 text-xs text-coral-accent">
                        {failedOutcomes.map((o) => (
                          <li key={o.id}>
                            <strong>{o.name}:</strong>{' '}
                            {o.error
                              ? o.warning
                                ? `${o.error} (${o.warning})`
                                : o.error
                              : o.warning || 'Target could not be cleaned.'}
                          </li>
                        ))}
                      </ul>
                    )}
                    {warningOutcomes.length > 0 && (
                      <ul className="mt-2 space-y-1 text-xs text-amber-strong dark:text-amber-accent">
                        {warningOutcomes.map((o) => (
                          <li key={o.id}>
                            <strong>{o.name}:</strong> {o.warning}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setLastOutcome(null)}
                    className="shrink-0 text-xs font-semibold text-ink-secondary hover:text-ink"
                  >
                    Dismiss
                  </button>
                </div>
              );
            })()}

          {actionError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
            >
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="shrink-0 text-xs font-semibold text-ink-secondary hover:text-ink"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Filter pills + Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {/* While personal features are off, everything that is left is in one category */}
              {(personalOffReason ? [] : CATEGORY_FILTERS).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={cn(
                    'rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors',
                    filter === tab.id
                      ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                      : 'border border-border bg-card text-ink-secondary hover:text-ink'
                  )}
                >
                  {tab.label}
                </button>
              ))}
              {safeVisible.length > 0 && (
                <button
                  type="button"
                  onClick={handleSelectToggleAll}
                  className="ml-1 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
                >
                  {allSafeSelected ? 'Clear Selection' : 'Select Safe Items'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowPaths((v) => !v)}
                className="rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
              >
                {showPaths ? 'Hide Folders' : 'Show Folders'}
              </button>
            </div>

            <div className="flex items-center gap-2.5">
              {hiddenSelectedCount > 0 && (
                <span className="font-mono text-xs text-ink-secondary numeric-table">
                  +{hiddenSelectedCount} hidden by filter
                </span>
              )}

              {!confirming ? (
                <button
                  type="button"
                  disabled={selectedIds.size === 0 || cleaning || scanState.status !== 'ready'}
                  onClick={() => setConfirming(true)}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-emerald-accent dark:text-anchor"
                >
                  <Trash2 size={14} />
                  {selectedIds.size > 0
                    ? `Clean Selected (${formatBytes(selectedBytes)})`
                    : 'Clean Selected'}
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-ink-secondary">This can&apos;t be undone.</span>
                  <button
                    type="button"
                    disabled={cleaning}
                    onClick={() => void handleClean()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-coral-strong px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    <ShieldAlert size={14} />
                    {cleaning ? 'Cleaning...' : 'Confirm Delete'}
                  </button>
                  <button
                    type="button"
                    disabled={cleaning}
                    onClick={() => setConfirming(false)}
                    className="rounded-xl border border-border bg-card px-3 py-2 text-xs font-semibold text-ink-secondary"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Targets Table */}
          <section className="surface-card-crafted overflow-hidden rounded-[20px]">
            {scanState.status === 'loading' ? (
              <div className="flex items-center justify-center gap-3 p-10 text-sm text-ink-muted">
                <RefreshCw size={15} className="animate-spin text-emerald-strong dark:text-emerald-accent" />
                <span>Measuring temporary files and app caches...</span>
              </div>
            ) : scanState.status === 'error' ? (
              <div className="flex flex-col items-center gap-3 p-10 text-center">
                <div className="text-sm font-medium text-coral-accent">{scanState.error}</div>
                <button
                  type="button"
                  onClick={() => void runScan()}
                  className="rounded-xl bg-emerald-strong px-4 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-emerald-accent dark:text-anchor"
                >
                  Try Again
                </button>
              </div>
            ) : filtered.length === 0 ? (
              <div className="p-10 text-center text-sm text-ink-muted">
                No cleanup items found in this category.
              </div>
            ) : (
              <div className="divide-y divide-border">
                {activeTargets.length === 0 && (
                  <div className="p-8 text-center text-sm text-ink-muted">
                    Everything in this category is already clean.
                  </div>
                )}
                {activeTargets.map((target) => {
                  const checked = selectedIds.has(target.id);
                  const needsElevation = target.requiresAdmin && !isAdmin;
                  const cleanable = isTargetCleanable(target);
                  return (
                    <div
                      key={target.id}
                      onClick={() => {
                        if (cleanable && !cleaning) toggleTarget(target.id);
                      }}
                      className={cn(
                        'flex flex-col justify-between gap-3 px-5 py-4 transition-colors sm:flex-row sm:items-center',
                        cleanable && 'cursor-pointer',
                        checked ? 'bg-emerald-accent/[0.04]' : cleanable ? 'hover:bg-elevated/60' : ''
                      )}
                    >
                      <div className="flex min-w-0 items-start gap-3.5">
                        <button
                          type="button"
                          disabled={cleaning || !cleanable}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleTarget(target.id);
                          }}
                          aria-pressed={checked}
                          aria-label={`Select ${target.name}`}
                          className="-ml-1.5 -mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg p-1.5 text-ink-secondary transition-colors hover:bg-elevated hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {checked ? (
                            <CheckSquare size={18} className="text-emerald-strong dark:text-emerald-accent" />
                          ) : (
                            <Square size={18} />
                          )}
                        </button>

                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-display text-sm font-semibold text-ink">
                              {target.name}
                            </span>
                            {target.risk === 'moderate' && (
                              <span className="rounded-md bg-amber-strong px-2 py-0.5 text-[10.5px] font-semibold text-white dark:bg-amber-accent dark:text-anchor">
                                Review first
                              </span>
                            )}
                            {needsElevation && (
                              <span className="rounded-md border border-amber-accent/40 px-2 py-0.5 text-[10.5px] font-medium text-amber-strong dark:text-amber-accent">
                                Admin required
                              </span>
                            )}
                            {target.ok === false && (
                              <span className="rounded-md border border-amber-accent/40 bg-amber-accent/10 px-2 py-0.5 text-[10.5px] font-semibold text-amber-strong dark:text-amber-accent">
                                Scan unavailable
                              </span>
                            )}
                            {target.blockedReason && (
                              <span className="rounded-md border border-amber-accent/40 bg-amber-accent/10 px-2 py-0.5 text-[10.5px] font-semibold text-amber-strong dark:text-amber-accent">
                                Not right now
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-ink-secondary">{target.description}</p>
                          {target.blockedReason && (
                            <p className="mt-1 text-xs font-medium text-amber-strong dark:text-amber-accent">
                              {target.blockedReason}
                            </p>
                          )}
                          {showPaths && (
                            <div className="mt-1 truncate font-mono text-[11px] text-ink-muted">
                              {target.paths.join(' · ')}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center justify-end gap-4 pl-8 sm:pl-0">
                        <div className="text-right">
                          {target.ok === false ? (
                            <>
                              <div className="font-mono text-sm font-bold text-amber-strong dark:text-amber-accent">
                                Unavailable
                              </div>
                              <div className="font-mono text-[11px] text-ink-muted">
                                Could not inspect
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="font-mono text-sm font-bold text-ink numeric-table">
                                {formatBytes(target.bytes)}
                              </div>
                              <div className="font-mono text-[11px] text-ink-muted numeric-table">
                                {target.files.toLocaleString()}
                                {target.truncated ? '+' : ''} files
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {emptyTargets.length > 0 && (
                  <div className="bg-elevated/40 px-5 py-3">
                    <button
                      type="button"
                      onClick={() => setShowEmptyTargets((v) => !v)}
                      className="text-xs font-semibold text-ink-secondary transition-colors hover:text-ink"
                    >
                      {showEmptyTargets
                        ? `Hide ${emptyTargets.length} empty or not-installed items`
                        : `Show ${emptyTargets.length} empty or not-installed items`}
                    </button>
                    {showEmptyTargets && (
                      <div className="mt-3 divide-y divide-border rounded-xl border border-border bg-card">
                        {emptyTargets.map((target) => (
                          <div
                            key={target.id}
                            className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-ink">{target.name}</div>
                              <div className="text-[11px] text-ink-muted">{target.description}</div>
                            </div>
                            <span className="shrink-0 font-mono text-[11px] text-ink-muted">
                              {target.exists ? 'Nothing to clean' : 'Not installed'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      ) : (
        /* Read-Only Disk Space & Large-Folder Explorer */
        <div className="flex flex-col gap-6">
          {explorerBanner && (
            <div
              role={explorerBanner.kind === 'err' ? 'alert' : 'status'}
              className={cn(
                'flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium',
                explorerBanner.kind === 'ok'
                  ? 'border-emerald-accent/30 bg-emerald-accent/10 text-emerald-strong dark:text-emerald-accent'
                  : 'border-coral-accent/30 bg-coral-accent/10 text-coral-accent'
              )}
            >
              <span>{explorerBanner.text}</span>
              <button
                type="button"
                onClick={() => setExplorerBanner(null)}
                className="shrink-0 text-xs font-semibold text-ink-secondary hover:text-ink"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Local Drives + System Footprint + Quick-Jump Shortcuts */}
          {storageOverviewError && !storageOverview ? (
            <section className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-8 text-center">
              <div className="font-display text-sm font-bold text-coral-accent">
                Could Not Load Local Drives
              </div>
              <p className="max-w-md text-xs text-ink-secondary">{storageOverviewError}</p>
              <button
                type="button"
                onClick={() => void loadStorageOverview(true)}
                className="rounded-xl bg-emerald-strong px-4 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-emerald-accent dark:text-anchor"
              >
                Retry
              </button>
            </section>
          ) : storageOverviewLoading && !storageOverview ? (
            <section className="surface-card-crafted rounded-[20px] p-5 text-xs text-ink-muted">
              Inspecting local fixed drives and Windows storage footprint...
            </section>
          ) : storageOverview ? (
            <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              {/* Fixed Drives + Quick-Jump Column */}
              <div
                className={cn(
                  'flex flex-col gap-4',
                  storageOverview.systemHogs.length > 0 ? 'xl:col-span-7' : 'xl:col-span-12'
                )}
              >
                <div
                  className={cn(
                    'grid grid-cols-1 gap-4',
                    storageOverview.drives.length >= 2 && 'sm:grid-cols-2'
                  )}
                >
                  {storageOverview.drives.map((drive) => {
                    const isCurrentDrive =
                      (storageAnalyzingPath || storageAnalysis?.rootPath || '')
                        .toUpperCase()
                        .startsWith(drive.rootPath.toUpperCase());
                    return (
                      <button
                        key={drive.drive}
                        type="button"
                        onClick={() => void runStorageAnalyze(drive.rootPath)}
                        className={cn(
                          'surface-card-crafted flex flex-col gap-2.5 rounded-[20px] p-4 text-left transition-colors hover:border-border-strong',
                          isCurrentDrive && 'border-emerald-accent'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <HardDrive size={15} className="text-emerald-accent" />
                            <span className="font-display text-sm font-bold text-ink">
                              {drive.drive} {drive.label}
                            </span>
                          </div>
                          {drive.fileSystem && (
                            <span className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-muted">
                              {drive.fileSystem}
                            </span>
                          )}
                        </div>

                        <div className="h-2 w-full overflow-hidden rounded-full bg-elevated">
                          <div
                            className={cn(
                              'h-full rounded-full',
                              FREE_SPACE_BAR[freeSpaceTone(drive.freePct)]
                            )}
                            style={{ width: `${Math.min(100, Math.max(2, drive.usedPct))}%` }}
                          />
                        </div>

                        <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-ink-secondary numeric-table">
                          <span>
                            <strong className="text-ink">{formatBytes(drive.usedBytes, 1)}</strong> /{' '}
                            {formatBytes(drive.totalBytes, 1)}
                          </span>
                          <span
                            className={cn(
                              'font-semibold',
                              FREE_SPACE_TEXT[freeSpaceTone(drive.freePct)]
                            )}
                          >
                            {formatBytes(drive.freeBytes, 1)} free
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="surface-card-crafted rounded-[20px] p-4">
                  <div className="text-xs font-semibold text-ink-muted">Quick-Jump Folders</div>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {storageOverview.shortcuts.map((sc) => {
                      const active =
                        (storageAnalyzingPath || storageAnalysis?.rootPath || '').toLowerCase() ===
                        sc.path.toLowerCase();
                      return (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() => void runStorageAnalyze(sc.path)}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors',
                            active
                              ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                              : 'border border-border bg-elevated text-ink-secondary hover:border-border-strong hover:text-ink'
                          )}
                        >
                          <Folder size={13} />
                          {sc.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {storageOverview.systemHogs.length > 0 && (
                <div className="surface-card-crafted flex flex-col justify-between rounded-[20px] p-4 xl:col-span-5">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-ink-muted">
                        Large Windows System Files
                      </span>
                      <span className="font-mono text-[10.5px] text-ink-muted">Read-Only</span>
                    </div>
                    <div className="mt-2.5 flex flex-col gap-2">
                      {storageOverview.systemHogs.slice(0, 4).map((hog) => (
                        <div
                          key={hog.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-border bg-elevated px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-ink" title={hog.note}>
                              {hog.label}
                            </div>
                            <div className="truncate font-mono text-[10px] text-ink-muted">
                              {hog.note}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="font-mono text-xs font-bold text-ink numeric-table">
                              {formatBytes(hog.bytes, 1)}
                            </span>
                            <button
                              type="button"
                              title="Show in File Explorer"
                              aria-label={`Show ${hog.label} in File Explorer`}
                              onClick={() => void handleOpenExplorer(hog.path, hog.kind === 'file')}
                              className="rounded-md border border-border bg-card p-1 text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
                            >
                              <FolderOpen size={12} />
                            </button>
                          </div>
                        </div>
                      ))}
                      {storageOverview.systemHogs.length > 4 && (
                        <div className="text-[11px] text-ink-muted">
                          +{storageOverview.systemHogs.length - 4} more system files detected
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </section>
          ) : null}

          {/* Breadcrumb & Active Scan Bar */}
          <section className="surface-card-crafted flex flex-col justify-between gap-3 rounded-[20px] px-5 py-3.5 lg:flex-row lg:items-center">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!storageAnalysis?.parentPath || Boolean(storageAnalyzingPath)}
                onClick={() => {
                  if (storageAnalysis?.parentPath) {
                    void runStorageAnalyze(storageAnalysis.parentPath);
                  }
                }}
                aria-label="Go to parent folder"
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-elevated px-2.5 py-1 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-40"
              >
                <ArrowUp size={13} />
                Up
              </button>

              <nav
                aria-label="Folder breadcrumbs"
                className="flex min-w-0 flex-wrap items-center gap-1 font-mono text-xs"
              >
                {breadcrumbs.length === 0 ? (
                  <span className="text-ink-muted">Select a drive or shortcut above to scan</span>
                ) : (
                  breadcrumbs.map((crumb, idx) => {
                    const isLast = idx === breadcrumbs.length - 1;
                    return (
                      <div key={crumb.path} className="flex items-center gap-1">
                        {idx > 0 && <ChevronRight size={12} className="text-ink-muted" />}
                        <button
                          type="button"
                          disabled={isLast && !storageAnalyzingPath}
                          onClick={() => void runStorageAnalyze(crumb.path)}
                          className={cn(
                            'max-w-[200px] truncate rounded-md px-1.5 py-0.5 transition-colors',
                            isLast
                              ? 'font-semibold text-ink'
                              : 'text-ink-secondary hover:bg-elevated hover:text-ink'
                          )}
                        >
                          {crumb.label}
                        </button>
                      </div>
                    );
                  })
                )}
              </nav>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {storageAnalyzingPath ? (
                <button
                  type="button"
                  onClick={handleStopStorageScan}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-strong px-3 py-1.5 text-xs font-semibold text-white dark:bg-amber-accent dark:text-anchor"
                >
                  <X size={13} />
                  Stop Scan
                </button>
              ) : (
                storageAnalysis && (
                  <>
                    <span className="font-mono text-[11px] text-ink-muted numeric-table">
                      {storageAnalysis.scannedFiles.toLocaleString()} files ·{' '}
                      {storageAnalysis.durationMs < 1000
                        ? `${storageAnalysis.durationMs} ms`
                        : `${(storageAnalysis.durationMs / 1000).toFixed(1)}s`}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleOpenExplorer(storageAnalysis.rootPath, false)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
                    >
                      <FolderOpen size={13} />
                      Open in Explorer
                    </button>
                  </>
                )
              )}
            </div>
          </section>

          {storageAnalysis?.truncated && !storageAnalyzingPath && (
            <div
              role="status"
              className="rounded-xl border border-amber-accent/40 bg-amber-accent/10 px-4 py-2.5 text-xs text-ink-secondary"
            >
              Quick scan stopped early so your PC stays responsive. Click into any folder below to
              see its exact size.
            </div>
          )}

          {storageAnalyzeError && !storageAnalyzingPath && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
            >
              <span>{storageAnalyzeError}</span>
              {(storageFailedPath || storageAnalysis?.rootPath) && (
                <button
                  type="button"
                  onClick={() => void runStorageAnalyze(storageFailedPath || storageAnalysis!.rootPath)}
                  className="rounded-lg border border-coral-accent/40 bg-card px-3 py-1 text-xs font-semibold text-ink hover:bg-elevated"
                >
                  Retry
                </button>
              )}
            </div>
          )}

          {/* Asymmetric 12-Col Breakdown: Folder Tree (7) + Largest Files (5) */}
          <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            {/* Folder & Item Breakdown */}
            <div className="surface-card-crafted overflow-hidden rounded-[20px] xl:col-span-7">
              <div className="flex items-center justify-between gap-2 border-b border-border bg-elevated/50 px-5 py-3.5">
                <h2 className="font-display text-sm font-bold text-ink">
                  Folders &amp; Immediate Items
                </h2>
                <span className="font-mono text-[11px] text-ink-muted numeric-table">
                  {storageAnalysis ? `${storageAnalysis.children.length} shown` : '—'}
                </span>
              </div>

              {storageAnalyzingPath ? (
                <div className="p-10 text-center text-sm text-ink-muted">
                  Scanning <span className="font-mono text-ink">{storageAnalyzingPath}</span>{' '}
                  safely (skipping shortcut links)...
                </div>
              ) : !storageAnalysis ? (
                <div className="p-10 text-center text-sm text-ink-muted">
                  Choose a drive or shortcut above to inspect folder sizes.
                </div>
              ) : storageAnalysis.children.length === 0 ? (
                <div className="p-10 text-center text-sm text-ink-muted">
                  This folder is empty or contains only protected system shortcuts.
                </div>
              ) : (
                <div className="divide-y divide-border">
                  {storageAnalysis.children.map((item) => {
                    const isDir = item.kind === 'directory';
                    return (
                      <div
                        key={item.path}
                        className="flex items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-elevated/50"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {isDir ? (
                              <button
                                type="button"
                                onClick={() => void runStorageAnalyze(item.path)}
                                className="inline-flex min-w-0 items-center gap-2 text-left font-display text-sm font-semibold text-ink transition-colors hover:text-emerald-strong dark:hover:text-emerald-accent"
                              >
                                <Folder size={15} className="shrink-0 text-amber-accent" />
                                <span className="truncate">{item.name}</span>
                              </button>
                            ) : (
                              <span className="inline-flex min-w-0 items-center gap-2 font-display text-sm font-medium text-ink">
                                <File size={14} className="shrink-0 text-ink-muted" />
                                <span className="truncate">{item.name}</span>
                              </span>
                            )}
                            {item.truncated && (
                              <span className="shrink-0 rounded border border-border bg-elevated px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-muted">
                                Partial
                              </span>
                            )}
                            {item.accessDenied && (
                              <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-muted">
                                Restricted
                              </span>
                            )}
                          </div>

                          <div className="mt-1.5 flex items-center gap-2.5">
                            <div className="h-1.5 w-32 overflow-hidden rounded-full bg-elevated sm:w-44">
                              <div
                                className="h-full rounded-full bg-emerald-accent"
                                style={{
                                  width: `${Math.min(100, item.bytes > 0 ? Math.max(2, item.sharePct) : 0)}%`,
                                }}
                              />
                            </div>
                            <span className="font-mono text-[10.5px] text-ink-muted numeric-table">
                              {item.sharePct.toFixed(1)}%
                              {isDir
                                ? ` · ${item.fileCount.toLocaleString()}${item.truncated ? '+' : ''} files`
                                : ''}
                            </span>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2.5">
                          <span className="font-mono text-xs font-bold text-ink numeric-table">
                            {formatBytes(item.bytes, 1)}
                          </span>
                          <button
                            type="button"
                            title={isDir ? 'Open folder in Explorer' : 'Show file in Explorer'}
                            aria-label={isDir ? `Open ${item.name} in Explorer` : `Show ${item.name} in Explorer`}
                            onClick={() => void handleOpenExplorer(item.path, !isDir)}
                            className="rounded-lg border border-border bg-elevated p-1.5 text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
                          >
                            <FolderOpen size={13} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Largest Individual Files */}
            <div className="surface-card-crafted overflow-hidden rounded-[20px] xl:col-span-5">
              <div className="flex items-center justify-between gap-2 border-b border-border bg-elevated/50 px-5 py-3.5">
                <h2 className="font-display text-sm font-bold text-ink">Largest Files Found</h2>
                <span className="font-mono text-[11px] text-ink-muted numeric-table">
                  {storageAnalysis ? `Top ${storageAnalysis.largestFiles.length}` : '—'}
                </span>
              </div>

              {storageAnalyzingPath ? (
                <div className="p-10 text-center text-sm text-ink-muted">
                  Indexing largest files...
                </div>
              ) : !storageAnalysis || storageAnalysis.largestFiles.length === 0 ? (
                <div className="p-10 text-center text-sm text-ink-muted">
                  No measurable files found in this folder.
                </div>
              ) : (
                <div className="divide-y divide-border">
                  {storageAnalysis.largestFiles.map((file) => (
                    <div
                      key={file.path}
                      className="flex items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-elevated/50"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            title={file.path}
                            className="truncate font-display text-xs font-semibold text-ink"
                          >
                            {file.name}
                          </span>
                          {file.extension && (
                            <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] uppercase text-ink-muted">
                              .{file.extension}
                            </span>
                          )}
                        </div>
                        <div
                          title={file.path}
                          className="mt-0.5 truncate font-mono text-[10.5px] text-ink-muted"
                        >
                          {file.relativePath}
                          {file.modifiedAt ? ` · ${formatRelativeDate(file.modifiedAt)}` : ''}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-xs font-bold text-ink numeric-table">
                          {formatBytes(file.bytes, 1)}
                        </span>
                        <button
                          type="button"
                          title="Select file in File Explorer"
                          aria-label={`Select ${file.name} in File Explorer`}
                          onClick={() => void handleOpenExplorer(file.path, true)}
                          className="rounded-lg border border-border bg-elevated p-1.5 text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
                        >
                          <FolderOpen size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
