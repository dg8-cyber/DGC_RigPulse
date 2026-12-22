import { useEffect, useState } from 'react';
import { RefreshCw, Square } from 'lucide-react';
import { ApiRequestError, apiPost } from '../lib/api';
import { useJobs } from '../lib/useJobs';

function formatElapsed(startedAt: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return `${seconds} s`;
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Repairs, installs and other long jobs, shown on every screen for as long as they run. */
export function RunningJobs() {
  const jobs = useJobs();
  const anyRunning = jobs.length > 0;
  const [now, setNow] = useState(() => Date.now());
  const [askingId, setAskingId] = useState<string | null>(null);
  const [stopError, setStopError] = useState<string | null>(null);

  useEffect(() => {
    if (!anyRunning) return;
    setNow(Date.now());
    setStopError(null);
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    // The job goes on without the window, but closing it by accident hides how the job is doing.
    // The browser asks the question in its own words.
    const askBeforeClosing = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', askBeforeClosing);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('beforeunload', askBeforeClosing);
    };
  }, [anyRunning]);

  async function handleStop(id: string) {
    setAskingId(null);
    setStopError(null);
    try {
      await apiPost('/api/jobs/stop', { id });
    } catch (err) {
      // It finished in the meantime, and disappears from the list by itself
      if (err instanceof ApiRequestError && err.status === 404) return;
      setStopError(err instanceof Error ? err.message : 'The job could not be stopped.');
    }
  }

  if (!anyRunning) return null;

  return (
    <>
      {/* Leaves room to scroll the end of a page out from under the panel */}
      <div aria-hidden="true" className="h-44" />
      <section
        aria-label="Running jobs"
        className="fixed bottom-5 right-5 z-30 flex w-[360px] flex-col gap-3.5 rounded-[20px] border border-border-strong bg-card p-4 shadow-2xl"
      >
        {jobs.map((job) => (
          <div key={job.id}>
            <div className="flex items-center gap-3">
              <RefreshCw
                size={16}
                className="shrink-0 animate-spin text-emerald-strong dark:text-emerald-accent"
              />
              <div className="min-w-0 flex-1">
                <div role="status" className="truncate text-[13px] font-semibold text-ink">
                  {job.title}
                </div>
                <div className="text-[11.5px] text-ink-secondary numeric-table">
                  {job.stopping ? 'Stopping...' : `Running for ${formatElapsed(job.startedAt, now)}`}
                </div>
              </div>
              {job.stopNote && !job.stopping && askingId !== job.id && (
                <button
                  type="button"
                  onClick={() => setAskingId(job.id)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
                >
                  <Square size={11} />
                  Stop
                </button>
              )}
            </div>
            {askingId === job.id && !job.stopping && (
              <div className="mt-2.5 rounded-xl border border-border bg-elevated p-3">
                <p className="text-xs leading-relaxed text-ink-secondary">{job.stopNote}</p>
                <div className="mt-2.5 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setAskingId(null)}
                    className="rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
                  >
                    Keep running
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStop(job.id)}
                    className="rounded-xl bg-coral-strong px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90"
                  >
                    Stop now
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
        {stopError && (
          <p role="alert" className="text-xs font-medium text-coral-accent">
            {stopError}
          </p>
        )}
        <p className="text-[11.5px] leading-relaxed text-ink-secondary">
          This carries on if you close the window. Keep your PC switched on until it is done.
        </p>
      </section>
    </>
  );
}
