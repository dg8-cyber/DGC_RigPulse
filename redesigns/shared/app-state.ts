/** What today's App.tsx keeps for all screens: profile, updater, theme and which screen is open. */
import { setAccount } from '../../src/lib/account';
import { ApiRequestError, apiGet } from '../../src/lib/api';
import { checkPc } from '../../src/lib/pcChecks';
import type { AccountStatus, LastUpdateResult, NavSection, SystemProfile, UpdaterStatus } from '../../src/types/rigpulse';
import { type Theme, askedTheme } from './params';
import { createStore } from './store';

export const profileStore = createStore<SystemProfile | null>(null);
export const profileErrorStore = createStore<string | null>(null);
export const updaterStore = createStore<UpdaterStatus | null>(null);
export const lastUpdateStore = createStore<LastUpdateResult | null>(null);

let startedAuxiliary = false;
function loadTheRest() {
  if (startedAuxiliary) return;
  startedAuxiliary = true;
  void checkPc();
  apiGet<UpdaterStatus>('/api/updater/status').then((status) => updaterStore.get() ?? updaterStore.set(status), () => {});
  apiGet<{ result: LastUpdateResult | null }>('/api/updater/last-result').then(({ result }) => lastUpdateStore.set(result), () => {});
}

let attempt = 0;
let retryTimer = 0;
/** Tries again by itself, less and less often, until the service answers. */
export async function loadProfile(): Promise<void> {
  window.clearTimeout(retryTimer);
  apiGet('/api/session/check').then(loadTheRest, () => {});
  try {
    const { profile, account } = await apiGet<{ profile: SystemProfile; account: AccountStatus }>('/api/profile');
    profileStore.set(profile);
    setAccount(account);
    profileErrorStore.set(null);
    attempt = 0;
    loadTheRest();
  } catch (err) {
    profileErrorStore.set(err instanceof Error ? err.message : 'RigPulse did not answer.');
    if (err instanceof ApiRequestError && (err.status === 401 || err.status === 403)) return;
    retryTimer = window.setTimeout(() => void loadProfile(), Math.min(5000, 1000 * 2 ** Math.min(attempt, 3)));
    attempt += 1;
  }
}

// ------------------------------------------------------------ theme

const THEME_KEY = 'rigpulse-redesigns:theme';
function savedTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}
export const themeStore = createStore<Theme>(askedTheme ?? savedTheme());

export function showTheme(theme: Theme): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;
}

export function setTheme(theme: Theme): void {
  themeStore.set(theme);
  showTheme(theme);
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // It still works for this visit
  }
}

// ------------------------------------------------------------ which screen is open

/** Every screen and its tabs, in today's order, with the ids that links use. */
export const SECTIONS: Array<{ id: NavSection; name: string; tabs: Array<{ id: string; name: string }> }> = [
  { id: 'overview', name: 'Overview', tabs: [] },
  { id: 'hardware', name: 'Hardware', tabs: [] },
  { id: 'cleaner', name: 'Deep Cleaner', tabs: [{ id: 'caches', name: 'Junk files' }, { id: 'storage', name: 'Big folders' }] },
  {
    id: 'optimizer', name: 'Optimizer',
    tabs: [{ id: 'tweaks', name: 'Tweaks & Power' }, { id: 'startup', name: 'Startup apps' }, { id: 'tasks', name: 'Scheduled tasks' }, { id: 'services', name: 'Services' }],
  },
  {
    id: 'security', name: 'Security',
    tabs: [{ id: 'checkup', name: 'Checkup' }, { id: 'threats', name: 'Found threats' }, { id: 'firewall', name: 'Firewall' }, { id: 'exclusions', name: 'Scan exclusions' }, { id: 'privacy', name: 'Camera, mic & location' }],
  },
  {
    id: 'diagnostics', name: 'Diagnostics',
    tabs: [{ id: 'integrity', name: 'Windows files' }, { id: 'network', name: 'Network' }, { id: 'sockets', name: 'Open connections' }, { id: 'reliability', name: 'Crashes' }],
  },
  { id: 'drivers', name: 'Drivers & Apps', tabs: [{ id: 'inventory', name: 'Drivers' }, { id: 'wua', name: 'Windows Update drivers' }, { id: 'winget', name: 'App updates' }] },
  { id: 'safety', name: 'Safety & Updates', tabs: [] },
];

export interface Route {
  section: NavSection;
  tab?: string;
}

function readRoute(): Route {
  const [sectionId, tabId] = window.location.hash.replace(/^#\/?/, '').split('/');
  const section = SECTIONS.find(({ id }) => id === sectionId) ?? SECTIONS[0];
  const tab = section.tabs.find(({ id }) => id === tabId)?.id;
  return { section: section.id, ...(tab && { tab }) };
}
export const routeStore = createStore<Route>(readRoute());

export function go(section: NavSection, tab?: string): void {
  window.location.hash = `#/${section}${tab ? `/${tab}` : ''}`;
}

export function watchRoute(): void {
  window.addEventListener('hashchange', () => {
    const before = routeStore.get();
    const next = readRoute();
    if (before.section === next.section && before.tab === next.tab) return;
    routeStore.set(next);
    // Something may have been fixed on the screen that was just left, so its check runs again if it is old
    if (before.section !== next.section) void checkPc(before.section);
  });
}
