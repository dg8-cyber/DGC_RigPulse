import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { apiGet } from './lib/api';
import { startTelemetryStream } from './lib/useTelemetry';
import type { NavSection, SystemProfile, UpdaterStatus } from './types/rigpulse';
import { Sidebar } from './components/Sidebar';
import { OverviewView } from './components/OverviewView';

const HardwareView = lazy(() =>
  import('./components/HardwareView').then((m) => ({ default: m.HardwareView }))
);
const CleanerView = lazy(() =>
  import('./components/CleanerView').then((m) => ({ default: m.CleanerView }))
);
const OptimizerView = lazy(() =>
  import('./components/OptimizerView').then((m) => ({ default: m.OptimizerView }))
);
const DiagnosticsView = lazy(() =>
  import('./components/DiagnosticsView').then((m) => ({ default: m.DiagnosticsView }))
);
const DriversView = lazy(() =>
  import('./components/DriversView').then((m) => ({ default: m.DriversView }))
);
const SafetyView = lazy(() =>
  import('./components/SafetyView').then((m) => ({ default: m.SafetyView }))
);

function ViewLoadingFallback() {
  return (
    <div className="surface-card-crafted rounded-[20px] p-10 text-center text-sm text-ink-muted">
      Loading view...
    </div>
  );
}

export function App() {
  const [section, setSection] = useState<NavSection>('overview');
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('rigpulse:theme') === 'dark';
    } catch {
      return false;
    }
  });

  const [profile, setProfile] = useState<SystemProfile | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [updater, setUpdater] = useState<UpdaterStatus | null>(null);

  useEffect(() => {
    function syncFullscreen() {
      setFullscreen(Boolean(document.fullscreenElement));
    }
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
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

  // Fetch static hardware profile once
  useEffect(() => {
    const controller = new AbortController();
    apiGet<{ ok: true; profile: SystemProfile }>('/api/profile', controller.signal)
      .then((res) => {
        setProfile(res.profile);
        setConnectionError(null);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setConnectionError(
          err instanceof Error ? err.message : 'Unable to reach local DGC_RigPulse daemon.'
        );
      });
    return () => controller.abort();
  }, []);

  // Silent non-blocking update check on startup (respects user's auto-check setting)
  useEffect(() => {
    const controller = new AbortController();
    apiGet<UpdaterStatus>('/api/updater/status', controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setUpdater(res);
      })
      .catch(() => {
        // Offline or local daemon still booting — fail silently
      });
    return () => controller.abort();
  }, []);

  const isAdmin = Boolean(profile?.isAdmin);
  const hasBattery = Boolean(profile?.hasBattery);

  return (
    <div className="flex min-h-screen bg-canvas text-ink">
      <Sidebar
        active={section}
        onSelect={setSection}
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
          {connectionError && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
            >
              {connectionError}
            </div>
          )}

          {section === 'overview' ? (
            <OverviewView profile={profile} onNavigate={setSection} />
          ) : (
            <Suspense fallback={<ViewLoadingFallback />}>
              {section === 'hardware' && <HardwareView />}
              {section === 'cleaner' && <CleanerView isAdmin={isAdmin} />}
              {section === 'optimizer' && (
                <OptimizerView isAdmin={isAdmin} hasBattery={hasBattery} />
              )}
              {section === 'diagnostics' && <DiagnosticsView isAdmin={isAdmin} />}
              {section === 'drivers' && <DriversView isAdmin={isAdmin} />}
              {section === 'safety' && (
                <SafetyView isAdmin={isAdmin} updater={updater} onUpdaterChange={setUpdater} />
              )}
            </Suspense>
          )}
        </div>
      </main>
    </div>
  );
}
export default App;
