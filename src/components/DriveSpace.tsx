import { memo } from 'react';
import { cn } from '../lib/cn';
import { formatBytes, freeSpaceTone } from '../lib/format';
import { useDisks, useTelemetryStatus } from '../lib/useTelemetry';
import type { LinkedTab, NavSection } from '../types/rigpulse';

const BAR = { emerald: 'bg-emerald-accent', amber: 'bg-amber-accent', coral: 'bg-coral-accent' };

/** "813 GB", but "1.1 TB", because "1 TB of 2 TB" would be too far off. */
const formatSpace = (bytes: number) => formatBytes(bytes, bytes < 1024 ** 4 ? 0 : 1);

/** How full each drive is. */
export const DriveSpace = memo(function DriveSpace({
  onNavigate,
}: {
  onNavigate: (section: NavSection, tab?: LinkedTab) => void;
}) {
  const disks = useDisks();
  const { connected } = useTelemetryStatus();
  return (
    <section className="surface-card-crafted min-w-0 rounded-[20px] px-5 pt-4 pb-5">
      <h2 className="font-display text-base font-bold text-ink">Space on your drives</h2>
      <ul className="mt-3 flex flex-col gap-4">
        {disks.map(({ drive, label, totalBytes, freeBytes }) => {
          const usedPct = totalBytes > 0 ? 100 - (freeBytes / totalBytes) * 100 : 0;
          return (
            <li key={drive}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate text-sm font-semibold text-ink">
                  {drive} <span className="font-normal text-ink-muted">{label}</span>
                </span>
                <span className="shrink-0 text-[13px] font-semibold text-ink numeric-table">
                  {formatSpace(freeBytes)} free
                </span>
              </div>
              <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-sunken">
                <div
                  className={cn('h-full origin-left rounded-full', BAR[freeSpaceTone(100 - usedPct)])}
                  style={{ transform: `scaleX(${usedPct / 100})` }}
                />
              </div>
              <p className="mt-1.5 text-xs text-ink-muted numeric-table">
                {formatSpace(totalBytes - freeBytes)} of {formatSpace(totalBytes)} used
              </p>
            </li>
          );
        })}
      </ul>
      {disks.length === 0 && (
        <p className="mt-2 text-[13px] text-ink-muted">
          {connected ? 'Reading your drives...' : 'Connection paused.'}
        </p>
      )}
      <button
        type="button"
        onClick={() => onNavigate('cleaner', 'storage')}
        className="mt-4 w-full rounded-xl border border-border bg-elevated px-3.5 py-2 text-[13px] font-semibold text-ink transition-colors hover:border-border-strong"
      >
        See What Takes Up Space
      </button>
    </section>
  );
});
