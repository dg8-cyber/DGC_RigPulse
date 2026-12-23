import { useSyncExternalStore } from 'react';
import { apiGet } from './api';
import type { SlowCheckResult } from '../types/rigpulse';

/** The same as SLOW_CHECK_SECONDS in server/lib/slow-check.mjs. */
export const SLOW_CHECK_SECONDS = 30;

interface SlowCheckState {
  startedAt: number | null;
  result: SlowCheckResult | null;
  error: string | null;
}

const NOTHING: SlowCheckState = { startedAt: null, result: null, error: null };

let state = NOTHING;
let running: AbortController | null = null;
const listeners = new Set<() => void>();

function setState(next: SlowCheckState) {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

/** Starts the check. It goes on while another screen is open. */
export async function startSlowCheck() {
  if (running) return;
  const check = new AbortController();
  running = check;
  setState({ ...NOTHING, startedAt: Date.now() });
  let next: SlowCheckState;
  try {
    const result = await apiGet<SlowCheckResult>('/api/diagnostics/slow-check', check.signal);
    next = { ...NOTHING, result };
  } catch (err) {
    next = { ...NOTHING, error: err instanceof Error ? err.message : 'The check did not work.' };
  }
  if (running !== check) return; // It was cancelled in the meantime
  running = null;
  setState(next);
}

/** Cancels a running check, or puts the result away. */
export function closeSlowCheck() {
  running?.abort();
  running = null;
  setState(NOTHING);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSlowCheck(): SlowCheckState {
  return useSyncExternalStore(subscribe, () => state);
}
