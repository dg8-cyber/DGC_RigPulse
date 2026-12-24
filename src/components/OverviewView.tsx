import { RefreshCw } from 'lucide-react';
import { cn } from '../lib/cn';
import { useTelemetryStatus, useUpdatingToVersion } from '../lib/useTelemetry';
import type { LinkedTab, NavSection, SystemProfile } from '../types/rigpulse';
import { AccountNotice } from './AccountNotice';
import { DriveSpace } from './DriveSpace';
import { LiveReadings } from './LiveReadings';
import { PcStatus } from './PcStatus';
import { RunningApps } from './RunningApps';
import { SlowCheck } from './SlowCheck';

interface OverviewViewProps {
  profile: SystemProfile | null;
  onNavigate: (section: NavSection, tab?: LinkedTab) => void;
  appConnectionError?: string | null;
}

export function OverviewView({ profile, onNavigate, appConnectionError = null }: OverviewViewProps) {
  const { connectionError, refreshing, retryStream } = useTelemetryStatus();
  const updatingToVersion = useUpdatingToVersion();

  return (
    <div className="flex flex-col gap-4">
      {connectionError && !appConnectionError && !updatingToVersion && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
        >
          <span>{connectionError}</span>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void retryStream()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-coral-accent/30 bg-card px-3 py-1 text-xs font-semibold text-coral-accent transition-colors hover:bg-coral-accent/10 disabled:opacity-50"
          >
            <RefreshCw size={12} className={cn(refreshing && 'animate-spin')} />
            {refreshing ? 'Retrying...' : 'Retry'}
          </button>
        </div>
      )}

      <AccountNotice />
      <PcStatus profile={profile} onNavigate={onNavigate} />
      <SlowCheck onNavigate={onNavigate} />
      <LiveReadings profile={profile} />
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-8">
          <RunningApps />
        </div>
        <div className="min-w-0 lg:col-span-4">
          <DriveSpace onNavigate={onNavigate} />
        </div>
      </section>
    </div>
  );
}
