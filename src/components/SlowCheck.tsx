import { type ReactNode, useEffect, useState } from 'react';
import { ArrowRight, Check, Info, Minus, OctagonX, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { apiPost } from '../lib/api';
import { cn } from '../lib/cn';
import { formatRelativeDate } from '../lib/format';
import { refreshTelemetrySnapshot } from '../lib/useTelemetry';
import {
  SLOW_CHECK_SECONDS,
  closeSlowCheck,
  startSlowCheck,
  useSlowCheck,
} from '../lib/useSlowCheck';
import type {
  LinkedTab,
  NavSection,
  SlowCheckAction,
  SlowCheckFinding,
  SlowCheckResult,
} from '../types/rigpulse';

type Navigate = (section: NavSection, tab?: LinkedTab) => void;
type EndTask = Extract<SlowCheckAction, { kind: 'end-task' }>;

const GREEN = 'text-emerald-strong dark:text-emerald-accent';
const AMBER = 'text-amber-strong dark:text-amber-accent';

const LEVELS = {
  high: { icon: TriangleAlert, text: 'text-coral-accent' },
  medium: { icon: TriangleAlert, text: AMBER },
  low: { icon: Info, text: 'text-ink-muted' },
  ok: { icon: Check, text: GREEN },
  unknown: { icon: Minus, text: 'text-ink-muted' },
};

const APP_LIST_TITLES: Record<string, string> = {
  memory: 'Memory they use',
  drives: `Read and written in ${SLOW_CHECK_SECONDS} seconds`,
  processor: 'Share of your processor',
  graphics: 'Share of your graphics card',
};

function Card({ children }: { children: ReactNode }) {
  return (
    <section aria-label="Why is my PC slow?" className="surface-card-crafted rounded-[20px] p-5">
      {children}
    </section>
  );
}

function PlainButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
    >
      {children}
    </button>
  );
}

function CloseButton() {
  return (
    <button
      type="button"
      aria-label="Close"
      onClick={closeSlowCheck}
      className="shrink-0 rounded-md p-1 text-ink-muted transition-colors hover:text-ink"
    >
      <X size={16} />
    </button>
  );
}

function CheckAgainButton() {
  return (
    <PlainButton onClick={() => void startSlowCheck()}>
      <RefreshCw size={13} />
      Check Again
    </PlainButton>
  );
}

function Progress({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);
  const elapsedSec = Math.max(0, (now - startedAt) / 1000);
  const done = Math.min(1, elapsedSec / SLOW_CHECK_SECONDS);
  const secondsLeft = Math.ceil((1 - done) * SLOW_CHECK_SECONDS);

  return (
    <Card>
      <div className="flex items-start justify-between gap-4">
        <div>
          <div role="status">
            <h2 className="font-display text-base font-bold text-ink">
              {done < 1 ? 'Watching your PC...' : 'Working out the result...'}
            </h2>
          </div>
          <p className="mt-1 text-[13px] text-ink-secondary">
            {elapsedSec >= SLOW_CHECK_SECONDS + 8
              ? 'Still waiting for Windows counters on a busy PC — you can cancel anytime.'
              : 'Keep using your PC as usual. If an app feels slow, use it right now.'}
          </p>
        </div>
        <PlainButton onClick={closeSlowCheck}>Cancel</PlainButton>
      </div>
      <div className="mt-4 flex items-center gap-4">
        <div
          role="progressbar"
          aria-label="Progress of the check"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(done * 100)}
          className="h-2 flex-1 overflow-hidden rounded-full bg-sunken"
        >
          <div
            className={cn(
              'h-full w-full origin-left rounded-full bg-emerald-accent transition-transform duration-300 ease-linear',
              done === 1 && 'animate-pulse'
            )}
            style={{ transform: `scaleX(${done})` }}
          />
        </div>
        <span className="w-32 shrink-0 text-right text-xs text-ink-secondary numeric-table">
          {done < 1 ? `${secondsLeft} ${secondsLeft === 1 ? 'second' : 'seconds'} left` : 'Almost done'}
        </span>
      </div>
    </Card>
  );
}

function EndTaskButton({ action }: { action: EndTask }) {
  const [step, setStep] = useState<'idle' | 'asking' | 'ending' | 'ended'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function endTask() {
    setStep('ending');
    setError(null);
    try {
      await apiPost('/api/processes/terminate', {
        pid: action.pid,
        expectedName: action.processName,
        expectedStartTime: action.startTime,
      });
      setStep('ended');
      void refreshTelemetrySnapshot(); // So that it leaves the list of apps, too
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not close the app.');
      setStep('idle');
    }
  }

  if (step === 'ended') {
    return (
      <span role="status" className={cn('inline-flex items-center gap-1.5 text-xs font-semibold', GREEN)}>
        <Check size={14} />
        {action.appName} was closed.
      </span>
    );
  }
  if (step === 'idle') {
    return (
      <>
        <button
          type="button"
          onClick={() => setStep('asking')}
          className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-coral-accent/40 hover:text-coral-accent"
        >
          <OctagonX size={13} />
          {action.label}
        </button>
        {error && (
          <span role="alert" className="text-xs font-medium text-coral-accent">
            {error}
          </span>
        )}
      </>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-xs font-medium text-ink">
      Close {action.appName}? What you didn&apos;t save in it is lost.
      <button
        type="button"
        disabled={step === 'ending'}
        onClick={() => void endTask()}
        className="rounded-xl bg-coral-strong px-3 py-1.5 font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        {step === 'ending' ? 'Closing...' : 'Close App'}
      </button>
      <button
        type="button"
        disabled={step === 'ending'}
        onClick={() => setStep('idle')}
        className="rounded-xl border border-border bg-card px-3 py-1.5 font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-50"
      >
        Cancel
      </button>
    </span>
  );
}

function Actions({ actions, onNavigate }: { actions: SlowCheckAction[]; onNavigate: Navigate }) {
  if (actions.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {actions.map((action) =>
        action.kind === 'end-task' ? (
          <EndTaskButton key={action.pid} action={action} />
        ) : (
          <PlainButton key={action.label} onClick={() => onNavigate(action.section, action.tab)}>
            {action.label}
            <ArrowRight size={13} />
          </PlainButton>
        )
      )}
    </div>
  );
}

function Findings({ findings, onNavigate }: { findings: SlowCheckFinding[]; onNavigate: Navigate }) {
  if (findings.length === 0) return null;
  return (
    <ul className="mt-4 flex flex-col gap-3">
      {findings.map((finding, index) => (
        <Finding key={index} finding={finding} onNavigate={onNavigate} />
      ))}
    </ul>
  );
}

function Finding({ finding, onNavigate }: { finding: SlowCheckFinding; onNavigate: Navigate }) {
  const { icon: Icon, text } = LEVELS[finding.level];
  const apps = finding.apps ?? [];
  return (
    <li className="flex flex-col gap-4 rounded-2xl border border-border bg-elevated p-4 lg:flex-row lg:gap-8">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <Icon size={18} className={cn('mt-0.5 shrink-0', text)} />
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-ink">{finding.title}</h3>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">{finding.detail}</p>
          <p className="mt-2 text-[13px] leading-relaxed text-ink">
            <strong className="font-semibold">What to do:</strong> {finding.advice}
          </p>
          <Actions actions={finding.actions} onNavigate={onNavigate} />
        </div>
      </div>
      {apps.length > 0 && (
        <div className="shrink-0 lg:w-64">
          <div className="text-xs text-ink-muted">{APP_LIST_TITLES[finding.area]}</div>
          <ul className="mt-2 flex flex-col gap-2.5">
            {apps.map((app) => (
              <li key={`${app.name} ${app.file}`} title={app.file}>
                <div className="flex items-baseline justify-between gap-3 text-xs">
                  <span className="truncate font-medium text-ink">{app.name}</span>
                  <span className="shrink-0 font-mono font-semibold text-ink numeric-table">
                    {app.amount}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-sunken">
                  <div
                    className="h-full w-full origin-left rounded-full bg-emerald-accent"
                    style={{ transform: `scaleX(${app.sharePct / 100})` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

function Result({ result, onNavigate }: { result: SlowCheckResult; onNavigate: Navigate }) {
  const { state, findings, areas, ownPct } = result;
  const causes = findings.filter((finding) => finding.level !== 'low');
  const smallThings = findings.filter((finding) => finding.level === 'low');
  const { icon: Icon, text } =
    LEVELS[state === 'slowed' ? causes[0].level : state === 'fine' ? 'ok' : 'medium'];
  return (
    <Card>
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <Icon size={20} className={cn('mt-0.5 shrink-0', text)} />
          <div className="min-w-0">
            <div role="status">
              <h2 className="font-display text-base font-bold text-ink">{result.title}</h2>
            </div>
            {result.detail && (
              <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">{result.detail}</p>
            )}
            <Actions actions={result.actions} onNavigate={onNavigate} />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <CheckAgainButton />
          <CloseButton />
        </div>
      </div>

      <Findings findings={causes} onNavigate={onNavigate} />
      {causes.length > 0 && smallThings.length > 0 && (
        <h3 className="mt-5 text-xs font-semibold text-ink-muted">Small things that may also help</h3>
      )}
      <Findings findings={smallThings} onNavigate={onNavigate} />

      <h3 className="mt-5 text-xs font-semibold text-ink-muted">What RigPulse checked</h3>
      <dl className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-4">
        {areas.map((area) => {
          const { icon: AreaIcon, text: areaText } = LEVELS[area.level];
          return (
            <div key={area.id} className="flex items-center gap-2.5 rounded-xl border border-border px-3 py-2">
              <AreaIcon size={14} className={cn('shrink-0', areaText)} />
              <div className="min-w-0">
                <dt className="text-[11px] text-ink-muted">{area.label}</dt>
                <dd className="truncate text-xs font-semibold text-ink numeric-table">
                  {area.value ?? 'No answer'}
                </dd>
              </div>
            </div>
          );
        })}
      </dl>
      {result.note && <p className={cn('mt-3 text-xs font-medium', AMBER)}>{result.note}</p>}
      <p className="mt-3 text-[11.5px] text-ink-muted">
        Checked {formatRelativeDate(result.checkedAt).toLowerCase()}. The check changed nothing on your PC,
        and nothing left it.
        {ownPct !== null &&
          ` RigPulse itself used ${ownPct < 1 ? 'less than 1%' : `${Math.round(ownPct)}%`} of your processor.`}
      </p>
    </Card>
  );
}

/** The answer to "Why is my PC slow?" on the Overview. Shows nothing until someone asks. */
export function SlowCheck({ onNavigate }: { onNavigate: Navigate }) {
  const { startedAt, result, error } = useSlowCheck();
  if (startedAt !== null) return <Progress startedAt={startedAt} />;
  if (result) return <Result result={result} onNavigate={onNavigate} />;
  if (!error) return null;
  return (
    <Card>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-base font-bold text-ink">The check did not work</h2>
          <p role="alert" className="mt-1 text-[13px] text-coral-accent">
            {error}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <CheckAgainButton />
          <CloseButton />
        </div>
      </div>
    </Card>
  );
}
