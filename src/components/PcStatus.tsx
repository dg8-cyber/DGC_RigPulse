import { memo, useMemo } from 'react';
import { ArrowRight, Check, CircleAlert, CircleHelp, Gauge, RefreshCw, TriangleAlert } from 'lucide-react';
import { cn } from '../lib/cn';
import { formatBytes, formatRelativeDate, formatUptime, joinWords } from '../lib/format';
import {
  PC_CHECK_COUNT,
  checkPc,
  countInWords,
  findWhatNeedsALook,
  listWhatIsFine,
  listWhatIsUnknown,
  usePcChecks,
  type PcFinding,
} from '../lib/pcChecks';
import { startSlowCheck, useSlowCheck } from '../lib/useSlowCheck';
import { useDisks, useTelemetryStatus, useUptimeMinutes } from '../lib/useTelemetry';
import type { LinkedTab, NavSection, SystemProfile } from '../types/rigpulse';

/** "AMD Ryzen 5 5600X 6-Core Processor" becomes "Ryzen 5 5600X". */
function shortenName(name: string): string {
  return name
    .replace(/\((R|TM|C)\)/gi, '')
    .replace(/^(Microsoft|AMD|NVIDIA|Intel)\s+/i, '')
    .replace(/\s+(\d+-Core Processor|CPU\b.*|Processor)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function listFacts(profile: SystemProfile | null, uptimeSeconds: number | undefined): Array<[string, string]> {
  if (!profile) return [];
  const { osCaption, cpuName, cpuCores, cpuThreads, gpus, totalRamBytes, boardProduct } = profile;
  const cpuTitle =
    cpuCores && cpuThreads ? `Processor · ${cpuCores}C / ${cpuThreads}T` : 'Processor';
  const facts: Array<[string, string | undefined]> = [
    ['System', shortenName(osCaption)],
    [cpuTitle, shortenName(cpuName)],
    ['Memory', formatBytes(totalRamBytes, 0)],
    ['Graphics', gpus[0] && shortenName(gpus[0].name)],
    ['Turned on for', formatUptime(uptimeSeconds)],
    ['Motherboard', boardProduct],
  ];
  return facts.filter((fact): fact is [string, string] => Boolean(fact[1]));
}

const LOOKS = {
  checking: { Icon: RefreshCw, circle: 'bg-white/12 text-on-anchor' },
  good: { Icon: Check, circle: 'bg-[#10b981] text-anchor' },
  unknown: { Icon: CircleHelp, circle: 'bg-[#f59e0b] text-anchor' },
  bad: { Icon: CircleAlert, circle: 'bg-[#f87171] text-anchor' },
};

function summarize(done: number, findings: PcFinding[], fine: string[], unknown: string[]) {
  if (done < PC_CHECK_COUNT) {
    return { look: LOOKS.checking, title: 'Checking your PC...', text: `${done} of ${PC_CHECK_COUNT} checks done.` };
  }
  const one = findings.length === 1;
  const text = `${countInWords(findings.length)} ${one ? 'thing is' : 'things are'} worth a look.`;
  if (findings.some(({ level }) => level === 'high')) {
    return { look: LOOKS.bad, title: 'Your PC needs attention.', text };
  }
  if (unknown.length > 0) {
    if (findings.length > 0) return { look: LOOKS.unknown, title: 'Not everything could be checked.', text };
    return fine.length > 0
      ? {
          look: LOOKS.unknown,
          title: 'Not everything could be checked.',
          text: 'What RigPulse could check looks good.',
        }
      : { look: LOOKS.unknown, title: 'Your PC could not be checked.', text: 'Try it again in a moment.' };
  }
  return findings.length > 0
    ? { look: LOOKS.good, title: 'Your PC is fine.', text }
    : { look: LOOKS.good, title: 'Your PC is in good shape.', text: 'Nothing needs your attention.' };
}

/** What stands in place of the list when nothing is worth a look. */
function explainEmptyList(isFirstTime: boolean, unknown: string[]): string {
  if (isFirstTime) return 'RigPulse looks at your security, drives, drivers, junk files, and crashes. It only reads.';
  if (unknown.length > 0) return 'Nothing was found, but RigPulse could not check everything.';
  return 'Nothing right now. If something needs your attention, it shows up here.';
}

function Finding({ finding, onNavigate }: { finding: PcFinding } & Pick<PcStatusProps, 'onNavigate'>) {
  const high = finding.level === 'high';
  const Icon = high ? CircleAlert : TriangleAlert;
  return (
    <li className="flex flex-1 items-center gap-3.5 px-5 py-3">
      <span
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-xl',
          high
            ? 'bg-coral-accent/10 text-coral-accent'
            : 'bg-amber-accent/12 text-amber-strong dark:text-amber-accent'
        )}
      >
        <Icon size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-ink">{finding.title}</h3>
        <p className="mt-0.5 text-[13px] text-ink-secondary">{finding.detail}</p>
      </div>
      <button
        type="button"
        onClick={() => onNavigate(finding.section, finding.tab)}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-border-strong bg-card px-3.5 py-2 text-[13px] font-semibold text-ink transition-colors hover:bg-elevated"
      >
        {finding.button}
        <ArrowRight size={14} />
      </button>
    </li>
  );
}

interface PcStatusProps {
  profile: SystemProfile | null;
  onNavigate: (section: NavSection, tab?: LinkedTab) => void;
}

/** The first thing on the Overview: whether the PC is fine, and what is worth a look. */
export const PcStatus = memo(function PcStatus({ profile, onNavigate }: PcStatusProps) {
  const checks = usePcChecks();
  const { connected } = useTelemetryStatus();
  const uptimeSeconds = useUptimeMinutes();
  const disks = useDisks();
  const slowCheckRunning = useSlowCheck().startedAt !== null;
  const isAdmin = Boolean(profile?.isAdmin);
  const findings = useMemo(
    () => findWhatNeedsALook(checks, disks, isAdmin),
    [checks, disks, isAdmin]
  );
  const fine = useMemo(() => listWhatIsFine(checks), [checks]);
  const unknown = useMemo(() => listWhatIsUnknown(checks, disks), [checks, disks]);
  const runs = Object.values(checks.runs);
  const isFirstTime = runs.length < PC_CHECK_COUNT;
  const { look, title, text } = summarize(runs.length, findings, fine, unknown);
  const checkedAt = runs.length > 0 ? new Date(Math.min(...runs.map(({ at }) => at))) : new Date();

  return (
    <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      <div className="surface-anchor-crafted @container flex flex-col justify-between gap-6 rounded-[22px] p-6 lg:col-span-5">
        <div>
          <div className="mb-3 flex items-center justify-between gap-2">
            <span
              className={cn(
                'inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold tracking-wide',
                connected
                  ? 'bg-[#10b981]/20 text-[#34d399]'
                  : 'bg-[#f59e0b]/20 text-[#fbbf24]'
              )}
            >
              {connected ? 'Live' : 'Paused'}
            </span>
            {profile?.osBuild && (
              <span className="font-mono text-[11px] text-on-anchor-muted numeric-table">
                Build {profile.osBuild}
              </span>
            )}
          </div>
          <div role="status" className="flex items-center gap-4">
            <span className={cn('flex size-14 shrink-0 items-center justify-center rounded-full', look.circle)}>
              <look.Icon size={30} strokeWidth={2.4} className={cn(isFirstTime && 'animate-spin')} />
            </span>
            <div className="min-w-0">
              <h1 className="font-display text-[22px] leading-tight font-bold tracking-tight text-on-anchor @xs:text-[26px]">
                {title}
              </h1>
              <p className="mt-1 text-[15px] text-on-anchor">{text}</p>
            </div>
          </div>
          <dl className="mt-6 grid grid-cols-[minmax(0,0.78fr)_minmax(0,1.22fr)] gap-x-4 gap-y-3 @2xl:grid-cols-3 @2xl:gap-x-6 @2xl:gap-y-5">
            {listFacts(profile, uptimeSeconds).map(([name, value]) => (
              <div key={name} className="min-w-0">
                <dt className="text-xs text-on-anchor-muted">{name}</dt>
                <dd title={value} className="mt-0.5 truncate text-[13px] font-medium text-on-anchor numeric-table">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={slowCheckRunning}
            onClick={() => void startSlowCheck()}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-strong px-4 py-2.5 text-[13px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60 dark:bg-emerald-accent dark:text-anchor"
          >
            <Gauge size={16} />
            Why Is My PC Slow?
          </button>
          <button
            type="button"
            disabled={checks.running}
            onClick={() => void checkPc(undefined, { force: true })}
            className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/6 px-4 py-2.5 text-[13px] font-semibold text-on-anchor transition-colors hover:bg-white/12 disabled:opacity-60"
          >
            <RefreshCw size={15} className={cn(checks.running && 'animate-spin')} />
            {checks.running ? 'Checking...' : 'Check Again'}
          </button>
        </div>
      </div>

      <div className="surface-card-crafted flex flex-col justify-between rounded-[22px] lg:col-span-7">
        <div className={cn('flex flex-col', findings.length > 0 && 'flex-1')}>
          <div className="flex items-baseline justify-between gap-3 px-5 pt-4 pb-1">
            <h2 className="font-display text-base font-bold text-ink">Worth a look</h2>
            <span className="text-xs text-ink-muted">
              {isFirstTime ? 'Checking...' : `Checked ${formatRelativeDate(checkedAt.toISOString()).toLowerCase()}`}
            </span>
          </div>
          {findings.length > 0 ? (
            <ul className="flex flex-1 flex-col divide-y divide-border">
              {findings.map((finding) => (
                <Finding key={finding.id} finding={finding} onNavigate={onNavigate} />
              ))}
            </ul>
          ) : (
            <p className="px-5 pt-1 text-[13px] text-ink-secondary">{explainEmptyList(isFirstTime, unknown)}</p>
          )}
        </div>
        {fine.length > 0 && (
          <ul
            className={
              findings.length > 0
                ? 'flex flex-wrap gap-x-5 gap-y-1.5 border-t border-border px-5 py-3 text-[13px] text-ink-secondary'
                : 'grid flex-1 content-center gap-4 px-5 py-5 text-sm font-medium text-ink sm:grid-cols-2'
            }
          >
            {fine.map((fact) => (
              <li key={fact} className="inline-flex items-center gap-1.5">
                <Check size={15} strokeWidth={2.6} className="text-emerald-strong dark:text-emerald-accent" />
                {fact}
              </li>
            ))}
          </ul>
        )}
        {unknown.length > 0 && (
          <p className="border-t border-border px-5 py-3 text-[13px] font-medium text-amber-strong dark:text-amber-accent">
            Windows gave no answer about {joinWords(unknown)}.
          </p>
        )}
      </div>
    </section>
  );
});
