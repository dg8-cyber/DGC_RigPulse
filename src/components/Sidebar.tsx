import { memo } from 'react';
import {
  Activity,
  ArrowUpCircle,
  CircuitBoard,
  Cpu,
  Maximize2,
  Minimize2,
  Moon,
  ShieldCheck,
  SlidersHorizontal,
  Stethoscope,
  Sun,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { findWhatNeedsALook, usePcChecks } from '../lib/pcChecks';
import { useDisks, useUpdatingToVersion } from '../lib/useTelemetry';
import type { LinkedTab, NavSection, UpdaterStatus } from '../types/rigpulse';
import { RigPulseMark } from './Sparkline';

interface SidebarProps {
  active: NavSection;
  onSelect: (section: NavSection, tab?: LinkedTab) => void;
  isAdmin: boolean | null;
  dark: boolean;
  onToggleTheme: () => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  hostname?: string;
  updater: UpdaterStatus | null;
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: typeof Activity;
}> = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'hardware', label: 'Hardware', icon: CircuitBoard },
  { id: 'cleaner', label: 'Clean & Tune', icon: SlidersHorizontal },
  { id: 'security', label: 'Safety', icon: ShieldCheck },
  { id: 'diagnostics', label: 'Diagnostics', icon: Stethoscope },
  { id: 'drivers', label: 'Drivers & Apps', icon: Cpu },
];

export const Sidebar = memo(function Sidebar({
  active,
  onSelect,
  isAdmin,
  dark,
  onToggleTheme,
  fullscreen,
  onToggleFullscreen,
  hostname,
  updater,
}: SidebarProps) {
  const findings = findWhatNeedsALook(usePcChecks(), useDisks(), Boolean(isAdmin));
  const updatingToVersion = useUpdatingToVersion();

  return (
    <aside className="sticky top-0 flex h-screen w-[236px] shrink-0 flex-col overflow-y-auto border-r border-border bg-card px-4 py-5">
      {/* Brand header — zero decorative dots, zero duplicated subtitles */}
      <div className="flex items-center gap-2.5 px-2 pb-6">
        <RigPulseMark />
        <div className="min-w-0">
          <div className="font-display text-[17px] font-bold tracking-tight text-ink">
            DGC_RigPulse
          </div>
          {hostname && (
            <div className="truncate font-mono text-[11px] text-ink-muted">{hostname}</div>
          )}
        </div>
      </div>

      {/* Navigation rail */}
      <nav aria-label="Main navigation" className="flex flex-1 flex-col gap-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isSelected =
            active === item.id ||
            (item.id === 'cleaner' && active === 'optimizer') ||
            (item.id === 'security' && active === 'safety');
          const itsFindings = findings.filter(
            ({ section }) =>
              section === item.id ||
              (item.id === 'cleaner' && section === 'optimizer') ||
              (item.id === 'security' && section === 'safety')
          );
          const count = itsFindings.reduce((total, finding) => total + finding.count, 0);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id, isSelected ? undefined : itsFindings[0]?.tab)}
              aria-current={isSelected ? 'page' : undefined}
              className={cn(
                'group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13.5px] font-medium transition-colors',
                isSelected
                  ? 'bg-anchor text-on-anchor shadow-sm dark:bg-emerald-accent dark:text-anchor'
                  : 'text-ink-secondary hover:bg-elevated hover:text-ink'
              )}
            >
              <Icon
                size={17}
                strokeWidth={isSelected ? 2.1 : 1.75}
                className={cn(
                  'shrink-0',
                  isSelected
                    ? 'text-emerald-400 dark:text-anchor'
                    : 'text-ink-muted group-hover:text-ink'
                )}
              />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {count > 0 && (
                <span
                  title={`${count} ${count === 1 ? 'thing' : 'things'} worth a look`}
                  className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-amber-strong px-1.5 text-xs font-semibold text-white numeric-table dark:bg-amber-accent dark:text-anchor"
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom version, privilege & theme controls */}
      <div className="mt-4 flex flex-col gap-2.5 border-t border-border pt-4">
        <div className="flex items-center justify-between gap-2 px-1">
          <span className="text-[11px] font-medium text-ink-muted">
            Version
          </span>
          {updatingToVersion ? (
            <span className="rounded-md bg-emerald-strong px-2 py-0.5 font-mono text-[11px] font-semibold text-white dark:bg-emerald-accent dark:text-anchor">
              Updating...
            </span>
          ) : updater?.updateAvailable && updater.latestVersion ? (
            <button
              type="button"
              onClick={() => onSelect('safety', 'rigpulse')}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-strong px-2 py-0.5 font-mono text-[11px] font-semibold text-white transition-opacity hover:opacity-90 dark:bg-emerald-accent dark:text-anchor"
              title={`DGC_RigPulse v${updater.latestVersion} is available`}
            >
              <ArrowUpCircle size={12} />
              v{updater.latestVersion}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onSelect('safety', 'rigpulse')}
              className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[11px] font-semibold text-ink-secondary transition-colors hover:text-ink"
              title="Check for DGC_RigPulse updates"
            >
              v{updater?.currentVersion ?? __APP_VERSION__}
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-1">
          <span className="text-[11px] font-medium text-ink-muted">
            Access
          </span>
          {isAdmin === null ? (
            <span className="rounded-md bg-elevated px-2 py-0.5 text-[11px] font-semibold text-ink-muted">
              Checking
            </span>
          ) : isAdmin ? (
            <button
              type="button"
              onClick={() => onSelect('safety', 'rigpulse')}
              className="rounded-md bg-emerald-strong px-2 py-0.5 text-[11px] font-semibold text-white transition-opacity hover:opacity-90 dark:bg-emerald-accent dark:text-anchor"
              title="Running with Administrator permissions"
            >
              Administrator
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onSelect('safety', 'rigpulse')}
              className="rounded-md bg-amber-strong px-2 py-0.5 text-[11px] font-semibold text-white transition-opacity hover:opacity-90 dark:bg-amber-accent dark:text-anchor"
              title="Click to see how to unlock Administrator features"
            >
              Standard
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onToggleFullscreen}
          className="flex w-full items-center gap-2 rounded-xl border border-border bg-elevated px-3 py-2 text-[12.5px] font-medium text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
        >
          {fullscreen ? (
            <Minimize2 size={15} strokeWidth={1.8} />
          ) : (
            <Maximize2 size={15} strokeWidth={1.8} />
          )}
          {fullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          className="flex w-full items-center gap-2 rounded-xl border border-border bg-elevated px-3 py-2 text-[12.5px] font-medium text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
        >
          {dark ? <Sun size={15} strokeWidth={1.8} /> : <Moon size={15} strokeWidth={1.8} />}
          {dark ? 'Light Mode' : 'Dark Mode'}
        </button>
      </div>
    </aside>
  );
});
