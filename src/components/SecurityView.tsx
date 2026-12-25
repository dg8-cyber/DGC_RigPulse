import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Camera,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Lock,
  MapPin,
  Mic,
  Network,
  Play,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Square,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { usePersonalOffReason } from '../lib/account';
import { cn } from '../lib/cn';
import { apiGet, apiPost } from '../lib/api';
import { formatRelativeDate } from '../lib/format';
import { getPcChecksSnapshot, recordPcCheckResult } from '../lib/pcChecks';
import type {
  DefenderActionStatus,
  DefenderExclusionItem,
  DefenderExclusionsSnapshot,
  DefenderExclusionType,
  DefenderThreatHistorySnapshot,
  FirewallAppRuleItem,
  FirewallAppRulesSnapshot,
  PrivacyAccessEntry,
  PrivacyAccessLogSnapshot,
  PrivacyCapabilityId,
  SecurityBadgeTone,
  SecurityCheckItem,
  SecurityCheckStatus,
  SecurityCheckupSnapshot,
} from '../types/rigpulse';
import { PersonalOffNote } from './AccountNotice';

type SecurityTab = 'checkup' | 'threats' | 'firewall' | 'exclusions' | 'privacy';
type ExclusionFilter = 'all' | 'high' | DefenderExclusionType;
type FirewallFilter = 'all' | 'public' | 'orphaned' | 'enabled' | 'disabled';
type PrivacyFilter = 'all' | PrivacyCapabilityId;

let cachedCheckup: SecurityCheckupSnapshot | null = null;
let cachedCheckupAt = 0;
let cachedThreats: DefenderThreatHistorySnapshot | null = null;
let cachedScanStatus: DefenderActionStatus | null = null;
let cachedFirewallRules: FirewallAppRulesSnapshot | null = null;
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
    case 'security-updates':
      return CalendarClock;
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

/** Names every outcome, so an allowed or ignored threat is never counted as handled. */
function describeThreatCounts(summary: DefenderThreatHistorySnapshot['summary']): string {
  if (summary.totalDetections === 0) return 'none recorded';
  if (summary.handledCount === summary.totalDetections) return 'all blocked or removed';
  return [
    { count: summary.activeCount, text: summary.activeCount === 1 ? 'needs attention' : 'need attention' },
    { count: summary.allowedCount, text: 'allowed' },
    { count: summary.ignoredCount, text: 'with no action taken' },
    { count: summary.unknownCount, text: 'with an unknown result' },
    { count: summary.handledCount, text: 'blocked or removed' },
  ]
    .filter(({ count }) => count > 0)
    .map(({ count, text }) => `${count} ${text}`)
    .join(', ');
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

function pickLatestCheckup(): { data: SecurityCheckupSnapshot | null; at: number } {
  const pcChecks = getPcChecksSnapshot();
  const fromPcChecks = pcChecks.answers.security ?? null;
  const pcAt = fromPcChecks && pcChecks.runs.security?.ok ? pcChecks.runs.security.at : 0;
  if (cachedCheckup && fromPcChecks) {
    return pcAt > cachedCheckupAt
      ? { data: fromPcChecks, at: pcAt }
      : { data: cachedCheckup, at: cachedCheckupAt };
  }
  if (cachedCheckup) return { data: cachedCheckup, at: cachedCheckupAt };
  if (fromPcChecks) return { data: fromPcChecks, at: pcAt };
  return { data: null, at: 0 };
}

export function SecurityView({ isAdmin }: { isAdmin: boolean }) {
  const personalOffReason = usePersonalOffReason();
  const [tab, setTab] = useState<SecurityTab>('checkup');

  // Tab 1: Security Checkup (hydrated from whichever of session cache or Overview PC check is newest)
  const [checkup, setCheckup] = useState<SecurityCheckupSnapshot | null>(
    () => pickLatestCheckup().data
  );
  const [checkupLoading, setCheckupLoading] = useState(() => !pickLatestCheckup().data);
  const [checkupError, setCheckupError] = useState<string | null>(null);

  // Tab 2: Virus Scan & Threat History
  const [threats, setThreats] = useState<DefenderThreatHistorySnapshot | null>(() => cachedThreats);
  const [threatsLoading, setThreatsLoading] = useState(false);
  const [threatsError, setThreatsError] = useState<string | null>(null);
  const [scanStatus, setScanStatus] = useState<DefenderActionStatus | null>(() => cachedScanStatus);
  const [startingScanAction, setStartingScanAction] = useState<
    'quick-scan' | 'update-definitions' | null
  >(null);

  // Tab 3: Windows Firewall App Rules
  const [firewallRules, setFirewallRules] = useState<FirewallAppRulesSnapshot | null>(
    () => cachedFirewallRules
  );
  const [firewallLoading, setFirewallLoading] = useState(false);
  const [firewallError, setFirewallError] = useState<string | null>(null);
  const [firewallFilter, setFirewallFilter] = useState<FirewallFilter>('all');
  const [firewallUserAppsOnly, setFirewallUserAppsOnly] = useState(true);
  const [firewallQuery, setFirewallQuery] = useState('');
  const [togglingRuleName, setTogglingRuleName] = useState<string | null>(null);

  // Tab 4: Antivirus Exclusions
  const [exclusions, setExclusions] = useState<DefenderExclusionsSnapshot | null>(() => cachedExclusions);
  const [exclusionsLoading, setExclusionsLoading] = useState(false);
  const [exclusionsError, setExclusionsError] = useState<string | null>(null);
  const [exclusionFilter, setExclusionFilter] = useState<ExclusionFilter>('all');
  const [exclusionQuery, setExclusionQuery] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  // Tab 5: Camera, Mic & Location Privacy Log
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
  const threatsSeqRef = useRef(0);
  const threatsAbortRef = useRef<AbortController | null>(null);
  const scanStatusSeqRef = useRef(0);
  const firewallSeqRef = useRef(0);
  const firewallAbortRef = useRef<AbortController | null>(null);
  const exclusionsSeqRef = useRef(0);
  const exclusionsAbortRef = useRef<AbortController | null>(null);
  const privacySeqRef = useRef(0);
  const privacyAbortRef = useRef<AbortController | null>(null);
  const scanPollTimerRef = useRef<number | null>(null);
  const defenderActionLockRef = useRef(false);
  const firewallToggleLockRef = useRef(false);
  const exclusionRemoveLockRef = useRef(false);
  const threatsLoadedRef = useRef(false);
  const firewallLoadedRef = useRef(false);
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
      cachedCheckupAt = Date.now();
      setCheckup(res);
      recordPcCheckResult('security', { security: res });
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

  const loadThreats = useCallback(async () => {
    threatsAbortRef.current?.abort();
    const controller = new AbortController();
    threatsAbortRef.current = controller;
    const seq = ++threatsSeqRef.current;
    const statusSeq = scanStatusSeqRef.current;
    threatsLoadedRef.current = true;
    setThreatsLoading(true);
    setThreatsError(null);
    try {
      const [historyRes, statusRes] = await Promise.all([
        apiGet<DefenderThreatHistorySnapshot>('/api/security/threats', controller.signal),
        apiGet<DefenderActionStatus>('/api/security/defender/scan-status', controller.signal).catch(
          () => null
        ),
      ]);
      if (controller.signal.aborted || !mountedRef.current || seq !== threatsSeqRef.current) return;
      cachedThreats = historyRes;
      setThreats(historyRes);
      if (statusRes && !defenderActionLockRef.current && statusSeq === scanStatusSeqRef.current) {
        cachedScanStatus = statusRes;
        setScanStatus(statusRes);
      }
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current || seq !== threatsSeqRef.current) return;
      setThreatsError(
        err instanceof Error ? err.message : 'Could not load Windows Defender threat history.'
      );
    } finally {
      if (!controller.signal.aborted && mountedRef.current && seq === threatsSeqRef.current) {
        setThreatsLoading(false);
      }
    }
  }, []);

  const loadFirewallRules = useCallback(async () => {
    firewallAbortRef.current?.abort();
    const controller = new AbortController();
    firewallAbortRef.current = controller;
    const seq = ++firewallSeqRef.current;
    firewallLoadedRef.current = true;
    setFirewallLoading(true);
    setFirewallError(null);
    try {
      const res = await apiGet<FirewallAppRulesSnapshot>(
        '/api/security/firewall-rules',
        controller.signal
      );
      if (controller.signal.aborted || !mountedRef.current || seq !== firewallSeqRef.current) return;
      cachedFirewallRules = res;
      setFirewallRules(res);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current || seq !== firewallSeqRef.current) return;
      setFirewallError(
        err instanceof Error ? err.message : 'Could not inspect Windows Firewall app rules.'
      );
    } finally {
      if (!controller.signal.aborted && mountedRef.current && seq === firewallSeqRef.current) {
        setFirewallLoading(false);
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
    if (personalOffReason) return;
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
  }, [personalOffReason]);

  useEffect(() => {
    if (personalOffReason) {
      cachedPrivacy = null;
      setPrivacy(null);
    }
  }, [personalOffReason]);

  useEffect(() => {
    mountedRef.current = true;
    const latest = pickLatestCheckup();
    if (latest.data && latest.at > 0 && Date.now() - latest.at < 60_000) {
      setCheckup(latest.data);
      setCheckupLoading(false);
    } else {
      void loadCheckup();
    }
    return () => {
      mountedRef.current = false;
      checkupAbortRef.current?.abort();
      threatsAbortRef.current?.abort();
      firewallAbortRef.current?.abort();
      exclusionsAbortRef.current?.abort();
      privacyAbortRef.current?.abort();
      if (scanPollTimerRef.current !== null) {
        window.clearTimeout(scanPollTimerRef.current);
        scanPollTimerRef.current = null;
      }
    };
  }, [loadCheckup]);

  useEffect(() => {
    if (tab === 'threats' && !threatsLoadedRef.current) {
      void loadThreats();
    } else if (tab === 'firewall' && !firewallLoadedRef.current) {
      void loadFirewallRules();
    } else if (tab === 'exclusions' && !exclusionsLoadedRef.current) {
      void loadExclusions();
    } else if (tab === 'privacy' && !privacyLoadedRef.current) {
      void loadPrivacy();
    }
  }, [tab, loadThreats, loadFirewallRules, loadExclusions, loadPrivacy]);

  // Poll Defender Quick Scan / Definition Update while running
  useEffect(() => {
    if (!scanStatus?.running) return;
    let cancelled = false;
    let activeController: AbortController | null = null;
    const poll = async () => {
      const pollSeq = ++scanStatusSeqRef.current;
      const controller = new AbortController();
      activeController = controller;
      try {
        const next = await apiGet<DefenderActionStatus>(
          '/api/security/defender/scan-status',
          controller.signal
        );
        if (cancelled || controller.signal.aborted || !mountedRef.current || pollSeq !== scanStatusSeqRef.current) {
          return;
        }
        cachedScanStatus = next;
        setScanStatus(next);
        if (next.running) {
          scanPollTimerRef.current = window.setTimeout(() => void poll(), 1500);
        } else {
          void loadThreats();
          void loadCheckup();
        }
      } catch {
        if (!cancelled && !controller.signal.aborted && mountedRef.current && pollSeq === scanStatusSeqRef.current) {
          scanPollTimerRef.current = window.setTimeout(() => void poll(), 2500);
        }
      } finally {
        if (activeController === controller) activeController = null;
      }
    };
    scanPollTimerRef.current = window.setTimeout(() => void poll(), 1500);
    return () => {
      cancelled = true;
      activeController?.abort();
      if (scanPollTimerRef.current !== null) {
        window.clearTimeout(scanPollTimerRef.current);
        scanPollTimerRef.current = null;
      }
    };
  }, [scanStatus?.running, loadThreats, loadCheckup]);

  const handleStartDefenderAction = useCallback(
    async (action: 'quick-scan' | 'update-definitions') => {
      if (defenderActionLockRef.current || startingScanAction !== null || scanStatus?.running) {
        return;
      }
      defenderActionLockRef.current = true;
      scanStatusSeqRef.current += 1;
      setStartingScanAction(action);
      setBanner(null);
      try {
        const res = await apiPost<DefenderActionStatus>('/api/security/defender/action', {
          action,
        });
        if (!mountedRef.current) return;
        scanStatusSeqRef.current += 1;
        cachedScanStatus = res;
        setScanStatus(res);
      } catch (err) {
        if (!mountedRef.current) return;
        setBanner({
          kind: 'err',
          text:
            err instanceof Error
              ? err.message
              : 'Could not start Windows Defender scan or update.',
        });
      } finally {
        defenderActionLockRef.current = false;
        if (mountedRef.current) {
          setStartingScanAction(null);
        }
      }
    },
    [startingScanAction, scanStatus?.running]
  );

  const handleToggleFirewallRule = useCallback(
    async (rule: FirewallAppRuleItem) => {
      if (firewallToggleLockRef.current || togglingRuleName !== null || !rule.canToggle) return;
      firewallToggleLockRef.current = true;
      const nextEnabled = !rule.enabled;
      setTogglingRuleName(rule.name);
      setBanner(null);
      try {
        await apiPost('/api/security/firewall-rules/toggle', {
          name: rule.name,
          enabled: nextEnabled,
        });
        if (!mountedRef.current) return;
        setBanner({
          kind: 'ok',
          text: nextEnabled
            ? `Allowed "${rule.appName}" through Windows Firewall again.`
            : `Blocked inbound rule for "${rule.appName}". You can re-enable it here or in Safety & Updates.`,
        });
        await loadFirewallRules();
      } catch (err) {
        if (!mountedRef.current) return;
        setBanner({
          kind: 'err',
          text:
            err instanceof Error ? err.message : 'Could not update that Windows Firewall rule.',
        });
      } finally {
        firewallToggleLockRef.current = false;
        if (mountedRef.current) {
          setTogglingRuleName(null);
        }
      }
    },
    [togglingRuleName, loadFirewallRules]
  );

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
        setOpeningSettingId((prev) => (prev === settingId ? null : prev));
      }
    }
  }, []);

  const handleRemoveExclusion = useCallback(
    async (item: DefenderExclusionItem) => {
      if (exclusionRemoveLockRef.current || removingId !== null) return;
      if (confirmRemoveId !== item.id) {
        setConfirmRemoveId(item.id);
        return;
      }
      exclusionRemoveLockRef.current = true;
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
        exclusionRemoveLockRef.current = false;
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
        setOpeningPathId((prev) => (prev === entry.id ? null : prev));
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

  const filteredFirewallRules = useMemo(() => {
    const items = firewallRules?.rules ?? [];
    const q = firewallQuery.trim().toLowerCase();
    return items.filter((rule) => {
      if (firewallUserAppsOnly && rule.isSystemRule) return false;
      if (firewallFilter === 'public' && !(rule.enabled && rule.allowsPublic)) return false;
      if (firewallFilter === 'orphaned' && !rule.isOrphaned) return false;
      if (firewallFilter === 'enabled' && !rule.enabled) return false;
      if (firewallFilter === 'disabled' && rule.enabled) return false;
      if (!q) return true;
      return (
        rule.appName.toLowerCase().includes(q) ||
        rule.displayName.toLowerCase().includes(q) ||
        (rule.resolvedPath && rule.resolvedPath.toLowerCase().includes(q)) ||
        (rule.publisher && rule.publisher.toLowerCase().includes(q)) ||
        rule.localPort.toLowerCase().includes(q)
      );
    });
  }, [firewallRules, firewallUserAppsOnly, firewallFilter, firewallQuery]);

  const handleRefreshActive = useCallback(() => {
    setBanner(null);
    if (tab === 'checkup') {
      void loadCheckup();
    } else if (tab === 'threats') {
      void loadThreats();
    } else if (tab === 'firewall') {
      void loadFirewallRules();
    } else if (tab === 'exclusions') {
      void loadExclusions();
    } else {
      void loadPrivacy();
    }
  }, [tab, loadCheckup, loadThreats, loadFirewallRules, loadExclusions, loadPrivacy]);

  const scanNeedsAction =
    scanStatus?.outcome === 'needs-attention' || scanStatus?.outcome === 'error';

  const isActiveLoading =
    (tab === 'checkup' && checkupLoading) ||
    (tab === 'threats' && threatsLoading) ||
    (tab === 'firewall' && firewallLoading) ||
    (tab === 'exclusions' && exclusionsLoading) ||
    (tab === 'privacy' && privacyLoading);

  return (
    <div className="flex flex-col gap-5 pb-8">
      {/* Header + Sub-tab Switcher */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[24px] font-bold tracking-tight text-ink">
            PC Security
          </h1>
          <p className="mt-1 text-[13.5px] text-ink-secondary">
            Plain-English check of your built-in Windows protections, quick virus scans, firewall
            app permissions, hidden antivirus exclusions, and camera or microphone history.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={handleRefreshActive}
            disabled={isActiveLoading || (tab === 'privacy' && personalOffReason !== null)}
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-border bg-card px-3.5 py-2 text-[13px] font-medium text-ink transition-colors hover:bg-elevated disabled:opacity-60"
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
        className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-border bg-card p-1.5"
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
              id: 'threats',
              label: 'Virus Scan & Threats',
              icon: Shield,
              badge: scanStatus?.running
                ? 'Scanning'
                : threats && threats.summary.activeCount > 0
                  ? `${threats.summary.activeCount} Active`
                  : null,
              badgeTone: scanStatus?.running ? ('warn' as const) : ('danger' as const),
            },
            {
              id: 'firewall',
              label: 'Firewall Apps',
              icon: Network,
              badge:
                firewallRules && firewallRules.summary.publicUserRules > 0
                  ? `${firewallRules.summary.publicUserRules} Public`
                  : null,
              badgeTone: 'warn' as const,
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
                'inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-2 text-[12.5px] font-semibold transition-colors xl:px-3.5 xl:text-[13px]',
                active
                  ? 'bg-anchor text-on-anchor shadow-sm dark:bg-emerald-accent dark:text-anchor'
                  : 'text-ink-secondary hover:bg-elevated hover:text-ink'
              )}
            >
              <Icon size={14} strokeWidth={2} className="shrink-0" />
              <span>{item.label}</span>
              {item.badge && (
                <span
                  className={cn(
                    'whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10.5px] font-bold numeric-table',
                    item.badgeTone === 'danger'
                      ? 'bg-coral-strong text-white'
                      : 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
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
            className="text-xs font-semibold text-ink-secondary hover:text-ink"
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
                Checking Security Updates, Windows Defender, Firewall, Encryption, Hardware Security,
                and Remote Access...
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

              {/* Plain-English Protection Cards */}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                {checkup.checks.map((item: SecurityCheckItem) => {
                  const Icon = checkIcon(item.id);
                  return (
                    <article
                      key={item.id}
                      className={cn(
                        'surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5',
                        item.id === 'security-updates' && 'xl:col-span-2'
                      )}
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
                            {item.id === 'security-updates' && item.status === 'off'
                              ? 'Outdated'
                              : statusLabel(item.status)}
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

      {/* ==================== TAB 2: VIRUS SCAN & THREAT HISTORY ==================== */}
      {tab === 'threats' && (
        <div className="flex flex-col gap-5">
          {threatsError && threats && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-coral-accent/35 bg-card px-4 py-3 text-[13px] font-medium text-coral-accent"
            >
              <span>
                Could not refresh Defender threat history: {threatsError} (showing last snapshot).
              </span>
              <button
                type="button"
                onClick={() => void loadThreats()}
                disabled={threatsLoading}
                className="rounded-lg border border-coral-accent/35 bg-elevated px-3 py-1 text-xs font-semibold text-ink hover:bg-sunken disabled:opacity-60"
              >
                Retry
              </button>
            </div>
          )}

          {/* Quick Scan & Definition Update Action Card */}
          <section className="surface-card-crafted rounded-[20px] p-5">
            <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
              <div className="max-w-2xl">
                <h2 className="font-display text-[17px] font-bold text-ink">
                  Windows Defender Quick Scan & Virus List
                </h2>
                <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">
                  Run Microsoft&apos;s built-in Windows Defender Quick Scan right from here to
                  check common malware spots (startup folders, memory, and system files) without
                  installing any extra scanner.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleStartDefenderAction('quick-scan')}
                  disabled={Boolean(scanStatus?.running || startingScanAction)}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-strong px-4 py-2.5 text-[13px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-55 dark:bg-emerald-accent dark:text-anchor"
                >
                  {scanStatus?.running && scanStatus.action === 'quick-scan' ? (
                    <RefreshCw size={14} className="animate-spin" />
                  ) : (
                    <Play size={14} />
                  )}
                  {scanStatus?.running && scanStatus.action === 'quick-scan'
                    ? 'Quick Scan Running...'
                    : 'Run Quick Scan'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleStartDefenderAction('update-definitions')}
                  disabled={Boolean(scanStatus?.running || startingScanAction)}
                  className="inline-flex items-center gap-2 rounded-xl border border-border bg-elevated px-3.5 py-2.5 text-[13px] font-semibold text-ink transition-colors hover:bg-sunken disabled:opacity-55"
                >
                  {scanStatus?.running && scanStatus.action === 'update-definitions' ? (
                    <RefreshCw size={14} className="animate-spin" />
                  ) : (
                    <Download size={14} />
                  )}
                  Update Virus List
                </button>
              </div>
            </div>

            {scanStatus && scanStatus.outcome !== 'idle' && (
              <div
                role={scanNeedsAction ? 'alert' : 'status'}
                className={cn(
                  'mt-4 rounded-2xl border p-4',
                  scanStatus.outcome === 'running'
                    ? 'border-amber-accent/35 bg-elevated'
                    : scanStatus.outcome === 'clean'
                      ? 'border-emerald-accent/35 bg-elevated'
                      : scanStatus.outcome === 'stopped'
                        ? 'border-border bg-elevated'
                        : 'border-coral-accent/35 bg-elevated'
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                    {scanStatus.running ? (
                      <RefreshCw
                        size={15}
                        className="shrink-0 animate-spin text-amber-strong dark:text-amber-accent"
                      />
                    ) : scanStatus.outcome === 'clean' ? (
                      <CheckCircle2
                        size={15}
                        className="shrink-0 text-emerald-strong dark:text-emerald-accent"
                      />
                    ) : scanStatus.outcome === 'stopped' ? (
                      <Square size={13} className="shrink-0 text-ink-secondary" />
                    ) : (
                      <AlertTriangle size={15} className="shrink-0 text-coral-accent" />
                    )}
                    <span>{scanStatus.summary}</span>
                  </div>
                  {scanStatus.finishedAt && (
                    <span className="text-[11.5px] text-ink-muted">
                      Finished {formatRelativeDate(scanStatus.finishedAt).toLowerCase()}
                    </span>
                  )}
                </div>
                {scanStatus.outputLines.length > 0 && (
                  <pre className="mt-2.5 max-h-32 overflow-y-auto rounded-xl border border-border bg-card p-3 font-mono text-[11.5px] leading-relaxed text-ink-secondary">
                    {scanStatus.outputLines.slice(-8).join('\n')}
                  </pre>
                )}
                {scanNeedsAction && (
                  <button
                    type="button"
                    onClick={() => void handleOpenSetting('virus-protection')}
                    disabled={openingSettingId === 'virus-protection'}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-2 text-[12px] font-semibold text-ink transition-colors hover:bg-sunken disabled:opacity-60"
                  >
                    <ExternalLink size={13} />
                    Open Windows Security
                  </button>
                )}
              </div>
            )}
          </section>

          {threatsLoading && !threats ? (
            <div className="surface-card-crafted flex items-center justify-center gap-3 rounded-[20px] p-10 text-sm text-ink-muted">
              <RefreshCw
                size={16}
                className="animate-spin text-emerald-strong dark:text-emerald-accent"
              />
              <span>Reading Windows Defender scan status and blocked threat history...</span>
            </div>
          ) : threatsError && !threats ? (
            <div className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-8 text-center">
              <AlertTriangle size={26} className="text-coral-accent" />
              <div className="font-display text-base font-bold text-ink">
                Could not load Threat History
              </div>
              <p className="max-w-md text-xs text-ink-secondary">{threatsError}</p>
              <button
                type="button"
                onClick={() => void loadThreats()}
                className="rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white dark:bg-emerald-accent dark:text-anchor"
              >
                Try Again
              </button>
            </div>
          ) : threats ? (
            <>
              {/* 3 Plain-English Status Summary Cards */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div className="surface-card-crafted rounded-[20px] p-5">
                  <div className="text-[12px] font-semibold text-ink-muted">Virus Definitions</div>
                  <div className="mt-1.5 font-display text-[19px] font-bold text-ink">
                    {threats.status.signatureAgeDays === null
                      ? 'Unavailable'
                      : threats.status.signatureAgeDays === 0
                        ? 'Up to date (Today)'
                        : `${threats.status.signatureAgeDays} day${threats.status.signatureAgeDays === 1 ? '' : 's'} old`}
                  </div>
                  <div className="mt-1 font-mono text-[11.5px] text-ink-secondary">
                    {threats.status.signatureVersion
                      ? `Version ${threats.status.signatureVersion}`
                      : 'Managed by another antivirus or offline'}
                  </div>
                </div>

                <div className="surface-card-crafted rounded-[20px] p-5">
                  <div className="text-[12px] font-semibold text-ink-muted">Last Quick Scan</div>
                  <div className="mt-1.5 font-display text-[19px] font-bold text-ink">
                    {threats.status.quickScanEndTime
                      ? formatRelativeDate(threats.status.quickScanEndTime)
                      : threats.status.quickScanAgeDays !== null
                        ? threats.status.quickScanAgeDays === 0
                          ? 'Today'
                          : `${threats.status.quickScanAgeDays} days ago`
                        : 'No recent scan'}
                  </div>
                  <div className="mt-1 text-[12px] text-ink-secondary">
                    {threats.status.fullScanEndTime
                      ? `Last Full Scan: ${formatRelativeDate(threats.status.fullScanEndTime).toLowerCase()}`
                      : 'Quick scans check the most common threat spots'}
                  </div>
                </div>

                <div className="surface-card-crafted rounded-[20px] p-5">
                  <div className="text-[12px] font-semibold text-ink-muted">
                    Recorded Threat History
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2">
                    {!threats.defenderAvailable || !threats.historyReadable ? (
                      <span className="font-display text-[19px] font-bold text-ink">
                        {threats.defenderAvailable ? 'Could not check' : 'Unavailable'}
                      </span>
                    ) : (
                      <>
                        <span className="numeric-kpi font-display text-[22px] font-bold text-ink">
                          {threats.summary.totalDetections}
                        </span>
                        <span className="text-[12.5px] font-medium text-ink-secondary">
                          {describeThreatCounts(threats.summary)}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="mt-1 text-[12px] text-ink-secondary">
                    {!threats.defenderAvailable
                      ? 'Another antivirus may be managing threat protection on this PC'
                      : threats.historyReadable
                        ? 'Everything Windows Defender has detected on this PC'
                        : 'Windows did not hand over its threat history'}
                  </div>
                </div>
              </div>

              {/* Recent Detections List */}
              <section className="surface-card-crafted flex flex-col gap-4 rounded-[20px] p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-[16px] font-bold text-ink">
                      Threats Found by Windows Defender
                    </h3>
                    <p className="mt-0.5 text-[12.5px] text-ink-secondary">
                      Past detections stay listed here for your records. Anything that may still be on
                      this PC comes first.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleOpenSetting('virus-protection')}
                    disabled={openingSettingId === 'virus-protection'}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-border bg-elevated px-3.5 py-2 text-[12px] font-semibold text-ink transition-colors hover:bg-sunken"
                  >
                    <ExternalLink size={13} />
                    Open Protection History
                  </button>
                </div>

                {!threats.defenderAvailable && threats.detections.length === 0 ? (
                  <div className="flex flex-col items-center gap-2.5 rounded-2xl border border-border bg-elevated p-8 text-center">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-amber-accent/35 bg-card text-amber-strong dark:text-amber-accent">
                      <AlertTriangle size={22} />
                    </div>
                    <div className="font-display text-[15px] font-bold text-ink">
                      Windows Defender History Unavailable
                    </div>
                    <p className="max-w-md text-[12.5px] text-ink-secondary">
                      Windows Defender did not report threat history on this PC. If you use another
                      antivirus app, check its built-in history or open Windows Security.
                    </p>
                  </div>
                ) : !threats.historyReadable && threats.detections.length === 0 ? (
                  <div className="flex flex-col items-center gap-2.5 rounded-2xl border border-border bg-elevated p-8 text-center">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-amber-accent/35 bg-card text-amber-strong dark:text-amber-accent">
                      <AlertTriangle size={22} />
                    </div>
                    <div className="font-display text-[15px] font-bold text-ink">
                      Could Not Read Threat History
                    </div>
                    <p className="max-w-md text-[12.5px] text-ink-secondary">
                      Windows did not hand over its threat history, so RigPulse can&apos;t say whether
                      anything was found. Try again, or check Protection History in Windows Security.
                    </p>
                    <button
                      type="button"
                      onClick={() => void loadThreats()}
                      disabled={threatsLoading}
                      className="rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white disabled:opacity-60 dark:bg-emerald-accent dark:text-anchor"
                    >
                      Try Again
                    </button>
                  </div>
                ) : threats.detections.length === 0 ? (
                  <div className="flex flex-col items-center gap-2.5 rounded-2xl border border-border bg-elevated p-8 text-center">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor">
                      <CheckCircle2 size={22} />
                    </div>
                    <div className="font-display text-[15px] font-bold text-ink">
                      No Threat Detections Recorded
                    </div>
                    <p className="max-w-md text-[12.5px] text-ink-secondary">
                      Windows Defender has not recorded any malware or unwanted app detections on
                      this PC.
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {!threats.historyReadable && (
                      <p className="text-[12.5px] font-medium text-amber-strong dark:text-amber-accent">
                        Some records could not be read, so this list may be incomplete.
                      </p>
                    )}
                    {threats.detections.map((item) => (
                      <div
                        key={item.id}
                        className="flex flex-col gap-2 rounded-2xl border border-border bg-elevated p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={cn(
                                'rounded-md px-2 py-0.5 text-[11px] font-bold',
                                item.outcome === 'attention'
                                  ? 'bg-coral-strong text-white'
                                  : item.outcome === 'handled'
                                    ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                                    : 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                              )}
                            >
                              {item.actionLabel}
                            </span>
                            <span
                              className={cn(
                                'rounded-md border px-2 py-0.5 text-[11px] font-semibold',
                                item.severity === 'severe' || item.severity === 'high'
                                  ? 'border-coral-accent/35 bg-card text-coral-accent'
                                  : item.severity === 'moderate'
                                    ? 'border-amber-accent/35 bg-card text-amber-strong dark:text-amber-accent'
                                    : 'border-border bg-card text-ink-secondary'
                              )}
                            >
                              {item.severityLabel}
                            </span>
                            <span className="font-display text-[14px] font-bold text-ink">
                              {item.threatName}
                            </span>
                          </div>
                          {item.detectedAt && (
                            <span
                              className="text-[12px] font-medium text-ink-muted"
                              title={new Date(item.detectedAt).toLocaleString()}
                            >
                              {formatRelativeDate(item.detectedAt)}
                            </span>
                          )}
                        </div>

                        {item.actionNote && (
                          <p className="text-[12.5px] text-ink-secondary">{item.actionNote}</p>
                        )}

                        {item.resources.length > 0 && (
                          <div className="flex flex-col gap-1">
                            {item.resources.map((res, idx) => (
                              <div
                                key={`${item.id}-res-${idx}`}
                                className="flex items-start gap-2 text-[12px] text-ink-secondary"
                              >
                                <span className="shrink-0 rounded bg-card px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted">
                                  {res.kind}
                                </span>
                                <code className="break-all font-mono text-[11.5px] text-ink-secondary">
                                  {res.target}
                                </code>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                    {threats.summary.totalDetections > threats.detections.length && (
                      <p className="text-[12.5px] text-ink-muted">
                        Showing {threats.detections.length} of {threats.summary.totalDetections}. Open
                        Protection History to see the rest.
                      </p>
                    )}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </div>
      )}

      {/* ==================== TAB 3: WINDOWS FIREWALL APP RULES ==================== */}
      {tab === 'firewall' && (
        <div className="flex flex-col gap-5">
          <section className="surface-card-crafted rounded-[20px] p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-3xl">
                <h2 className="font-display text-[17px] font-bold text-ink">
                  Apps Allowed Through Windows Firewall
                </h2>
                <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">
                  These apps have rules letting them accept incoming network connections. Watch out
                  for unfamiliar apps open on <strong>Public Wi-Fi</strong> or{' '}
                  <strong>Missing Apps</strong> left behind after uninstalling old software. The
                  rules that belong to Windows itself are locked here, so you can&apos;t turn off
                  one that Windows needs.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleOpenSetting('firewall')}
                disabled={openingSettingId === 'firewall'}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-border bg-elevated px-3.5 py-2 text-[12.5px] font-semibold text-ink transition-colors hover:bg-sunken"
              >
                <ExternalLink size={13} />
                Open Firewall Settings
              </button>
            </div>
          </section>

          {firewallError && firewallRules && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-coral-accent/35 bg-card px-4 py-3 text-[13px] font-medium text-coral-accent"
            >
              <span>
                Could not refresh Windows Firewall app rules: {firewallError} (showing last
                snapshot).
              </span>
              <button
                type="button"
                onClick={() => void loadFirewallRules()}
                disabled={firewallLoading}
                className="rounded-lg border border-coral-accent/35 bg-elevated px-3 py-1 text-xs font-semibold text-ink hover:bg-sunken disabled:opacity-60"
              >
                Retry
              </button>
            </div>
          )}

          {firewallLoading && !firewallRules ? (
            <div className="surface-card-crafted flex items-center justify-center gap-3 rounded-[20px] p-10 text-sm text-ink-muted">
              <RefreshCw
                size={16}
                className="animate-spin text-emerald-strong dark:text-emerald-accent"
              />
              <span>Inspecting Windows Firewall inbound app rules...</span>
            </div>
          ) : firewallError && !firewallRules ? (
            <div className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-8 text-center">
              <AlertTriangle size={26} className="text-coral-accent" />
              <div className="font-display text-base font-bold text-ink">
                Could not load Firewall App Rules
              </div>
              <p className="max-w-md text-xs text-ink-secondary">{firewallError}</p>
              <button
                type="button"
                onClick={() => void loadFirewallRules()}
                className="rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white dark:bg-emerald-accent dark:text-anchor"
              >
                Try Again
              </button>
            </div>
          ) : firewallRules ? (
            <div className="surface-card-crafted flex flex-col gap-4 rounded-[20px] p-5">
              {/* Summary Chips + Search */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-lg bg-elevated px-3 py-1.5 text-[12.5px] font-semibold text-ink">
                    User App Rules:{' '}
                    <span className="numeric-table font-bold">
                      {firewallRules.summary.userRules}
                    </span>
                  </span>
                  <span
                    className={cn(
                      'rounded-lg px-3 py-1.5 text-[12.5px] font-bold',
                      firewallRules.summary.publicUserRules > 0
                        ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                        : 'bg-elevated text-ink-muted'
                    )}
                  >
                    Open on Public Wi-Fi:{' '}
                    <span className="numeric-table">{firewallRules.summary.publicUserRules}</span>
                  </span>
                  <span
                    className={cn(
                      'rounded-lg px-3 py-1.5 text-[12.5px] font-bold',
                      firewallRules.summary.orphanedUserRules > 0
                        ? 'bg-coral-strong text-white'
                        : 'bg-elevated text-ink-muted'
                    )}
                  >
                    Missing Apps:{' '}
                    <span className="numeric-table">{firewallRules.summary.orphanedUserRules}</span>
                  </span>
                </div>

                <div className="relative w-full sm:w-64">
                  <Search
                    size={14}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted"
                  />
                  <input
                    type="text"
                    value={firewallQuery}
                    onChange={(e) => setFirewallQuery(e.target.value)}
                    placeholder="Search apps or ports..."
                    aria-label="Search firewall app rules"
                    className="w-full rounded-xl border border-border bg-elevated py-2 pr-3 pl-9 text-[13px] text-ink placeholder:text-ink-muted"
                  />
                </div>
              </div>

              {/* Filter Pills + User Apps Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'public', label: 'Public Wi-Fi' },
                      { id: 'orphaned', label: 'Missing Apps' },
                      { id: 'enabled', label: 'Allowed' },
                      { id: 'disabled', label: 'Blocked / Off' },
                    ] as const
                  ).map((pill) => {
                    const selected = firewallFilter === pill.id;
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        onClick={() => setFirewallFilter(pill.id)}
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
                  onClick={() => setFirewallUserAppsOnly((v) => !v)}
                  aria-pressed={firewallUserAppsOnly}
                  className={cn(
                    'rounded-lg border px-3 py-1.5 text-[12px] font-semibold transition-colors',
                    firewallUserAppsOnly
                      ? 'border-emerald-strong/40 bg-emerald-strong text-white dark:border-emerald-accent/40 dark:bg-emerald-accent dark:text-anchor'
                      : 'border-border bg-elevated text-ink-secondary hover:text-ink'
                  )}
                >
                  {firewallUserAppsOnly ? 'Showing: User Apps Only' : 'Showing: User + Windows Rules'}
                </button>
              </div>

              {firewallRules.truncated && (
                <div className="rounded-xl border border-border bg-elevated px-3.5 py-2 text-[12px] text-ink-secondary">
                  Showing the first 350 of {firewallRules.summary.totalRules} inbound app rules
                  (user app rules are listed first).
                </div>
              )}

              {filteredFirewallRules.length === 0 ? (
                <div className="rounded-2xl border border-border bg-elevated p-6 text-center text-[13px] text-ink-muted">
                  No firewall app rules match your current filter.
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {filteredFirewallRules.map((rule) => {
                    const isBusy = togglingRuleName === rule.name;
                    return (
                      <div
                        key={rule.name}
                        className="flex flex-col justify-between gap-3 rounded-2xl border border-border bg-elevated p-4 sm:flex-row sm:items-center"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={cn(
                                'rounded-md px-2 py-0.5 text-[11px] font-bold',
                                rule.isSystemRule
                                  ? 'border border-border bg-card text-ink-secondary'
                                  : !rule.enabled
                                    ? 'bg-card text-ink-muted border border-border'
                                    : rule.isOrphaned
                                      ? 'bg-coral-strong text-white'
                                      : rule.allowsPublic
                                        ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                                        : 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                              )}
                            >
                              {rule.riskLabel}
                            </span>
                            <span className="font-display text-[14px] font-bold text-ink">
                              {rule.appName}
                            </span>
                            <span className="rounded-md border border-border bg-card px-2 py-0.5 font-mono text-[11px] text-ink-secondary">
                              {rule.protocol} · Port {rule.localPort}
                            </span>
                            <span className="rounded-md border border-border bg-card px-2 py-0.5 text-[11px] font-medium text-ink-muted">
                              {rule.profiles.join(', ')}
                            </span>
                          </div>
                          <p className="mt-1 text-[12.5px] text-ink-secondary">{rule.riskReason}</p>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink-muted">
                            {rule.publisher && (
                              <span className="font-medium text-ink-secondary">
                                {rule.publisher}
                              </span>
                            )}
                            {rule.publisher && <span aria-hidden="true">·</span>}
                            <code
                              className="truncate font-mono text-[11.5px]"
                              title={rule.resolvedPath || rule.program}
                            >
                              {rule.resolvedPath || rule.program}
                            </code>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {rule.isSystemRule ? (
                            <span className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-[12px] font-medium text-ink-muted">
                              <Lock size={12} />
                              Protected System
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={!isAdmin || togglingRuleName !== null}
                              onClick={() => void handleToggleFirewallRule(rule)}
                              title={
                                isAdmin
                                  ? rule.enabled
                                    ? 'Block this inbound firewall rule (reversible)'
                                    : 'Allow this inbound firewall rule again'
                                  : 'Run DGC_RigPulse.exe as Administrator to change firewall rules'
                              }
                              className={cn(
                                'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[12px] font-semibold transition-colors disabled:opacity-50',
                                rule.enabled
                                  ? 'border border-border bg-card text-ink hover:bg-sunken'
                                  : 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                              )}
                            >
                              {!isAdmin && <Lock size={12} />}
                              {!isAdmin
                                ? 'Admin Required'
                                : isBusy
                                  ? 'Updating...'
                                  : rule.enabled
                                    ? 'Block Rule'
                                    : 'Allow Rule'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* ==================== TAB 4: ANTIVIRUS EXCLUSIONS AUDIT ==================== */}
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
          ) : exclusions?.hiddenByPolicy ? (
            <div className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-10 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-accent/30 bg-elevated text-amber-strong dark:text-amber-accent">
                <Lock size={22} />
              </div>
              <h3 className="font-display text-[17px] font-bold text-ink">
                Windows Is Hiding the Exclusion List
              </h3>
              <p className="max-w-lg text-[13.5px] leading-relaxed text-ink-secondary">
                A Windows policy on this PC hides Defender exclusions, even from administrators, so
                RigPulse can&apos;t say whether anything is being skipped. Companies set this on work
                PCs. If nobody set it on purpose here, run a full scan in Windows Security.
              </p>
            </div>
          ) : exclusions && exclusions.summary.totalCount === 0 ? (
            <div className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-10 text-center">
              <div
                className={cn(
                  'flex h-12 w-12 items-center justify-center rounded-2xl',
                  exclusions.realTimeEnabled
                    ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                    : 'border border-amber-accent/30 bg-elevated text-amber-strong dark:text-amber-accent'
                )}
              >
                {exclusions.realTimeEnabled ? <CheckCircle2 size={24} /> : <AlertTriangle size={22} />}
              </div>
              <h3 className="font-display text-[17px] font-bold text-ink">
                {exclusions.realTimeEnabled === false
                  ? 'No Exclusions, but Real-Time Protection Is Off'
                  : 'No Hidden Antivirus Exclusions Found'}
              </h3>
              <p className="max-w-md text-[13.5px] text-ink-secondary">
                Windows Defender has zero skipped folders, file types, apps, or IP addresses.{' '}
                {exclusions.realTimeEnabled
                  ? 'Every location on your PC is being scanned normally.'
                  : exclusions.realTimeEnabled === false
                    ? 'But it is not watching this PC right now. If another antivirus is protecting it, that is fine. If not, turn real-time protection on in Windows Security.'
                    : "RigPulse could not check whether real-time protection is on, so it can't say that everything is being scanned."}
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
          <PersonalOffNote>
            Camera, microphone and location history belongs to one person, so it is not shown{' '}
            {personalOffReason}.
          </PersonalOffNote>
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
