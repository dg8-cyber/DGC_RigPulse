import {
  Component,
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { RefreshCw, X } from 'lucide-react';
import { setAccount, usePersonalOffReason } from './lib/account';
import { ApiRequestError, apiGet } from './lib/api';
import { cn } from './lib/cn';
import { checkPc } from './lib/pcChecks';
import { startTelemetryStream, useUpdatingToVersion } from './lib/useTelemetry';
import type {
  AccountStatus,
  LastUpdateResult,
  LinkedTab,
  NavSection,
  SystemProfile,
  UpdaterStatus,
} from './types/rigpulse';
import { RunningJobs } from './components/RunningJobs';
import { Sidebar } from './components/Sidebar';
import { YourPcShell } from './components/your-pc/YourPcShell';
import { markResourcesStale } from './components/your-pc/rigBridge';

const DiagnosticsView = lazy(() =>
  import('./components/DiagnosticsView').then((m) => ({ default: m.DiagnosticsView }))
);
const DriversView = lazy(() =>
  import('./components/DriversView').then((m) => ({ default: m.DriversView }))
);

const NAV_SECTIONS = new Set<NavSection>([
  'overview',
  'hardware',
  'cleaner',
  'optimizer',
  'security',
  'diagnostics',
  'drivers',
  'safety',
]);
const LINKED_TABS = new Set<LinkedTab>([
  'caches',
  'storage',
  'tweaks',
  'startup',
  'tasks',
  'services',
  'checkup',
  'threats',
  'exclusions',
  'firewall',
  'privacy',
  'restore',
  'rigpulse',
  'network',
  'reliability',
]);

function isSafetySection(section: NavSection): boolean {
  return section === 'security' || section === 'safety';
}

/** Parses `#/<section>` or `#/<section>/<tab>` hash addresses so `#/cleaner/*`, `#/optimizer/*`, `#/security/*`, and `#/safety/*` keep working. */
export function parseHashRoute(hash: string): { section: NavSection; tab?: LinkedTab } | null {
  const cleaned = String(hash || '').trim().replace(/^#\/?/, '').replace(/\/+$/, '');
  if (!cleaned) return null;
  const [rawSection, rawTab] = cleaned.split('/');
  const section = rawSection.toLowerCase() as NavSection;
  if (!NAV_SECTIONS.has(section)) return null;
  const tab = rawTab ? (rawTab.toLowerCase() as LinkedTab) : undefined;
  return { section, tab: tab && LINKED_TABS.has(tab) ? tab : undefined };
}

function ViewLoadingFallback() {
  return (
    <div className="surface-card-crafted rounded-[20px] p-10 text-center text-sm text-ink-muted">
      Loading view...
    </div>
  );
}

interface ViewErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class ViewErrorBoundary extends Component<
  { resetKey: string; children: ReactNode },
  ViewErrorBoundaryState
> {
  state: ViewErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ViewErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'An unexpected view error occurred.',
    };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-10 text-center"
        >
          <div className="font-display text-base font-bold text-ink">View failed to render</div>
          <p className="max-w-md text-xs text-ink-secondary">{this.state.message}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white dark:bg-emerald-accent dark:text-anchor"
          >
            Reload App
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  const initialRoute = parseHashRoute(typeof window !== 'undefined' ? window.location.hash : '');
  const [section, setSection] = useState<NavSection>(initialRoute?.section ?? 'overview');
  const lastSection = useRef(section);
  const [linkedTab, setLinkedTab] = useState<LinkedTab | undefined>(initialRoute?.tab);
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('rigpulse:theme') === 'dark';
    } catch {
      return false;
    }
  });

  const [profile, setProfile] = useState<SystemProfile | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [profileRetryTick, setProfileRetryTick] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [updater, setUpdater] = useState<UpdaterStatus | null>(null);
  const personalOff = usePersonalOffReason() !== null;
  const [lastUpdate, setLastUpdate] = useState<LastUpdateResult | null>(null);
  const startedAuxiliaryRef = useRef(false);
  const dismissedLastUpdateRef = useRef(false);
  const updatingToVersion = useUpdatingToVersion();
  const [updateWindowStillOpen, setUpdateWindowStillOpen] = useState(false);

  useEffect(() => {
    if (!updatingToVersion) {
      setUpdateWindowStillOpen(false);
      return;
    }
    const timer = window.setTimeout(() => setUpdateWindowStillOpen(true), 12_000);
    return () => window.clearTimeout(timer);
  }, [updatingToVersion]);

  useEffect(() => {
    function syncFullscreen() {
      setFullscreen(Boolean(document.fullscreenElement));
    }
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);

  const handleNavigate = useCallback((next: NavSection, tab?: LinkedTab) => {
    setSection(next);
    setLinkedTab(tab);
    try {
      const nextHash = `#/${next}${tab ? `/${tab}` : ''}`;
      if (window.location.hash !== nextHash) {
        window.location.hash = nextHash;
      }
    } catch {
      // ignore restricted history environments
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHashRoute(window.location.hash);
      if (parsed) {
        setSection(parsed.section);
        setLinkedTab(parsed.tab);
      } else if (!window.location.hash || window.location.hash === '#' || window.location.hash === '#/') {
        setSection('overview');
        setLinkedTab(undefined);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    void (async () => {
      try {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        } else {
          await document.exitFullscreen();
        }
      } catch {
        // ignore browser fullscreen restriction
      }
    })();
  }, []);

  const handleRetryProfile = useCallback(() => {
    setProfileRetryTick((n) => n + 1);
  }, []);

  const handleDismissLastUpdate = useCallback(() => {
    dismissedLastUpdateRef.current = true;
    setLastUpdate(null);
  }, []);

  const handleToggleTheme = useCallback(() => {
    setDark((d) => !d);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', dark);
    root.dataset.theme = dark ? 'charcoal-pop' : 'alabaster-emerald';
    try {
      localStorage.setItem('rigpulse:theme', dark ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  }, [dark]);

  // Keep a single app-wide SSE stream alive (preserving RIGPULSE_AUTO_EXIT & history across tabs)
  // without triggering App/Sidebar/non-Overview re-renders on 1.5s ticks.
  useEffect(() => startTelemetryStream(), []);

  // Fetch static hardware profile, updater state, and Overview checks in parallel once daemon auth is ready
  useEffect(() => {
    let cancelled = false;
    let attempt = 0;
    let retryTimer: number | null = null;
    let activeController: AbortController | null = null;

    const loadAuxiliary = (signal: AbortSignal) => {
      if (startedAuxiliaryRef.current) return;
      startedAuxiliaryRef.current = true;
      void checkPc();
      apiGet<UpdaterStatus>('/api/updater/status', signal)
        .then((uRes) => {
          if (!cancelled && !signal.aborted) {
            setUpdater((prev) => prev ?? uRes);
          }
        })
        .catch(() => {
          // Offline or disabled — fail silently
        });
      apiGet<{ ok: true; result: LastUpdateResult | null }>('/api/updater/last-result', signal)
        .then((res) => {
          if (!cancelled && !signal.aborted && !dismissedLastUpdateRef.current) setLastUpdate(res.result);
        })
        .catch(() => {
          // The history says it as well
        });
    };

    const loadProfile = () => {
      if (cancelled) return;
      activeController = new AbortController();
      const { signal } = activeController;
      // Kick off lightweight updater checks & PC checkup immediately instead of stalling 1.6s behind cold /api/profile
      apiGet<{ ok: true }>('/api/session/check', signal)
        .then(() => {
          if (!cancelled && !signal.aborted) {
            loadAuxiliary(signal);
          }
        })
        .catch(() => {
          // If daemon is still starting, loadProfile retry will trigger auxiliary loads once reachable
        });
      apiGet<{ ok: true; profile: SystemProfile; account: AccountStatus }>('/api/profile', signal)
        .then((res) => {
          if (cancelled || signal.aborted) return;
          setProfile(res.profile);
          setAccount(res.account);
          setConnectionError(null);
          loadAuxiliary(signal);
        })
        .catch((err) => {
          if (cancelled || signal.aborted) return;
          setConnectionError(
            err instanceof Error ? err.message : 'Unable to reach the DGC_RigPulse background service.'
          );
          if (err instanceof ApiRequestError && (err.status === 401 || err.status === 403)) {
            return;
          }
          const delayMs = Math.min(5000, 1000 * Math.pow(2, Math.min(attempt, 3)));
          attempt += 1;
          retryTimer = window.setTimeout(loadProfile, delayMs);
        });
    };

    loadProfile();

    return () => {
      cancelled = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      activeController?.abort();
    };
  }, [profileRetryTick]);

  // Re-check Overview summary and invalidate cached bridge resources when personal features change
  const prevPersonalOff = useRef(personalOff);
  useEffect(() => {
    if (prevPersonalOff.current !== personalOff) {
      markResourcesStale();
      if (prevPersonalOff.current && !personalOff) {
        void checkPc(undefined, { force: true });
      }
    }
    prevPersonalOff.current = personalOff;
  }, [personalOff]);

  // Something may have been fixed on the screen that was just left, so its check runs again (if stale),
  // and Safety/Security lists are marked stale before the next screen mounts unless moving within Safety.
  useLayoutEffect(() => {
    const prev = lastSection.current;
    if (prev !== section) {
      const stayedOnSafety = isSafetySection(prev) && isSafetySection(section);
      if (!stayedOnSafety) {
        void checkPc(prev === 'safety' ? 'security' : prev);
        markResourcesStale('/api/security/', '/api/safety/');
        if (isSafetySection(prev)) {
          markResourcesStale('/api/optimizer/', '/api/storage/');
        }
      }
      lastSection.current = section;
    }
  }, [section]);

  const isAdmin = Boolean(profile?.isAdmin);

  if (
    section === 'overview' ||
    section === 'hardware' ||
    section === 'cleaner' ||
    section === 'optimizer' ||
    section === 'security' ||
    section === 'safety'
  ) {
    return (
      <ViewErrorBoundary key={String(personalOff)} resetKey={isSafetySection(section) ? 'safety' : section}>
        <YourPcShell
          section={section}
          tab={linkedTab}
          profile={profile}
          appConnectionError={connectionError}
          onRetry={handleRetryProfile}
          onNavigate={handleNavigate}
          updater={updater}
          onUpdaterChange={setUpdater}
          updatingToVersion={updatingToVersion}
          updateWindowStillOpen={updateWindowStillOpen}
          lastUpdate={lastUpdate}
          onDismissLastUpdate={handleDismissLastUpdate}
        />
      </ViewErrorBoundary>
    );
  }

  return (
    <div className="flex min-h-screen bg-canvas text-ink">
      <Sidebar
        active={section}
        onSelect={handleNavigate}
        isAdmin={profile ? profile.isAdmin : null}
        dark={dark}
        onToggleTheme={handleToggleTheme}
        fullscreen={fullscreen}
        onToggleFullscreen={handleToggleFullscreen}
        hostname={profile?.hostname}
        updater={updater}
      />

      <main className="min-w-0 flex-1 overflow-y-auto px-5 py-6 sm:px-7 lg:px-8">
        <div className="w-full">
          {updatingToVersion && (
            <div
              role="status"
              className="mb-5 flex items-center gap-3 rounded-xl border border-emerald-accent/30 bg-emerald-accent/10 px-4 py-3 text-sm font-medium text-emerald-strong dark:text-emerald-accent"
            >
              <RefreshCw size={15} className="shrink-0 animate-spin" />
              <span className="min-w-0 flex-1">
                {updateWindowStillOpen
                  ? `DGC_RigPulse has restarted to install v${updatingToVersion} in its updated window. You can safely close this tab.`
                  : `Installing DGC_RigPulse v${updatingToVersion} — closing this window and opening the updated app...`}
              </span>
            </div>
          )}

          {connectionError && !updatingToVersion && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
            >
              {connectionError}
            </div>
          )}

          {lastUpdate && (
            <div
              role={lastUpdate.outcome === 'failed' ? 'alert' : 'status'}
              className={cn(
                'mb-5 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm font-medium',
                lastUpdate.outcome === 'failed'
                  ? 'border-coral-accent/30 bg-coral-accent/10 text-coral-accent'
                  : 'border-emerald-accent/30 bg-emerald-accent/10 text-emerald-strong dark:text-emerald-accent'
              )}
            >
              <span className="min-w-0 flex-1">{lastUpdate.message}</span>
              {lastUpdate.outcome === 'failed' && (
                <button
                  type="button"
                  onClick={() => handleNavigate('safety', 'rigpulse')}
                  className="shrink-0 text-current underline underline-offset-2 transition-opacity hover:opacity-80"
                >
                  Try again
                </button>
              )}
              <button
                type="button"
                aria-label="Dismiss message"
                onClick={handleDismissLastUpdate}
                className="shrink-0 rounded-md p-0.5 text-current opacity-70 transition-opacity hover:opacity-100"
              >
                <X size={15} />
              </button>
            </div>
          )}

          {/* The key reloads the screen when personal features turn on or off */}
          <ViewErrorBoundary key={String(personalOff)} resetKey={section}>
            <Suspense fallback={<ViewLoadingFallback />}>
              {section === 'diagnostics' && (
                <DiagnosticsView
                  isAdmin={isAdmin}
                  initialTab={linkedTab === 'network' || linkedTab === 'reliability' ? linkedTab : undefined}
                />
              )}
              {section === 'drivers' && <DriversView isAdmin={isAdmin} />}
            </Suspense>
          </ViewErrorBoundary>
          <RunningJobs />
        </div>
      </main>
    </div>
  );
}
export default App;
