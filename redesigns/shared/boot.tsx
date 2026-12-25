// The network has to be replaced before anything else runs, so this stays the first import
import { demoPc } from './demo/install';
import { type ComponentType, StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { startTelemetryStream, useTelemetry } from '../../src/lib/useTelemetry';
import { talkToGallery } from './embed';
import { loadProfile, setTheme, showTheme, themeStore, watchRoute } from './app-state';
import { addReading, setPast } from './signals';

/** Keeps the history of the live values, also while no screen shows them. */
function KeepHistory() {
  const { telemetry } = useTelemetry();
  useEffect(() => {
    if (telemetry) addReading(telemetry);
  }, [telemetry]);
  return null;
}

/** Starts everything and shows the design in #root. Call it once, from main.tsx. */
export function bootRedesign(App: ComponentType): void {
  showTheme(themeStore.get());
  if (demoPc) setPast(demoPc.past);
  watchRoute();
  startTelemetryStream();
  void loadProfile();

  talkToGallery({ hasRoutes: true });
  // The gallery around this page
  window.addEventListener('message', ({ data }: MessageEvent<{ type?: string; theme?: string } | null>) => {
    if (data?.type === 'rig:theme') setTheme(data.theme === 'dark' ? 'dark' : 'light');
    if (data?.type === 'rig:skip-slow-check') demoPc?.skipSlowCheck();
  });

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <KeepHistory />
      <App />
    </StrictMode>
  );
}
