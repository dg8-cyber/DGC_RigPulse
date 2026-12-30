import { type Dispatch, type SetStateAction, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Activity, RefreshCw, Square, Users, X } from 'lucide-react';
import { checkAccountAgain, useAccount } from '../../lib/account';
import { ApiRequestError, apiPost } from '../../lib/api';
import { useJobs } from '../../lib/useJobs';
import { useTelemetryStatus } from '../../lib/useTelemetry';
import type {
  LastUpdateResult,
  LinkedTab,
  NavSection,
  SystemProfile,
  UpdaterStatus,
} from '../../types/rigpulse';
import './your-pc.css';
import { CleanTune } from './CleanTune';
import { Hardware } from './Hardware';
import { Overview } from './Overview';
import { Safety } from './Safety';
import { YourPcContext, syncBridgeProfile, syncBridgeUpdater, useSectionFindings } from './rigBridge';
import { PAGE as SAFETY_PAGE } from './safety-data';

const NAV: Array<[NavSection, string]> = [
  ['overview', 'Overview'],
  ['hardware', 'Hardware'],
  ['cleaner', 'Clean & Tune'],
  ['security', SAFETY_PAGE],
  ['diagnostics', 'Diagnostics'],
  ['drivers', 'Drivers & Apps'],
];

function NavItem({
  id,
  name,
  current,
  updateAvailable,
  onSelect,
}: {
  id: NavSection;
  name: string;
  current: boolean;
  updateAvailable?: boolean;
  onSelect(section: NavSection): void;
}) {
  // Clean & Tune unites Cleaner + Optimizer, and Safety unites Security + Safety & Updates: each carries the findings of both.
  const own = useSectionFindings(id);
  const optimizer = useSectionFindings('optimizer');
  const safety = useSectionFindings('safety');
  const findings =
    id === 'cleaner' ? [...own, ...optimizer] : id === 'security' ? [...own, ...safety] : own;
  const hasDot = findings.length > 0 || Boolean(updateAvailable);
  return (
    <button
      type="button"
      className="navlink"
      aria-current={current ? 'page' : undefined}
      onClick={() => onSelect(id)}
    >
      {name}
      {hasDot && (
        <>
          <b className={findings.length > 0 ? '' : 'upd'} aria-hidden="true" />
          <span className="sr-only">
            {findings.length > 0 ? `, ${findings.length} worth a look` : ', update available'}
          </span>
        </>
      )}
    </button>
  );
}

function formatElapsed(startedAt: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return `${seconds} s`;
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function OverviewRunningJobs({ section, tab }: { section: NavSection; tab?: LinkedTab }) {
  const jobs = useJobs();
  const anyRunning = jobs.length > 0;
  // Jobs already shown inline inside the currently open Safety panel are hidden here so the two never overlap or duplicate.
  const hiddenKind =
    section === 'security' && tab === 'threats'
      ? 'defender'
      : section === 'safety' && tab === 'restore'
        ? 'restore-point'
        : section === 'safety' && !tab
          ? 'undo-all'
          : null;
  const visibleJobs = hiddenKind ? jobs.filter((job) => job.kind !== hiddenKind) : jobs;
  const [now, setNow] = useState(() => Date.now());
  const [askingId, setAskingId] = useState<string | null>(null);
  const [stopError, setStopError] = useState<string | null>(null);

  useEffect(() => {
    if (!anyRunning) return;
    setNow(Date.now());
    setStopError(null);
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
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
      if (err instanceof ApiRequestError && err.status === 404) return;
      setStopError(err instanceof Error ? err.message : 'The job could not be stopped.');
    }
  }

  if (visibleJobs.length === 0) return null;

  return (
    <section aria-label="Running jobs" className="ypc-jobs">
      {visibleJobs.map((job) => (
        <div key={job.id} className="ypc-job">
          <div className="ypc-job-row">
            <RefreshCw size={16} className="ypc-spin" aria-hidden />
            <div className="ypc-job-text">
              <div role="status" className="ypc-job-title">{job.title}</div>
              <div className="ypc-job-sub">
                {job.stopping ? 'Stopping...' : `Running for ${formatElapsed(job.startedAt, now)}`}
              </div>
            </div>
            {job.stopNote && !job.stopping && askingId !== job.id && (
              <button type="button" className="b small" onClick={() => setAskingId(job.id)}>
                <Square size={12} aria-hidden />
                Stop
              </button>
            )}
          </div>
          {askingId === job.id && !job.stopping && (
            <div className="confirm" role="group" aria-label={`Stop ${job.title}?`}>
              <span>{job.stopNote}</span>
              <button type="button" className="b go" onClick={() => void handleStop(job.id)}>Stop now</button>
              <button type="button" className="b" autoFocus onClick={() => setAskingId(null)}>Keep running</button>
            </div>
          )}
        </div>
      ))}
      {stopError && <p role="alert" className="said err">{stopError}</p>}
      <p className="ypc-job-note">This carries on if you close the window. Keep your PC switched on until it is done.</p>
    </section>
  );
}

export interface YourPcShellProps {
  section: 'overview' | 'hardware' | 'cleaner' | 'optimizer' | 'security' | 'safety';
  tab?: LinkedTab;
  profile: SystemProfile | null;
  appConnectionError: string | null;
  onRetry: () => void;
  onNavigate: (section: NavSection, tab?: LinkedTab) => void;
  updater: UpdaterStatus | null;
  onUpdaterChange: Dispatch<SetStateAction<UpdaterStatus | null>>;
  updatingToVersion: string | null;
  updateWindowStillOpen: boolean;
  lastUpdate: LastUpdateResult | null;
  onDismissLastUpdate: () => void;
}

export function YourPcShell({
  section,
  tab,
  profile,
  appConnectionError,
  onRetry,
  onNavigate,
  updater,
  onUpdaterChange,
  updatingToVersion,
  updateWindowStillOpen,
  lastUpdate,
  onDismissLastUpdate,
}: YourPcShellProps) {
  const [menu, setMenu] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const { account, checking: checkingAccount } = useAccount();
  const { connected } = useTelemetryStatus();

  useLayoutEffect(() => {
    syncBridgeProfile(profile);
    syncBridgeUpdater(updater, onUpdaterChange);
  }, [profile, updater, onUpdaterChange]);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    const onDown = (e: PointerEvent) => { if (e.target instanceof Node && !headerRef.current?.contains(e.target)) setMenu(false); };
    addEventListener('keydown', onKey);
    addEventListener('pointerdown', onDown);
    return () => { removeEventListener('keydown', onKey); removeEventListener('pointerdown', onDown); };
  }, [menu]);

  // Activate 10px-scaled picture layout only while Overview is mounted, restoring normal 16px root on unmount.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.add('ypc-active');
    const fit = () => {
      const s = Math.min(innerWidth / 1600, innerHeight / 1000);
      const wide = s >= .85;
      root.classList.toggle('is-wide', wide);
      root.classList.toggle('is-narrow', !wide);
      root.classList.toggle('is-navrow', !wide && innerWidth >= 1200);
      root.classList.toggle('is-roomy', wide && innerWidth / s - 1600 >= 520);
      root.style.fontSize = wide ? `${10 * s}px` : '';
      root.style.setProperty('--ox', wide ? `${(innerWidth - 1600 * s) / 2}px` : '0px');
      root.style.setProperty('--oy', wide ? `${(innerHeight - 1000 * s) / 2}px` : '0px');
    };
    fit();
    addEventListener('resize', fit);
    return () => {
      removeEventListener('resize', fit);
      root.classList.remove('ypc-active', 'is-wide', 'is-narrow', 'is-navrow', 'is-roomy');
      root.style.fontSize = '';
      root.style.removeProperty('--ox');
      root.style.removeProperty('--oy');
    };
  }, []);

  const ctx = useMemo(
    () => ({ section, tab, profile, appConnectionError, onRetry, onNavigate, updater, onUpdaterChange }),
    [section, tab, profile, appConnectionError, onRetry, onNavigate, updater, onUpdaterChange]
  );

  const isCleanTune = section === 'cleaner' || section === 'optimizer';
  const isSafety = section === 'security' || section === 'safety';
  const showAccountNotice = Boolean(account && !account.personalFeaturesAvailable);
  const showProfileError = Boolean(appConnectionError && !updatingToVersion && connected);
  const hasBanners = Boolean(updatingToVersion || lastUpdate || showAccountNotice || showProfileError);

  return (
    <YourPcContext.Provider value={ctx}>
      <div
        className={`ypc-shell${
          section === 'hardware'
            ? ' ypc-hardware'
            : isCleanTune
              ? ' ypc-clean-tune'
              : isSafety
                ? ' ypc-safety'
                : ''
        }`}
      >
        <header ref={headerRef} className="top">
          <button type="button" className="brand" onClick={() => { setMenu(false); onNavigate('overview'); }}>
            <Activity size={24} strokeWidth={2.4} aria-hidden />
            RigPulse
          </button>
          <button type="button" className="menu" aria-expanded={menu} aria-controls="ypc-nav" onClick={() => setMenu(!menu)}>
            Menu
          </button>
          <nav id="ypc-nav" aria-label="Areas" className={menu ? 'shown' : ''}>
            {NAV.map(([id, name]) => (
              <NavItem
                key={id}
                id={id}
                name={name}
                current={
                  id === section ||
                  (id === 'cleaner' && section === 'optimizer') ||
                  (id === 'security' && section === 'safety')
                }
                updateAvailable={id === 'security' && Boolean(updater?.updateAvailable)}
                onSelect={(next) => { setMenu(false); onNavigate(next); }}
              />
            ))}
          </nav>
        </header>

        {hasBanners && (
          <div className="ypc-banners">
            {updatingToVersion && (
              <div role="status" className="ypc-banner ok">
                <RefreshCw size={16} className="ypc-spin" aria-hidden />
                <span>
                  {updateWindowStillOpen
                    ? `DGC_RigPulse has restarted to install v${updatingToVersion} in its updated window. You can safely close this tab.`
                    : `Installing DGC_RigPulse v${updatingToVersion} — closing this window and opening the updated app...`}
                </span>
              </div>
            )}

            {lastUpdate && (
              <div role={lastUpdate.outcome === 'failed' ? 'alert' : 'status'} className={`ypc-banner ${lastUpdate.outcome === 'failed' ? 'warn' : 'ok'}`}>
                <span>{lastUpdate.message}</span>
                {lastUpdate.outcome === 'failed' && !(section === 'safety' && tab === 'rigpulse') && (
                  <button type="button" className="b small" onClick={() => onNavigate('safety', 'rigpulse')}>
                    Try again
                  </button>
                )}
                <button type="button" className="ypc-close" aria-label="Dismiss message" onClick={onDismissLastUpdate}>
                  <X size={16} aria-hidden />
                </button>
              </div>
            )}

            {showProfileError && appConnectionError && (
              <div role="alert" className="ypc-banner warn">
                <span>{appConnectionError}</span>
                <button type="button" className="b small" onClick={onRetry}>
                  Try again
                </button>
              </div>
            )}

            {showAccountNotice && account && (
              <div role="status" className="ypc-banner warn">
                <Users size={16} aria-hidden />
                <span>
                  <b>{account.title}</b> {account.lines[0]}
                </span>
                {account.status === 'unknown' && (
                  <button type="button" className="b small" disabled={checkingAccount} onClick={() => void checkAccountAgain()}>
                    {checkingAccount ? 'Checking...' : 'Check again'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {section === 'hardware' ? <Hardware /> : isCleanTune ? <CleanTune /> : isSafety ? <Safety /> : <Overview />}
        <OverviewRunningJobs section={section} tab={tab} />
      </div>
    </YourPcContext.Provider>
  );
}
