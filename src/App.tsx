import { useEffect, useState } from 'react';
import { apiGet, getSessionToken } from './lib/api';
import type { NavSection, SystemProfile, TelemetrySnapshot, UpdaterStatus } from './types/rigpulse';
import { Sidebar } from './components/Sidebar';
import { OverviewView } from './components/OverviewView';
import { HardwareView } from './components/HardwareView';
import { CleanerView } from './components/CleanerView';
import { OptimizerView } from './components/OptimizerView';
import { DriversView } from './components/DriversView';
import { SafetyView } from './components/SafetyView';

const HISTORY_LIMIT = 28;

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
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot | null>(null);
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [ramHistory, setRamHistory] = useState<number[]>([]);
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

  async function handleToggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignore browser fullscreen restriction
    }
  }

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
          err instanceof Error ? err.message : 'Unable to reach local RigPulse daemon.'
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

  // Live SSE telemetry stream
  useEffect(() => {
    let active = true;
    let source: EventSource | null = null;

    getSessionToken()
      .then((token) => {
        if (!active) return;
        source = new EventSource(`/api/telemetry/stream?token=${encodeURIComponent(token)}`);
        source.addEventListener('telemetry', (evt) => {
          try {
            const snap = JSON.parse((evt as MessageEvent).data) as TelemetrySnapshot;
            setTelemetry(snap);
            setCpuHistory((prev) => [...prev.slice(-(HISTORY_LIMIT - 1)), snap.cpu.totalPct]);
            setRamHistory((prev) => [...prev.slice(-(HISTORY_LIMIT - 1)), snap.memory.usedPct]);
            setConnectionError(null);
          } catch {
            // ignore malformed event
          }
        });
        source.onerror = () => {
          // EventSource auto-reconnects
        };
      })
      .catch((err) => {
        if (!active) return;
        setConnectionError(err instanceof Error ? err.message : 'Telemetry stream error.');
      });

    return () => {
      active = false;
      source?.close();
    };
  }, []);

  async function handleRefreshSnapshot() {
    try {
      const res = await apiGet<{ ok: true; snapshot: TelemetrySnapshot }>('/api/telemetry/snapshot');
      setTelemetry(res.snapshot);
    } catch {
      // ignore manual refresh error
    }
  }

  return (
    <div className="flex min-h-screen bg-canvas text-ink">
      <Sidebar
        active={section}
        onSelect={setSection}
        isAdmin={profile ? profile.isAdmin : null}
        dark={dark}
        onToggleTheme={() => setDark((d) => !d)}
        fullscreen={fullscreen}
        onToggleFullscreen={() => void handleToggleFullscreen()}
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

          {section === 'overview' && (
            <OverviewView
              profile={profile}
              telemetry={telemetry}
              cpuHistory={cpuHistory}
              ramHistory={ramHistory}
              onNavigate={setSection}
              onRefreshSnapshot={() => void handleRefreshSnapshot()}
            />
          )}

          {section === 'hardware' && <HardwareView />}

          {section === 'cleaner' && <CleanerView isAdmin={Boolean(profile?.isAdmin)} />}

          {section === 'optimizer' && (
            <OptimizerView
              isAdmin={Boolean(profile?.isAdmin)}
              hasBattery={Boolean(profile?.hasBattery)}
            />
          )}

          {section === 'drivers' && <DriversView isAdmin={Boolean(profile?.isAdmin)} />}

          {section === 'safety' && (
            <SafetyView
              isAdmin={Boolean(profile?.isAdmin)}
              updater={updater}
              onUpdaterChange={setUpdater}
            />
          )}
        </div>
      </main>
    </div>
  );
}
export default App;
