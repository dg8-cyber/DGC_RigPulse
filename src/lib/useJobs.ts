import { useSyncExternalStore } from 'react';
import type { RunningJob } from '../types/rigpulse';

let jobs: RunningJob[] = [];
const listeners = new Set<() => void>();

export function setRunningJobs(next: RunningJob[]) {
  if (next.length === 0 && jobs.length === 0) return;
  jobs = next;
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

/** The long jobs that are running right now. The live feed in useTelemetry.ts keeps the list current. */
export function useJobs(): RunningJob[] {
  return useSyncExternalStore(subscribe, () => jobs);
}
