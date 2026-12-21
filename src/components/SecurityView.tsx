import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Cpu,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Lock,
  MapPin,
  Mic,
  Network,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { apiGet, apiPost } from '../lib/api';
import { formatRelativeDate } from '../lib/format';
import type {
  DefenderExclusionItem,
  DefenderExclusionsSnapshot,
  DefenderExclusionType,
  PrivacyAccessEntry,
  PrivacyAccessLogSnapshot,
  PrivacyCapabilityId,
  SecurityBadgeTone,
  SecurityCheckItem,
  SecurityCheckStatus,
  SecurityCheckupSnapshot,
} from '../types/rigpulse';

type SecurityTab = 'checkup' | 'exclusions' | 'privacy';
type ExclusionFilter = 'all' | 'high' | DefenderExclusionType;
type PrivacyFilter = 'all' | PrivacyCapabilityId;

let cachedCheckup: SecurityCheckupSnapshot | null = null;
let cachedExclusions: DefenderExclusionsSnapshot | null = null;
let cachedPrivacy: PrivacyAccessLogSnapshot | null = null;

function statusPillClass(status: SecurityCheckStatus): string {
  switch (status) {
    case 'protected':
      return 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor';
    case 'attention':
      return 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor';
    case 'off':
      return 'bg-coral-strong text-white';
    default:
      return 'bg-elevated text-ink-secondary';
  }
}

function statusLabel(status: SecurityCheckStatus): string {
  switch (status) {
    case 'protected':
      return 'Protected';
    case 'attention':
      return 'Attention';
    case 'off':
      return 'Off';
    default:
      return 'Unknown';
  }
}

function detailChipClass(tone: SecurityBadgeTone): string {
  switch (tone) {
    case 'ok':
      return 'border border-emerald-accent/30 bg-elevated text-emerald-strong dark:text-emerald-accent';
    case 'warn':
      return 'border border-amber-accent/35 bg-elevated text-amber-strong dark:text-amber-accent';
    case 'danger':
      return 'border border-coral-accent/35 bg-elevated text-coral-accent';
    default:
      return 'border border-border bg-elevated text-ink-secondary';
  }
}

function checkIcon(id: string) {
  switch (id) {
    case 'antivirus':
      return ShieldCheck;
    case 'firewall':
      return Network;
    case 'encryption':
      return HardDrive;
    case 'hardware-security':
      return Cpu;
    case 'uac':
      return UserCheck;
    case 'remote-access':
      return Lock;
    default:
      return Shield;
  }
}

function exclusionTypeLabel(type: DefenderExclusionType): string {
  switch (type) {
    case 'path':
      return 'Folder / File';
    case 'extension':
      return 'File Type';
    case 'process':
      return 'App / Process';
    case 'ip':
      return 'Network IP';
  }
}

function capabilityIcon(cap: PrivacyCapabilityId) {
  switch (cap) {
    case 'camera':
      return Camera;
    case 'microphone':
      return Mic;
    case 'location':
      return MapPin;
  }
}

function ScoreRing({ scorePct }: { scorePct: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(scorePct)));
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped / 100);
  const strokeColor =
    clamped >= 80
      ? '#10b981'
      : clamped >= 50
        ? '#f59e0b'
        : '#ef4444';

  return (
    <div className="relative flex h-[84px] w-[84px] shrink-0 items-center justify-center">
      <svg
        width="84"
        height="84"
        viewBox="0 0 84 84"
        shapeRendering="geometricPrecision"
        aria-hidden="true"
        className="-rotate-90"
      >
        <circle
          cx="42"
          cy="42"
          r={radius}
          fill="none"
          stroke="rgba(255, 255, 255, 0.12)"
          strokeWidth="7"
        />
        <circle
          cx="42"
          cy="42"
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="numeric-kpi font-display text-[22px] font-bold text-on-anchor">
          {clamped}%
        </span>
      </div>
    </div>
  );
}

export function SecurityView({ isAdmin }: { isAdmin: boolean }) {
  const [tab, setTab] = useState<SecurityTab>('checkup');

  // Tab 1: Security Checkup (hydrated from session cache so tab switching feels instant)
  const [checkup, setCheckup] = useState<SecurityCheckupSnapshot | null>(() => cachedCheckup);
  const [checkupLoading, setCheckupLoading] = useState(() => !cachedCheckup);
  const [checkupError, setCheckupError] = useState<string | null>(null);

  // Tab 2: Antivirus Exclusions
  const [exclusions, setExclusions] = useState<DefenderExclusionsSnapshot | null>(() => cachedExclusions);
  const [exclusionsLoading, setExclusionsLoading] = useState(false);
  const [exclusionsError, setExclusionsError] = useState<string | null>(null);
  const [exclusionFilter, setExclusionFilter] = useState<ExclusionFilter>('all');
  const [exclusionQuery, setExclusionQuery] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  // Tab 3: Camera, Mic & Location Privacy Log
  const [privacy, setPrivacy] = useState<PrivacyAccessLogSnapshot | null>(() => cachedPrivacy);
  const [privacyLoading, setPrivacyLoading] = useState(false);
  const [privacyError, setPrivacyError] = useState<string | null>(null);
  const [privacyFilter, setPrivacyFilter] = useState<PrivacyFilter>('all');
  const [onlyUsedApps, setOnlyUsedApps] = useState(true);
  const [privacyQuery, setPrivacyQuery] = useState('');

  // Shared UI states
  const [openingSettingId, setOpeningSettingId] = useState<string | null>(null);
  const [openingPathId, setOpeningPathId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const mountedRef = useRef(true);
  const checkupSeqRef = useRef(0);
  const checkupAbortRef = useRef<AbortController | null>(null);
  const exclusionsSeqRef = useRef(0);
  const exclusionsAbortRef = useRef<AbortController | null>(null);
  const privacySeqRef = useRef(0);
  const privacyAbortRef = useRef<AbortController | null>(null);
  const exclusionsLoadedRef = useRef(false);
  const privacyLoadedRef = useRef(false);

  const loadCheckup = useCallback(async () => {
    checkupAbortRef.current?.abort();
    const controller = new AbortController();
    checkupAbortRef.current = controller;
    const seq = ++checkupSeqRef.current;
    setCheckupLoading(true);
    setCheckupError(null);
    try {
      const res = await apiGet<SecurityCheckupSnapshot>('/api/security/checkup', controller.signal);
      if (controller.signal.aborted || !mountedRef.current || seq !== checkupSeqRef.current) return;
      cachedCheckup = res;
      setCheckup(res);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current || seq !== checkupSeqRef.current) return;
      setCheckupError(
        err instanceof Error ? err.message : 'Could not load PC Security Checkup.'
      );
    } finally {
      if (!controller.signal.aborted && mountedRef.current && seq === checkupSeqRef.current) {
        setCheckupLoading(false);
      }
    }
  }, []);

  const loadExclusions = useCallback(async () => {
    exclusionsAbortRef.current?.abort();
    const controller = new AbortController();
    exclusionsAbortRef.current = controller;
    const seq = ++exclusionsSeqRef.current;
    exclusionsLoadedRef.current = true;
    setExclusionsLoading(true);
    setExclusionsError(null);
    try {
      const res = await apiGet<DefenderExclusionsSnapshot>(
        '/api/security/exclusions',
        controller.signal
      );
      if (controller.signal.aborted || !mountedRef.current || seq !== exclusionsSeqRef.current) return;
      cachedExclusions = res;
      setExclusions(res);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current || seq !== exclusionsSeqRef.current) return;
      setExclusionsError(
        err instanceof Error ? err.message : 'Could not inspect Windows Defender exclusions.'
      );
    } finally {
      if (!controller.signal.aborted && mountedRef.current && seq === exclusionsSeqRef.current) {
        setExclusionsLoading(false);
      }
    }
  }, []);

  const loadPrivacy = useCallback(async () => {
    privacyAbortRef.current?.abort();
    const controller = new AbortController();
    privacyAbortRef.current = controller;
    const seq = ++privacySeqRef.current;
    privacyLoadedRef.current = true;
    setPrivacyLoading(true);
    setPrivacyError(null);
    try {
      const res = await apiGet<PrivacyAccessLogSnapshot>('/api/security/privacy', controller.signal);
      if (controller.signal.aborted || !mountedRef.current || seq !== privacySeqRef.current) return;
      cachedPrivacy = res;
      setPrivacy(res);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current || seq !== privacySeqRef.current) return;
      setPrivacyError(
        err instanceof Error
          ? err.message
          : 'Could not read Windows Camera, Microphone & Location privacy history.'
      );
    } finally {
      if (!controller.signal.aborted && mountedRef.current && seq === privacySeqRef.current) {
        setPrivacyLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadCheckup();
    return () => {
      mountedRef.current = false;
      checkupAbortRef.current?.abort();
      exclusionsAbortRef.current?.abort();
      privacyAbortRef.current?.abort();
    };
  }, [loadCheckup]);

  useEffect(() => {
    if (tab === 'exclusions' && !exclusionsLoadedRef.current) {
      void loadExclusions();
    } else if (tab === 'privacy' && !privacyLoadedRef.current) {
      void loadPrivacy();
    }
  }, [tab, loadExclusions, loadPrivacy]);

  const handleOpenSetting = useCallback(async (settingId: string) => {
    setOpeningSettingId(settingId);
    setBanner(null);
    try {
      const res = await apiPost<{ ok: true; label: string }>('/api/security/open-setting', {
        settingId,
      });
      if (!mountedRef.current) return;
      setBanner({ kind: 'ok', text: `Opened ${res.label} in Windows.` });
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not open that Windows Settings screen.',
      });
    } finally {
      if (mountedRef.current) {
        setOpeningSettingId(null);
      }
    }
  }, []);

  const handleRemoveExclusion = useCallback(
    async (item: DefenderExclusionItem) => {
      if (removingId !== null) return;
      if (confirmRemoveId !== item.id) {
        setConfirmRemoveId(item.id);
        return;
      }
      setRemovingId(item.id);
      setBanner(null);
      try {
        await apiPost('/api/security/exclusions/remove', {
          type: item.type,
          value: item.value,
        });
        if (!mountedRef.current) return;
        setConfirmRemoveId(null);
        setBanner({
          kind: 'ok',
          text: `Removed exclusion "${item.value}". You can restore it as Administrator in Safety & Updates.`,
        });
        await loadExclusions();
      } catch (err) {
        if (!mountedRef.current) return;
        setBanner({
          kind: 'err',
          text: err instanceof Error ? err.message : 'Failed to remove Windows Defender exclusion.',
        });
      } finally {
        if (mountedRef.current) {
          setRemovingId(null);
        }
      }
    },
    [confirmRemoveId, loadExclusions, removingId]
  );

  const handleOpenAppFolder = useCallback(async (entry: PrivacyAccessEntry) => {
    if (!entry.executablePath) return;
    setOpeningPathId(entry.id);
    setBanner(null);
    try {
      await apiPost('/api/storage/open-explorer', {
        path: entry.executablePath,
        selectFile: true,
      });
      if (!mountedRef.current) return;
      setBanner({ kind: 'ok', text: `Opened app location for ${entry.appName} in File Explorer.` });
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Could not open that app folder (the file may have been uninstalled or moved).',
      });
    } finally {
      if (mountedRef.current) {
        setOpeningPathId(null);
      }
    }
  }, []);

  const filteredExclusions = useMemo(() => {
    const items = exclusions?.exclusions ?? [];
    const q = exclusionQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (exclusionFilter === 'high' && item.risk !== 'high') return false;
      if (
        exclusionFilter !== 'all' &&
        exclusionFilter !== 'high' &&
        item.type !== exclusionFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.value.toLowerCase().includes(q) ||
        item.reason.toLowerCase().includes(q) ||
        exclusionTypeLabel(item.type).toLowerCase().includes(q)
      );
    });
  }, [exclusions, exclusionFilter, exclusionQuery]);

  const filteredPrivacyEntries = useMemo(() => {
    const items = privacy?.entries ?? [];
    const q = privacyQuery.trim().toLowerCase();
    return items.filter((entry) => {
      if (privacyFilter !== 'all' && entry.capability !== privacyFilter) return false;
      if (onlyUsedApps && !entry.hasUsed && !entry.isActiveNow) return false;
      if (!q) return true;
      return (
        entry.appName.toLowerCase().includes(q) ||
        (entry.executablePath && entry.executablePath.toLowerCase().includes(q)) ||
        entry.capabilityLabel.toLowerCase().includes(q)
      );
    });
  }, [privacy, privacyFilter, onlyUsedApps, privacyQuery]);

  const handleRefreshActive = useCallback(() => {
    setBanner(null);
    if (tab === 'checkup') {
      void loadCheckup();
    } else if (tab === 'exclusions') {
      void loadExclusions();
    } else {
      void loadPrivacy();
    }
  }, [tab, loadCheckup, loadExclusions, loadPrivacy]);

  const isActiveLoading =
    (tab === 'checkup' && checkupLoading) ||
    (tab === 'exclusions' && exclusionsLoading) ||
    (tab === 'privacy' && privacyLoading);

  return (
    <div className="flex flex-col gap-5 pb-8">
      {/* Header + Sub-tab Switcher */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-[24px] font-bold tracking-tight text-ink">
            PC Security
          </h1>
          <p className="mt-1 text-[13.5px] text-ink-secondary">
            Plain-English check of your built-in Windows protections, hidden antivirus exclusions,
            and camera, microphone, or location privacy history.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRefreshActive}
            disabled={isActiveLoading}
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2 text-[13px] font-medium text-ink transition-colors hover:bg-elevated disabled:opacity-60"
          >
            <RefreshCw size={14} className={cn(isActiveLoading && 'animate-spin')} />
            Refresh
          </button>
        </div>
      </div>

      {/* Sub-tabs */}
      <div
        role="tablist"
        aria-label="PC Security sections"
        className="flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-card p-1.5"
      >
        {(
          [
            {
              id: 'checkup',
              label: 'Security Checkup',
              icon: ShieldCheck,
              badge:
                checkup && checkup.summary.offCount > 0
                  ? `${checkup.summary.offCount} Off`
                  : null,
              badgeTone: 'danger' as const,
            },
            {
              id: 'exclusions',
              label: 'Antivirus Exclusions',
              icon: ShieldAlert,
              badge:
                exclusions && exclusions.summary.highRiskCount > 0
                  ? `${exclusions.summary.highRiskCount} Risk`
                  : null,
              badgeTone: 'danger' as const,
            },
            {
              id: 'privacy',
              label: 'Camera, Mic & Location',
              icon: Camera,
              badge:
                privacy && privacy.summary.activeNowTotal > 0
                  ? `${privacy.summary.activeNowTotal} In Use`
                  : null,
              badgeTone: 'danger' as const,
            },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setTab(item.id);
                setConfirmRemoveId(null);
                setBanner(null);
              }}
              className={cn(
                'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-[13px] font-semibold transition-colors',
                active
                  ? 'bg-anchor text-on-anchor shadow-sm dark:bg-emerald-accent dark:text-anchor'
                  : 'text-ink-secondary hover:bg-elevated hover:text-ink'
              )}
            >
              <Icon size={15} strokeWidth={2} />
              <span>{item.label}</span>
              {item.badge && (
                <span
                  className={cn(
                    'rounded-md px-1.5 py-0.5 text-[11px] font-bold',
                    item.badgeTone === 'danger'
                      ? 'bg-coral-strong text-white'
                      : 'bg-amber-accent text-white dark:text-anchor'
                  )}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Action feedback banner */}
      {banner && (
        <div
          role={banner.kind === 'err' ? 'alert' : 'status'}
          className={cn(
            'flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-[13px] font-medium',
            banner.kind === 'ok'
              ? 'border-emerald-accent/30 bg-card text-emerald-strong dark:text-emerald-accent'
              : 'border-coral-accent/35 bg-card text-coral-accent'
          )}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-xs font-semibold text-ink-muted hover:text-ink"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ==================== TAB 1: PC SECURITY CHECKUP ==================== */}
      {tab === 'checkup' && (
        <div className="flex flex-col gap-5">
          {checkupLoading && !checkup ? (
            <div className="surface-card-crafted flex items-center justify-center gap-3 rounded-[20px] p-10 text-sm text-ink-muted">
              <RefreshCw size={16} className="animate-spin text-emerald-strong dark:text-emerald-accent" />
              <span>
                Checking Windows Defender, Firewall, Encryption, Hardware Security, and Remote Access...
              </span>
            </div>
          ) : checkupError && !checkup ? (
            <div className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-8 text-center">
              <ShieldOff size={28} className="text-coral-accent" />
              <div className="font-display text-base font-bold text-ink">
                Could not load Security Checkup
              </div>
              <p className="max-w-md text-xs text-ink-secondary">{checkupError}</p>
              <button
                type="button"
                onClick={() => void loadCheckup()}
                className="rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white dark:bg-emerald-accent dark:text-anchor"
              >
                Try Again
              </button>
            </div>
          ) : checkup ? (
            <>
              {checkupError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-coral-accent/35 bg-card px-4 py-3 text-[13px] font-medium text-coral-accent"
                >
                  <span>Could not refresh Security Checkup: {checkupError} (showing last snapshot).</span>
                  <button
                    type="button"
                    onClick={() => void loadCheckup()}
                    disabled={checkupLoading}
                    className="rounded-lg border border-coral-accent/35 bg-elevated px-3 py-1 text-xs font-semibold text-ink hover:bg-sunken disabled:opacity-60"
                  >
                    Retry
                  </button>
                </div>
              )}

              {/* Hero Security Posture Anchor Card */}
              <section className="surface-anchor-crafted rounded-[22px] p-6">
                <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex items-center gap-5">
                    <ScoreRing scorePct={checkup.summary.scorePct} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            'rounded-lg px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide',
                            statusPillClass(checkup.summary.overallStatus)
                          )}
                        >
                          {checkup.summary.overallStatus === 'protected'
                            ? 'All Clear'
                            : checkup.summary.overallStatus === 'attention'
                              ? 'Worth Reviewing'
                              : 'Action Needed'}
                        </span>
                        <span className="text-[12px] text-on-anchor-muted">
                          Checked {formatRelativeDate(checkup.scannedAt).toLowerCase()}
                        </span>
                      </div>
                      <h2 className="mt-2 font-display text-[20px] font-bold leading-snug text-on-anchor">
                        {checkup.summary.verdict}
                      </h2>
                      <p className="mt-1 text-[13px] text-on-anchor-muted">
                        Read-only check using built-in Windows security APIs — zero extra background
                        agents or drivers.
                      </p>
                    </div>
                  </div>

                  {/* Compact Scorecard Counters + Windows Security Button */}
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/5 px-3.5 py-2.5">
                      <div className="px-2 text-center">
                        <div className="numeric-kpi font-display text-[20px] font-bold text-emerald-400">
                          {checkup.summary.protectedCount}
                        </div>
                        <div className="mt-0.5 text-[11px] font-medium text-on-anchor-muted">
                          Protected
                        </div>
                      </div>
                      <div className="h-7 w-px bg-white/10" />
                      <div className="px-2 text-center">
                        <div
                          className={cn(
                            'numeric-kpi font-display text-[20px] font-bold',
                            checkup.summary.attentionCount > 0
                              ? 'text-amber-400'
                              : 'text-on-anchor-muted'
                          )}
                        >
                          {checkup.summary.attentionCount}
                        </div>
                        <div className="mt-0.5 text-[11px] font-medium text-on-anchor-muted">
                          Attention
                        </div>
                      </div>
                      <div className="h-7 w-px bg-white/10" />
                      <div className="px-2 text-center">
                        <div
                          className={cn(
                            'numeric-kpi font-display text-[20px] font-bold',
                            checkup.summary.offCount > 0 ? 'text-red-400' : 'text-on-anchor-muted'
                          )}
                        >
                          {checkup.summary.offCount}
                        </div>
                        <div className="mt-0.5 text-[11px] font-medium text-on-anchor-muted">
                          Off
                        </div>
                      </div>
                      {checkup.summary.unknownCount > 0 && (
                        <>
                          <div className="h-7 w-px bg-white/10" />
                          <div className="px-2 text-center">
                            <div className="numeric-kpi font-display text-[20px] font-bold text-amber-400">
                              {checkup.summary.unknownCount}
                            </div>
                            <div className="mt-0.5 text-[11px] font-medium text-on-anchor-muted">
                              Unverified
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleOpenSetting('windows-security')}
                      disabled={openingSettingId === 'windows-security'}
                      className="inline-flex items-center gap-2 rounded-xl bg-emerald-strong px-4 py-2.5 text-[13px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60 dark:bg-emerald-accent dark:text-anchor"
                    >
                      <ExternalLink size={14} />
                      Open Windows Security
                    </button>
                  </div>
                </div>
              </section>

              {/* 6 Plain-English Protection Cards */}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                {checkup.checks.map((item: SecurityCheckItem) => {
                  const Icon = checkIcon(item.id);
                  return (
                    <article
                      key={item.id}
                      className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-elevated text-ink">
                              <Icon size={18} strokeWidth={1.9} />
                            </div>
                            <div>
                              <h3 className="font-display text-[15px] font-bold text-ink">
                                {item.title}
                              </h3>
                              <p className="mt-0.5 text-[13px] font-semibold text-ink-secondary">
                                {item.headline}
                              </p>
                            </div>
                          </div>

                          <span
                            className={cn(
                              'shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold',
                              statusPillClass(item.status)
                            )}
                          >
                            {statusLabel(item.status)}
                          </span>
                        </div>

                        <p className="mt-3 text-[13px] leading-relaxed text-ink-secondary">
                          {item.explanation}
                        </p>

                        {item.badges.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {item.badges.map((b) => (
                              <span
                                key={b.label}
                                className={cn(
                                  'rounded-lg px-2.5 py-1 text-[11.5px] font-semibold',
                                  detailChipClass(b.tone)
                                )}
                              >
                                {b.label}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3.5">
                        <span className="min-w-0 flex-1 text-[12px] text-ink-muted">
                          <strong className="font-semibold text-ink-secondary">Why it matters:</strong>{' '}
                          {item.whyItMatters}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleOpenSetting(item.settingId)}
                          disabled={openingSettingId === item.settingId}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-[12px] font-semibold text-ink transition-colors hover:bg-sunken disabled:opacity-60"
                        >
                          <ExternalLink size={13} />
                          {item.actionLabel}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* ==================== TAB 2: ANTIVIRUS EXCLUSIONS AUDIT ==================== */}
      {tab === 'exclusions' && (
        <div className="flex flex-col gap-5">
          {/* Plain-English Explainer Card */}
          <section className="surface-card-crafted rounded-[20px] p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-3xl">
                <h2 className="font-display text-[17px] font-bold text-ink">
                  Hidden Windows Defender Exclusions
                </h2>
                <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">
                  An exclusion tells Windows Defender to skip scanning a specific folder, file type,
                  or app. Password stealers and malware frequently add broad exclusions (like{' '}
                  <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[12px] text-ink">
                    C:\
                  </code>
                  ,{' '}
                  <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[12px] text-ink">
                    Downloads
                  </code>
                  , or{' '}
                  <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[12px] text-ink">
                    .exe
                  </code>
                  ) so antivirus ignores them. Keep only items you added on purpose.
                </p>
              </div>
              {!exclusions?.requiresAdmin && (
                <button
                  type="button"
                  onClick={() => void handleOpenSetting('virus-protection')}
                  disabled={openingSettingId === 'virus-protection'}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-border bg-elevated px-3.5 py-2 text-[12.5px] font-semibold text-ink transition-colors hover:bg-sunken"
                >
                  <ExternalLink size={13} />
                  Open Defender Settings
                </button>
              )}
            </div>
          </section>

          {exclusionsError && exclusions && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-coral-accent/35 bg-card px-4 py-3 text-[13px] font-medium text-coral-accent"
            >
              <span>Could not refresh Defender exclusions: {exclusionsError} (showing last snapshot).</span>
              <button
                type="button"
                onClick={() => void loadExclusions()}
                disabled={exclusionsLoading}
                className="rounded-lg border border-coral-accent/35 bg-elevated px-3 py-1 text-xs font-semibold text-ink hover:bg-sunken disabled:opacity-60"
              >
                Retry
              </button>
            </div>
          )}

          {exclusionsLoading && !exclusions ? (
            <div className="surface-card-crafted flex items-center justify-center gap-3 rounded-[20px] p-10 text-sm text-ink-muted">
              <RefreshCw size={16} className="animate-spin text-emerald-strong dark:text-emerald-accent" />
              <span>Inspecting Windows Defender exclusion list...</span>
            </div>
          ) : exclusionsError && !exclusions ? (
            <div className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-8 text-center">
              <AlertTriangle size={26} className="text-coral-accent" />
              <div className="font-display text-base font-bold text-ink">
                Could not read Windows Defender exclusions
              </div>
              <p className="max-w-md text-xs text-ink-secondary">{exclusionsError}</p>
              <button
                type="button"
                onClick={() => void loadExclusions()}
                className="rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white dark:bg-emerald-accent dark:text-anchor"
              >
                Try Again
              </button>
            </div>
          ) : exclusions?.requiresAdmin ? (
            <div className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-10 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-accent/30 bg-elevated text-amber-strong dark:text-amber-accent">
                <Lock size={22} />
              </div>
              <h3 className="font-display text-[17px] font-bold text-ink">
                Administrator Permission Required
              </h3>
              <p className="max-w-lg text-[13.5px] leading-relaxed text-ink-secondary">
                Windows hides Defender exclusions from standard apps so malware cannot peek at or
                tamper with them. Launch{' '}
                <span className="font-mono text-[12.5px] font-semibold text-ink">
                  DGC_RigPulse.exe
                </span>{' '}
                as Administrator to audit and safely clean exclusions right here, or inspect them
                directly in Windows Security.
              </p>
              <button
                type="button"
                onClick={() => void handleOpenSetting('virus-protection')}
                disabled={openingSettingId === 'virus-protection'}
                className="mt-1 inline-flex items-center gap-2 rounded-xl bg-emerald-strong px-4 py-2.5 text-[13px] font-semibold text-white dark:bg-emerald-accent dark:text-anchor"
              >
                <ExternalLink size={14} />
                Open Virus & Threat Protection
              </button>
            </div>
          ) : exclusions && exclusions.summary.totalCount === 0 ? (
            <div className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-10 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-accent text-white dark:text-anchor">
                <CheckCircle2 size={24} />
              </div>
              <h3 className="font-display text-[17px] font-bold text-ink">
                No Hidden Antivirus Exclusions Found
              </h3>
              <p className="max-w-md text-[13.5px] text-ink-secondary">
                Windows Defender has zero skipped folders, file types, apps, or IP addresses. Every
                location on your PC is being scanned normally.
              </p>
            </div>
          ) : exclusions ? (
            <>
              {/* Summary Strip + Filters */}
              <div className="surface-card-crafted flex flex-col gap-4 rounded-[20px] p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-lg bg-elevated px-3 py-1.5 text-[12.5px] font-semibold text-ink">
                      Total: <span className="numeric-table font-bold">{exclusions.summary.totalCount}</span>
                    </span>
                    <span
                      className={cn(
                        'rounded-lg px-3 py-1.5 text-[12.5px] font-bold',
                        exclusions.summary.highRiskCount > 0
                          ? 'bg-coral-strong text-white'
                          : 'bg-elevated text-ink-muted'
                      )}
                    >
                      High Risk: <span className="numeric-table">{exclusions.summary.highRiskCount}</span>
                    </span>
                    <span
                      className={cn(
                        'rounded-lg px-3 py-1.5 text-[12.5px] font-bold',
                        exclusions.summary.reviewCount > 0
                          ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                          : 'bg-elevated text-ink-muted'
                      )}
                    >
                      To Review: <span className="numeric-table">{exclusions.summary.reviewCount}</span>
                    </span>
                  </div>

                  <div className="relative w-full sm:w-64">
                    <Search
                      size={14}
                      className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted"
                    />
                    <input
                      type="text"
                      value={exclusionQuery}
                      onChange={(e) => {
                        setExclusionQuery(e.target.value);
                        setConfirmRemoveId(null);
                      }}
                      placeholder="Filter exclusions..."
                      aria-label="Filter antivirus exclusions"
                      className="w-full rounded-xl border border-border bg-elevated py-2 pr-3 pl-9 text-[13px] text-ink placeholder:text-ink-muted"
                    />
                  </div>
                </div>

                {/* Filter Pills */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'high', label: 'High Risk Only' },
                      { id: 'path', label: `Folders (${exclusions.summary.pathCount})` },
                      { id: 'extension', label: `File Types (${exclusions.summary.extensionCount})` },
                      { id: 'process', label: `Apps (${exclusions.summary.processCount})` },
                      { id: 'ip', label: `Network (${exclusions.summary.ipCount})` },
                    ] as const
                  ).map((pill) => {
                    const selected = exclusionFilter === pill.id;
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        onClick={() => {
                          setExclusionFilter(pill.id);
                          setConfirmRemoveId(null);
                        }}
                        className={cn(
                          'rounded-lg px-3 py-1.5 text-[12px] font-semibold transition-colors',
                          selected
                            ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                            : 'bg-elevated text-ink-secondary hover:text-ink'
                        )}
                      >
                        {pill.label}
                      </button>
                    );
                  })}
                </div>

                {/* Exclusions List */}
                {filteredExclusions.length === 0 ? (
                  <div className="rounded-2xl border border-border bg-elevated p-6 text-center text-[13px] text-ink-muted">
                    No exclusions match your current filter.
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {filteredExclusions.map((item) => {
                      const isConfirming = confirmRemoveId === item.id;
                      const isRemoving = removingId === item.id;
                      return (
                        <div
                          key={item.id}
                          className="flex flex-col justify-between gap-3 rounded-2xl border border-border bg-elevated p-4 sm:flex-row sm:items-center"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={cn(
                                  'rounded-md px-2 py-0.5 text-[11px] font-bold',
                                  item.risk === 'high'
                                    ? 'bg-coral-strong text-white'
                                    : 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                                )}
                              >
                                {item.riskLabel}
                              </span>
                              <span className="rounded-md border border-border bg-card px-2 py-0.5 text-[11px] font-semibold text-ink-secondary">
                                {exclusionTypeLabel(item.type)}
                              </span>
                              <code className="break-all font-mono text-[13px] font-semibold text-ink">
                                {item.value}
                              </code>
                            </div>
                            <p className="mt-1.5 text-[12.5px] text-ink-secondary">{item.reason}</p>
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            {isConfirming && (
                              <button
                                type="button"
                                onClick={() => setConfirmRemoveId(null)}
                                disabled={removingId !== null}
                                className="rounded-xl border border-border bg-card px-3 py-1.5 text-[12px] font-semibold text-ink-secondary hover:text-ink disabled:opacity-50"
                              >
                                Cancel
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={!isAdmin || removingId !== null}
                              onClick={() => void handleRemoveExclusion(item)}
                              title={
                                isAdmin
                                  ? 'Remove this Windows Defender exclusion'
                                  : 'Run DGC_RigPulse.exe as Administrator to remove exclusions'
                              }
                              className={cn(
                                'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[12px] font-semibold transition-colors disabled:opacity-50',
                                isConfirming
                                  ? 'bg-coral-strong text-white'
                                  : 'border border-border bg-card text-ink hover:bg-sunken'
                              )}
                            >
                              {!isAdmin ? <Lock size={13} /> : <Trash2 size={13} />}
                              {!isAdmin
                                ? 'Admin Required'
                                : isRemoving
                                  ? 'Removing...'
                                  : isConfirming
                                    ? 'Confirm Remove'
                                    : 'Remove'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* ==================== TAB 3: CAMERA, MIC & LOCATION PRIVACY LOG ==================== */}
      {tab === 'privacy' && (
        <div className="flex flex-col gap-5">
          {privacyLoading && !privacy ? (
            <div className="surface-card-crafted flex items-center justify-center gap-3 rounded-[20px] p-10 text-sm text-ink-muted">
              <RefreshCw size={16} className="animate-spin text-emerald-strong dark:text-emerald-accent" />
              <span>Reading Windows Camera, Microphone, and Location privacy log...</span>
            </div>
          ) : privacyError && !privacy ? (
            <div className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-8 text-center">
              <AlertTriangle size={26} className="text-coral-accent" />
              <div className="font-display text-base font-bold text-ink">
                Could not load Privacy Access Log
              </div>
              <p className="max-w-md text-xs text-ink-secondary">{privacyError}</p>
              <button
                type="button"
                onClick={() => void loadPrivacy()}
                className="rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white dark:bg-emerald-accent dark:text-anchor"
              >
                Try Again
              </button>
            </div>
          ) : privacy ? (
            <>
              {privacyError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-coral-accent/35 bg-card px-4 py-3 text-[13px] font-medium text-coral-accent"
                >
                  <span>Could not refresh Privacy Access Log: {privacyError} (showing last snapshot).</span>
                  <button
                    type="button"
                    onClick={() => void loadPrivacy()}
                    disabled={privacyLoading}
                    className="rounded-lg border border-coral-accent/35 bg-elevated px-3 py-1 text-xs font-semibold text-ink hover:bg-sunken disabled:opacity-60"
                  >
                    Retry
                  </button>
                </div>
              )}

              {/* 3 Sensor Summary Cards */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {(['camera', 'microphone', 'location'] as const).map((capId) => {
                  const cap = privacy.capabilities[capId];
                  const Icon = capabilityIcon(capId);
                  return (
                    <article
                      key={capId}
                      className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-elevated text-ink">
                            <Icon size={18} strokeWidth={1.9} />
                          </div>
                          <div>
                            <h2 className="font-display text-[15.5px] font-bold text-ink">
                              {cap.label}
                            </h2>
                            <div className="mt-0.5 text-[12px] text-ink-muted">
                              <span className="numeric-table font-semibold text-ink-secondary">
                                {cap.usedAppsCount}
                              </span>{' '}
                              {cap.usedAppsCount === 1 ? 'app has' : 'apps have'} used it
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1">
                          <span
                            className={cn(
                              'rounded-lg px-2.5 py-0.5 text-[11px] font-bold',
                              cap.accessState === 'blocked'
                                ? 'bg-anchor text-on-anchor dark:bg-elevated dark:text-ink'
                                : cap.accessState === 'allowed'
                                  ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                                  : 'bg-elevated text-ink-secondary'
                            )}
                          >
                            {cap.accessState === 'blocked'
                              ? 'Blocked'
                              : cap.accessState === 'allowed'
                                ? 'Allowed'
                                : 'Unknown'}
                          </span>
                          {cap.accessState === 'allowed' && cap.desktopAccessState === 'blocked' && (
                            <span className="rounded-lg border border-border bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-ink-secondary">
                              Desktop apps blocked
                            </span>
                          )}
                          {cap.activeNowCount > 0 && (
                            <span className="rounded-lg bg-coral-strong px-2 py-0.5 text-[10.5px] font-bold text-white">
                              In Use Now ({cap.activeNowCount})
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
                        <button
                          type="button"
                          onClick={() => void handleOpenSetting(cap.settingId)}
                          disabled={openingSettingId === cap.settingId}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-[12px] font-semibold text-ink transition-colors hover:bg-sunken"
                        >
                          <ExternalLink size={12.5} />
                          Windows Settings
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>

              {/* Filterable App Access Log */}
              <section className="surface-card-crafted flex flex-col gap-4 rounded-[20px] p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-[16px] font-bold text-ink">
                      Recent Camera, Microphone & Location Activity
                    </h3>
                    <p className="mt-0.5 text-[12.5px] text-ink-secondary">
                      Recorded automatically by Windows whenever an app turns on your webcam,
                      microphone, or location.
                    </p>
                  </div>

                  <div className="relative w-full sm:w-64">
                    <Search
                      size={14}
                      className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted"
                    />
                    <input
                      type="text"
                      value={privacyQuery}
                      onChange={(e) => setPrivacyQuery(e.target.value)}
                      placeholder="Search apps..."
                      aria-label="Search privacy log apps"
                      className="w-full rounded-xl border border-border bg-elevated py-2 pr-3 pl-9 text-[13px] text-ink placeholder:text-ink-muted"
                    />
                  </div>
                </div>

                {/* Sensor Filter Pills + Used-Only Toggle */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'all', label: 'All Sensors' },
                        { id: 'camera', label: 'Camera' },
                        { id: 'microphone', label: 'Microphone' },
                        { id: 'location', label: 'Location' },
                      ] as const
                    ).map((pill) => {
                      const selected = privacyFilter === pill.id;
                      return (
                        <button
                          key={pill.id}
                          type="button"
                          onClick={() => setPrivacyFilter(pill.id)}
                          className={cn(
                            'rounded-lg px-3 py-1.5 text-[12px] font-semibold transition-colors',
                            selected
                              ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                              : 'bg-elevated text-ink-secondary hover:text-ink'
                          )}
                        >
                          {pill.label}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={() => setOnlyUsedApps((v) => !v)}
                    aria-pressed={onlyUsedApps}
                    className={cn(
                      'rounded-lg border px-3 py-1.5 text-[12px] font-semibold transition-colors',
                      onlyUsedApps
                        ? 'border-emerald-strong/40 bg-emerald-strong text-white dark:border-emerald-accent/40 dark:bg-emerald-accent dark:text-anchor'
                        : 'border-border bg-elevated text-ink-secondary hover:text-ink'
                    )}
                  >
                    {onlyUsedApps ? 'Showing: Apps With History' : 'Showing: All Permitted Apps'}
                  </button>
                </div>

                {privacy.truncated && (
                  <div className="rounded-xl border border-border bg-elevated px-3.5 py-2 text-[12px] text-ink-secondary">
                    Showing the 250 most recent records out of {privacy.summary.totalEntries} logged
                    by Windows.
                  </div>
                )}

                {/* Activity Rows */}
                {filteredPrivacyEntries.length === 0 ? (
                  <div className="flex flex-col items-center gap-2.5 rounded-2xl border border-border bg-elevated p-8 text-center">
                    <div className="font-display text-[14px] font-bold text-ink">
                      No matching sensor activity
                    </div>
                    <p className="text-[12.5px] text-ink-muted">
                      {onlyUsedApps
                        ? 'No apps have recorded usage for this filter yet.'
                        : 'Try clearing your search or switching sensor filters.'}
                    </p>
                    {onlyUsedApps && (
                      <button
                        type="button"
                        onClick={() => setOnlyUsedApps(false)}
                        className="mt-1 rounded-xl border border-border bg-card px-3.5 py-1.5 text-[12px] font-semibold text-ink transition-colors hover:bg-sunken"
                      >
                        Show all permitted apps
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {filteredPrivacyEntries.map((entry) => {
                      const CapIcon = capabilityIcon(entry.capability);
                      return (
                        <div
                          key={entry.id}
                          className="flex flex-col justify-between gap-3 rounded-2xl border border-border bg-elevated px-4 py-3 sm:flex-row sm:items-center"
                        >
                          <div className="flex min-w-0 items-start gap-3">
                            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-ink-secondary">
                              <CapIcon size={15} />
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate font-display text-[14px] font-bold text-ink">
                                  {entry.appName}
                                </span>
                                <span className="rounded-md border border-border bg-card px-2 py-0.5 text-[11px] font-semibold text-ink-secondary">
                                  {entry.capabilityLabel}
                                </span>
                                <span className="text-[11px] font-medium text-ink-muted">
                                  {entry.isPackaged ? 'Microsoft Store App' : 'Desktop App'}
                                </span>
                                {entry.isActiveNow && (
                                  <span className="rounded-md bg-coral-strong px-2 py-0.5 text-[11px] font-bold text-white">
                                    In Use Now
                                  </span>
                                )}
                              </div>
                              {entry.executablePath && (
                                <div
                                  className="mt-0.5 truncate font-mono text-[11.5px] text-ink-muted"
                                  title={entry.executablePath}
                                >
                                  {entry.executablePath}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-3 self-end sm:self-center">
                            <div
                              className="text-right"
                              title={
                                entry.lastUsedAt
                                  ? new Date(entry.lastUsedAt).toLocaleString()
                                  : undefined
                              }
                            >
                              <div className="numeric-table text-[12.5px] font-semibold text-ink">
                                {entry.isActiveNow
                                  ? 'Active right now'
                                  : entry.lastUsedAt
                                    ? formatRelativeDate(entry.lastUsedAt)
                                    : 'Never used'}
                              </div>
                              {entry.lastUsedAt && !entry.isActiveNow && (
                                <div className="text-[11px] text-ink-muted">Last accessed</div>
                              )}
                            </div>

                            {entry.executablePath && (
                              <button
                                type="button"
                                onClick={() => void handleOpenAppFolder(entry)}
                                disabled={openingPathId === entry.id}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-[12px] font-semibold text-ink transition-colors hover:bg-sunken disabled:opacity-60"
                                title="Show this app in Windows File Explorer"
                              >
                                <FolderOpen size={13} />
                                Show File
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
