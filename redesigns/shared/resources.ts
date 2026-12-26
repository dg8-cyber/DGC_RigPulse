/** One shared copy of every answer of the service, so that all open screens show the same. */
import { useCallback, useEffect } from 'react';
import { apiGet } from '../../src/lib/api';
import { getPcChecksSnapshot, recordPcCheckResult, usePcChecks } from '../../src/lib/pcChecks';
import type {
  CleanerScanResult,
  DriverInventoryResult,
  HardwareInventory,
  NavSection,
  ReliabilitySnapshot,
  SecurityCheckupSnapshot,
} from '../../src/types/rigpulse';
import { type Store, createStore } from './store';

export interface Resource<T> {
  /** The newest answer. It stays while a newer one is on its way. */
  data?: T;
  error?: string;
  loading: boolean;
  reload(): void;
}

interface Entry {
  data?: unknown;
  error?: string;
  loading: boolean;
}
interface Slot {
  store: Store<Entry>;
  users: number;
  /** Something changed since, so the next screen that needs it asks again. */
  isOld: boolean;
  asked: number;
  running: Promise<void> | null;
}

const slots = new Map<string, Slot>();
/** Changes whenever any answer does, for the finder. */
export const anyResource = createStore(0);

function slotFor(path: string): Slot {
  let slot = slots.get(path);
  if (!slot) {
    slot = { store: createStore<Entry>({ loading: false }), users: 0, isOld: true, asked: 0, running: null };
    slots.set(path, slot);
  }
  return slot;
}

export const peek = <T>(path: string) => slots.get(path)?.store.get().data as T | undefined;

export function load(path: string): Promise<void> {
  const slot = slotFor(path);
  const mine = ++slot.asked;
  slot.isOld = false;
  slot.store.set({ ...slot.store.get(), loading: true });
  const run = apiGet<unknown>(path)
    .then(
      (data) => ({ data, loading: false }) as Entry,
      (err): Entry => ({ data: slot.store.get().data, error: err instanceof Error ? err.message : 'That did not work.', loading: false })
    )
    .then((next) => {
      // A newer question may already have been answered
      if (mine !== slot.asked) return;
      slot.running = null;
      slot.store.set(next);
      anyResource.set(anyResource.get() + 1);
    });
  slot.running = run;
  return run;
}

/** Asks again for everything that a screen shows right now. The rest is asked for when it is opened. */
export async function refresh(...prefixes: string[]): Promise<void> {
  const waiting: Array<Promise<void>> = [];
  for (const [path, slot] of slots) {
    if (!prefixes.some((prefix) => path.startsWith(prefix))) continue;
    slot.isOld = true;
    if (slot.users > 0) waiting.push(load(path));
  }
  await Promise.all(waiting);
}

const NOTHING = createStore<Entry>({ loading: false });

/** Any GET path of the service. Pass null to wait until it is needed. */
export function useResource<T>(path: string | null): Resource<T> {
  const slot = path === null ? null : slotFor(path);
  const entry = (slot?.store ?? NOTHING).use();
  useEffect(() => {
    if (!slot || path === null) return;
    slot.users += 1;
    if (slot.isOld && !slot.running) void load(path);
    return () => {
      slot.users -= 1;
    };
  }, [slot, path]);
  const reload = useCallback(() => {
    if (path !== null) void load(path);
  }, [path]);
  // Before the effect above has run, nothing was asked yet, but it is about to be
  const loading = entry.loading || (slot !== null && entry.data === undefined && entry.error === undefined);
  return { data: entry.data as T | undefined, error: entry.error, loading, reload };
}

// ------------------------------------------------------------ the five checks of the PC

interface CheckAnswers {
  security: SecurityCheckupSnapshot;
  junk: CleanerScanResult;
  drivers: DriverInventoryResult;
  crashes: ReliabilitySnapshot;
  hardware: HardwareInventory;
}
export type CheckKey = keyof CheckAnswers;

const CHECKS: Record<CheckKey, { section: NavSection; name: string; path: string }> = {
  security: { section: 'security', name: 'security', path: '/api/security/checkup' },
  junk: { section: 'cleaner', name: 'junk files', path: '/api/cleaner/scan' },
  drivers: { section: 'drivers', name: 'drivers', path: '/api/drivers/inventory' },
  crashes: { section: 'diagnostics', name: 'crashes', path: '/api/diagnostics/reliability?days=7' },
  hardware: { section: 'hardware', name: 'drive health', path: '/api/hardware' },
};
const STALE_MS = 60_000;
const checkStates = Object.fromEntries(
  Object.keys(CHECKS).map((key) => [key, createStore<{ loading: boolean; error?: string }>({ loading: false })])
) as Record<CheckKey, Store<{ loading: boolean; error?: string }>>;
const checkAsked = Object.fromEntries(Object.keys(CHECKS).map((key) => [key, 0])) as Record<CheckKey, number>;

/** Runs one check again. The verdict, the findings and the screen that shows it all get the new answer. */
export async function runCheckAgain(key: CheckKey, fresh = false): Promise<void> {
  const { section, path } = CHECKS[key];
  const state = checkStates[key];
  const mine = ++checkAsked[key];
  state.set({ loading: true });
  try {
    const answer = await apiGet<unknown>(key === 'hardware' && fresh ? `${path}?refresh=1` : path);
    if (mine !== checkAsked[key]) return;
    const data = key === 'hardware' ? (answer as { hardware: HardwareInventory }).hardware : answer;
    if (key === 'hardware') {
      const hw = data as HardwareInventory;
      if (hw.error && hw.storage.length === 0) throw new Error(hw.error);
    }
    recordPcCheckResult(section, { [key]: data });
    state.set({ loading: false });
  } catch (err) {
    if (mine !== checkAsked[key]) return;
    state.set({ loading: false, error: err instanceof Error ? err.message : 'That did not work.' });
  }
}

/** The same answer that the verdict is made from. */
export function useCheck<K extends CheckKey>(key: K): Resource<CheckAnswers[K]> {
  const { answers, running } = usePcChecks();
  const { loading, error } = checkStates[key].use();
  useEffect(() => {
    const snap = getPcChecksSnapshot();
    const run = snap.runs[CHECKS[key].name];
    const isFresh = run?.ok && Date.now() - run.at < STALE_MS;
    // When checkPc() is already sweeping all checks, don't duplicate its /api/hardware fetch on Overview boot.
    if (key === 'hardware' && snap.running && !run) return;
    if (!isFresh && !checkStates[key].get().loading) void runCheckAgain(key);
  }, [key, running]);
  const reload = useCallback(() => void runCheckAgain(key, true), [key]);
  const data = answers[key] as CheckAnswers[K] | undefined;
  return { data, error, loading: loading || (data === undefined && error === undefined), reload };
}
