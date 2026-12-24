import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileDown,
  History,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { usePersonalOffReason } from '../lib/account';
import { cn } from '../lib/cn';
import { ApiRequestError, apiGet, apiPost } from '../lib/api';
import { formatBytes, formatRelativeDate, safeHttpsUrl } from '../lib/format';
import { beginUpdateRestart, useUpdatingToVersion } from '../lib/useTelemetry';
import type {
  AuditEntry,
  AuditHistory,
  HealthReportExportResponse,
  RevertAllResult,
  RevertResult,
  UpdaterInstallState,
  UpdaterStatus,
} from '../types/rigpulse';
import { PersonalOffNote } from './AccountNotice';

interface SafetyViewProps {
  isAdmin: boolean;
  updater: UpdaterStatus | null;
  onUpdaterChange: Dispatch<SetStateAction<UpdaterStatus | null>>;
}

const AUDIT_PAGE_SIZE = 50;
const SECURITY_INDIVIDUAL_REVERT_ACTIONS = new Set([
  'remove-defender-exclusion',
  'toggle-firewall-rule',
]);

export function SafetyView({ isAdmin, updater, onUpdaterChange }: SafetyViewProps) {
  const personalOffReason = usePersonalOffReason();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [visibleCount, setVisibleCount] = useState(AUDIT_PAGE_SIZE);
  const [dataDir, setDataDir] = useState<string>('%LOCALAPPDATA%\\DGC_RigPulse');
  const [loading, setLoading] = useState(true);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [restoreDesc, setRestoreDesc] = useState('DGC_RigPulse Safety Checkpoint');
  const [creatingRestore, setCreatingRestore] = useState(false);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [undoPrompt, setUndoPrompt] = useState<{
    id: string;
    message: string;
    newerCount: number;
  } | null>(null);
  const [confirmRevertAll, setConfirmRevertAll] = useState(false);
  const [revertingAll, setRevertingAll] = useState(false);
  const [undoAllProgress, setUndoAllProgress] = useState<AuditHistory['undoAllProgress']>(null);
  const [redactReport, setRedactReport] = useState(true);
  const [exportingFormat, setExportingFormat] = useState<'markdown' | 'json' | 'copy' | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [togglingAutoCheck, setTogglingAutoCheck] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const mountedRef = useRef(true);
  const auditAbortRef = useRef<AbortController | null>(null);
  const auditSeqRef = useRef(0);
  const manualAuditSeqRef = useRef(0);
  const installPostRef = useRef(false);
  const installTokenRef = useRef(0);
  const errorSyncAbortRef = useRef<AbortController | null>(null);
  const mountStatusAbortRef = useRef<AbortController | null>(null);
  const updaterSeqRef = useRef(0);
  const checkingUpdateRef = useRef(false);
  const togglingAutoCheckRef = useRef(false);
  const creatingRestoreRef = useRef(false);
  const revertingRef = useRef(false);
  const exportingRef = useRef(false);
  const copyReportTimerRef = useRef<number | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);
  const pollActiveRef = useRef(false);
  const pollSessionRef = useRef(0);
  const autoCheckSeqRef = useRef(0);

  const updatingToVersion = useUpdatingToVersion();
  const installPhase = updater?.installState.phase ?? 'idle';
  const isPhaseInFlight =
    installPhase === 'downloading' || installPhase === 'verifying' || installPhase === 'installing';
  const isUpdateActive = installingUpdate || isPhaseInFlight || Boolean(updatingToVersion);

  const clearUpdatePolling = useCallback(() => {
    pollActiveRef.current = false;
    pollSessionRef.current += 1;
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (pollAbortRef.current) {
      pollAbortRef.current.abort();
      pollAbortRef.current = null;
    }
  }, []);

  const applyUpdaterSnapshot = useCallback(
    (res: UpdaterStatus, reqSeq: number) => {
      onUpdaterChange((prev) => {
        if (prev && reqSeq < autoCheckSeqRef.current) {
          return { ...res, autoCheckUpdates: prev.autoCheckUpdates };
        }
        return res;
      });
    },
    [onUpdaterChange]
  );

  const startUpdatePolling = useCallback(() => {
    if (pollActiveRef.current) return;
    pollActiveRef.current = true;
    const session = ++pollSessionRef.current;

    const scheduleNext = () => {
      if (!pollActiveRef.current || pollSessionRef.current !== session || !mountedRef.current) {
        return;
      }
      pollTimerRef.current = window.setTimeout(() => {
        pollTimerRef.current = null;
        void runPoll();
      }, 500);
    };

    const runPoll = async () => {
      if (!pollActiveRef.current || pollSessionRef.current !== session || !mountedRef.current) {
        return;
      }
      const controller = new AbortController();
      pollAbortRef.current = controller;
      const reqSeq = autoCheckSeqRef.current;
      const statusSeq = updaterSeqRef.current;
      try {
        const res = await apiGet<UpdaterStatus>('/api/updater/status', controller.signal);
        if (
          !controller.signal.aborted &&
          pollActiveRef.current &&
          pollSessionRef.current === session &&
          mountedRef.current &&
          statusSeq === updaterSeqRef.current
        ) {
          applyUpdaterSnapshot(res, reqSeq);
        }
      } catch {
        // Expected briefly when server hands off to installer/restarts
      } finally {
        if (pollAbortRef.current === controller) {
          pollAbortRef.current = null;
        }
        scheduleNext();
      }
    };

    scheduleNext();
  }, [applyUpdaterSnapshot]);

  async function loadAudit(signal?: AbortSignal) {
    let effectiveSignal = signal;
    if (!effectiveSignal) {
      auditAbortRef.current?.abort();
      const controller = new AbortController();
      auditAbortRef.current = controller;
      effectiveSignal = controller.signal;
    }
    const seq = ++auditSeqRef.current;
    const manualSeq = ++manualAuditSeqRef.current;
    setLoading(true);
    setAuditError(null);
    try {
      const res = await apiGet<AuditHistory>('/api/safety/audit', effectiveSignal);
      if (effectiveSignal.aborted || !mountedRef.current || seq !== auditSeqRef.current) return;
      setEntries(res.entries);
      setUndoAllProgress(res.undoAllProgress);
      setAuditError(null);
      setDataDir(res.dataDir);
    } catch (err) {
      if (effectiveSignal.aborted || !mountedRef.current || seq !== auditSeqRef.current) return;
      const msg = err instanceof Error ? err.message : 'Failed to load action history.';
      setAuditError(msg);
      setBanner({
        kind: 'err',
        text: msg,
      });
    } finally {
      if (!effectiveSignal.aborted && mountedRef.current && manualSeq === manualAuditSeqRef.current) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    mountStatusAbortRef.current = controller;
    const auditController = new AbortController();
    auditAbortRef.current = auditController;
    const reqSeq = autoCheckSeqRef.current;
    const statusSeq = ++updaterSeqRef.current;
    void loadAudit(auditController.signal);
    apiGet<UpdaterStatus>('/api/updater/status', controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && mountedRef.current && statusSeq === updaterSeqRef.current) {
          applyUpdaterSnapshot(res, reqSeq);
        }
      })
      .catch(() => {
        // ignore
      });
    return () => {
      mountedRef.current = false;
      controller.abort();
      mountStatusAbortRef.current?.abort();
      auditAbortRef.current?.abort();
      errorSyncAbortRef.current?.abort();
      if (copyReportTimerRef.current !== null) {
        window.clearTimeout(copyReportTimerRef.current);
      }
      clearUpdatePolling();
    };
  }, [clearUpdatePolling, applyUpdaterSnapshot]);

  // Undo All may have been started before this screen was opened. Either way, show how far it is.
  const undoAllRunning = revertingAll || undoAllProgress !== null;
  useEffect(() => {
    if (!undoAllRunning) return;
    let cancelled = false;
    let timer: number | null = null;
    let activeController: AbortController | null = null;

    const poll = async () => {
      if (cancelled || !mountedRef.current) return;
      const controller = new AbortController();
      activeController = controller;
      const pollSeq = ++auditSeqRef.current;
      try {
        const res = await apiGet<AuditHistory>('/api/safety/audit', controller.signal);
        if (cancelled || controller.signal.aborted || !mountedRef.current || pollSeq !== auditSeqRef.current) {
          return;
        }
        setEntries(res.entries);
        setUndoAllProgress(res.undoAllProgress);
      } catch {
        // The next check tries again.
      } finally {
        if (activeController === controller) {
          activeController = null;
        }
        if (!cancelled && mountedRef.current) {
          timer = window.setTimeout(() => void poll(), 1000);
        }
      }
    };

    timer = window.setTimeout(() => void poll(), 1000);
    return () => {
      cancelled = true;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      activeController?.abort();
    };
  }, [undoAllRunning]);

  // Automatically resume progress polling while downloading/verifying, and stop once update handoff starts
  useEffect(() => {
    if (updatingToVersion) {
      clearUpdatePolling();
      return;
    }
    if (installPhase === 'downloading' || installPhase === 'verifying') {
      startUpdatePolling();
    } else if (!installingUpdate) {
      clearUpdatePolling();
    }
  }, [installPhase, installingUpdate, updatingToVersion, startUpdatePolling, clearUpdatePolling]);

  async function handleCheckUpdates() {
    if (
      checkingUpdate ||
      checkingUpdateRef.current ||
      isUpdateActive ||
      installPostRef.current ||
      togglingAutoCheck ||
      togglingAutoCheckRef.current
    ) {
      return;
    }
    mountStatusAbortRef.current?.abort();
    mountStatusAbortRef.current = null;
    errorSyncAbortRef.current?.abort();
    errorSyncAbortRef.current = null;
    installTokenRef.current += 1;
    checkingUpdateRef.current = true;
    setCheckingUpdate(true);
    setBanner(null);
    const reqSeq = autoCheckSeqRef.current;
    const statusSeq = ++updaterSeqRef.current;
    try {
      const res = await apiPost<UpdaterStatus>('/api/updater/check', {});
      if (!mountedRef.current || statusSeq !== updaterSeqRef.current) return;
      applyUpdaterSnapshot(res, reqSeq);
      if (res.updateAvailable && res.latestVersion) {
        setBanner({ kind: 'ok', text: `DGC_RigPulse v${res.latestVersion} is ready to install.` });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to check for updates.',
      });
    } finally {
      checkingUpdateRef.current = false;
      if (mountedRef.current) setCheckingUpdate(false);
    }
  }

  async function handleToggleAutoCheck() {
    if (
      !updater ||
      checkingUpdate ||
      checkingUpdateRef.current ||
      isUpdateActive ||
      installPostRef.current ||
      togglingAutoCheck ||
      togglingAutoCheckRef.current
    ) {
      return;
    }
    togglingAutoCheckRef.current = true;
    setTogglingAutoCheck(true);
    autoCheckSeqRef.current += 1;
    try {
      const nextValue = !updater.autoCheckUpdates;
      await apiPost('/api/updater/settings', { autoCheckUpdates: nextValue });
      if (!mountedRef.current) return;
      onUpdaterChange((prev) => (prev ? { ...prev, autoCheckUpdates: nextValue } : prev));
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to update preference.',
      });
    } finally {
      togglingAutoCheckRef.current = false;
      if (mountedRef.current) setTogglingAutoCheck(false);
    }
  }

  async function handleInstallUpdate() {
    if (
      isUpdateActive ||
      installPostRef.current ||
      checkingUpdate ||
      checkingUpdateRef.current ||
      togglingAutoCheck ||
      togglingAutoCheckRef.current
    ) {
      return;
    }
    mountStatusAbortRef.current?.abort();
    mountStatusAbortRef.current = null;
    errorSyncAbortRef.current?.abort();
    errorSyncAbortRef.current = null;
    updaterSeqRef.current += 1;
    installPostRef.current = true;
    const token = ++installTokenRef.current;
    setInstallingUpdate(true);
    setBanner(null);
    clearUpdatePolling();
    startUpdatePolling();

    try {
      const res = await apiPost<{
        ok: true;
        version?: string;
        installState?: UpdaterInstallState;
        message?: string;
      }>('/api/updater/install', {});
      if (!mountedRef.current) return;
      const targetVer = res.version || updater?.latestVersion || null;
      const finalInstallState: UpdaterInstallState = res.installState ?? {
        phase: 'installing',
        targetVersion: targetVer,
        progressPct: 100,
        bytesDownloaded: updater?.assetSize ?? 0,
        totalBytes: updater?.assetSize ?? 0,
        message:
          res.message ||
          'Downloaded and checked. Closing DGC_RigPulse to install and reopen the updated app...',
        error: null,
      };
      onUpdaterChange((prev) =>
        prev
          ? {
              ...prev,
              installState: finalInstallState,
            }
          : prev
      );
      beginUpdateRestart(targetVer);
      setBanner({
        kind: 'ok',
        text:
          res.message ||
          'The update was downloaded, checked, and started. Closing this window and opening the updated app...',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const errMsg = err instanceof Error ? err.message : 'Update installation failed.';
      setBanner({
        kind: 'err',
        text: errMsg,
      });
      // Sync final updater status with token + abort + sequence fencing so delayed responses cannot overwrite a retry
      const reqSeq = autoCheckSeqRef.current;
      const statusSeq = ++updaterSeqRef.current;
      const syncController = new AbortController();
      errorSyncAbortRef.current = syncController;
      apiGet<UpdaterStatus>('/api/updater/status', syncController.signal)
        .then((uRes) => {
          if (
            installTokenRef.current !== token ||
            statusSeq !== updaterSeqRef.current ||
            syncController.signal.aborted ||
            !mountedRef.current
          ) {
            return;
          }
          applyUpdaterSnapshot(uRes, reqSeq);
        })
        .catch(() => {
          if (
            installTokenRef.current !== token ||
            statusSeq !== updaterSeqRef.current ||
            syncController.signal.aborted ||
            !mountedRef.current
          ) {
            return;
          }
          onUpdaterChange((prev) =>
            prev
              ? {
                  ...prev,
                  installState: {
                    ...prev.installState,
                    phase: 'error',
                    error: errMsg,
                  },
                }
              : prev
          );
        });
    } finally {
      if (installTokenRef.current === token) {
        installPostRef.current = false;
        clearUpdatePolling();
        if (mountedRef.current) setInstallingUpdate(false);
      }
    }
  }

  async function handleCreateRestorePoint(e: React.FormEvent) {
    e.preventDefault();
    if (creatingRestore || creatingRestoreRef.current) return;
    creatingRestoreRef.current = true;
    const submittedDesc = restoreDesc.trim() || 'DGC_RigPulse Safety Checkpoint';
    setCreatingRestore(true);
    setBanner(null);
    try {
      await apiPost('/api/safety/restore-point', { description: submittedDesc });
      if (!mountedRef.current) return;
      setBanner({ kind: 'ok', text: `Created Windows System Restore Point "${submittedDesc}".` });
      await loadAudit();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not create restore point.',
      });
    } finally {
      creatingRestoreRef.current = false;
      if (mountedRef.current) setCreatingRestore(false);
    }
  }

  async function handleRevert(entry: AuditEntry, force = false) {
    if (revertingId !== null || undoAllRunning || revertingRef.current) return;
    revertingRef.current = true;
    setConfirmRevertAll(false);
    setUndoPrompt(null);
    setRevertingId(entry.id);
    setBanner(null);
    try {
      const res = await apiPost<RevertResult>('/api/safety/revert', { id: entry.id, force });
      if (!mountedRef.current) return;
      const newer = res.alsoRevertedIds.length;
      setBanner({
        kind: 'ok',
        text: `Reverted: ${entry.summary}${newer > 0 ? ` (and ${newer} newer change${newer === 1 ? '' : 's'} to the same setting)` : ''}`,
      });
      await loadAudit();
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiRequestError && err.payload?.needsConfirm === true) {
        setUndoPrompt({
          id: entry.id,
          message: err.message,
          newerCount: Number(err.payload.newerCount) || 0,
        });
        return;
      }
      // Newer changes to the same setting may have been undone before it failed.
      if (force) await loadAudit();
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Rollback failed.',
      });
    } finally {
      revertingRef.current = false;
      if (mountedRef.current) setRevertingId(null);
    }
  }

  async function handleRevertAll() {
    if (revertingId !== null || undoAllRunning || revertingRef.current) return;
    revertingRef.current = true;
    setRevertingAll(true);
    setConfirmRevertAll(false);
    setUndoPrompt(null);
    setBanner(null);
    try {
      const res = await apiPost<RevertAllResult>('/api/safety/revert-all', {});
      if (!mountedRef.current) return;
      const leftAloneNote =
        res.leftAloneCount > 0
          ? ` ${res.leftAloneCount} left alone, because the setting has changed since. Use Undo next to ${res.leftAloneCount === 1 ? 'it' : 'each one'} if you still want to go back.`
          : '';
      if (res.failedCount > 0) {
        setBanner({
          kind: 'err',
          text: `Reverted ${res.revertedCount} of ${res.totalAttempted} action(s). ${res.failedCount} failed: ${res.failures[0]?.error || 'Check permissions.'}${leftAloneNote}`,
        });
      } else {
        const skippedNote =
          res.skippedSecurityCount && res.skippedSecurityCount > 0
            ? ` (${res.skippedSecurityCount} removed antivirus exclusion${res.skippedSecurityCount === 1 ? '' : 's'} left untouched for safety — restore individually if needed.)`
            : '';
        setBanner({
          kind: 'ok',
          text: `Reverted ${res.revertedCount} active RigPulse change${res.revertedCount === 1 ? '' : 's'}.${leftAloneNote}${skippedNote}`,
        });
      }
      await loadAudit();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Batch rollback failed.',
      });
    } finally {
      revertingRef.current = false;
      if (mountedRef.current) setRevertingAll(false);
    }
  }

  async function handleExportReport(mode: 'markdown' | 'json' | 'copy') {
    if (exportingFormat !== null || exportingRef.current) return;
    exportingRef.current = true;
    setExportingFormat(mode);
    setBanner(null);
    try {
      const res = await apiPost<HealthReportExportResponse>('/api/report/export', {
        format: mode === 'json' ? 'json' : 'markdown',
        redactPrivacy: redactReport,
      });
      if (!mountedRef.current) return;
      if (mode === 'copy') {
        await navigator.clipboard.writeText(res.content);
        setCopiedReport(true);
        if (copyReportTimerRef.current !== null) {
          window.clearTimeout(copyReportTimerRef.current);
        }
        copyReportTimerRef.current = window.setTimeout(() => {
          copyReportTimerRef.current = null;
          if (mountedRef.current) setCopiedReport(false);
        }, 2000);
        setBanner({
          kind: 'ok',
          text: `Copied ${res.redacted ? 'sanitized ' : ''}System Health Report (Markdown) to clipboard.`,
        });
      } else {
        const blob = new Blob([res.content], { type: res.contentType });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = res.filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        setBanner({
          kind: 'ok',
          text: `Exported ${res.filename} locally (${res.redacted ? 'privacy redacted' : 'full unredacted'}).`,
        });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to generate health report.',
      });
    } finally {
      exportingRef.current = false;
      if (mountedRef.current) setExportingFormat(null);
    }
  }

  const bulkRevertibleCount = entries.filter(
    (e) =>
      e.reversible &&
      e.status !== 'reverted' &&
      !SECURITY_INDIVIDUAL_REVERT_ACTIONS.has(e.action)
  ).length;
  const totalRevertibleCount = entries.filter(
    (e) => e.reversible && e.status !== 'reverted'
  ).length;

  const safeReleaseUrl = safeHttpsUrl(updater?.releaseUrl);

  return (
    <div className="flex flex-col gap-6">
      <section className="surface-card-crafted rounded-[20px] p-6">
        <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
          Safety &amp; Updates
        </h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Keep DGC_RigPulse up to date, create Windows Restore Points, export a PC health report, or
          undo past changes.
        </p>
      </section>

      {banner && (
        <div
          role={banner.kind === 'err' ? 'alert' : 'status'}
          className={cn(
            'flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium',
            banner.kind === 'ok'
              ? 'border-emerald-accent/30 bg-emerald-accent/10 text-emerald-strong dark:text-emerald-accent'
              : 'border-coral-accent/30 bg-coral-accent/10 text-coral-accent'
          )}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="shrink-0 text-xs font-semibold text-ink-secondary hover:text-ink"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Permissions + Restore Point Split */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <article className="surface-card-crafted rounded-[20px] p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-ink">App Permissions</h2>
            {isAdmin ? (
              <span className="rounded-md bg-emerald-strong px-2.5 py-0.5 text-xs font-semibold text-white dark:bg-emerald-accent dark:text-anchor">
                Administrator
              </span>
            ) : (
              <span className="rounded-md bg-amber-strong px-2.5 py-0.5 text-xs font-semibold text-white dark:bg-amber-accent dark:text-anchor">
                Standard User
              </span>
            )}
          </div>

          {isAdmin ? (
            <p className="mt-3 text-xs leading-relaxed text-ink-secondary">
              Running with Administrator permissions.{' '}
              {personalOffReason
                ? `Features for the whole PC are unlocked. Features that belong to one person are turned off ${personalOffReason}.`
                : 'All features are unlocked, including system-wide optimizations, Windows file repairs, antivirus exclusion cleanup, driver backups, and Restore Points.'}
            </p>
          ) : (
            <div className="mt-3 space-y-2 text-xs leading-relaxed text-ink-secondary">
              <p>
                Most features work right now, including live monitoring, cache cleanup, security
                checkup, and app updates.
              </p>
              <p>
                To unlock system-wide settings, Windows file repairs, antivirus exclusion cleanup,
                driver backups, and Restore Points, close this window and open{' '}
                <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-ink">
                  DGC_RigPulse.exe
                </code>{' '}
                (right-click and choose <strong>Run as administrator</strong>).
              </p>
            </div>
          )}
        </article>

        <article className="surface-card-crafted rounded-[20px] p-5">
          <div className="flex items-center gap-2">
            <ShieldCheck size={16} className="text-emerald-strong dark:text-emerald-accent" />
            <h2 className="font-display text-base font-bold text-ink">
              Windows System Restore Point
            </h2>
          </div>
          <p className="mt-1.5 text-xs text-ink-secondary">
            Save a built-in Windows recovery checkpoint before making major driver or system
            changes.
          </p>

          <form
            onSubmit={(e) => void handleCreateRestorePoint(e)}
            className="mt-4 flex flex-col gap-2.5 2xl:flex-row 2xl:items-center 2xl:gap-2"
          >
            <input
              type="text"
              value={restoreDesc}
              onChange={(e) => setRestoreDesc(e.target.value)}
              maxLength={80}
              aria-label="Restore point description"
              className="min-w-0 flex-1 rounded-xl border border-border bg-elevated px-3 py-2 text-xs text-ink"
            />
            <button
              type="submit"
              disabled={!isAdmin || creatingRestore || !restoreDesc.trim()}
              title={isAdmin ? 'Create a Windows Restore Point' : 'Run as Administrator to create Restore Points'}
              className="inline-flex shrink-0 items-center gap-1.5 self-start whitespace-nowrap rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:border disabled:border-border disabled:bg-elevated disabled:text-ink-muted disabled:opacity-100 dark:bg-emerald-accent dark:text-anchor dark:disabled:border-border-strong dark:disabled:bg-elevated dark:disabled:text-ink-secondary 2xl:self-auto"
            >
              {!isAdmin && <Lock size={13} />}
              {creatingRestore ? 'Creating...' : 'Create Restore Point'}
            </button>
          </form>
          {!isAdmin && (
            <p className="mt-2 text-[11px] text-amber-strong dark:text-amber-accent">
              Requires Administrator permissions to create a Windows Restore Point.
            </p>
          )}
        </article>
      </section>

      {/* App version and updates */}
      <section className="surface-card-crafted rounded-[20px] p-5">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-bold text-ink">
                App Version & Automatic Updates
              </h2>
              <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[11px] font-semibold text-ink">
                v{updater?.currentVersion ?? __APP_VERSION__}
              </span>
              {updater && (
                <span className="rounded-md border border-border bg-elevated px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                  {updater.installMode === 'installed'
                    ? 'Windows Installer'
                    : updater.installMode === 'portable'
                      ? 'Portable Mode'
                      : updater.installMode === 'scoop'
                        ? 'Scoop Package'
                        : 'Source Checkout'}
                </span>
              )}
              {updater?.state === 'up-to-date' && (
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-accent/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-strong dark:text-emerald-accent">
                  <CheckCircle2 size={12} />
                  Up to date
                </span>
              )}
              {updater?.updateAvailable && updater.latestVersion && (
                <span className="rounded-md bg-emerald-strong px-2 py-0.5 font-mono text-[11px] font-semibold text-white dark:bg-emerald-accent dark:text-anchor">
                  v{updater.latestVersion} available
                </span>
              )}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
              {updater?.state === 'disabled'
                ? 'Automatic update checks are turned off. Click "Check for Updates" anytime to check manually.'
                : updater?.message ??
                  'Looks for new versions on the RigPulse page on GitHub. Before installing one, it makes sure that your download matches the file published there.'}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] text-ink-muted">
              <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                <input
                  type="checkbox"
                  checked={updater?.autoCheckUpdates ?? true}
                  disabled={!updater || togglingAutoCheck || checkingUpdate || isUpdateActive}
                  onChange={() => void handleToggleAutoCheck()}
                  className="h-3.5 w-3.5 rounded border-border accent-emerald-accent"
                />
                <span>Check for app updates automatically when RigPulse opens</span>
              </label>
              {updater?.lastCheckedAt && (
                <span className="font-mono">
                  Last checked {formatRelativeDate(updater.lastCheckedAt)}
                </span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={checkingUpdate || isUpdateActive || togglingAutoCheck}
              onClick={() => void handleCheckUpdates()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-45"
            >
              <RefreshCw size={13} className={cn(checkingUpdate && 'animate-spin')} />
              {checkingUpdate ? 'Checking...' : 'Check for Updates'}
            </button>
            {safeReleaseUrl && (
              <a
                href={safeReleaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-2 text-xs font-medium text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
              >
                Releases
                <ExternalLink size={12} />
              </a>
            )}
          </div>
        </div>

        {/* Update Available Action Panel */}
        {updater?.updateAvailable && updater.latestVersion && (
          <div className="mt-4 rounded-2xl border border-emerald-accent/30 bg-emerald-accent/5 p-4">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div>
                <div className="font-display text-sm font-bold text-ink">
                  {updater.releaseName || `DGC_RigPulse v${updater.latestVersion}`}
                </div>
                <div className="mt-0.5 flex flex-wrap gap-3 font-mono text-[11px] text-ink-muted">
                  {updater.assetName && <span>Package: {updater.assetName}</span>}
                  {updater.assetSize > 0 && <span>Size: {formatBytes(updater.assetSize)}</span>}
                  {updater.hasChecksums && <span>Checked before it is installed</span>}
                </div>
              </div>

              {updater.canAutoInstall ? (
                <button
                  type="button"
                  disabled={isUpdateActive || checkingUpdate || togglingAutoCheck}
                  onClick={() => void handleInstallUpdate()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-45 dark:bg-emerald-accent dark:text-anchor"
                >
                  <Download size={14} />
                  {isUpdateActive
                    ? 'Updating...'
                    : `Download & Install v${updater.latestVersion}`}
                </button>
              ) : (
                <code className="rounded-lg border border-border bg-elevated px-2.5 py-1.5 font-mono text-[11px] text-ink">
                  {updater.installMode === 'scoop'
                    ? 'scoop update dgc-rigpulse'
                    : 'git pull; npm.cmd run build:exe'}
                </code>
              )}
            </div>

            {updater.releaseNotes && (
              <pre className="mt-3 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-xl border border-border bg-card p-3 font-sans text-xs leading-relaxed text-ink-secondary">
                {updater.releaseNotes}
              </pre>
            )}

            {isUpdateActive && (
              <div className="mt-3 space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-ink-secondary">
                  <span>{updater.installState.message || 'Preparing update...'}</span>
                  <span className="font-mono tabular-nums">
                    {updater.installState.totalBytes > 0
                      ? `${formatBytes(updater.installState.bytesDownloaded)} / ${formatBytes(updater.installState.totalBytes)} (${updater.installState.progressPct}%)`
                      : `${updater.installState.progressPct}%`}
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-elevated">
                  <div
                    className="h-full w-full origin-left rounded-full bg-emerald-accent transition-transform duration-300"
                    style={{
                      transform: `scaleX(${Math.max(0.04, Math.min(1, updater.installState.progressPct / 100))})`,
                    }}
                  />
                </div>
              </div>
            )}

            {updater.installState.phase === 'error' && updater.installState.error && (
              <div
                role="alert"
                className="mt-3 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-3.5 py-2.5 text-xs font-medium text-coral-accent"
              >
                {updater.installState.error}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Sanitized System Health Report Export */}
      <section className="surface-card-crafted rounded-[20px] p-5">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <FileDown size={16} className="text-emerald-strong dark:text-emerald-accent" />
              <h2 className="font-display text-base font-bold text-ink">
                PC Health Report Export
              </h2>
              <span className="rounded-md bg-elevated px-2 py-0.5 text-[11px] font-semibold text-ink-secondary">
                Stays on your PC
              </span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
              Save a single summary of your PC hardware, drive health, battery, security checkup,
              system tuning, diagnostics, and drivers to share with tech support or keep for
              reference.
            </p>
            <label className="mt-2.5 inline-flex cursor-pointer items-center gap-2 text-[11px] text-ink-muted select-none">
              <input
                type="checkbox"
                checked={redactReport}
                disabled={exportingFormat !== null}
                onChange={(e) => setRedactReport(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-emerald-accent"
              />
              <span>
                Hide personal details (PC name, username, device and folder names, and network
                addresses)
              </span>
            </label>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => void handleExportReport('markdown')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-strong px-3.5 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-45 dark:bg-emerald-accent dark:text-anchor"
            >
              <Download size={13} />
              {exportingFormat === 'markdown' ? 'Saving...' : 'Save Report'}
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => void handleExportReport('copy')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-45"
            >
              {copiedReport ? (
                <Check size={13} className="text-emerald-strong dark:text-emerald-accent" />
              ) : (
                <Copy size={13} />
              )}
              {exportingFormat === 'copy'
                ? 'Copying...'
                : copiedReport
                  ? 'Copied'
                  : 'Copy Summary'}
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => void handleExportReport('json')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-2 text-xs font-medium text-ink-secondary transition-colors hover:border-border-strong hover:text-ink disabled:opacity-45"
            >
              <Download size={13} />
              {exportingFormat === 'json' ? 'Saving...' : 'Save Data (.json)'}
            </button>
          </div>
        </div>
      </section>

      <PersonalOffNote>
        Undoing a personal setting below changes it for the Windows account that DGC_RigPulse is
        running as.
      </PersonalOffNote>

      {/* Audit & Rollback Log */}
      <section className="surface-card-crafted overflow-hidden rounded-[20px]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <History size={16} className="text-ink-muted" />
            <h2 className="font-display text-base font-bold text-ink">
              Action History &amp; Undo
            </h2>
            {totalRevertibleCount > 0 && (
              <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[11px] font-semibold text-ink-secondary numeric-table">
                {totalRevertibleCount} undoable
              </span>
            )}
            <span className="hidden text-[11px] text-ink-muted sm:inline" title={`${dataDir}\\audit-log.json`}>
              Saved locally
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {undoAllRunning ? (
              <span
                role="status"
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-accent/40 bg-amber-accent/10 px-2.5 py-1 text-xs font-semibold text-amber-strong numeric-table dark:text-amber-accent"
              >
                <RefreshCw size={12} className="animate-spin" />
                {undoAllProgress && undoAllProgress.total > 0
                  ? `Undoing ${Math.min(undoAllProgress.done + 1, undoAllProgress.total)} of ${undoAllProgress.total}...`
                  : 'Undoing All...'}
              </span>
            ) : (
              bulkRevertibleCount > 0 &&
              (!confirmRevertAll ? (
                <button
                  type="button"
                  disabled={revertingId !== null || loading}
                  onClick={() => setConfirmRevertAll(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-accent/40 bg-amber-accent/10 px-2.5 py-1 text-xs font-semibold text-amber-strong transition-colors hover:bg-amber-accent/20 disabled:opacity-45 dark:text-amber-accent"
                >
                  <RotateCcw size={12} />
                  Undo All ({bulkRevertibleCount})
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleRevertAll()}
                    className="inline-flex items-center gap-1 rounded-lg bg-coral-strong px-2.5 py-1 text-xs font-semibold text-white"
                  >
                    <RotateCcw size={12} />
                    Confirm Undo All
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRevertAll(false)}
                    className="rounded-lg border border-border bg-elevated px-2.5 py-1 text-xs font-semibold text-ink-secondary hover:text-ink"
                  >
                    Cancel
                  </button>
                </div>
              ))
            )}
            <button
              type="button"
              disabled={loading || undoAllRunning}
              onClick={() => void loadAudit()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-elevated px-2.5 py-1 text-xs font-medium text-ink-secondary hover:text-ink disabled:opacity-50"
            >
              <RefreshCw size={12} className={cn(loading && 'animate-spin')} />
              Refresh
            </button>
          </div>
        </div>

        <div className="divide-y divide-border">
          {loading && entries.length === 0 ? (
            <div className="flex items-center justify-center gap-3 p-8 text-sm text-ink-muted">
              <RefreshCw size={15} className="animate-spin text-emerald-strong dark:text-emerald-accent" />
              <span>Loading action history...</span>
            </div>
          ) : auditError && entries.length === 0 ? (
            <div className="flex flex-col items-center gap-3 p-10 text-center">
              <div className="text-sm font-medium text-coral-accent">{auditError}</div>
              <button
                type="button"
                onClick={() => void loadAudit()}
                className="rounded-xl bg-emerald-strong px-4 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-emerald-accent dark:text-anchor"
              >
                Retry
              </button>
            </div>
          ) : entries.length === 0 ? (
            <div className="p-10 text-center text-sm text-ink-muted">
              No changes recorded yet. Actions you run across Cleaner, Optimizer, Security,
              Diagnostics, and Drivers will appear here.
            </div>
          ) : (
            <>
              {entries.slice(0, visibleCount).map((entry) => {
                const canRevert = entry.reversible && entry.status !== 'reverted';
                const needsAdminToRevert =
                  SECURITY_INDIVIDUAL_REVERT_ACTIONS.has(entry.action) && !isAdmin;
                const isBusy = revertingId === entry.id;
                const prompt = canRevert && undoPrompt?.id === entry.id ? undoPrompt : null;
                return (
                  <div
                    key={entry.id}
                    className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-semibold uppercase text-ink-secondary">
                          {entry.category}
                        </span>
                        <span className="font-display text-sm font-semibold text-ink">
                          {entry.summary}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] text-ink-muted">
                        <span>{formatRelativeDate(entry.timestamp)}</span>
                        <span>Item: {entry.target}</span>
                        {entry.status === 'reverted' && (
                          <span className="font-semibold text-emerald-strong dark:text-emerald-accent">
                            Restored
                          </span>
                        )}
                        {entry.status === 'pending' && (
                          <span className="font-semibold text-amber-strong dark:text-amber-accent">
                            Not confirmed
                          </span>
                        )}
                      </div>
                      {entry.status === 'pending' && canRevert && !prompt && (
                        <p className="mt-1.5 text-xs text-ink-secondary">
                          RigPulse could not confirm that this change went through. Undo makes sure
                          the setting is back to how it was.
                        </p>
                      )}
                      {prompt && (
                        <p
                          role="alert"
                          className="mt-1.5 text-xs font-medium text-amber-strong dark:text-amber-accent"
                        >
                          {prompt.message}
                        </p>
                      )}
                    </div>

                    <div className="shrink-0">
                      {prompt ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={revertingId !== null || undoAllRunning}
                            onClick={() => void handleRevert(entry, true)}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-accent/40 bg-amber-accent/10 px-2.5 py-1 text-xs font-semibold text-amber-strong transition-colors hover:bg-amber-accent/20 disabled:opacity-45 dark:text-amber-accent"
                          >
                            <RotateCcw size={12} />
                            {prompt.newerCount === 0
                              ? 'Undo Anyway'
                              : prompt.newerCount === 1
                                ? 'Undo Both'
                                : `Undo All ${prompt.newerCount + 1}`}
                          </button>
                          <button
                            type="button"
                            onClick={() => setUndoPrompt(null)}
                            className="rounded-lg border border-border bg-elevated px-2.5 py-1 text-xs font-semibold text-ink-secondary hover:text-ink"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : canRevert ? (
                        <button
                          type="button"
                          disabled={revertingId !== null || undoAllRunning || needsAdminToRevert}
                          title={
                            needsAdminToRevert
                              ? entry.action === 'toggle-firewall-rule'
                                ? 'Run DGC_RigPulse.exe as Administrator to restore a Windows Firewall rule'
                                : 'Run DGC_RigPulse.exe as Administrator to restore an antivirus exclusion'
                              : 'Undo this change'
                          }
                          onClick={() => void handleRevert(entry)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-45"
                        >
                          {needsAdminToRevert ? <Lock size={13} /> : <RotateCcw size={13} />}
                          {needsAdminToRevert
                            ? 'Admin Required'
                            : isBusy
                              ? 'Restoring...'
                              : 'Undo'}
                        </button>
                      ) : entry.status === 'reverted' ? (
                        <span className="rounded-md bg-elevated px-2.5 py-1 text-[11px] font-semibold text-ink-muted">
                          Restored
                        </span>
                      ) : (
                        <span className="text-[11px] text-ink-muted">Can&apos;t undo</span>
                      )}
                    </div>
                  </div>
                );
              })}
              {entries.length > visibleCount && (
                <div className="flex items-center justify-between px-5 py-3.5 text-xs">
                  <span className="font-mono text-ink-muted numeric-table">
                    Showing {visibleCount} of {entries.length} entries
                  </span>
                  <button
                    type="button"
                    onClick={() => setVisibleCount((c) => c + AUDIT_PAGE_SIZE)}
                    className="rounded-xl border border-border bg-elevated px-3.5 py-1.5 font-semibold text-ink transition-colors hover:border-border-strong"
                  >
                    Show more
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
