import { useCallback, useSyncExternalStore } from 'react';
import { apiGet, getSessionToken, resetSessionToken } from './api';
import type { TelemetrySnapshot } from '../types/rigpulse';

const HISTORY_LIMIT = 28;
const INITIAL_RETRY_MS = 1500;
const MAX_RETRY_MS = 15000;

export interface TelemetryStoreState {
  telemetry: TelemetrySnapshot | null;
  cpuHistory: number[];
  ramHistory: number[];
  diskIoHistory: number[];
  netIoHistory: number[];
  connected: boolean;
  connectionError: string | null;
  refreshing: boolean;
}

export interface UseTelemetryResult extends TelemetryStoreState {
  refreshSnapshot: () => Promise<{ ok: true } | { ok: false; error: string }>;
}

let state: TelemetryStoreState = {
  telemetry: null,
  cpuHistory: [],
  ramHistory: [],
  diskIoHistory: [],
  netIoHistory: [],
  connected: false,
  connectionError: null,
  refreshing: false,
};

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
let retryTimer: number | null = null;
let reconnectAttempt = 0;
let connectGeneration = 0;

function clearRetryTimer() {
  if (retryTimer !== null) {
    window.clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function scheduleReconnect(generation: number, reason?: string) {
  if (generation !== connectGeneration || refCount <= 0) return;
  clearRetryTimer();
  const delay = Math.min(MAX_RETRY_MS, INITIAL_RETRY_MS * Math.pow(2, reconnectAttempt));
  reconnectAttempt += 1;
  setState({
    connected: false,
    connectionError:
      reason || `Telemetry stream disconnected. Retrying in ${Math.round(delay / 1000)}s...`,
  });
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void openStream(generation);
  }, delay);
}

async function openStream(generation: number) {
  if (generation !== connectGeneration || refCount <= 0) return;
  try {
    const token = await getSessionToken();
    if (generation !== connectGeneration || refCount <= 0) return;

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
          connected: true,
          connectionError: null,
        });
      } catch {
        // ignore malformed event
      }
    });

    es.onerror = () => {
      if (generation !== connectGeneration || refCount <= 0) return;
      setState({ connected: false });
      if (es.readyState === EventSource.CLOSED) {
        es.close();
        if (activeSource === es) activeSource = null;
        // Only discard the cached/sessionStorage token if the server explicitly rejects it with HTTP 401
        // (avoids wiping strict-auth launcher tokens on transient 502/503/network disconnects).
        void fetch('/api/profile', {
          headers: { 'X-RigPulse-Token': token },
          cache: 'no-store',
        })
          .then((res) => {
            if (generation !== connectGeneration || refCount <= 0) return;
            if (res.status === 401) {
              resetSessionToken();
            }
          })
          .catch(() => {
            // Network/server temporarily unreachable — preserve token for reconnect
          })
          .finally(() => {
            if (generation !== connectGeneration || refCount <= 0) return;
            scheduleReconnect(generation);
          });
      }
    };
  } catch (err) {
    if (generation !== connectGeneration || refCount <= 0) return;
    scheduleReconnect(generation, err instanceof Error ? err.message : 'Telemetry stream error.');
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
      activeSource?.close();
      activeSource = null;
    }
  };
}

export async function refreshTelemetrySnapshot(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  setState({ refreshing: true });
  try {
    const res = await apiGet<{ ok: true; snapshot: TelemetrySnapshot }>('/api/telemetry/snapshot');
    setState({ telemetry: res.snapshot, connectionError: null });
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Manual telemetry refresh failed.';
    return { ok: false, error: message };
  } finally {
    setState({ refreshing: false });
  }
}

export function useTelemetry(): UseTelemetryResult {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const refreshSnapshot = useCallback(() => refreshTelemetrySnapshot(), []);
  return {
    ...snapshot,
    refreshSnapshot,
  };
}
