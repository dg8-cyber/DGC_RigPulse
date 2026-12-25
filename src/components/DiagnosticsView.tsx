import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileWarning,
  Globe,
  Lock,
  Network,
  Play,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { ApiRequestError, apiGet, apiPost } from '../lib/api';
import { formatBytes, formatRelativeDate } from '../lib/format';
import { getPcChecksSnapshot, recordPcCheckResult } from '../lib/pcChecks';
import type {
  ActiveSocketItem,
  ActiveSocketsSnapshot,
  IntegrityActionItem,
  IntegrityOverview,
  IntegrityRunResult,
  NetworkActionMeta,
  NetworkDiagSnapshot,
  NetworkProbeResult,
  ReliabilityCategory,
  ReliabilityEventItem,
  ReliabilitySnapshot,
} from '../types/rigpulse';

type DiagnosticsTab = 'integrity' | 'network' | 'sockets' | 'reliability';
type ReliabilityFilter = 'all' | ReliabilityCategory;
type SocketFilter = 'all' | 'listening' | 'established' | 'external' | 'udp' | 'wildcard';
const RELIABILITY_WINDOWS = [
  { days: 1, label: '24h' },
  { days: 7, label: '7 Days' },
  { days: 14, label: '14 Days' },
  { days: 30, label: '30 Days' },
] as const;

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (Math.round(ms) < 1000) return `${Math.round(ms)} ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return `${mins}m ${rem}s`;
}

const INTEGRITY_COPY: Record<string, { title: string; description: string }> = {
  'dism-check': {
    title: 'Quick Health Check',
    description: 'Quickly checks whether Windows has already flagged any damaged system files.',
  },
  'dism-scan': {
    title: 'Deep Component Check',
    description: 'Runs a thorough check of Windows core files without making any changes.',
  },
  'sfc-verify': {
    title: 'System File Check (Read-Only)',
    description:
      'Scans protected Windows files and reports problems without changing anything on your PC.',
  },
  'dism-restore': {
    title: 'Step 1: Repair Windows Image',
    description:
      'Downloads healthy replacement files from Windows Update to repair damaged components. Run this before Step 2.',
  },
  'sfc-scan': {
    title: 'Step 2: Repair System Files',
    description:
      'Replaces corrupted Windows system files using the healthy files checked in Step 1.',
  },
};

const NETWORK_ACTION_COPY: Record<
  string,
  { title: string; description: string; buttonLabel: string }
> = {
  'flush-dns': {
    title: 'Flush DNS Cache',
    description:
      'Clears saved website addresses right away so Windows looks up fresh ones.',
    buttonLabel: 'Flush Cache',
  },
  'reset-winsock': {
    title: 'Reset App Connections (Winsock)',
    description:
      'Resets the part of Windows that apps use to go online. It removes add-ons that VPNs, antivirus and other programs put there, so some of those may need to be installed again. Your Wi-Fi, IP, DNS, VPN and proxy settings stay as they are. This cannot be undone.',
    buttonLabel: 'Reset Winsock',
  },
};

function getIntegrityCopy(action: IntegrityActionItem) {
  return (
    INTEGRITY_COPY[action.id] ?? {
      title: action.title,
      description: action.description,
    }
  );
}

function getNetworkActionCopy(action: NetworkActionMeta) {
  return (
    NETWORK_ACTION_COPY[action.id] ?? {
      title: action.title,
      description: action.description,
      buttonLabel: 'Run Repair',
    }
  );
}

/** A crash is one row, but Windows can write several entries about it. */
const listEntries = (ev: ReliabilityEventItem) => [ev, ...(ev.otherEntries ?? [])];

function healthPillClass(health: IntegrityRunResult['health']): string {
  switch (health) {
    case 'healthy':
    case 'repaired':
      return 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor';
    case 'repairable':
    case 'needs-reboot':
      return 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor';
    case 'corrupted':
    case 'error':
      return 'bg-coral-strong text-white';
    default:
      return 'bg-elevated text-ink-secondary';
  }
}

function healthLabel(health: IntegrityRunResult['health']): string {
  switch (health) {
    case 'healthy':
      return 'Healthy';
    case 'repaired':
      return 'Repaired';
    case 'repairable':
      return 'Repairable';
    case 'needs-reboot':
      return 'Restart Required';
    case 'corrupted':
      return 'Corruption Found';
    case 'error':
      return 'Error';
    case 'stopped':
      return 'Stopped';
    default:
      return 'Completed';
  }
}

export function DiagnosticsView({
  isAdmin,
  initialTab = 'integrity',
}: {
  isAdmin: boolean;
  initialTab?: DiagnosticsTab;
}) {
  const [tab, setTab] = useState<DiagnosticsTab>(initialTab);
  const [integrity, setIntegrity] = useState<IntegrityOverview | null>(null);
  const [network, setNetwork] = useState<NetworkDiagSnapshot | null>(null);
  const [probe, setProbe] = useState<NetworkProbeResult | null>(null);
  const [reliability, setReliability] = useState<ReliabilitySnapshot | null>(null);
  const [reliabilityDays, setReliabilityDays] = useState<number>(7);
  const [reliabilityLoading, setReliabilityLoading] = useState(false);
  const [reliabilityError, setReliabilityError] = useState<string | null>(null);
  const [reliabilityFilter, setReliabilityFilter] = useState<ReliabilityFilter>('all');
  const [reliabilityQuery, setReliabilityQuery] = useState('');
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [copiedEventId, setCopiedEventId] = useState<string | null>(null);
  const [sockets, setSockets] = useState<ActiveSocketsSnapshot | null>(null);
  const [socketsLoading, setSocketsLoading] = useState(false);
  const [socketsError, setSocketsError] = useState<string | null>(null);
  const [socketFilter, setSocketFilter] = useState<SocketFilter>('all');
  const [socketUserAppsOnly, setSocketUserAppsOnly] = useState(false);
  const [socketQuery, setSocketQuery] = useState('');
  const [copiedSocketId, setCopiedSocketId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [integrityError, setIntegrityError] = useState<string | null>(null);
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [expandedIntegrityTechIds, setExpandedIntegrityTechIds] = useState<Record<string, boolean>>({});
  const [showAdvancedNet, setShowAdvancedNet] = useState(false);
  const [showReliabilityTech, setShowReliabilityTech] = useState(false);
  const [runningIntegrityId, setRunningIntegrityId] = useState<string | null>(null);
  const [confirmRepairId, setConfirmRepairId] = useState<string | null>(null);
  const [selectedLog, setSelectedLog] = useState<IntegrityRunResult | null>(null);
  const [probingNetwork, setProbingNetwork] = useState(false);
  const [runningNetActionId, setRunningNetActionId] = useState<string | null>(null);
  const [confirmNetActionId, setConfirmNetActionId] = useState<string | null>(null);
  const [copiedLog, setCopiedLog] = useState(false);
  const [banner, setBanner] = useState<{
    kind: 'ok' | 'err' | 'neutral';
    text: string;
    fromLoading?: boolean;
  } | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const copyEventTimerRef = useRef<number | null>(null);
  const copySocketTimerRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const reliabilityAbortRef = useRef<AbortController | null>(null);
  const reliabilitySeqRef = useRef(0);
  const socketsAbortRef = useRef<AbortController | null>(null);
  const socketsSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const localIntegrityPostActiveRef = useRef(false);
  const integrityPostTokenRef = useRef(0);
  const probingNetworkRef = useRef(false);
  const netActionActiveRef = useRef(false);

  const loadAll = useCallback(
    async (signal?: AbortSignal, syncIntegrity = false): Promise<boolean> => {
      let effectiveSignal = signal;
      if (!effectiveSignal) {
        loadAbortRef.current?.abort();
        const controller = new AbortController();
        loadAbortRef.current = controller;
        effectiveSignal = controller.signal;
      }
      const seq = ++loadSeqRef.current;
      setLoading(true);
      let integritySynced = false;
      try {
        const [intResult, netResult] = await Promise.allSettled([
          apiGet<IntegrityOverview>('/api/diagnostics/integrity', effectiveSignal),
          apiGet<NetworkDiagSnapshot>('/api/diagnostics/network', effectiveSignal),
        ]);
        if (effectiveSignal.aborted || !mountedRef.current || seq !== loadSeqRef.current) return false;
        coreDoneRef.current = true;

        const errors: string[] = [];

        if (intResult.status === 'fulfilled') {
          const intRes = intResult.value;
          setIntegrity(intRes);
          setIntegrityError(null);
          if (!localIntegrityPostActiveRef.current || syncIntegrity) {
            setRunningIntegrityId(intRes.runningJob?.actionId ?? null);
            integritySynced = true;
          }

          // Select most recent completed log if none is open yet
          const latest = intRes.actions
            .map((a) => a.lastResult)
            .filter((r): r is IntegrityRunResult => Boolean(r))
            .sort((a, b) => Date.parse(b.ranAt) - Date.parse(a.ranAt))[0];
          if (latest) {
            setSelectedLog((prev) => prev ?? latest);
          }
        } else {
          const msg =
            intResult.reason instanceof Error
              ? intResult.reason.message
              : 'Could not load Windows file repair status.';
          setIntegrityError(msg);
          errors.push(msg);
        }

        if (netResult.status === 'fulfilled') {
          setNetwork(netResult.value);
          setNetworkError(null);
        } else {
          const msg =
            netResult.reason instanceof Error
              ? netResult.reason.message
              : 'Could not load internet health details.';
          setNetworkError(msg);
          errors.push(msg);
        }

        if (errors.length > 0) {
          setBanner({ kind: 'err', text: errors.join(' · '), fromLoading: true });
        } else {
          setBanner((prev) => (prev?.fromLoading ? null : prev));
        }
        return integritySynced;
      } finally {
        if (!effectiveSignal.aborted && mountedRef.current && seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  const loadReliability = useCallback(async (days: number) => {
    reliabilityAbortRef.current?.abort();
    const controller = new AbortController();
    reliabilityAbortRef.current = controller;
    const seq = ++reliabilitySeqRef.current;
    setReliabilityLoading(true);
    setReliabilityError(null);
    try {
      const res = await apiGet<ReliabilitySnapshot>(
        `/api/diagnostics/reliability?days=${days}`,
        controller.signal
      );
      if (controller.signal.aborted || !mountedRef.current || seq !== reliabilitySeqRef.current) return;
      setReliability(res);
      setReliabilityError(null);
      setBanner((prev) => (prev?.fromLoading ? null : prev));
      if (days === 7) recordPcCheckResult('diagnostics', { crashes: res });
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current || seq !== reliabilitySeqRef.current) return;
      const msg =
        err instanceof Error ? err.message : 'Could not load Windows crash history.';
      setReliabilityError(msg);
      setBanner({ kind: 'err', text: msg, fromLoading: true });
    } finally {
      if (mountedRef.current && seq === reliabilitySeqRef.current) {
        setReliabilityLoading(false);
      }
    }
  }, []);

  const loadSockets = useCallback(async () => {
    socketsAbortRef.current?.abort();
    const controller = new AbortController();
    socketsAbortRef.current = controller;
    const seq = ++socketsSeqRef.current;
    setSocketsLoading(true);
    setSocketsError(null);
    try {
      const res = await apiGet<ActiveSocketsSnapshot>(
        '/api/diagnostics/sockets',
        controller.signal
      );
      if (controller.signal.aborted || !mountedRef.current || seq !== socketsSeqRef.current) return;
      setSockets(res);
      setSocketsError(null);
      setBanner((prev) => (prev?.fromLoading ? null : prev));
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current || seq !== socketsSeqRef.current) return;
      const msg =
        err instanceof Error ? err.message : 'Could not load active app connections.';
      setSocketsError(msg);
      setBanner({ kind: 'err', text: msg, fromLoading: true });
    } finally {
      if (mountedRef.current && seq === socketsSeqRef.current) {
        setSocketsLoading(false);
      }
    }
  }, []);

  const coreLoadedRef = useRef(false);
  const coreDoneRef = useRef(false);

  useEffect(() => {
    if ((tab === 'integrity' || tab === 'network') && !coreLoadedRef.current) {
      coreLoadedRef.current = true;
      void loadAll();
    }
  }, [tab, loadAll]);

  useEffect(() => {
    if (tab === 'reliability' && (!reliability || reliability.days !== reliabilityDays) && !reliabilityError && !reliabilityLoading) {
      if (reliabilityDays === 7 && !reliability) {
        const cached = getPcChecksSnapshot().answers.crashes;
        if (cached && cached.days === 7) {
          setReliability(cached);
          return;
        }
      }
      void loadReliability(reliabilityDays);
    }
  }, [tab, reliability, reliabilityDays, reliabilityError, reliabilityLoading, loadReliability]);

  useEffect(() => {
    if (tab === 'sockets' && !sockets && !socketsLoading && !socketsError) {
      void loadSockets();
    }
  }, [tab, sockets, socketsLoading, socketsError, loadSockets]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (!coreDoneRef.current) {
        coreLoadedRef.current = false;
      }
      loadAbortRef.current?.abort();
      reliabilityAbortRef.current?.abort();
      socketsAbortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (copyEventTimerRef.current !== null) {
        window.clearTimeout(copyEventTimerRef.current);
      }
      if (copySocketTimerRef.current !== null) {
        window.clearTimeout(copySocketTimerRef.current);
      }
    };
  }, []);

  const showIntegrityResult = useCallback((result: IntegrityRunResult) => {
    setSelectedLog(result);
    setBanner({
      kind:
        result.health === 'stopped'
          ? 'neutral'
          : ['error', 'corrupted'].includes(result.health)
            ? 'err'
            : 'ok',
      text: `${INTEGRITY_COPY[result.actionId]?.title ?? result.title}: ${result.summary}`,
    });
  }, []);

  // Poll integrity status every 2.5s after each completed poll while a DISM/SFC job is running
  useEffect(() => {
    if (!runningIntegrityId) return;
    let active = true;
    let timer: number | null = null;
    const pollController = new AbortController();

    const scheduleNext = () => {
      if (!active || pollController.signal.aborted || !mountedRef.current) return;
      timer = window.setTimeout(() => {
        timer = null;
        void poll();
      }, 2500);
    };

    const poll = async () => {
      if (!active || pollController.signal.aborted || !mountedRef.current) return;
      let keepPolling = true;
      try {
        const intRes = await apiGet<IntegrityOverview>(
          '/api/diagnostics/integrity',
          pollController.signal
        );
        if (!active || pollController.signal.aborted || !mountedRef.current) return;
        setIntegrity(intRes);

        const nextRunning = intRes.runningJob?.actionId ?? null;
        if (!nextRunning && !localIntegrityPostActiveRef.current) {
          keepPolling = false;
          setRunningIntegrityId(null);
          const finished = intRes.actions.find((a) => a.id === runningIntegrityId)?.lastResult;
          if (finished) showIntegrityResult(finished);
        }
      } catch {
        // ignore transient poll errors while background tool runs
      } finally {
        if (keepPolling) {
          scheduleNext();
        }
      }
    };

    scheduleNext();

    return () => {
      active = false;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      pollController.abort();
    };
  }, [runningIntegrityId, showIntegrityResult]);

  async function handleRunIntegrity(action: IntegrityActionItem) {
    if (runningIntegrityId !== null || localIntegrityPostActiveRef.current) return;
    if (action.mode === 'repair' && confirmRepairId !== action.id) {
      setConfirmRepairId(action.id);
      return;
    }
    setConfirmRepairId(null);
    const token = ++integrityPostTokenRef.current;
    localIntegrityPostActiveRef.current = true;
    setRunningIntegrityId(action.id);
    setBanner(null);
    let integritySynced = false;
    try {
      const res = await apiPost<{ ok: true; result: IntegrityRunResult }>(
        '/api/diagnostics/integrity/run',
        { actionId: action.id }
      );
      if (!mountedRef.current) return;
      showIntegrityResult(res.result);
      integritySynced = await loadAll(undefined, true);
    } catch (err) {
      if (!mountedRef.current) return;
      if (!(err instanceof ApiRequestError) || err.status === 0) {
        // Only the connection was lost. The tool may still be running, so go by what the server says.
        localIntegrityPostActiveRef.current = false;
        integritySynced = await loadAll();
        return;
      }
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : `${getIntegrityCopy(action).title} failed.`,
      });
    } finally {
      if (integrityPostTokenRef.current === token) {
        localIntegrityPostActiveRef.current = false;
        if (mountedRef.current && !integritySynced) {
          setRunningIntegrityId((prev) => (prev === action.id ? null : prev));
        }
      }
    }
  }

  async function handleRunNetworkProbe() {
    if (probingNetwork || probingNetworkRef.current) return;
    probingNetworkRef.current = true;
    setProbingNetwork(true);
    setBanner(null);
    try {
      const res = await apiPost<NetworkProbeResult>('/api/diagnostics/network/probe', {});
      if (!mountedRef.current) return;
      setProbe(res);
      if (res.pingError) {
        setBanner({ kind: 'err', text: `Connection test failed: ${res.pingError}` });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Connection quality test failed.',
      });
    } finally {
      probingNetworkRef.current = false;
      if (mountedRef.current) setProbingNetwork(false);
    }
  }

  async function handleRunNetworkAction(action: NetworkActionMeta) {
    if (runningNetActionId !== null || netActionActiveRef.current) return;
    if (action.rebootRequired && confirmNetActionId !== action.id) {
      setConfirmNetActionId(action.id);
      return;
    }
    setConfirmNetActionId(null);
    netActionActiveRef.current = true;
    setRunningNetActionId(action.id);
    setBanner(null);
    try {
      const res = await apiPost<{
        ok: true;
        title: string;
        rebootRequired: boolean;
        output: string;
      }>('/api/diagnostics/network/action', { actionId: action.id });
      if (!mountedRef.current) return;
      const friendlyTitle = getNetworkActionCopy(action).title;
      setBanner({
        kind: 'ok',
        text:
          `${friendlyTitle} completed.` +
          (res.rebootRequired ? ' Restart Windows to finish the reset.' : ''),
      });
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : `${getNetworkActionCopy(action).title} failed.`,
      });
    } finally {
      netActionActiveRef.current = false;
      if (mountedRef.current) setRunningNetActionId(null);
    }
  }

  async function handleCopyLog() {
    if (!selectedLog?.output) return;
    try {
      await navigator.clipboard.writeText(selectedLog.output);
      if (!mountedRef.current) return;
      setCopiedLog(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) setCopiedLog(false);
      }, 1800);
    } catch {
      // ignore clipboard restriction
    }
  }

  async function handleCopyEvent(ev: ReliabilityEventItem) {
    const text = listEntries(ev)
      .map((entry) =>
        [
          `${entry.title} [Event ${entry.eventId} · ${entry.provider} · ${entry.logName}]`,
          entry.timestamp ? `Time (UTC): ${entry.timestamp}` : null,
          entry.targetApp ? `Target: ${entry.targetApp}` : null,
          entry.faultingModule ? `Faulting Module: ${entry.faultingModule}` : null,
          entry.errorCode ? `Code: ${entry.errorCode}` : null,
          '',
          entry.details || entry.summary,
        ]
          .filter((l) => l !== null)
          .join('\n')
      )
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      if (!mountedRef.current) return;
      setCopiedEventId(ev.id);
      if (copyEventTimerRef.current !== null) window.clearTimeout(copyEventTimerRef.current);
      copyEventTimerRef.current = window.setTimeout(() => {
        copyEventTimerRef.current = null;
        if (mountedRef.current) setCopiedEventId(null);
      }, 1800);
    } catch {
      // ignore clipboard restriction
    }
  }

  async function handleCopySocket(item: ActiveSocketItem) {
    const localEp = `${item.localAddress.includes(':') ? `[${item.localAddress}]` : item.localAddress}:${item.localPort}`;
    const remoteEp =
      item.remoteAddress && item.remotePort !== null
        ? `${item.remoteAddress.includes(':') ? `[${item.remoteAddress}]` : item.remoteAddress}:${item.remotePort}`
        : '*:*';
    const lines = [
      `${item.processName} (PID ${item.pid})`,
      `${item.protocol} ${localEp} -> ${remoteEp} [${item.state} · ${item.scope}]`,
      item.serviceHint ? `Service: ${item.serviceHint}` : null,
      item.company ? `Publisher: ${item.company}` : null,
      item.executablePath ? `Path: ${item.executablePath}` : null,
    ]
      .filter((l) => l !== null)
      .join('\n');
    try {
      await navigator.clipboard.writeText(lines);
      if (!mountedRef.current) return;
      setCopiedSocketId(item.id);
      if (copySocketTimerRef.current !== null) window.clearTimeout(copySocketTimerRef.current);
      copySocketTimerRef.current = window.setTimeout(() => {
        copySocketTimerRef.current = null;
        if (mountedRef.current) setCopiedSocketId(null);
      }, 1800);
    } catch {
      // ignore clipboard restriction
    }
  }

  const filteredSockets = useMemo(() => {
    const raw = sockets?.sockets ?? [];
    const q = socketQuery.trim().toLowerCase();
    return raw.filter((s) => {
      if (socketUserAppsOnly && s.isSystemProcess) return false;
      if (socketFilter === 'listening' && !(s.protocol === 'TCP' && s.state === 'Listen')) return false;
      if (socketFilter === 'established' && !(s.protocol === 'TCP' && s.state === 'Established')) return false;
      if (socketFilter === 'external' && s.scope !== 'external') return false;
      if (socketFilter === 'udp' && s.protocol !== 'UDP') return false;
      if (socketFilter === 'wildcard' && s.scope !== 'wildcard') return false;
      if (!q) return true;
      return (
        s.processName.toLowerCase().includes(q) ||
        String(s.pid).includes(q) ||
        String(s.localPort).includes(q) ||
        (s.remotePort !== null && String(s.remotePort).includes(q)) ||
        s.localAddress.toLowerCase().includes(q) ||
        (s.remoteAddress || '').toLowerCase().includes(q) ||
        (s.serviceHint || '').toLowerCase().includes(q) ||
        (s.company || '').toLowerCase().includes(q) ||
        s.state.toLowerCase().includes(q)
      );
    });
  }, [sockets?.sockets, socketFilter, socketUserAppsOnly, socketQuery]);

  const filteredReliabilityEvents = useMemo(() => {
    const raw = reliability?.events ?? [];
    const q = reliabilityQuery.trim().toLowerCase();
    return raw.filter((ev) => {
      if (reliabilityFilter !== 'all' && ev.category !== reliabilityFilter) return false;
      if (!q) return true;
      return listEntries(ev).some(
        (entry) =>
          entry.title.toLowerCase().includes(q) ||
          entry.provider.toLowerCase().includes(q) ||
          String(entry.eventId).includes(q) ||
          (entry.targetApp || '').toLowerCase().includes(q) ||
          (entry.faultingModule || '').toLowerCase().includes(q) ||
          (entry.errorCode || '').toLowerCase().includes(q) ||
          entry.summary.toLowerCase().includes(q)
      );
    });
  }, [reliability?.events, reliabilityFilter, reliabilityQuery]);

  const isUnreadable = (filter: ReliabilityFilter) =>
    !reliability ||
    (filter === 'all'
      ? reliability.unreadable.length > 0
      : reliability.unreadable.includes(filter));
  // A log that could not be read shows "—" or "3+", never a count that looks complete.
  const formatEventCount = (filter: ReliabilityFilter, count = 0) =>
    isUnreadable(filter) ? (count > 0 ? `${count}+` : '—') : count;
  const reliabilityEmptyState =
    reliability && isUnreadable(reliabilityFilter) && !reliabilityQuery.trim()
      ? { title: 'Could Not Read Every Crash Log', text: reliability.summary.verdict }
      : reliability?.summary.status === 'stable'
        ? {
            title: 'No Crashes Recorded',
            text: `Zero blue screens, sudden shutdowns, app crashes, or graphics/drive errors recorded in the last ${reliability.days} day${reliability.days === 1 ? '' : 's'}.`,
          }
        : {
            title: 'No Matching Events',
            text: 'Try clearing the search box or switching to All Events.',
          };

  const readOnlyActions = (integrity?.actions ?? []).filter((a) => a.mode === 'read-only');
  const repairActions = (integrity?.actions ?? []).filter((a) => a.mode === 'repair');
  const primaryAdapter =
    network?.adapters.find((a) => a.status === 'Up' && a.gateway) ??
    network?.adapters.find((a) => a.status === 'Up') ??
    network?.adapters[0] ??
    null;

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <section className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-6 sm:flex-row sm:items-center">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
              System &amp; Network Diagnostics
            </h1>
            {integrity?.osInfo && (
              <span className="rounded-md bg-elevated px-2.5 py-1 font-mono text-[11px] font-semibold text-ink-secondary numeric-table">
                {integrity.osInfo.label}
              </span>
            )}
            {integrity?.pendingReboot.rebootPending && (
              <span className="rounded-md bg-amber-strong px-2.5 py-1 text-[11px] font-semibold text-white dark:bg-amber-accent dark:text-anchor">
                Restart Pending
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-ink-secondary">
            Check and repair Windows system files, test your internet connection, inspect active
            app connections, and review recent crashes.
          </p>
        </div>

        <button
          type="button"
          disabled={loading || reliabilityLoading || socketsLoading}
          onClick={() => {
            if (tab === 'sockets') void loadSockets();
            else if (tab === 'reliability') void loadReliability(reliabilityDays);
            else {
              coreLoadedRef.current = true;
              void loadAll();
            }
          }}
          className="inline-flex shrink-0 items-center gap-2 self-start whitespace-nowrap rounded-xl border border-border bg-elevated px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-50 sm:self-auto"
        >
          <RefreshCw
            size={14}
            className={cn((loading || reliabilityLoading || socketsLoading) && 'animate-spin')}
          />
          Refresh
        </button>
      </section>

      {banner && (
        <div
          role="status"
          className={cn(
            'flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium',
            banner.kind === 'ok'
              ? 'border-emerald-accent/30 bg-emerald-accent/10 text-emerald-strong dark:text-emerald-accent'
              : banner.kind === 'neutral'
                ? 'border-border-strong bg-card text-ink'
                : 'border-coral-accent/30 bg-coral-accent/10 text-coral-accent'
          )}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={() => setBanner(null)}
            className="shrink-0 rounded-md p-1 opacity-75 transition-opacity hover:opacity-100"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setTab('integrity')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors',
            tab === 'integrity'
              ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
              : 'border border-border bg-card text-ink-secondary hover:text-ink'
          )}
        >
          <ShieldCheck size={14} />
          Windows File Repair
        </button>
        <button
          type="button"
          onClick={() => setTab('network')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors',
            tab === 'network'
              ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
              : 'border border-border bg-card text-ink-secondary hover:text-ink'
          )}
        >
          <Network size={14} />
          Internet Health
        </button>
        <button
          type="button"
          onClick={() => setTab('sockets')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors numeric-table',
            tab === 'sockets'
              ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
              : 'border border-border bg-card text-ink-secondary hover:text-ink'
          )}
        >
          <Radio size={14} />
          App Connections{sockets ? ` (${sockets.summary.totalSockets})` : ''}
        </button>
        <button
          type="button"
          onClick={() => setTab('reliability')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors numeric-table',
            tab === 'reliability'
              ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
              : 'border border-border bg-card text-ink-secondary hover:text-ink'
          )}
        >
          <AlertOctagon size={14} />
          Crash History
          {reliability && reliability.summary.status !== 'unknown'
            ? ` (${formatEventCount('all', reliability.summary.totalEvents)})`
            : ''}
        </button>
      </div>

      {tab === 'integrity' ? (
        <div className="flex flex-col gap-6">
          {integrityError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
            >
              <span>
                {integrity
                  ? `Could not refresh Windows file repair status: ${integrityError}`
                  : integrityError}
              </span>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadAll()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-coral-accent/30 bg-card px-3 py-1 text-xs font-semibold text-coral-accent transition-colors hover:bg-coral-accent/10 disabled:opacity-50"
              >
                <RefreshCw size={12} className={cn(loading && 'animate-spin')} />
                Retry
              </button>
            </div>
          )}

          {/* Reboot & Access Status Strip */}
          {integrity && (
            <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="surface-card-crafted rounded-[20px] p-4">
                <div className="text-xs font-medium text-ink-muted">Pending Windows Restart</div>
                <div className="mt-1.5">
                  <span
                    className={cn(
                      'font-display text-base font-bold',
                      integrity.pendingReboot.cbsPending || integrity.pendingReboot.rebootPending
                        ? 'text-amber-strong dark:text-amber-accent'
                        : 'text-ink'
                    )}
                  >
                    {integrity.pendingReboot.cbsPending || integrity.pendingReboot.rebootPending
                      ? 'Restart needed'
                      : integrity.pendingReboot.rebootPending === null
                        ? 'Could not check'
                        : 'Clear'}
                  </span>
                </div>
              </div>

              <div className="surface-card-crafted rounded-[20px] p-4">
                <div className="text-xs font-medium text-ink-muted">Restart Needed for Updates</div>
                <div className="mt-1.5">
                  <span
                    className={cn(
                      'font-display text-base font-bold',
                      integrity.pendingReboot.windowsUpdatePending
                        ? 'text-amber-strong dark:text-amber-accent'
                        : 'text-ink'
                    )}
                  >
                    {integrity.pendingReboot.windowsUpdatePending === null
                      ? 'Could not check'
                      : integrity.pendingReboot.windowsUpdatePending
                        ? 'Yes'
                        : 'No'}
                  </span>
                </div>
              </div>

              <div className="surface-card-crafted rounded-[20px] p-4">
                <div className="text-xs font-medium text-ink-muted">App Access</div>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="font-display text-base font-bold text-ink">
                    {isAdmin ? 'Administrator' : 'Standard User'}
                  </span>
                  <span
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[11px] font-semibold',
                      isAdmin
                        ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                        : 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                    )}
                  >
                    {isAdmin ? 'Repairs Ready' : 'Admin Required'}
                  </span>
                </div>
              </div>
            </section>
          )}

          {/* Read-Only Verification */}
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck size={16} className="text-emerald-strong dark:text-emerald-accent" />
                <h2 className="font-display text-base font-bold text-ink">
                  Safe Health Checks
                </h2>
              </div>
              <span className="text-xs text-ink-muted">
                Checks Windows health without changing any files
              </span>
            </div>

            {readOnlyActions.length === 0 && !loading && !integrityError ? (
              <div className="surface-card-crafted rounded-[20px] p-6 text-center text-xs text-ink-muted">
                No health checks available.
              </div>
            ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {readOnlyActions.map((action) => {
                const copy = getIntegrityCopy(action);
                const techExpanded = Boolean(expandedIntegrityTechIds[action.id]);
                const isRunning = runningIntegrityId === action.id;
                const anotherRunning = Boolean(runningIntegrityId) && !isRunning;
                const locked = action.requiresAdmin && !isAdmin;
                return (
                  <article
                    key={action.id}
                    className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-display text-[15px] font-bold text-ink">
                          {copy.title}
                        </h3>
                        <span className="shrink-0 rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-medium text-ink-secondary numeric-table">
                          {action.estimatedTime}
                        </span>
                      </div>

                      <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                        {copy.description}
                      </p>

                      <div className="mt-3">
                        <button
                          type="button"
                          aria-expanded={techExpanded}
                          onClick={() =>
                            setExpandedIntegrityTechIds((prev) => ({
                              ...prev,
                              [action.id]: !prev[action.id],
                            }))
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted transition-colors hover:text-ink"
                        >
                          {techExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          Technical details
                        </button>
                        {techExpanded && (
                          <div className="mt-1.5 break-all rounded-xl border border-border bg-elevated px-3 py-2 font-mono text-[11px] text-ink-muted">
                            {action.commandPreview}
                          </div>
                        )}
                      </div>

                      {action.lastResult && (
                        <button
                          type="button"
                          onClick={() => setSelectedLog(action.lastResult)}
                          className="mt-3 flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-elevated/70 px-3 py-2 text-left transition-colors hover:border-border-strong"
                        >
                          <span className="truncate text-[11.5px] font-medium text-ink-secondary">
                            {action.lastResult.summary}
                          </span>
                          <span
                            className={cn(
                              'shrink-0 rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                              healthPillClass(action.lastResult.health)
                            )}
                          >
                            {healthLabel(action.lastResult.health)}
                          </span>
                        </button>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                      {locked ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-strong dark:text-amber-accent">
                          <Lock size={13} />
                          Administrator required
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium text-ink-muted">Read-only</span>
                      )}

                      <button
                        type="button"
                        disabled={locked || isRunning || anotherRunning}
                        onClick={() => void handleRunIntegrity(action)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-strong px-3.5 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-emerald-accent dark:text-anchor"
                      >
                        <Play size={12} />
                        {isRunning ? 'Running...' : 'Run Check'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
            )}
          </section>

          {/* Guided System Repair */}
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Wrench size={16} className="text-amber-strong dark:text-amber-accent" />
                <h2 className="font-display text-base font-bold text-ink">
                  Guided System Repair
                </h2>
              </div>
              <span className="text-xs text-ink-muted">
                Run Step 1 (Repair Windows Image) before Step 2 (Repair System Files).
              </span>
            </div>

            {repairActions.length === 0 && !loading && !integrityError ? (
              <div className="surface-card-crafted rounded-[20px] p-6 text-center text-xs text-ink-muted">
                No repair actions available.
              </div>
            ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {repairActions.map((action) => {
                const copy = getIntegrityCopy(action);
                const techExpanded = Boolean(expandedIntegrityTechIds[action.id]);
                const isRunning = runningIntegrityId === action.id;
                const anotherRunning = Boolean(runningIntegrityId) && !isRunning;
                const locked = action.requiresAdmin && !isAdmin;
                const confirming = confirmRepairId === action.id;
                return (
                  <article
                    key={action.id}
                    className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-display text-[15px] font-bold text-ink">
                          {copy.title}
                        </h3>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="rounded-md bg-amber-strong px-2 py-0.5 text-[10.5px] font-semibold text-white dark:bg-amber-accent dark:text-anchor">
                            Repair
                          </span>
                          <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-medium text-ink-secondary numeric-table">
                            {action.estimatedTime}
                          </span>
                        </div>
                      </div>

                      <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                        {copy.description}
                      </p>

                      <div className="mt-3">
                        <button
                          type="button"
                          aria-expanded={techExpanded}
                          onClick={() =>
                            setExpandedIntegrityTechIds((prev) => ({
                              ...prev,
                              [action.id]: !prev[action.id],
                            }))
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted transition-colors hover:text-ink"
                        >
                          {techExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          Technical details
                        </button>
                        {techExpanded && (
                          <div className="mt-1.5 break-all rounded-xl border border-border bg-elevated px-3 py-2 font-mono text-[11px] text-ink-muted">
                            {action.commandPreview}
                          </div>
                        )}
                      </div>

                      {action.lastResult && (
                        <button
                          type="button"
                          onClick={() => setSelectedLog(action.lastResult)}
                          className="mt-3 flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-elevated/70 px-3 py-2 text-left transition-colors hover:border-border-strong"
                        >
                          <span className="truncate text-[11.5px] font-medium text-ink-secondary">
                            {action.lastResult.summary}
                          </span>
                          <span
                            className={cn(
                              'shrink-0 rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                              healthPillClass(action.lastResult.health)
                            )}
                          >
                            {healthLabel(action.lastResult.health)}
                          </span>
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                      {locked ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-strong dark:text-amber-accent">
                          <Lock size={13} />
                          Administrator required
                        </span>
                      ) : confirming ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-strong dark:text-amber-accent">
                          <ShieldAlert size={13} />
                          May take several minutes — confirm to start
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium text-ink-muted">
                          Logged in Safety &amp; Updates
                        </span>
                      )}

                      <div className="flex items-center gap-2">
                        {confirming && (
                          <button
                            type="button"
                            onClick={() => setConfirmRepairId(null)}
                            className="rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:text-ink"
                          >
                            Cancel
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={locked || isRunning || anotherRunning}
                          onClick={() => void handleRunIntegrity(action)}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-40',
                            confirming
                              ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                              : 'border border-border bg-elevated text-ink hover:border-border-strong'
                          )}
                        >
                          <Wrench size={12} />
                          {isRunning
                            ? 'Repairing...'
                            : confirming
                              ? 'Confirm Repair'
                              : 'Run Repair'}
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
            )}
          </section>

          {/* Diagnostic Output Console */}
          {selectedLog && (
            <section className="surface-card-crafted rounded-[20px] p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <Terminal size={16} className="text-emerald-strong dark:text-emerald-accent" />
                  <h2 className="font-display text-base font-bold text-ink">
                    {INTEGRITY_COPY[selectedLog.actionId]?.title ?? selectedLog.title} Output
                  </h2>
                  <span
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[11px] font-semibold',
                      healthPillClass(selectedLog.health)
                    )}
                  >
                    {healthLabel(selectedLog.health)}
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <span className="font-mono text-xs text-ink-muted numeric-table">
                    {formatDuration(selectedLog.durationMs)}
                    {selectedLog.health !== 'stopped' && ` · Exit ${selectedLog.exitCode}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyLog()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
                  >
                    {copiedLog ? <Check size={13} /> : <Copy size={13} />}
                    {copiedLog ? 'Copied' : 'Copy Log'}
                  </button>
                </div>
              </div>

              <pre className="max-h-72 overflow-auto rounded-xl border border-border bg-sunken p-4 font-mono text-[11.5px] leading-relaxed text-ink whitespace-pre-wrap">
                {selectedLog.output || '(No output emitted by Windows tool.)'}
              </pre>
            </section>
          )}
        </div>
      ) : tab === 'network' ? (
        /* Internet Health Tab */
        <div className="flex flex-col gap-6">
          {networkError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
            >
              <span>
                {network
                  ? `Could not refresh internet health details: ${networkError}`
                  : networkError}
              </span>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadAll()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-coral-accent/30 bg-card px-3 py-1 text-xs font-semibold text-coral-accent transition-colors hover:bg-coral-accent/10 disabled:opacity-50"
              >
                <RefreshCw size={12} className={cn(loading && 'animate-spin')} />
                Retry
              </button>
            </div>
          )}

          {/* Asymmetric Hero Anchor + 3 Live Probe KPI Cards */}
          <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="surface-anchor-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5 lg:col-span-5">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-on-anchor-muted">
                    Active Connection
                  </span>
                  {primaryAdapter?.linkSpeed && (
                    <span className="rounded-md bg-anchor-subtle px-2 py-0.5 font-mono text-[11px] font-semibold text-on-anchor numeric-table">
                      {primaryAdapter.linkSpeed}
                    </span>
                  )}
                </div>
                <div className="mt-2 truncate font-display text-xl font-bold text-on-anchor">
                  {primaryAdapter?.name ??
                    (network?.adaptersReadable
                      ? 'No Active Adapter'
                      : loading
                        ? 'Checking...'
                        : 'Could Not Check')}
                </div>
                <div className="mt-1 truncate font-mono text-xs text-on-anchor-muted numeric-table">
                  {primaryAdapter?.ipv4
                    ? `IPv4 ${primaryAdapter.ipv4}${primaryAdapter.gateway ? ` · Router ${primaryAdapter.gateway}` : ''}`
                    : network?.adaptersReadable && 'Waiting for network address'}
                </div>
              </div>

              <button
                type="button"
                disabled={probingNetwork}
                onClick={() => void handleRunNetworkProbe()}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-strong px-4 py-2.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50 dark:bg-emerald-accent dark:text-anchor"
              >
                {probingNetwork ? (
                  <RefreshCw size={14} className="animate-spin" />
                ) : (
                  <Activity size={14} />
                )}
                {probingNetwork ? 'Testing Connection...' : 'Test Connection Quality'}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 lg:col-span-7">
              <div className="surface-card-crafted flex flex-col justify-between rounded-[20px] p-5">
                <div className="text-xs font-medium text-ink-muted">Router Response</div>
                <div className="mt-3 font-display text-3xl font-bold text-ink numeric-kpi">
                  {probe?.summary.gatewayMs !== null && probe?.summary.gatewayMs !== undefined
                    ? `${probe.summary.gatewayMs}`
                    : '—'}
                  <span className="ml-1 font-sans text-sm font-medium text-ink-muted">ms</span>
                </div>
                <div className="mt-2 text-xs text-ink-secondary">
                  {probe ? 'Average reply from your router' : 'Run a test to measure'}
                </div>
              </div>

              <div className="surface-card-crafted flex flex-col justify-between rounded-[20px] p-5">
                <div className="text-xs font-medium text-ink-muted">Internet Ping</div>
                <div className="mt-3 font-display text-3xl font-bold text-ink numeric-kpi">
                  {probe?.summary.avgInternetMs !== null && probe?.summary.avgInternetMs !== undefined
                    ? `${probe.summary.avgInternetMs}`
                    : '—'}
                  <span className="ml-1 font-sans text-sm font-medium text-ink-muted">ms</span>
                </div>
                <div className="mt-2 text-xs text-ink-secondary">
                  Cloudflare · Google · Quad9
                </div>
              </div>

              <div className="surface-card-crafted flex flex-col justify-between rounded-[20px] p-5">
                <div className="text-xs font-medium text-ink-muted">Website Lookup Speed</div>
                <div className="mt-3 font-display text-3xl font-bold text-ink numeric-kpi">
                  {probe?.summary.avgDnsMs !== null && probe?.summary.avgDnsMs !== undefined
                    ? `${probe.summary.avgDnsMs}`
                    : '—'}
                  <span className="ml-1 font-sans text-sm font-medium text-ink-muted">ms</span>
                </div>
                <div className="mt-2 text-xs text-ink-secondary numeric-table">
                  {probe
                    ? `${probe.summary.dnsOkCount}/${probe.summary.dnsTotalCount} test sites resolved${
                        network?.dnsCacheCount ? ` · ${network.dnsCacheCount} cached` : ''
                      }`
                    : network?.dnsCacheCount !== null && network?.dnsCacheCount !== undefined
                      ? network.dnsCacheCount > 0
                        ? `${network.dnsCacheCount} cached in Windows`
                        : 'Windows DNS cache empty'
                      : 'Default Windows lookup'}
                </div>
              </div>
            </div>
          </section>

          {/* Probe Results Split */}
          {probe && (
            <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="surface-card-crafted overflow-hidden rounded-[20px] p-5 lg:col-span-7">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Activity size={16} className="text-emerald-strong dark:text-emerald-accent" />
                    <h2 className="font-display text-base font-bold text-ink">
                      Connection Quality (Ping &amp; Drops)
                    </h2>
                  </div>
                  <span className="font-mono text-[11px] text-ink-muted">4 checks / target</span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-border text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                        <th className="py-2 pr-3">Target</th>
                        <th className="py-2 pr-3">Avg</th>
                        <th className="py-2 pr-3">Min / Max</th>
                        <th className="py-2 pr-3">Jitter</th>
                        <th className="py-2 pr-3">Drops</th>
                        <th className="py-2 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border numeric-table">
                      {probe.pingTargets.map((row) => (
                        <tr key={row.id}>
                          <td className="py-2.5 pr-3">
                            <div className="font-semibold text-ink">{row.label}</div>
                            <div className="font-mono text-[11px] text-ink-muted">{row.host}</div>
                          </td>
                          <td className="py-2.5 pr-3 font-mono font-semibold text-ink">
                            {row.avgMs !== null ? `${row.avgMs} ms` : '—'}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-ink-secondary">
                            {row.minMs !== null && row.maxMs !== null
                              ? `${row.minMs} / ${row.maxMs} ms`
                              : '—'}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-ink-secondary">
                            {row.jitterMs !== null ? `${row.jitterMs} ms` : '—'}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-ink-secondary">
                            {row.lossPct}%
                          </td>
                          <td className="py-2.5 text-right">
                            <span
                              className={cn(
                                'inline-block rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                                row.status === 'good'
                                  ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                                  : row.status === 'degraded'
                                    ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                                    : 'bg-coral-strong text-white'
                              )}
                            >
                              {row.status === 'good'
                                ? 'Good'
                                : row.status === 'degraded'
                                  ? 'Degraded'
                                  : 'Unreachable'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="surface-card-crafted rounded-[20px] p-5 lg:col-span-5">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Globe size={16} className="text-emerald-strong dark:text-emerald-accent" />
                    <h2 className="font-display text-base font-bold text-ink">
                      Website Lookup Speed
                    </h2>
                  </div>
                  <span className="font-mono text-[11px] text-ink-muted numeric-table">
                    {probe.summary.dnsOkCount}/{probe.summary.dnsTotalCount} OK
                  </span>
                </div>

                <div className="divide-y divide-border">
                  {probe.dnsResults.map((item) => (
                    <div
                      key={item.domain}
                      className="flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-0"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs font-semibold text-ink">
                          {item.domain}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-ink-muted">
                          {item.ok
                            ? `${item.resolvedAddress ?? 'Resolved'} (${item.recordCount} record${item.recordCount === 1 ? '' : 's'})`
                            : item.error || 'Lookup failed'}
                        </div>
                      </div>
                      <span
                        className={cn(
                          'shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold numeric-table',
                          item.ok
                            ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                            : 'bg-coral-strong text-white'
                        )}
                      >
                        {item.ok ? `${item.latencyMs} ms` : 'Failed'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* Active Adapters + Maintenance Actions & Advanced Network Details */}
          <section className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
            {/* Active Adapters */}
            <div className="surface-card-crafted rounded-[20px] p-5 lg:col-span-7">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Network size={16} className="text-emerald-strong dark:text-emerald-accent" />
                  <h2 className="font-display text-base font-bold text-ink">
                    Network Adapters
                  </h2>
                </div>
                <span className="font-mono text-[11px] text-ink-muted numeric-table">
                  {network?.adaptersReadable && `${network.adapters.length} detected`}
                </span>
              </div>

              <div className="divide-y divide-border">
                {!network || network.adapters.length === 0 ? (
                  <div className="py-6 text-center text-xs text-ink-muted">
                    {loading
                      ? 'Checking network adapters...'
                      : network?.adaptersReadable
                        ? 'No active adapters found.'
                        : 'Could not check your network adapters. Refresh to try again.'}
                  </div>
                ) : (
                  network.adapters.map((ad) => (
                    <div key={ad.interfaceIndex} className="py-3.5 first:pt-1 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-display text-sm font-bold text-ink">{ad.name}</div>
                          <div className="truncate text-xs text-ink-muted">{ad.description}</div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {ad.linkSpeed && (
                            <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-semibold text-ink-secondary numeric-table">
                              {ad.linkSpeed}
                            </span>
                          )}
                          <span
                            className={cn(
                              'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                              ad.status === 'Up'
                                ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                                : 'bg-elevated text-ink-muted'
                            )}
                          >
                            {ad.status}
                          </span>
                        </div>
                      </div>

                      <div className="mt-2.5 grid grid-cols-1 gap-x-4 gap-y-1.5 rounded-xl border border-border bg-elevated px-3 py-2.5 font-mono text-[11px] text-ink-secondary sm:grid-cols-2 numeric-table">
                        <div>
                          IPv4: <strong className="text-ink">{ad.ipv4 ?? '—'}</strong>
                        </div>
                        <div>
                          Router: <strong className="text-ink">{ad.gateway ?? '—'}</strong>
                        </div>
                        <div className="sm:col-span-2">
                          DNS:{' '}
                          <strong className="text-ink">
                            {ad.dnsServers.length > 0 ? ad.dnsServers.join(', ') : 'Automatic / None'}
                          </strong>
                          {ad.dhcpEnabled !== null && (
                            <span className="ml-2 text-ink-muted">
                              ({ad.dhcpEnabled ? 'Automatic' : 'Manual'})
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Network Repairs (above) + Collapsible Advanced Network Details */}
            <div className="flex flex-col gap-4 lg:col-span-5">
              <div className="surface-card-crafted rounded-[20px] p-5">
                <h2 className="font-display text-base font-bold text-ink">
                  Network Repairs
                </h2>
                <p className="mt-1 text-xs text-ink-secondary">
                  Built-in Windows network repairs. All runs are recorded in Safety &amp; Updates.
                </p>

                <div className="mt-4 flex flex-col gap-3">
                  {(network?.actions ?? []).map((action) => {
                    const copy = getNetworkActionCopy(action);
                    const locked = action.requiresAdmin && !isAdmin;
                    const isRunning = runningNetActionId === action.id;
                    const confirming = confirmNetActionId === action.id;
                    return (
                      <div
                        key={action.id}
                        className="rounded-xl border border-border bg-elevated p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-display text-xs font-bold text-ink">
                            {copy.title}
                          </div>
                          {action.rebootRequired ? (
                            <span className="text-[10.5px] font-medium text-ink-muted">
                              Restart required
                            </span>
                          ) : (
                            <span className="text-[10.5px] font-medium text-ink-muted">
                              Instant · Safe
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">
                          {copy.description}
                        </p>
                        <div className="mt-3 flex items-center justify-between gap-2">
                          {locked ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-strong dark:text-amber-accent">
                              <Lock size={12} />
                              Admin required
                            </span>
                          ) : (
                            <span />
                          )}

                          <div className="flex items-center gap-1.5">
                            {confirming && (
                              <button
                                type="button"
                                onClick={() => setConfirmNetActionId(null)}
                                className="rounded-lg border border-border bg-card px-2.5 py-1 text-[11.5px] font-semibold text-ink-secondary hover:text-ink"
                              >
                                Cancel
                              </button>
                            )}
                            <button
                              type="button"
                              title={action.commandPreview}
                              disabled={locked || runningNetActionId !== null}
                              onClick={() => void handleRunNetworkAction(action)}
                              className={cn(
                                'rounded-lg px-3 py-1 text-[11.5px] font-semibold transition-opacity hover:opacity-90 disabled:opacity-40',
                                confirming
                                  ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                                  : action.rebootRequired
                                    ? 'border border-border bg-card text-ink hover:border-border-strong'
                                    : 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                              )}
                            >
                              {isRunning
                                ? 'Running...'
                                : confirming
                                  ? 'Confirm Reset'
                                  : copy.buttonLabel}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="surface-card-crafted rounded-[20px] p-5">
                <button
                  type="button"
                  aria-expanded={showAdvancedNet}
                  onClick={() => setShowAdvancedNet((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-2 text-left"
                >
                  <span className="font-display text-sm font-bold text-ink">
                    Advanced network details
                  </span>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted">
                    {showAdvancedNet ? 'Hide' : 'Show'}
                    {showAdvancedNet ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </span>
                </button>

                {showAdvancedNet && (
                  <div className="mt-3 border-t border-border pt-3">
                    {network?.tcp ? (
                      <dl className="divide-y divide-border text-xs">
                        {[
                          ['Receive Auto-Tuning', network.tcp.autoTuningLevel],
                          ['Congestion Provider', network.tcp.congestionProvider],
                          ['ECN Capability', network.tcp.ecnCapability],
                          ['RFC 1323 Timestamps', network.tcp.timestamps],
                          ['Scaling Heuristics', network.tcp.scalingHeuristics],
                          [
                            'Initial RTO',
                            network.tcp.initialRtoMs !== null
                              ? `${network.tcp.initialRtoMs} ms`
                              : '—',
                          ],
                        ].map(([label, value]) => (
                          <div key={label} className="flex items-center justify-between gap-3 py-2">
                            <dt className="text-ink-secondary">{label}</dt>
                            <dd className="font-mono font-semibold text-ink numeric-table">
                              {value || '—'}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : (
                      <div className="text-xs text-ink-muted">
                        {loading ? 'Loading network parameters...' : 'Advanced network details unavailable.'}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      ) : tab === 'sockets' ? (
        /* App Connections Inspector */
        <div className="flex flex-col gap-6">
          {socketsError && sockets && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
            >
              <span>Could not refresh active app connections: {socketsError}</span>
              <button
                type="button"
                disabled={socketsLoading}
                onClick={() => void loadSockets()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-coral-accent/30 bg-card px-3 py-1 text-xs font-semibold text-coral-accent transition-colors hover:bg-coral-accent/10 disabled:opacity-50"
              >
                <RefreshCw size={12} className={cn(socketsLoading && 'animate-spin')} />
                Retry
              </button>
            </div>
          )}

          {/* Summary KPI Strip */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="surface-card-crafted rounded-[20px] p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-muted">Waiting for Connections</span>
                <span className="text-[10.5px] text-ink-muted">TCP</span>
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-display text-2xl font-bold text-ink numeric-kpi">
                  {sockets ? sockets.summary.listeningCount : '—'}
                </span>
                {sockets && (
                  <span
                    title="Other devices in your network may be able to reach these (0.0.0.0 / ::)"
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[10.5px] font-semibold numeric-table',
                      sockets.summary.wildcardTcpListeningCount > 0
                        ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                        : 'bg-elevated text-ink-secondary'
                    )}
                  >
                    {sockets.summary.wildcardTcpListeningCount} open to all
                  </span>
                )}
              </div>
            </div>

            <div className="surface-card-crafted rounded-[20px] p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-muted">Active Connections</span>
                <span className="text-[10.5px] text-ink-muted">In Use</span>
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-display text-2xl font-bold text-ink numeric-kpi">
                  {sockets ? sockets.summary.establishedCount : '—'}
                </span>
                <span className="text-[11px] text-ink-muted numeric-table">
                  {sockets ? `${sockets.summary.uniqueProcesses} apps` : '—'}
                </span>
              </div>
            </div>

            <div className="surface-card-crafted rounded-[20px] p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-muted">Connected to Internet</span>
                <span className="text-[10.5px] text-ink-muted">External</span>
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-display text-2xl font-bold text-ink numeric-kpi">
                  {sockets ? sockets.summary.externalCount : '—'}
                </span>
                {sockets && (
                  <span className="rounded-md bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-ink-secondary">
                    {sockets.summary.externalCount > 0 ? 'Outbound' : 'Local Only'}
                  </span>
                )}
              </div>
            </div>

            <div className="surface-card-crafted rounded-[20px] p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-muted">Background (UDP)</span>
                <span className="text-[10.5px] text-ink-muted">Services</span>
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-display text-2xl font-bold text-ink numeric-kpi">
                  {sockets ? sockets.summary.udpCount : '—'}
                </span>
                <span className="text-[11px] text-ink-muted numeric-table">
                  {sockets ? `${sockets.summary.totalSockets} total` : '—'}
                </span>
              </div>
            </div>
          </section>

          {/* Filter Bar & Connections Table */}
          <section className="surface-card-crafted overflow-hidden rounded-[20px]">
            <div className="flex flex-col justify-between gap-3 border-b border-border bg-elevated/50 px-5 py-3.5 xl:flex-row xl:items-center">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'listening', label: 'Waiting' },
                    { id: 'established', label: 'Active' },
                    { id: 'external', label: 'Internet' },
                    { id: 'wildcard', label: 'Open to All', title: '0.0.0.0 / ::' },
                    { id: 'udp', label: 'Background (UDP)' },
                  ] as ReadonlyArray<{ id: SocketFilter; label: string; title?: string }>
                ).map((pill) => {
                  const active = socketFilter === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      title={pill.title}
                      onClick={() => setSocketFilter(pill.id)}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition-colors',
                        active
                          ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                          : 'border border-border bg-card text-ink-secondary hover:text-ink'
                      )}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  aria-pressed={socketUserAppsOnly}
                  onClick={() => setSocketUserAppsOnly((prev) => !prev)}
                  className={cn(
                    'rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold transition-colors',
                    socketUserAppsOnly
                      ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                      : 'border border-border bg-card text-ink-secondary hover:text-ink'
                  )}
                >
                  User Apps Only
                </button>

                <div className="relative w-full sm:w-56">
                  <Search
                    size={13}
                    className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-muted"
                  />
                  <input
                    type="search"
                    aria-label="Filter active app connections"
                    value={socketQuery}
                    onChange={(e) => setSocketQuery(e.target.value)}
                    placeholder="Filter app, port, ID, IP..."
                    className="w-full rounded-lg border border-border bg-card py-1.5 pr-2.5 pl-7 text-xs text-ink placeholder:text-ink-muted"
                  />
                </div>
              </div>
            </div>

            {sockets?.truncated && (
              <div className="border-b border-border bg-amber-accent/10 px-5 py-2 text-xs text-ink-secondary">
                Showing the top {sockets.sockets.length} connections out of{' '}
                <strong className="font-mono text-ink numeric-table">
                  {sockets.summary.totalSockets}
                </strong>{' '}
                connections (waiting and active ones first).
              </div>
            )}

            {socketsLoading && !sockets ? (
              <div className="p-10 text-center text-sm text-ink-muted">
                Checking active app connections...
              </div>
            ) : socketsError && !sockets ? (
              <div className="flex flex-col items-center gap-3 p-10 text-center">
                <div className="font-display text-sm font-bold text-coral-accent">
                  Could Not Load App Connections
                </div>
                <p className="max-w-md text-xs text-ink-secondary">{socketsError}</p>
                <button
                  type="button"
                  onClick={() => void loadSockets()}
                  className="rounded-xl bg-emerald-strong px-4 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-emerald-accent dark:text-anchor"
                >
                  Retry
                </button>
              </div>
            ) : filteredSockets.length === 0 ? (
              <div className="p-10 text-center">
                <div className="font-display text-sm font-bold text-ink">
                  No Matching Connections
                </div>
                <p className="mt-1 text-xs text-ink-muted">
                  Try clearing the search box, turning off User Apps Only, or selecting All.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-elevated/30 text-[11px] font-semibold text-ink-muted">
                      <th className="py-2.5 pl-4 pr-2.5">App &amp; ID</th>
                      <th className="px-2.5 py-2.5 whitespace-nowrap">Type</th>
                      <th className="px-2.5 py-2.5 whitespace-nowrap">This PC (Port)</th>
                      <th className="px-2.5 py-2.5 whitespace-nowrap">Connected To</th>
                      <th className="px-2.5 py-2.5 whitespace-nowrap">Status</th>
                      <th className="py-2.5 pl-2.5 pr-4 text-right whitespace-nowrap">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredSockets.map((item) => {
                      const localDisplay = `${item.localAddress.includes(':') ? `[${item.localAddress}]` : item.localAddress}:${item.localPort}`;
                      const remoteDisplay =
                        item.remoteAddress && item.remotePort !== null
                          ? `${item.remoteAddress.includes(':') ? `[${item.remoteAddress}]` : item.remoteAddress}:${item.remotePort}`
                          : '—';

                      const stateBadgeClass =
                        item.protocol === 'UDP'
                          ? 'bg-elevated text-ink-secondary'
                          : item.state === 'Listen'
                            ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                            : item.state === 'Established'
                              ? 'bg-anchor text-on-anchor dark:bg-elevated dark:text-ink'
                              : 'bg-elevated text-ink-muted';

                      const stateLabel =
                        item.protocol === 'UDP'
                          ? 'Open'
                          : item.state === 'Listen'
                            ? 'Waiting'
                            : item.state === 'Established'
                              ? 'Active'
                              : item.state;

                      const scopeLabel =
                        item.scope === 'wildcard'
                          ? 'Open to All'
                          : item.scope === 'external'
                            ? 'Internet'
                            : item.scope === 'lan'
                              ? 'Home Network'
                              : 'This PC Only';

                      const scopeBadgeClass =
                        item.scope === 'wildcard'
                          ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                          : 'bg-elevated text-ink-secondary';

                      return (
                        <tr key={item.id} className="transition-colors hover:bg-elevated/40">
                          <td className="py-3 pl-4 pr-2.5">
                            <div className="flex items-center gap-2">
                              <span
                                title={item.executablePath || item.processName}
                                className="max-w-[170px] truncate font-display font-semibold text-ink xl:max-w-[200px]"
                              >
                                {item.processName}
                              </span>
                              <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 font-mono text-[10.5px] text-ink-muted numeric-table">
                                {item.pid}
                              </span>
                            </div>
                            {(item.company || item.executablePath) && (
                              <div
                                title={item.executablePath || item.company || undefined}
                                className="mt-0.5 max-w-[200px] truncate font-mono text-[10.5px] text-ink-muted xl:max-w-[240px]"
                              >
                                {item.company || item.executablePath}
                              </div>
                            )}
                          </td>

                          <td className="px-2.5 py-3 whitespace-nowrap">
                            <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-semibold text-ink-secondary">
                              {item.protocol}
                            </span>
                          </td>

                          <td className="max-w-[215px] px-2.5 py-3 font-mono text-ink numeric-table">
                            <div className="flex items-center gap-1.5">
                              <span title={localDisplay} className="min-w-0 truncate font-semibold">
                                {localDisplay}
                              </span>
                              {item.serviceHint && (
                                <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-ink-secondary">
                                  {item.serviceHint}
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="max-w-[195px] px-2.5 py-3 font-mono text-ink-secondary numeric-table">
                            <div title={remoteDisplay !== '—' ? remoteDisplay : undefined} className="truncate">
                              {remoteDisplay}
                            </div>
                          </td>

                          <td className="px-2.5 py-3 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={cn(
                                  'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                                  stateBadgeClass
                                )}
                              >
                                {stateLabel}
                              </span>
                              <span
                                className={cn(
                                  'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                                  scopeBadgeClass
                                )}
                              >
                                {scopeLabel}
                              </span>
                            </div>
                          </td>

                          <td className="py-3 pl-2.5 pr-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => void handleCopySocket(item)}
                              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-elevated px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
                            >
                              {copiedSocketId === item.id ? <Check size={11} /> : <Copy size={11} />}
                              {copiedSocketId === item.id ? 'Copied' : 'Copy'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : (
        /* Crash History Inspector */
        <div className="flex flex-col gap-6">
          {reliabilityError && reliability && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
            >
              <span>
                {reliability.days !== reliabilityDays
                  ? `Could not load the last ${reliabilityDays} day${reliabilityDays === 1 ? '' : 's'} (${reliabilityError}). Showing previously loaded ${reliability.days}-day history below.`
                  : `Could not refresh crash history: ${reliabilityError}`}
              </span>
              <button
                type="button"
                disabled={reliabilityLoading}
                onClick={() => void loadReliability(reliabilityDays)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-coral-accent/30 bg-card px-3 py-1 text-xs font-semibold text-coral-accent transition-colors hover:bg-coral-accent/10 disabled:opacity-50"
              >
                <RefreshCw size={12} className={cn(reliabilityLoading && 'animate-spin')} />
                Retry
              </button>
            </div>
          )}

          {/* Summary KPI Strip */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="surface-card-crafted rounded-[20px] p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-muted">System Stability</span>
                {reliability && (
                  <span
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                      reliability.summary.status === 'stable'
                        ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                        : reliability.summary.status === 'critical'
                          ? 'bg-coral-strong text-white'
                          : 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                    )}
                  >
                    {reliability.summary.status === 'stable'
                      ? 'Stable'
                      : reliability.summary.status === 'critical'
                        ? 'Critical'
                        : reliability.summary.status === 'attention'
                          ? 'Attention'
                          : 'Could Not Check'}
                  </span>
                )}
              </div>
              <div className="mt-2 text-xs leading-relaxed text-ink-secondary">
                {reliabilityLoading && !reliability
                  ? 'Checking recent Windows logs...'
                  : reliabilityError && !reliability
                    ? 'Could not check. See below.'
                    : reliability?.summary.verdict || 'Ready to check Windows crash history.'}
              </div>
            </div>

            <div className="surface-card-crafted rounded-[20px] p-4">
              <div className="text-xs font-medium text-ink-muted">
                Blue Screens &amp; Sudden Shutdowns
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-display text-2xl font-bold text-ink numeric-kpi">
                  {formatEventCount('bsod-power', reliability?.summary.bsodPowerCount)}
                </span>
                {reliability && reliability.summary.minidumpCount > 0 && (
                  <span className="rounded-md bg-coral-strong px-2 py-0.5 text-[10.5px] font-semibold text-white numeric-table">
                    {reliability.summary.minidumpCount} crash report
                    {reliability.summary.minidumpCount === 1 ? '' : 's'}
                  </span>
                )}
              </div>
            </div>

            <div className="surface-card-crafted rounded-[20px] p-4">
              <div className="text-xs font-medium text-ink-muted">App Crashes &amp; Freezes</div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-display text-2xl font-bold text-ink numeric-kpi">
                  {formatEventCount('app-crash', reliability?.summary.appCrashCount)}
                </span>
                {reliability && reliability.summary.topCrashingApps[0] && (
                  <span
                    title={`Most frequent: ${reliability.summary.topCrashingApps[0].name}`}
                    className="max-w-[150px] truncate rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-medium text-ink-secondary numeric-table"
                  >
                    {reliability.summary.topCrashingApps[0].name} (×
                    {reliability.summary.topCrashingApps[0].count})
                  </span>
                )}
              </div>
            </div>

            <div className="surface-card-crafted rounded-[20px] p-4">
              <div className="text-xs font-medium text-ink-muted">
                Graphics, Drive &amp; Hardware Errors
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-display text-2xl font-bold text-ink numeric-kpi">
                  {formatEventCount('driver-hw', reliability?.summary.driverHardwareCount)}
                </span>
                <span
                  className={cn(
                    'text-[11px]',
                    reliability && reliability.days !== reliabilityDays
                      ? 'font-medium text-amber-strong dark:text-amber-accent'
                      : 'text-ink-muted'
                  )}
                >
                  {reliability
                    ? `Last ${reliability.days}d${reliability.days !== reliabilityDays ? ' (previous)' : ''}`
                    : `Last ${reliabilityDays}d`}
                </span>
              </div>
            </div>
          </section>

          {/* Subtle expandable Event ID legend */}
          <div className="-mt-3 px-1">
            <button
              type="button"
              aria-expanded={showReliabilityTech}
              onClick={() => setShowReliabilityTech((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted transition-colors hover:text-ink"
            >
              {showReliabilityTech ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              Technical event IDs
            </button>
            {showReliabilityTech && (
              <div className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 rounded-xl border border-border bg-card px-3.5 py-2.5 text-[11px] text-ink-secondary">
                <span>
                  <strong className="text-ink">Blue Screens &amp; Sudden Shutdowns:</strong>{' '}
                  <span className="font-mono">41 · 1001 · 6008</span>
                </span>
                <span>
                  <strong className="text-ink">App Crashes &amp; Freezes:</strong>{' '}
                  <span className="font-mono">1000 · 1002</span>
                </span>
                <span>
                  <strong className="text-ink">Graphics, Drive &amp; Hardware Errors:</strong>{' '}
                  <span className="font-mono">4101 · Disk · WHEA</span>
                </span>
              </div>
            )}
          </div>

          {reliability && !reliability.minidumpsReadable && (
            <p className="-mt-3 px-1 text-[11px] text-ink-muted">
              RigPulse could not open the Windows crash report folder (C:\Windows\Minidump), so crash
              report files are not counted here.
              {!isAdmin && ' Run RigPulse as Administrator to include them.'}
            </p>
          )}

          {/* Crash Report Files Alert Strip (only shown when dumps exist) */}
          {reliability && reliability.minidumps.length > 0 && (
            <section className="surface-card-crafted rounded-[20px] border-coral-accent/30 p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileWarning size={16} className="text-coral-accent" />
                  <h2 className="font-display text-sm font-bold text-ink">
                    Crash Report Files ({reliability.minidumps.length})
                  </h2>
                </div>
                <span className="font-mono text-[11px] text-ink-muted">C:\Windows\Minidump</span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {reliability.minidumps.map((dump) => (
                  <div
                    key={dump.name}
                    className="flex items-center justify-between gap-2 rounded-xl border border-border bg-elevated px-3 py-2 text-xs"
                  >
                    <span className="truncate font-mono font-medium text-ink">{dump.name}</span>
                    <span className="shrink-0 font-mono text-[10.5px] text-ink-muted numeric-table">
                      {formatBytes(dump.sizeBytes, 1)}
                      {dump.modifiedAt ? ` · ${formatRelativeDate(dump.modifiedAt)}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Filter, Time Window & Event Timeline */}
          <section className="surface-card-crafted overflow-hidden rounded-[20px]">
            <div className="flex flex-col justify-between gap-3 border-b border-border bg-elevated/50 px-5 py-3.5 lg:flex-row lg:items-center">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: 'All Events', count: reliability?.summary.totalEvents ?? 0 },
                    { id: 'bsod-power', label: 'Blue Screens', count: reliability?.summary.bsodPowerCount ?? 0 },
                    { id: 'app-crash', label: 'App Crashes', count: reliability?.summary.appCrashCount ?? 0 },
                    { id: 'driver-hw', label: 'Hardware & Drivers', count: reliability?.summary.driverHardwareCount ?? 0 },
                  ] as const
                ).map((pill) => {
                  const active = reliabilityFilter === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => setReliabilityFilter(pill.id)}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition-colors numeric-table',
                        active
                          ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                          : 'border border-border bg-card text-ink-secondary hover:text-ink'
                      )}
                    >
                      {pill.label}
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 font-mono text-[10px]',
                          active
                            ? 'bg-white/20 text-inherit dark:bg-black/20'
                            : pill.id === 'bsod-power' && pill.count > 0
                              ? 'bg-coral-strong text-white'
                              : pill.count > 0 && pill.id !== 'all'
                                ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                                : 'bg-elevated text-ink-muted'
                        )}
                      >
                        {formatEventCount(pill.id, pill.count)}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-border bg-card p-0.5">
                  {RELIABILITY_WINDOWS.map((win) => (
                    <button
                      key={win.days}
                      type="button"
                      disabled={reliabilityLoading}
                      onClick={() => {
                        setReliabilityError(null);
                        if (win.days === reliabilityDays) {
                          void loadReliability(win.days);
                        } else {
                          setReliabilityDays(win.days);
                        }
                      }}
                      className={cn(
                        'rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors',
                        reliabilityDays === win.days
                          ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                          : 'text-ink-secondary hover:text-ink'
                      )}
                    >
                      {win.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-52">
                  <Search
                    size={13}
                    className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-muted"
                  />
                  <input
                    type="search"
                    aria-label="Filter crash history events"
                    value={reliabilityQuery}
                    onChange={(e) => setReliabilityQuery(e.target.value)}
                    placeholder="Filter app, error, ID..."
                    className="w-full rounded-lg border border-border bg-card py-1.5 pr-2.5 pl-7 text-xs text-ink placeholder:text-ink-muted"
                  />
                </div>
              </div>
            </div>

            {reliabilityLoading && reliability && (
              <div className="border-b border-border bg-elevated/40 px-5 py-2 text-xs text-ink-muted">
                Loading {reliabilityDays}-day history...
              </div>
            )}

            <div className="divide-y divide-border">
              {reliabilityLoading && !reliability ? (
                <div className="p-10 text-center text-sm text-ink-muted">
                  Reading recent Windows crash logs...
                </div>
              ) : reliabilityError && !reliability ? (
                <div className="flex flex-col items-center gap-3 p-10 text-center">
                  <div className="font-display text-sm font-bold text-coral-accent">
                    Could Not Read Crash History
                  </div>
                  <p className="max-w-md text-xs text-ink-secondary">{reliabilityError}</p>
                  <button
                    type="button"
                    onClick={() => void loadReliability(reliabilityDays)}
                    className="rounded-xl bg-emerald-strong px-4 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-emerald-accent dark:text-anchor"
                  >
                    Retry
                  </button>
                </div>
              ) : filteredReliabilityEvents.length === 0 ? (
                <div className="p-10 text-center">
                  <div className="font-display text-sm font-bold text-ink">
                    {reliabilityEmptyState.title}
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">{reliabilityEmptyState.text}</p>
                </div>
              ) : (
                filteredReliabilityEvents.map((ev) => {
                  const entries = listEntries(ev);
                  const expanded = expandedEventId === ev.id;
                  const severityClass =
                    ev.severity === 'critical'
                      ? 'bg-coral-strong text-white'
                      : ev.severity === 'error'
                        ? 'bg-coral-strong text-white'
                        : 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor';
                  const severityLabel =
                    ev.severity === 'critical'
                      ? 'Critical'
                      : ev.severity === 'error'
                        ? 'Crash'
                        : 'Warning';

                  return (
                    <div key={ev.id} className="px-5 py-3.5">
                      <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-start">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={cn(
                                'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                                severityClass
                              )}
                            >
                              {severityLabel}
                            </span>
                            <span className="font-display text-sm font-bold text-ink">
                              {ev.title}
                            </span>
                          </div>

                          <p className="mt-1 text-xs text-ink-secondary">{ev.summary}</p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {ev.timestamp && (
                            <span
                              title={ev.timestamp}
                              className="font-mono text-[11px] text-ink-muted numeric-table"
                            >
                              {formatRelativeDate(ev.timestamp)}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleCopyEvent(ev)}
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-elevated px-2 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
                          >
                            {copiedEventId === ev.id ? <Check size={11} /> : <Copy size={11} />}
                            {copiedEventId === ev.id ? 'Copied' : 'Copy'}
                          </button>
                          <button
                            type="button"
                            aria-expanded={expanded}
                            onClick={() => setExpandedEventId(expanded ? null : ev.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-elevated px-2 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
                          >
                            {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            Details
                          </button>
                        </div>
                      </div>

                      {expanded && (
                        <div className="mt-3 flex flex-col gap-2">
                          {entries.length > 1 && (
                            <p className="text-xs text-ink-secondary">
                              Windows wrote {entries.length} entries about this one crash:
                            </p>
                          )}
                          {entries.map((entry) => (
                            <Fragment key={entry.id}>
                              <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
                                <span className="rounded-md bg-elevated px-2 py-0.5 font-mono font-medium text-ink-secondary numeric-table">
                                  Event {entry.eventId} · {entry.provider}
                                </span>
                                {entry.errorCode && (
                                  <span className="rounded-md border border-border bg-card px-2 py-0.5 font-mono font-semibold text-ink numeric-table">
                                    {entry.errorCode}
                                  </span>
                                )}
                              </div>
                              {entry.details && (
                                <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-border bg-sunken p-3 font-mono text-[11px] leading-relaxed text-ink-secondary">
                                  {entry.details}
                                </pre>
                              )}
                            </Fragment>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
