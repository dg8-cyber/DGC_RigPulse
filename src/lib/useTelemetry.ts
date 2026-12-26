import { useCallback, useSyncExternalStore } from 'react';
import { ApiRequestError, apiGet, getSessionToken, resetSessionToken } from './api';
import { setRunningJobs } from './useJobs';
import type { DiskItem, RunningApp, RunningJob, TelemetrySnapshot } from '../types/rigpulse';

const HISTORY_LIMIT = 160;
const INITIAL_RETRY_MS = 1500;
const MAX_RETRY_MS = 15000;
const PROBE_TIMEOUT_MS = 1500;

export interface TelemetrySessionPeaks {
  sampleCount: number;
  cpuPeakPct: number;
  cpuAvgPct: number;
  ramPeakPct: number;
  diskPeakBytesPerSec: number;
  netPeakBitsPerSec: number;
  gpuPeakPct: number | null;
  gpuTempPeakC: number | null;
}

export interface TelemetryStoreState {
  telemetry: TelemetrySnapshot | null;
  cpuHistory: number[];
  ramHistory: number[];
  diskIoHistory: number[];
  netIoHistory: number[];
  gpuHistory: number[];
  sessionPeaks: TelemetrySessionPeaks;
  connected: boolean;
  connectionError: string | null;
  refreshing: boolean;
  updatingToVersion: string | null;
}

export interface UseTelemetryResult extends TelemetryStoreState {
  refreshSnapshot: () => Promise<{ ok: true } | { ok: false; error: string }>;
  retryStream: () => Promise<{ ok: true } | { ok: false; error: string }>;
  resetSessionPeaks: () => void;
}

const EMPTY_PEAKS: TelemetrySessionPeaks = {
  sampleCount: 0,
  cpuPeakPct: 0,
  cpuAvgPct: 0,
  ramPeakPct: 0,
  diskPeakBytesPerSec: 0,
  netPeakBitsPerSec: 0,
  gpuPeakPct: null,
  gpuTempPeakC: null,
};

let cpuSampleSum = 0;

let state: TelemetryStoreState = {
  telemetry: null,
  cpuHistory: [],
  ramHistory: [],
  diskIoHistory: [],
  netIoHistory: [],
  gpuHistory: [],
  sessionPeaks: EMPTY_PEAKS,
  connected: false,
  connectionError: null,
  refreshing: false,
  updatingToVersion: null,
};

function computeNextPeaks(prev: TelemetrySessionPeaks, snap: TelemetrySnapshot): TelemetrySessionPeaks {
  const sampleCount = prev.sampleCount + 1;
  cpuSampleSum += snap.cpu.totalPct;
  const gpuUtil = snap.gpu.utilizationPct;
  const gpuTemp = snap.gpu.tempC;
  return {
    sampleCount,
    cpuPeakPct: Math.max(prev.cpuPeakPct, snap.cpu.totalPct),
    cpuAvgPct: Math.round(cpuSampleSum / sampleCount),
    ramPeakPct: Math.max(prev.ramPeakPct, snap.memory.usedPct),
    diskPeakBytesPerSec: Math.max(prev.diskPeakBytesPerSec, snap.diskIo?.totalBytesPerSec ?? 0),
    netPeakBitsPerSec: Math.max(prev.netPeakBitsPerSec, snap.networkIo?.totalBitsPerSec ?? 0),
    gpuPeakPct:
      gpuUtil !== null && gpuUtil !== undefined
        ? prev.gpuPeakPct === null
          ? gpuUtil
          : Math.max(prev.gpuPeakPct, gpuUtil)
        : prev.gpuPeakPct,
    gpuTempPeakC:
      gpuTemp !== null && gpuTemp !== undefined
        ? prev.gpuTempPeakC === null
          ? gpuTemp
          : Math.max(prev.gpuTempPeakC, gpuTemp)
        : prev.gpuTempPeakC,
  };
}

export function resetTelemetrySessionPeaks() {
  cpuSampleSum = state.telemetry ? state.telemetry.cpu.totalPct : 0;
  setState({
    sessionPeaks: state.telemetry
      ? {
          sampleCount: 1,
          cpuPeakPct: state.telemetry.cpu.totalPct,
          cpuAvgPct: state.telemetry.cpu.totalPct,
          ramPeakPct: state.telemetry.memory.usedPct,
          diskPeakBytesPerSec: state.telemetry.diskIo?.totalBytesPerSec ?? 0,
          netPeakBitsPerSec: state.telemetry.networkIo?.totalBitsPerSec ?? 0,
          gpuPeakPct: state.telemetry.gpu.utilizationPct ?? null,
          gpuTempPeakC: state.telemetry.gpu.tempC ?? null,
        }
      : EMPTY_PEAKS,
  });
}

const listeners = new Set<() => void>();

function setState(patch: Partial<TelemetryStoreState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): TelemetryStoreState {
  return state;
}

let refCount = 0;
let activeSource: EventSource | null = null;
let probeController: AbortController | null = null;
let retryTimer: number | null = null;
let closeWindowTimer: number | null = null;
let reconnectAttempt = 0;
let connectGeneration = 0;
let refreshInFlightCount = 0;

function applyTelemetrySample(
  rawSnap: TelemetrySnapshot | (Omit<TelemetrySnapshot, 'apps'> & { apps?: RunningApp[] }),
  { fromSse }: { fromSse: boolean }
) {
  // Slim 1.5s SSE telemetry frames omit unchanged `apps` (~32 KB); keep previous list until `event: apps` arrives.
  const snap: TelemetrySnapshot = {
    ...rawSnap,
    apps: Array.isArray(rawSnap.apps) ? rawSnap.apps : (state.telemetry?.apps ?? []),
  };
  setState({
    telemetry: snap,
    cpuHistory: [...state.cpuHistory.slice(-(HISTORY_LIMIT - 1)), snap.cpu.totalPct],
    ramHistory: [...state.ramHistory.slice(-(HISTORY_LIMIT - 1)), snap.memory.usedPct],
    diskIoHistory: [
      ...state.diskIoHistory.slice(-(HISTORY_LIMIT - 1)),
      snap.diskIo?.totalBytesPerSec ?? 0,
    ],
    netIoHistory: [
      ...state.netIoHistory.slice(-(HISTORY_LIMIT - 1)),
      snap.networkIo?.totalBitsPerSec ?? 0,
    ],
    gpuHistory: [...state.gpuHistory.slice(-(HISTORY_LIMIT - 1)), snap.gpu.utilizationPct ?? 0],
    sessionPeaks: computeNextPeaks(state.sessionPeaks, snap),
    ...(fromSse
      ? { connected: true, connectionError: null }
      : state.connected
        ? { connectionError: null }
        : {}),
  });
}

function applyRunningApps(apps: RunningApp[]) {
  if (!state.telemetry) return;
  setState({
    telemetry: {
      ...state.telemetry,
      apps,
    },
  });
}

function abortActiveProbe() {
  if (probeController) {
    probeController.abort();
    probeController = null;
  }
}

function clearRetryTimer() {
  if (retryTimer !== null) {
    window.clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function scheduleReconnect(generation: number, reason?: string) {
  if (generation !== connectGeneration || refCount <= 0 || state.updatingToVersion !== null) return;
  clearRetryTimer();
  const delay = Math.min(MAX_RETRY_MS, INITIAL_RETRY_MS * Math.pow(2, reconnectAttempt));
  reconnectAttempt += 1;
  setState({
    connected: false,
    connectionError:
      reason || `The live readings have stopped. Trying again in ${Math.round(delay / 1000)} seconds.`,
  });
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void openStream(generation);
  }, delay);
}

/**
 * Latches the window into an intentional update-restart state: stops SSE reconnects/error banners
 * and attempts to close this window cleanly before the detached update helper launches the new one.
 */
export function beginUpdateRestart(version?: string | null) {
  const label = typeof version === 'string' && version.trim() ? version.trim() : 'the new version';
  connectGeneration += 1;
  clearRetryTimer();
  abortActiveProbe();
  activeSource?.close();
  activeSource = null;
  if (state.updatingToVersion !== label || state.connected || state.connectionError !== null) {
    setState({
      connected: false,
      connectionError: null,
      updatingToVersion: label,
    });
  }
  if (closeWindowTimer === null && typeof window !== 'undefined') {
    closeWindowTimer = window.setTimeout(() => {
      closeWindowTimer = null;
      try {
        window.close();
      } catch {
        // Regular browser tabs may ignore window.close(); the OS update helper handles --app windows
        // and the UI banner stays clean for manual tabs.
      }
    }, 450);
  }
}

async function openStream(generation: number) {
  if (generation !== connectGeneration || refCount <= 0 || state.updatingToVersion !== null) return;
  try {
    const token = await getSessionToken();
    if (generation !== connectGeneration || refCount <= 0) return;

    abortActiveProbe();
    activeSource?.close();
    const es = new EventSource(`/api/telemetry/stream?token=${encodeURIComponent(token)}`);
    activeSource = es;

    es.onopen = () => {
      if (generation !== connectGeneration || refCount <= 0) return;
      reconnectAttempt = 0;
      setState({ connected: true, connectionError: null });
    };

    es.addEventListener('telemetry', (evt) => {
      if (generation !== connectGeneration || refCount <= 0) return;
      try {
        const snap = JSON.parse((evt as MessageEvent).data) as TelemetrySnapshot;
        reconnectAttempt = 0;
        applyTelemetrySample(snap, { fromSse: true });
      } catch {
        // ignore malformed event
      }
    });

    es.addEventListener('apps', (evt) => {
      if (generation !== connectGeneration || refCount <= 0) return;
      try {
        const apps = JSON.parse((evt as MessageEvent).data) as RunningApp[];
        if (Array.isArray(apps)) {
          applyRunningApps(apps);
        }
      } catch {
        // ignore malformed event
      }
    });

    es.addEventListener('jobs', (evt) => {
      if (generation !== connectGeneration || refCount <= 0) return;
      try {
        setRunningJobs(JSON.parse((evt as MessageEvent).data) as RunningJob[]);
      } catch {
        // ignore malformed event
      }
    });

    es.addEventListener('updating', (evt) => {
      if (generation !== connectGeneration || refCount <= 0) return;
      try {
        const data = JSON.parse((evt as MessageEvent).data) as { version?: string };
        beginUpdateRestart(data?.version ?? null);
      } catch {
        beginUpdateRestart(null);
      }
    });

    es.onerror = () => {
      if (generation !== connectGeneration || refCount <= 0 || state.updatingToVersion !== null) return;
      setState({ connected: false });
      // Preserve last known runningJobs across transient EventSource blips so active-job banners
      // and guards don't flicker; the server always emits a fresh `jobs` frame upon reconnect.
      if (es.readyState === EventSource.CLOSED) {
        es.close();
        if (activeSource === es) activeSource = null;
        // Only discard the cached/sessionStorage token if the server explicitly rejects it with HTTP 401
        // (avoids wiping strict-auth launcher tokens on transient 502/503/network disconnects).
        abortActiveProbe();
        const controller = new AbortController();
        probeController = controller;
        const probeTimer = window.setTimeout(() => {
          controller.abort();
        }, PROBE_TIMEOUT_MS);

        void fetch('/api/session/check', {
          headers: { 'X-RigPulse-Token': token },
          cache: 'no-store',
          signal: controller.signal,
        })
          .then((res) => {
            if (generation !== connectGeneration || refCount <= 0) return;
            if (res.status === 401) {
              resetSessionToken(token);
            }
          })
          .catch(() => {
            // Network/server temporarily unreachable or probe timed out — preserve token for reconnect
          })
          .finally(() => {
            window.clearTimeout(probeTimer);
            if (probeController === controller) {
              probeController = null;
            }
            if (generation !== connectGeneration || refCount <= 0) return;
            scheduleReconnect(generation);
          });
      }
    };
  } catch (err) {
    if (generation !== connectGeneration || refCount <= 0) return;
    if (err instanceof ApiRequestError && (err.status === 401 || err.status === 403)) {
      clearRetryTimer();
      setState({
        connected: false,
        connectionError: err.message || 'Session authorization expired. Relaunch DGC_RigPulse.exe.',
      });
      return;
    }
    scheduleReconnect(generation, err instanceof Error ? err.message : 'The live readings have stopped.');
  }
}

/**
 * Keeps a single app-wide SSE connection open (so RIGPULSE_AUTO_EXIT stays alive
 * across tab switches and history persists) WITHOUT causing App or non-Overview
 * components to re-render on 1.5s telemetry ticks.
 */
export function startTelemetryStream(): () => void {
  refCount += 1;
  if (refCount === 1) {
    connectGeneration += 1;
    reconnectAttempt = 0;
    void openStream(connectGeneration);
  }

  return () => {
    refCount = Math.max(0, refCount - 1);
    if (refCount === 0) {
      connectGeneration += 1;
      clearRetryTimer();
      abortActiveProbe();
      activeSource?.close();
      activeSource = null;
    }
  };
}

export async function refreshTelemetrySnapshot(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  refreshInFlightCount += 1;
  setState({ refreshing: true });
  try {
    const { snapshot } = await apiGet<{ ok: true; snapshot: TelemetrySnapshot }>('/api/telemetry/snapshot');
    // One that was made later may have arrived first
    if (!state.telemetry || snapshot.timestamp > state.telemetry.timestamp) {
      applyTelemetrySample(snapshot, { fromSse: false });
    }
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Manual telemetry refresh failed.';
    return { ok: false, error: message };
  } finally {
    refreshInFlightCount = Math.max(0, refreshInFlightCount - 1);
    if (refreshInFlightCount === 0) {
      setState({ refreshing: false });
    }
  }
}

export async function retryTelemetryStream(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  if (state.updatingToVersion !== null) {
    return { ok: false, error: 'DGC_RigPulse is restarting to install an update.' };
  }
  if (refCount > 0) {
    connectGeneration += 1;
    reconnectAttempt = 0;
    clearRetryTimer();
    abortActiveProbe();
    activeSource?.close();
    activeSource = null;
    void openStream(connectGeneration);
  }
  return refreshTelemetrySnapshot();
}

export function useTelemetry(): UseTelemetryResult {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const refreshSnapshot = useCallback(() => refreshTelemetrySnapshot(), []);
  const retryStream = useCallback(() => retryTelemetryStream(), []);
  const resetSessionPeaks = useCallback(() => resetTelemetrySessionPeaks(), []);
  return {
    ...snapshot,
    refreshSnapshot,
    retryStream,
    resetSessionPeaks,
  };
}

const NO_DISKS: DiskItem[] = [];
let lastDisks = NO_DISKS;

function disksEqual(a: DiskItem[], b: DiskItem[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].drive !== b[i].drive ||
      a[i].label !== b[i].label ||
      a[i].totalBytes !== b[i].totalBytes ||
      a[i].freeBytes !== b[i].freeBytes
    ) {
      return false;
    }
  }
  return true;
}

/** Only the drives, for parts of the app that don't have to follow every reading. */
export function useDisks(): DiskItem[] {
  return useSyncExternalStore(subscribe, () => {
    const disks = state.telemetry?.disks ?? NO_DISKS;
    if (!disksEqual(disks, lastDisks)) lastDisks = disks;
    return lastDisks;
  });
}

export interface TelemetryConnectionStatus {
  connected: boolean;
  connectionError: string | null;
  refreshing: boolean;
  updatingToVersion: string | null;
}

let lastStatus: TelemetryConnectionStatus = {
  connected: state.connected,
  connectionError: state.connectionError,
  refreshing: state.refreshing,
  updatingToVersion: state.updatingToVersion,
};

function getConnectionStatus(): TelemetryConnectionStatus {
  if (
    lastStatus.connected !== state.connected ||
    lastStatus.connectionError !== state.connectionError ||
    lastStatus.refreshing !== state.refreshing ||
    lastStatus.updatingToVersion !== state.updatingToVersion
  ) {
    lastStatus = {
      connected: state.connected,
      connectionError: state.connectionError,
      refreshing: state.refreshing,
      updatingToVersion: state.updatingToVersion,
    };
  }
  return lastStatus;
}

/** Narrow connection/refresh selector so Overview shell & non-chart cards don't re-render every 1.5s. */
export function useTelemetryStatus() {
  const status = useSyncExternalStore(subscribe, getConnectionStatus, getConnectionStatus);
  const refreshSnapshot = useCallback(() => refreshTelemetrySnapshot(), []);
  const retryStream = useCallback(() => retryTelemetryStream(), []);
  return {
    ...status,
    refreshSnapshot,
    retryStream,
  };
}

/** Uptime rounded down to whole minutes so PcStatus only re-renders once a minute instead of every 1.5s. */
export function useUptimeMinutes(): number | undefined {
  return useSyncExternalStore(subscribe, () => {
    const secs = state.telemetry?.uptimeSeconds;
    return typeof secs === 'number' ? Math.floor(secs / 60) * 60 : undefined;
  });
}

const NO_APPS: RunningApp[] = [];

/** Running apps list (changes only on the ~8s apps refresh, not every 1.5s telemetry tick). */
export function useRunningApps(): RunningApp[] {
  return useSyncExternalStore(subscribe, () => state.telemetry?.apps ?? NO_APPS);
}

/** Non-null once the app hands off to the updater to close and reopen the updated version. */
export function useUpdatingToVersion(): string | null {
  return useSyncExternalStore(subscribe, () => state.updatingToVersion, () => state.updatingToVersion);
}
