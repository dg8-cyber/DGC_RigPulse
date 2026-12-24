import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Lock,
  PackageCheck,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { usePersonalOffReason } from '../lib/account';
import { cn } from '../lib/cn';
import { ApiRequestError, apiGet, apiPost } from '../lib/api';
import { formatBytes, formatRelativeDate, safeHttpsUrl } from '../lib/format';
import { getPcChecksSnapshot, recordPcCheckResult } from '../lib/pcChecks';
import { useJobs } from '../lib/useJobs';
import type {
  DriverInventoryResult,
  VendorLink,
  WindowsUpdateDriver,
  WingetUpgradeItem,
} from '../types/rigpulse';
import { PersonalOffNote } from './AccountNotice';

type DriversSubTab = 'inventory' | 'wua' | 'winget';

const DEVICE_CLASS_LABELS: Record<string, string> = {
  ALL: 'All',
  DISPLAY: 'Graphics',
  NET: 'Network',
  MEDIA: 'Audio & Media',
  BLUETOOTH: 'Bluetooth',
  DISKDRIVE: 'Storage Drives',
  USB: 'USB',
  HIDCLASS: 'Input Devices',
  SYSTEM: 'System',
  PROCESSOR: 'Processor',
  HDC: 'Storage Controllers',
  SCSIADAPTER: 'Storage Controllers',
};

function formatDeviceClass(deviceClass: string): string {
  return DEVICE_CLASS_LABELS[deviceClass.toUpperCase()] ?? deviceClass;
}

/** "9mo+" in the first year, then "1y+". */
function formatDriverAge(days: number): string {
  return days < 365 ? `${Math.floor(days / 30)}mo+` : `${Math.floor(days / 365)}y+`;
}

function VendorLinks({ links }: { links: VendorLink[] }) {
  return links.map((link) => {
    const href = safeHttpsUrl(link.url);
    if (!href) return null;
    return (
      <a
        key={link.vendor}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
      >
        {link.vendor}
        <span className="font-normal text-ink-muted">({link.category})</span>
        <ExternalLink size={12} className="text-ink-muted" />
      </a>
    );
  });
}

function getWingetRowKey(pkg: WingetUpgradeItem, idx: number): string {
  return `${pkg.id}::${pkg.currentVersion}::${idx}`;
}

export function DriversView({ isAdmin }: { isAdmin: boolean }) {
  const personalOffReason = usePersonalOffReason();
  const [subTab, setSubTab] = useState<DriversSubTab>('inventory');
  const [invState, setInvState] = useState<
    | { status: 'loading' }
    | { status: 'error'; error: string }
    | { status: 'ready'; data: DriverInventoryResult }
  >({ status: 'loading' });

  const [classFilter, setClassFilter] = useState('All');
  const [query, setQuery] = useState('');

  // Windows Update (WHQL) state
  const [wuaState, setWuaState] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'error'; error: string }
    | { status: 'ready'; updates: WindowsUpdateDriver[]; scannedAt: string }
  >({ status: 'idle' });

  // Winget upgrades state
  const [wingetState, setWingetState] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'unavailable'; installUrl: string }
    | { status: 'error'; error: string }
    | {
        status: 'ready';
        upgrades: WingetUpgradeItem[];
        unreadableCount: number;
        scannedAt: string;
      }
  >({ status: 'idle' });

  const [upgradingId, setUpgradingId] = useState<string | null>(null);
  const [remoteWingetJob, setRemoteWingetJob] = useState<{
    action: string;
    packageId: string;
    startedAt: string;
  } | null>(null);
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null);
  const [upgradeLog, setUpgradeLog] = useState<string | null>(null);
  const [showUpgradeLog, setShowUpgradeLog] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [openingWindowsUpdate, setOpeningWindowsUpdate] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const mountedRef = useRef(true);
  const invAbortRef = useRef<AbortController | null>(null);
  const wuaAbortRef = useRef<AbortController | null>(null);
  const wingetAbortRef = useRef<AbortController | null>(null);
  const wingetStatusAbortRef = useRef<AbortController | null>(null);
  const wingetStatusPollRef = useRef<number | null>(null);
  const backupPostRef = useRef(false);
  const wingetPostRef = useRef(false);
  const openWinUpdateRef = useRef(false);
  const isWingetBusy = upgradingId !== null || remoteWingetJob !== null;
  // Also true when the backup was started before this screen or window was opened
  const isBackingUp = useJobs().some((job) => job.kind === 'driver-backup') || backingUp;

  const clearWingetStatusPoll = useCallback(() => {
    if (wingetStatusPollRef.current !== null) {
      window.clearTimeout(wingetStatusPollRef.current);
      wingetStatusPollRef.current = null;
    }
    if (wingetStatusAbortRef.current) {
      wingetStatusAbortRef.current.abort();
      wingetStatusAbortRef.current = null;
    }
  }, []);

  const syncWingetJobStatus = useCallback(async () => {
    clearWingetStatusPoll();
    const controller = new AbortController();
    wingetStatusAbortRef.current = controller;
    try {
      const res = await apiGet<{
        ok: true;
        runningJob: { action: string; packageId: string; startedAt: string } | null;
      }>('/api/drivers/winget/status', controller.signal);
      if (controller.signal.aborted || !mountedRef.current) return;
      setRemoteWingetJob(res.runningJob);
      if (res.runningJob && !wingetPostRef.current) {
        wingetStatusPollRef.current = window.setTimeout(() => {
          wingetStatusPollRef.current = null;
          void syncWingetJobStatus();
        }, 2500);
      }
    } catch {
      // Ignore transient polling failures
    }
  }, [clearWingetStatusPoll]);

  const loadInventory = useCallback(async (signal?: AbortSignal) => {
    let effectiveSignal = signal;
    if (!effectiveSignal) {
      invAbortRef.current?.abort();
      const controller = new AbortController();
      invAbortRef.current = controller;
      effectiveSignal = controller.signal;
    }
    setInvState({ status: 'loading' });
    try {
      const data = await apiGet<DriverInventoryResult & { ok: true }>(
        '/api/drivers/inventory',
        effectiveSignal
      );
      if (effectiveSignal.aborted || !mountedRef.current) return;
      setInvState({ status: 'ready', data });
      recordPcCheckResult('drivers', { drivers: data });
    } catch (err) {
      if (effectiveSignal.aborted || !mountedRef.current) return;
      setInvState({
        status: 'error',
        error: err instanceof Error ? err.message : 'Driver inventory scan failed.',
      });
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const cachedDrivers = getPcChecksSnapshot().answers.drivers;
    let controller: AbortController | null = null;
    if (cachedDrivers) {
      setInvState({ status: 'ready', data: cachedDrivers });
    } else {
      controller = new AbortController();
      invAbortRef.current = controller;
      void loadInventory(controller.signal);
    }
    void syncWingetJobStatus();
    return () => {
      mountedRef.current = false;
      controller?.abort();
      invAbortRef.current?.abort();
      wuaAbortRef.current?.abort();
      wingetAbortRef.current?.abort();
      clearWingetStatusPoll();
    };
  }, [loadInventory, syncWingetJobStatus, clearWingetStatusPoll]);

  useEffect(() => {
    setConfirmUninstallId(null);
  }, [subTab]);

  async function handleBackupDrivers() {
    if (isBackingUp || backupPostRef.current || !isAdmin) return;
    backupPostRef.current = true;
    setBackingUp(true);
    setBanner(null);
    try {
      const res = await apiPost<{ ok: true; backupDir: string; count: number }>(
        '/api/drivers/backup'
      );
      if (!mountedRef.current) return;
      setBanner({
        kind: 'ok',
        text: `Exported ${res.count} third-party driver package(s) to ${res.backupDir}`,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Driver backup failed.',
      });
    } finally {
      backupPostRef.current = false;
      if (mountedRef.current) setBackingUp(false);
    }
  }

  async function handleScanWua() {
    wuaAbortRef.current?.abort();
    const controller = new AbortController();
    wuaAbortRef.current = controller;
    setSubTab('wua');
    setWuaState({ status: 'loading' });
    try {
      const res = await apiGet<{ ok: true; updates: WindowsUpdateDriver[]; scannedAt: string }>(
        '/api/drivers/windows-updates',
        controller.signal
      );
      if (controller.signal.aborted || !mountedRef.current) return;
      setWuaState({ status: 'ready', updates: res.updates, scannedAt: res.scannedAt });
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setWuaState({
        status: 'error',
        error: err instanceof Error ? err.message : 'Windows Update driver query failed.',
      });
    }
  }

  async function handleScanWinget(switchTab = true, background = false) {
    if (switchTab && (isWingetBusy || wingetPostRef.current)) return;
    wingetAbortRef.current?.abort();
    const controller = new AbortController();
    wingetAbortRef.current = controller;
    setConfirmUninstallId(null);
    if (switchTab) setSubTab('winget');
    if (!background) setWingetState({ status: 'loading' });
    try {
      const res = await apiGet<{
        ok: true;
        wingetAvailable?: boolean;
        installUrl?: string;
        upgrades: WingetUpgradeItem[];
        unreadableCount: number;
        scannedAt: string;
        runningJob?: { action: string; packageId: string; startedAt: string } | null;
      }>('/api/drivers/winget', controller.signal);
      if (controller.signal.aborted || !mountedRef.current) return;
      setRemoteWingetJob(res.runningJob ?? null);
      if (res.runningJob && !wingetPostRef.current) {
        void syncWingetJobStatus();
      }
      if (res.wingetAvailable === false) {
        setWingetState({
          status: 'unavailable',
          installUrl: res.installUrl || 'https://apps.microsoft.com/detail/9NBLGGH4NNS1',
        });
        return;
      }
      setWingetState({
        status: 'ready',
        upgrades: res.upgrades,
        unreadableCount: res.unreadableCount,
        scannedAt: res.scannedAt,
      });
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setWingetState({
        status: 'error',
        error: err instanceof Error ? err.message : 'Winget scan failed.',
      });
    }
  }

  async function handleWingetAction(
    pkg: WingetUpgradeItem,
    rowKey: string,
    action: 'upgrade' | 'install' | 'uninstall'
  ) {
    if (isWingetBusy || wingetPostRef.current) return;
    wingetPostRef.current = true;
    clearWingetStatusPoll();
    setUpgradingId(rowKey);
    setConfirmUninstallId(null);
    setBanner(null);
    setUpgradeLog(null);
    setShowUpgradeLog(false);
    const endpoint =
      action === 'install'
        ? '/api/drivers/winget/install'
        : action === 'uninstall'
          ? '/api/drivers/winget/uninstall'
          : '/api/drivers/winget/upgrade';
    try {
      const res = await apiPost<{ ok: true; output: string }>(endpoint, {
        packageId: pkg.id,
      });
      if (!mountedRef.current) return;
      const verb =
        action === 'install'
          ? 'Installed latest'
          : action === 'uninstall'
            ? 'Uninstalled'
            : 'Upgraded';
      setBanner({ kind: 'ok', text: `${verb} ${pkg.name} (${pkg.id}).` });
      setUpgradeLog(res.output || 'Update completed.');
      setShowUpgradeLog(false);
      setRemoteWingetJob(null);
      await handleScanWinget(false, true);
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : `Failed to ${action} ${pkg.name}.`,
      });
      if (err instanceof ApiRequestError) {
        if (err.output) {
          setUpgradeLog(err.output);
          setShowUpgradeLog(true);
        }
        if (err.status === 409) void syncWingetJobStatus();
      }
    } finally {
      wingetPostRef.current = false;
      if (mountedRef.current) setUpgradingId(null);
    }
  }

  async function handleOpenWindowsUpdate() {
    if (openingWindowsUpdate || openWinUpdateRef.current) return;
    openWinUpdateRef.current = true;
    setOpeningWindowsUpdate(true);
    setBanner(null);
    try {
      await apiPost('/api/security/open-setting', { settingId: 'windows-update' });
      if (!mountedRef.current) return;
      setBanner({
        kind: 'ok',
        text: 'Opened Windows Update settings. You can install pending driver updates there.',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to open Windows Update settings.',
      });
    } finally {
      openWinUpdateRef.current = false;
      if (mountedRef.current) setOpeningWindowsUpdate(false);
    }
  }

  const drivers = invState.status === 'ready' ? invState.data.drivers : [];
  const classes = useMemo(
    () => ['All', ...Array.from(new Set(drivers.map((d) => d.deviceClass)))],
    [drivers]
  );
  const filteredDrivers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return drivers.filter((d) => {
      if (classFilter !== 'All' && d.deviceClass !== classFilter) return false;
      if (!q) return true;
      return (
        d.deviceName.toLowerCase().includes(q) ||
        (d.provider ?? '').toLowerCase().includes(q) ||
        (d.version ?? '').toLowerCase().includes(q)
      );
    });
  }, [drivers, classFilter, query]);

  return (
    <div className="flex flex-col gap-6">
      {/* Header + Action Strip */}
      <section className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-6 lg:flex-row lg:items-center">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
            Drivers &amp; App Updates
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Check your hardware drivers and installed apps using official Microsoft sources and
            hardware makers.
          </p>
        </div>

        <div className="flex shrink-0 flex-col items-start gap-1.5 lg:items-end">
          <div className="flex flex-wrap gap-2 lg:flex-nowrap">
            <button
              type="button"
              disabled={isBackingUp || !isAdmin}
              title={
                isAdmin
                  ? 'Save a backup copy of your hardware drivers'
                  : 'Requires Administrator privileges'
              }
              onClick={() => void handleBackupDrivers()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-45"
            >
              <Archive size={14} />
              {isBackingUp ? 'Backing up...' : 'Backup Drivers'}
            </button>
            <button
              type="button"
              disabled={wuaState.status === 'loading'}
              onClick={() => void handleScanWua()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-anchor px-3.5 py-2 text-xs font-semibold text-on-anchor transition-opacity hover:opacity-90 disabled:opacity-50 dark:bg-elevated dark:text-ink"
            >
              <ShieldCheck size={14} />
              {wuaState.status === 'loading' ? 'Checking Updates...' : 'Check Windows Updates'}
            </button>
            <button
              type="button"
              disabled={wingetState.status === 'loading' || isWingetBusy}
              onClick={() => void handleScanWinget()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-strong px-3.5 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50 dark:bg-emerald-accent dark:text-anchor"
            >
              <PackageCheck size={14} />
              {wingetState.status === 'loading' ? 'Checking Apps...' : 'Check App Updates'}
            </button>
          </div>
          {!isAdmin && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-strong dark:text-amber-accent">
              <Lock size={11} />
              Run as Administrator to back up drivers
            </span>
          )}
        </div>
      </section>

      {remoteWingetJob && !upgradingId && (
        <div
          role="status"
          className="rounded-xl border border-amber-accent/30 bg-amber-accent/10 px-4 py-3 text-sm font-medium text-amber-strong dark:text-amber-accent"
        >
          App update task ({remoteWingetJob.action}) for &ldquo;{remoteWingetJob.packageId}&rdquo;
          is currently running in the background. Package actions are locked until it completes.
        </div>
      )}

      {banner && (
        <div
          role="status"
          className={cn(
            'flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium',
            banner.kind === 'ok'
              ? 'border-emerald-accent/30 bg-emerald-accent/10 text-emerald-strong dark:text-emerald-accent'
              : 'border-coral-accent/30 bg-coral-accent/10 text-coral-accent'
          )}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={() => setBanner(null)}
            className="shrink-0 rounded-md p-0.5 text-current opacity-70 transition-opacity hover:opacity-100"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Summary KPIs + Official Vendor Portals */}
      {invState.status === 'ready' && (
        <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:col-span-7">
            <div className="surface-card-crafted rounded-2xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                Audited Drivers
              </div>
              <div className="mt-1.5 font-display text-2xl font-bold text-ink numeric-kpi">
                {invState.data.summary.total}
              </div>
            </div>
            <div className="surface-card-crafted rounded-2xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                Signed &amp; Healthy
              </div>
              <div className="mt-1.5 font-display text-2xl font-bold text-emerald-strong numeric-kpi dark:text-emerald-accent">
                {invState.data.summary.healthy}
              </div>
            </div>
            <div className="surface-card-crafted rounded-2xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                Aging Drivers
              </div>
              <div
                className={cn(
                  'mt-1.5 font-display text-2xl font-bold numeric-kpi',
                  invState.data.summary.aging > 0
                    ? 'text-amber-strong dark:text-amber-accent'
                    : 'text-ink-muted'
                )}
              >
                {invState.data.summary.aging}
              </div>
            </div>
            <div className="surface-card-crafted rounded-2xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                Device Errors
              </div>
              <div
                className={cn(
                  'mt-1.5 font-display text-2xl font-bold numeric-kpi',
                  invState.data.summary.errors ? 'text-coral-accent' : 'text-ink-muted'
                )}
              >
                {invState.data.summary.errors ?? '—'}
              </div>
            </div>
          </div>

          {/* Direct Vendor Portals */}
          <div className="surface-card-crafted flex flex-col justify-between rounded-2xl p-4 xl:col-span-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
              Detected Official Vendor Portals
            </div>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {invState.data.vendorLinks.length === 0 ? (
                <span className="text-xs text-ink-muted">No vendor shortcuts matched.</span>
              ) : (
                <VendorLinks links={invState.data.vendorLinks} />
              )}
            </div>
          </div>
        </section>
      )}

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'inventory', label: 'Installed Drivers' },
              {
                id: 'wua',
                label:
                  wuaState.status === 'ready'
                    ? `Driver Updates (${wuaState.updates.length})`
                    : 'Driver Updates',
              },
              {
                id: 'winget',
                label:
                  wingetState.status === 'ready'
                    ? `App Updates (${wingetState.upgrades.length})`
                    : 'App Updates',
              },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={cn(
                'rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors',
                subTab === t.id
                  ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                  : 'border border-border bg-card text-ink-secondary hover:text-ink'
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        {subTab === 'inventory' && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by device class"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              className="rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-medium text-ink"
            >
              {classes.map((c) => (
                <option key={c} value={c}>
                  {formatDeviceClass(c)}
                </option>
              ))}
            </select>
            <div className="relative">
              <Search
                size={14}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search device or version..."
                className="w-56 rounded-xl border border-border bg-card py-1.5 pr-3 pl-8 text-xs text-ink placeholder:text-ink-muted"
              />
            </div>
            <button
              type="button"
              aria-label="Refresh driver inventory"
              disabled={invState.status === 'loading'}
              onClick={() => void loadInventory()}
              className="inline-flex items-center gap-1 rounded-xl border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink disabled:opacity-50"
            >
              <RefreshCw
                size={13}
                className={cn(invState.status === 'loading' && 'animate-spin')}
              />
            </button>
          </div>
        )}
      </div>

      {/* Sub-Tab Content */}
      {subTab === 'inventory' && invState.status === 'ready' && invState.data.summary.errors !== 0 && (
        <section className="surface-card-crafted rounded-[20px] p-5">
          <h2 className="font-display text-sm font-bold text-ink">
            {invState.data.summary.errors === null
              ? 'Could Not Check for Device Errors'
              : `Devices With Errors (${invState.data.summary.errors})`}
          </h2>
          <p className="mt-1 text-xs text-ink-secondary">
            {invState.data.summary.errors === null
              ? "Windows did not say which devices have errors, so some may be missing here. Refresh to try again."
              : 'To open one, right-click the Start button and choose Device Manager.'}
          </p>
          {invState.data.problems.map((p) => (
            <div key={p.deviceId} className="mt-3 border-t border-border pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-display text-sm font-semibold text-ink">{p.deviceName}</span>
                <span className="rounded-md bg-coral-strong px-2 py-0.5 text-[10.5px] font-semibold text-white">
                  Code {p.errorCode}
                </span>
                {p.deviceName === 'Unknown device' && (
                  <span className="font-mono text-[11px] break-all text-ink-muted">{p.deviceId}</span>
                )}
              </div>
              <p className="mt-1 text-xs text-ink-secondary">
                {p.meaning} {p.nextStep}
              </p>
            </div>
          ))}
        </section>
      )}

      {subTab === 'inventory' && (
        <section className="surface-card-crafted overflow-hidden rounded-[20px]">
          {invState.status === 'loading' ? (
            <div className="p-10 text-center text-sm text-ink-muted">
              Loading installed hardware drivers...
            </div>
          ) : invState.status === 'error' ? (
            <div className="flex flex-col items-center justify-center gap-3 p-10 text-center">
              <p className="text-sm font-medium text-coral-accent">{invState.error}</p>
              <button
                type="button"
                onClick={() => void loadInventory()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
              >
                <RefreshCw size={13} />
                Retry
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-elevated/60 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                    <th className="px-5 py-3">Device</th>
                    <th className="px-3 py-3">Class</th>
                    <th className="px-3 py-3">Provider</th>
                    <th className="px-3 py-3">Version</th>
                    <th className="px-3 py-3">Date</th>
                    <th className="px-5 py-3 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredDrivers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-10 text-center text-sm text-ink-muted">
                        No drivers match the current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredDrivers.map((d, idx) => (
                      <tr
                        key={`${d.deviceClass}-${d.deviceName}-${d.version}-${idx}`}
                        className="hover:bg-elevated/50"
                      >
                        <td className="max-w-[280px] truncate px-5 py-3 font-medium text-ink">
                          {d.deviceName}
                        </td>
                        <td
                          title={d.deviceClass}
                          className="px-3 py-3 text-[11.5px] text-ink-secondary"
                        >
                          {formatDeviceClass(d.deviceClass)}
                        </td>
                        <td
                          title={d.provider || d.manufacturer || undefined}
                          className="max-w-[220px] truncate px-3 py-3 text-ink-secondary"
                        >
                          {d.provider || d.manufacturer || '—'}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11.5px] text-ink numeric-table">
                          {d.version || '—'}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11.5px] text-ink-muted numeric-table">
                          {d.isMicrosoftInbox ? 'Built-in' : d.date || '—'}
                        </td>
                        <td className="px-5 py-3 text-right">
                          {d.health === 'error' ? (
                            <span className="rounded-md bg-coral-strong px-2 py-0.5 text-[10.5px] font-semibold text-white">
                              Device Error
                            </span>
                          ) : d.health === 'unsigned' ? (
                            <span className="rounded-md bg-amber-strong px-2 py-0.5 text-[10.5px] font-semibold text-white dark:bg-amber-accent dark:text-anchor">
                              Unsigned
                            </span>
                          ) : d.health === 'aging' ? (
                            <span className="rounded-md border border-amber-accent/40 bg-amber-accent/12 px-2 py-0.5 text-[10.5px] font-semibold text-amber-strong dark:text-amber-accent">
                              Aging ({formatDriverAge(d.ageDays ?? 0)})
                            </span>
                          ) : d.isMicrosoftInbox ? (
                            <span className="rounded-md bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-ink-secondary">
                              Built-in
                            </span>
                          ) : (
                            <span className="rounded-md bg-emerald-strong px-2 py-0.5 text-[10.5px] font-semibold text-white dark:bg-emerald-accent dark:text-anchor">
                              Signed
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {subTab === 'wua' && (
        <section className="surface-card-crafted rounded-[20px] p-6">
          {wuaState.status === 'idle' ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <ShieldCheck size={28} className="text-ink-muted" />
              <div className="font-display text-base font-bold text-ink">
                Windows Driver Updates
              </div>
              <p className="max-w-md text-xs text-ink-secondary">
                Checks Microsoft Windows Update for signed optional and recommended driver updates
                for your hardware.
              </p>
              <button
                type="button"
                onClick={() => void handleScanWua()}
                className="mt-1 rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-emerald-accent dark:text-anchor"
              >
                Check Windows Updates
              </button>
            </div>
          ) : wuaState.status === 'loading' ? (
            <div className="py-10 text-center text-sm text-ink-muted">
              Checking Windows Update for driver updates (may take 10–25s)...
            </div>
          ) : wuaState.status === 'error' ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <p className="text-sm font-medium text-coral-accent">{wuaState.error}</p>
              <button
                type="button"
                onClick={() => void handleScanWua()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
              >
                <RefreshCw size={13} />
                Retry
              </button>
            </div>
          ) : wuaState.updates.length === 0 ? (
            <div className="flex flex-col items-center gap-2.5 py-10 text-center">
              <CheckCircle2 size={28} className="text-emerald-strong dark:text-emerald-accent" />
              <div className="font-display text-base font-bold text-ink">
                Windows Update has nothing newer
              </div>
              <p className="max-w-md text-xs text-ink-secondary">
                The maker of your hardware may have a newer driver on its own website.
              </p>
              {invState.status === 'ready' && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <VendorLinks links={invState.data.vendorLinks} />
                </div>
              )}
              <div className="mt-1 flex flex-wrap items-center justify-center gap-2.5 text-[11px] text-ink-muted">
                <span>Checked {formatRelativeDate(wuaState.scannedAt)}</span>
                <button
                  type="button"
                  onClick={() => void handleScanWua()}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-elevated px-2.5 py-1 text-xs font-semibold text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
                >
                  <RefreshCw size={12} />
                  Check again
                </button>
                <button
                  type="button"
                  disabled={openingWindowsUpdate}
                  onClick={() => void handleOpenWindowsUpdate()}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-elevated px-2.5 py-1 text-xs font-semibold text-ink-secondary transition-colors hover:border-border-strong hover:text-ink disabled:opacity-50"
                >
                  <ExternalLink size={12} />
                  {openingWindowsUpdate ? 'Opening...' : 'Open Windows Update'}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-xs font-semibold text-ink">
                    {wuaState.updates.length} driver update
                    {wuaState.updates.length === 1 ? '' : 's'} available
                  </span>
                  <span className="text-[11px] text-ink-muted">
                    Checked {formatRelativeDate(wuaState.scannedAt)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleScanWua()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
                  >
                    <RefreshCw size={12} />
                    Check again
                  </button>
                  <button
                    type="button"
                    disabled={openingWindowsUpdate}
                    onClick={() => void handleOpenWindowsUpdate()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-strong px-3.5 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50 dark:bg-emerald-accent dark:text-anchor"
                  >
                    <ExternalLink size={13} />
                    {openingWindowsUpdate ? 'Opening...' : 'Open Windows Update'}
                  </button>
                </div>
              </div>

              <div className="divide-y divide-border">
                {wuaState.updates.map((u, idx) => (
                  <div
                    key={`${u.title}-${idx}`}
                    className="flex flex-col justify-between gap-2 py-3.5 sm:flex-row sm:items-center"
                  >
                    <div>
                      <div className="font-display text-sm font-semibold text-ink">{u.title}</div>
                      <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] text-ink-muted">
                        <span>{u.driverClass || 'Driver'}</span>
                        {u.manufacturer && <span>{u.manufacturer}</span>}
                        {u.versionDate && <span>Date: {u.versionDate}</span>}
                        <span>{formatBytes(u.maxDownloadBytes)}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {u.isOptional && (
                        <span className="rounded-md bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-ink-secondary">
                          Optional
                        </span>
                      )}
                      {u.rebootRequired && (
                        <span className="rounded-md bg-amber-strong px-2 py-0.5 text-[10.5px] font-semibold text-white dark:bg-amber-accent dark:text-anchor">
                          Restart
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {subTab === 'winget' && (
        <PersonalOffNote>
          Only apps installed for everyone on this PC are checked here. Apps installed for one
          person are left out {personalOffReason}.
        </PersonalOffNote>
      )}

      {subTab === 'winget' && (
        <section className="surface-card-crafted rounded-[20px] p-6">
          {wingetState.status === 'idle' ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <PackageCheck size={28} className="text-ink-muted" />
              <div className="font-display text-base font-bold text-ink">
                App &amp; System Component Updates
              </div>
              <p className="max-w-md text-xs text-ink-secondary">
                Checks installed apps, runtimes, and desktop tools against Microsoft&apos;s official
                catalog for newer versions.
              </p>
              <button
                type="button"
                onClick={() => void handleScanWinget()}
                className="mt-1 rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-emerald-accent dark:text-anchor"
              >
                Check App Updates
              </button>
            </div>
          ) : wingetState.status === 'loading' ? (
            <div className="py-10 text-center text-sm text-ink-muted">
              Checking for app updates...
            </div>
          ) : wingetState.status === 'unavailable' ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <PackageCheck size={28} className="text-amber-strong dark:text-amber-accent" />
              <div className="font-display text-base font-bold text-ink">
                App Installer (Winget) Is Not Installed
              </div>
              <p className="max-w-md text-xs text-ink-secondary">
                Windows Package Manager is built into Windows 11 and available as an official free
                update for Windows 10 via Microsoft App Installer.
              </p>
              {safeHttpsUrl(wingetState.installUrl) && (
                <a
                  href={safeHttpsUrl(wingetState.installUrl)!}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 inline-flex items-center gap-1.5 rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-emerald-accent dark:text-anchor"
                >
                  Get Microsoft App Installer
                  <ExternalLink size={13} />
                </a>
              )}
            </div>
          ) : wingetState.status === 'error' ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <p className="max-w-xl text-sm font-medium text-coral-accent">{wingetState.error}</p>
              <button
                type="button"
                onClick={() => void handleScanWinget()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
              >
                <RefreshCw size={13} />
                Retry
              </button>
            </div>
          ) : wingetState.upgrades.length === 0 ? (
            <div className="flex flex-col items-center gap-2.5 py-10 text-center">
              <CheckCircle2 size={28} className="text-emerald-strong dark:text-emerald-accent" />
              <div className="font-display text-base font-bold text-ink">No App Updates Found</div>
              <p className="max-w-md text-xs text-ink-secondary">
                This covers the apps in Microsoft&apos;s catalog (winget). Other apps have to be
                updated from inside the app or on its website.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2.5 text-[11px] text-ink-muted">
                <span>Checked {formatRelativeDate(wingetState.scannedAt)}</span>
                <button
                  type="button"
                  disabled={isWingetBusy}
                  onClick={() => void handleScanWinget()}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-elevated px-2.5 py-1 text-xs font-semibold text-ink-secondary transition-colors hover:border-border-strong hover:text-ink disabled:opacity-45"
                >
                  <RefreshCw size={12} />
                  Check again
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-xs font-semibold text-ink">
                    {wingetState.upgrades.length} update
                    {wingetState.upgrades.length === 1 ? '' : 's'} available
                  </span>
                  <span className="text-[11px] text-ink-muted">
                    Checked {formatRelativeDate(wingetState.scannedAt)}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={isWingetBusy}
                  onClick={() => void handleScanWinget()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink-secondary transition-colors hover:border-border-strong hover:text-ink disabled:opacity-45"
                >
                  <RefreshCw size={12} />
                  Check again
                </button>
              </div>

              {wingetState.unreadableCount > 0 && (
                <p className="text-xs font-medium text-amber-strong dark:text-amber-accent">
                  {wingetState.unreadableCount} more update
                  {wingetState.unreadableCount === 1 ? ' is' : 's are'} available, but RigPulse could not
                  read the details. To see them, open PowerShell from the Start menu and type
                  &quot;winget upgrade&quot;.
                </p>
              )}

              <div className="divide-y divide-border">
                {wingetState.upgrades.map((pkg, idx) => {
                  const rowKey = getWingetRowKey(pkg, idx);
                  const isBusy = upgradingId === rowKey;
                  return (
                    <div
                      key={rowKey}
                      className="flex flex-col justify-between gap-3 py-3.5 sm:flex-row sm:items-center"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-display text-sm font-semibold text-ink">
                            {pkg.name}
                          </span>
                          <span
                            className={cn(
                              'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                              pkg.kind === 'runtime'
                                ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                                : 'bg-elevated text-ink-secondary'
                            )}
                          >
                            {pkg.kind === 'runtime' ? 'System Component' : 'App'}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] text-ink-muted numeric-table">
                          <span>{pkg.id}</span>
                          <span>
                            {pkg.currentVersion} →{' '}
                            <strong className="text-emerald-strong dark:text-emerald-accent">
                              {pkg.availableVersion}
                            </strong>
                          </span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {pkg.upgradeStrategy === 'self-updated' ? (
                          <span
                            title="Built-in Microsoft Edge updates via edge://settings/help rather than Winget"
                            className="rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink-secondary"
                          >
                            Updates itself
                          </span>
                        ) : (
                          <>
                            {(() => {
                              const lowerPkgId = pkg.id.toLowerCase();
                              const isProtectedRuntime =
                                lowerPkgId === 'microsoft.edge' ||
                                lowerPkgId.startsWith('microsoft.vcredist.') ||
                                lowerPkgId.startsWith('microsoft.dotnet.') ||
                                lowerPkgId.startsWith('microsoft.windowsdesktop.') ||
                                lowerPkgId.startsWith('microsoft.edgewebview2runtime') ||
                                lowerPkgId.startsWith('microsoft.vclibs.') ||
                                lowerPkgId.startsWith('microsoft.windowsappruntime.') ||
                                lowerPkgId.startsWith('microsoft.desktopappinstaller');
                              if (isProtectedRuntime) {
                                return (
                                  <span
                                    title="Shared Windows component required by installed apps"
                                    className="inline-flex items-center rounded-xl border border-border bg-elevated px-2.5 py-1.5 text-[11px] font-medium text-ink-muted"
                                  >
                                    Required by apps
                                  </span>
                                );
                              }
                              return confirmUninstallId === rowKey ? (
                                <span className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isWingetBusy}
                                    onClick={() => void handleWingetAction(pkg, rowKey, 'uninstall')}
                                    className="rounded-xl bg-coral-strong px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-45"
                                  >
                                    Confirm Uninstall
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isWingetBusy}
                                    onClick={() => setConfirmUninstallId(null)}
                                    className="rounded-xl border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-ink-secondary disabled:opacity-45"
                                  >
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isWingetBusy}
                                  onClick={() => setConfirmUninstallId(rowKey)}
                                  className="inline-flex items-center gap-1 rounded-xl border border-border bg-elevated px-2.5 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:border-coral-accent/40 hover:text-coral-accent disabled:opacity-45"
                                >
                                  <Trash2 size={13} />
                                  Uninstall
                                </button>
                              );
                            })()}

                            <button
                              type="button"
                              disabled={isWingetBusy}
                              onClick={() =>
                                void handleWingetAction(
                                  pkg,
                                  rowKey,
                                  pkg.upgradeStrategy === 'side-by-side' ? 'install' : 'upgrade'
                                )
                              }
                              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-strong px-3.5 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-45 dark:bg-emerald-accent dark:text-anchor"
                            >
                              <Download size={13} />
                              {isBusy
                                ? 'Working...'
                                : pkg.upgradeStrategy === 'side-by-side'
                                  ? 'Install Latest'
                                  : 'Upgrade'}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {upgradeLog && (
            <div className="mt-4">
              <button
                type="button"
                aria-expanded={showUpgradeLog}
                onClick={() => setShowUpgradeLog((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted transition-colors hover:text-ink"
              >
                {showUpgradeLog ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                {showUpgradeLog ? 'Hide details' : 'Show details'}
              </button>
              {showUpgradeLog && (
                <pre className="mt-2 max-h-52 overflow-auto rounded-xl border border-border bg-anchor p-4 font-mono text-[11px] text-on-anchor-muted">
                  {upgradeLog}
                </pre>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
