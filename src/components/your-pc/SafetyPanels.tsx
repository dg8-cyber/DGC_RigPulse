// The five panels of the Safety page, and the small parts they share with the page. A panel keeps its head and its foot in
// place and scrolls the list between them; in a narrow window the page scrolls. What the texts say is in safety-data.ts.
import { type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, Camera, Check, ChevronDown, ChevronLeft, CircleAlert, CircleCheck, CircleHelp, CircleStop, CircuitBoard, Copy, Download, Eye, FolderOpen, HardDrive, LoaderCircle, Lock,
  MapPin, Mic, Monitor, Network, PackageCheck, RefreshCw, ScanSearch, Undo2, UserRoundCheck, type LucideIcon,
} from 'lucide-react';
import {
  type AuditEntry, type AuditHistory, type DefenderActionStatus, type DefenderExclusionItem, type DefenderExclusionsSnapshot, type DefenderThreatHistorySnapshot, type Drive,
  type FirewallAppRuleItem, type FirewallAppRulesSnapshot, type PrivacyAccessLogSnapshot, type PrivacyCapabilityId, type Resource, type RevertAllResult, type SecurityCheckItem,
  act, checkAccountAgain, countInWords, formatBytes, needsConfirm, safeHttpsUrl, saveReport, useAccount, useDefenderJob, useExclusions, useFirewall, useHistory, useJobs, usePersonalOffReason,
  useProfile, useResource, useSecurity, useThreats, useUpdater, useUpdatingToVersion,
} from './rigBridge';
import {
  type ExceptionFilter, type Note, type PanelId, type Part, type RuleFilter, type RuleRow,
  PAGE, SENSORS, aboutApp, accessOf, addressOf, agoWithTime, appsOf, areFine, canUndo, cardText, changesHeading, countUp, day, dayTime, exceptionFilters, exceptionsHeading,
  fineText, findMeta, findsCount, findsHeading, findsTitle, firewallTitle, fitsException, fitsRule, groupRules, isHidden, isSecurityChange, isWeak, jobSaid, lastUse, lasting, leavesAlone, makerOf, nameOf,
  nameOfPoint, networksOf, notesOf, ofBoth, partName, partsOfCheck, partsOfException, partsOfFind, plural, portOf, protectionsTitle, restorePoints, resultOf, rowName, ruleFilters, rulesSay, sayChange, scanFacts,
  sensorsHeading, sentence, splitChecks, undoCounts, undoneSaid, whyNoUndo, windowsPage,
} from './safety-data';

export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Marks what is about a part of the PC: pointing at it lights that part. */
export const about = (parts: Part[]) => ({ 'data-parts': parts.join(' ') });

// ------------------------------------------------------------ small parts

/** A button. The second click of a double click does nothing: it would hit what the first one brought up in its place. */
export function B({ className = '', busy, disabled, onClick, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return <button type="button" {...rest} className={`b ${className}`} disabled={disabled || busy} aria-busy={busy || undefined} onClick={(e: MouseEvent<HTMLButtonElement>) => { if (e.detail < 2) onClick?.(e); }} />;
}
/** A switch. A double click switches once. While locked it says why. */
function Switch({ id, on, label, why, busy, onChange }: { id?: string; on: boolean; label: string; why?: string | null; busy?: boolean; onChange(on: boolean): void }) {
  return (
    <button type="button" role="switch" id={id} aria-checked={on} aria-label={label} title={why ?? undefined} aria-description={why ?? undefined} aria-busy={busy || undefined} className={`sw${on ? ' on' : ''}`} disabled={Boolean(why)}
      onClick={(e) => { if (e.detail < 2 && !busy) onChange(!on); }} />
  );
}
const Spin = () => <LoaderCircle className="spin" aria-hidden />;

/** The time, for "5 minutes ago". It moves on every so often. */
export function useNow(every: number | null): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (every === null) return;
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), every);
    return () => window.clearInterval(timer);
  }, [every]);
  return now;
}
/** "8 seconds so far": counts by itself, so nothing around it is drawn again. */
function SoFar({ since }: { since: string | null | undefined }) {
  const said = lasting(since, useNow(1000));
  return said ? <small>{said} so far</small> : null;
}

/** Opens a page of Windows, and says which one it was or why it did not work. */
export function useWindowsPages() {
  const [said, setSaid] = useState<{ text: string; wrong: boolean } | null>(null);
  const open = useCallback(async (settingId: string, name?: string) => {
    try {
      const { label } = await act.openSetting(settingId);
      setSaid({ text: `Windows opened ${name ?? label}.`, wrong: false });
    } catch (e) {
      setSaid({ text: errText(e) || 'Could not open that Windows Settings screen.', wrong: true });
    }
  }, []);
  const clear = useCallback(() => setSaid(null), []);
  return useMemo(() => ({ said, open, clear }), [said, open, clear]);
}
type WindowsPages = ReturnType<typeof useWindowsPages>;

/** Brings something in a panel into full view. Only the list of the panel scrolls, never the page under it; in a narrow window the page does. */
function reveal(el: HTMLElement | null) {
  if (!el) return;
  const behavior: ScrollBehavior = reduced() ? 'auto' : 'smooth', box = el.closest<HTMLElement>('.wide-sf .pbody');
  if (!box) { el.scrollIntoView({ block: 'nearest', behavior }); return; }
  const b = box.getBoundingClientRect(), r = el.getBoundingClientRect(), pad = 12;
  const d = r.bottom > b.bottom - pad ? Math.min(r.bottom - b.bottom + pad, r.top - b.top - pad) : r.top < b.top + pad ? r.top - b.top - pad : 0;
  if (d) box.scrollTo({ top: box.scrollTop + d, behavior });
}

/** A list that stays put while one works in it: what no longer fits the filter keeps its place until another one is chosen, and
 *  what is gone keeps it as long as `mine` says so (it can still be brought back from there). */
function useKept<T>(list: T[] | undefined, idOf: (x: T) => string, fits: (x: T) => boolean, filter: string, mine?: (id: string) => boolean): T[] {
  const kept = useRef<{ filter: string; rows: Array<[string, T]> } | null>(null);
  if (list) {
    if (kept.current?.filter !== filter) kept.current = { filter, rows: list.filter(fits).map((x) => [idOf(x), x]) };
    else {
      const now = new Map(list.map((x) => [idOf(x), x]));
      const rows = kept.current.rows.flatMap(([id, x]): Array<[string, T]> => (now.has(id) ? [[id, now.get(id)!]] : mine?.(id) ? [[id, x]] : []));
      const have = new Set(rows.map(([id]) => id));
      // what is new takes the place it has in the list
      list.forEach((x, i) => {
        const id = idOf(x);
        if (have.has(id) || !fits(x)) return;
        const before = list.slice(0, i).reverse().map(idOf).find((y) => have.has(y));
        rows.splice(before ? rows.findIndex(([y]) => y === before) + 1 : 0, 0, [id, x]);
        have.add(id);
      });
      kept.current = { filter, rows };
    }
  }
  return kept.current?.rows.map(([, x]) => x) ?? [];
}

/** Tells when a list is too long for its panel, so that its rows can move closer together before it has to scroll. */
function useTight(el: RefObject<HTMLElement | null>, words: string) {
  useLayoutEffect(() => {
    const box = el.current;
    if (!box) return;
    let last = '';
    const fit = () => {
      const now = `${box.clientWidth} ${innerHeight}`;
      if (now === last) return;
      last = now;
      box.classList.remove('tight');
      if (box.scrollHeight > box.clientHeight + 1) box.classList.add('tight');
    };
    fit();
    const again = () => { last = ''; fit(); };
    void document.fonts?.ready.then(again);
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  }, [el, words]);
}

/** Undo all runs on when its panel is closed, so the page keeps it. It may also have been started before the page was opened. */
export function useUndoAll(history: Resource<AuditHistory>) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RevertAllResult | string | null>(null);
  const progress = history.data?.undoAllProgress ?? null, follow = progress !== null && !busy, { reload } = history;
  useEffect(() => {
    if (!follow) return;
    const timer = window.setInterval(reload, 1000);
    return () => window.clearInterval(timer);
  }, [follow, reload]);
  const run = useCallback(async () => {
    setBusy(true); setResult(null);
    try { setResult(await act.undoAll()); } catch (e) { setResult(errText(e) || 'Batch rollback failed.'); } finally { setBusy(false); }
  }, []);
  return useMemo(() => ({ busy: busy || progress !== null, result, progress, run }), [busy, result, progress, run]);
}
/** A restore point takes a while too, and its panel can be closed meanwhile. */
export function useRestorePoint() {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; wrong: boolean } | null>(null);
  const create = useCallback(async (name: string) => {
    setBusy(true); setSaid(null);
    try {
      await act.restorePoint(name);
      setSaid({ text: `Created Windows System Restore Point “${name}”.`, wrong: false });
    } catch (e) {
      setSaid({ text: errText(e) || 'Could not create restore point.', wrong: true });
    } finally { setBusy(false); }
  }, []);
  return useMemo(() => ({ busy, said, create }), [busy, said, create]);
}

// ------------------------------------------------------------ what every panel has

export interface PanelProps {
  /** The title is the page's heading, because the words with the h1 are hidden. */
  main: boolean;
  headRef: RefObject<HTMLHeadingElement | null>;
  onClose(): void;
  tab: string | null;
  narrow: boolean;
  drives: Drive[];
}

function Head({ p, title, mark, tabs, say }: { p: PanelProps; title: string; mark?: ReactNode; tabs?: ReactNode; say?: ReactNode }) {
  return (
    <>
      <div className="ptop"><button type="button" className="back" onClick={p.onClose}><ChevronLeft aria-hidden />{PAGE}</button>{mark}</div>
      {p.main ? <h1 className="ph" ref={p.headRef} tabIndex={-1}>{title}</h1> : <h2 className="ph" ref={p.headRef} tabIndex={-1}>{title}</h2>}
      {tabs}
      {say}
    </>
  );
}
const ChangesNothing = () => <span className="state soft"><Eye aria-hidden />Changes nothing</span>;
const CanBeUndone = () => <span className="state ok"><Undo2 aria-hidden />Can be undone</span>;

/** The line under the title. It also says what a button did, or what went wrong. */
function Say({ said, children }: { said?: WindowsPages['said']; children: ReactNode }) {
  return <p className={`say${said?.wrong ? ' wrong' : ''}`} role={said?.wrong ? 'alert' : 'status'}>{said?.text ?? children}</p>;
}
/** The tabs of a panel, each with its own address. At their right: what the open one shows, read once more. */
function Tabs({ panel, tab, name, list, r }: { panel: PanelId; tab: string; name: string; list: Array<[string, string]>; r: Resource<unknown> | null }) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = list.findIndex(([id]) => id === tab), n = list.length;
    const to = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
    if (to === null) return;
    e.preventDefault();
    location.hash = addressOf(panel, list[to][0]);
    e.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')[to].focus();
  };
  return (
    <div className="tabrow">
      <div className="tabs" role="tablist" aria-label={name} onKeyDown={move}>
        {list.map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`sf-tab-${id}`} aria-selected={id === tab} aria-controls="sf-tabpanel" tabIndex={id === tab ? 0 : -1} className={id === tab ? 'on' : undefined} onClick={() => { location.hash = addressOf(panel, id); }}>{label}</button>
        ))}
      </div>
      {r?.data !== undefined && <button type="button" className="again" onClick={r.reload} disabled={r.loading} aria-busy={r.loading || undefined} aria-label="Refresh"><RefreshCw className={r.loading ? 'spin' : undefined} aria-hidden /><span>Refresh</span></button>}
    </div>
  );
}
const TabPanel = ({ tab, children }: { tab: string; children: ReactNode }) => <div className="tabpanel" role="tabpanel" id="sf-tabpanel" aria-labelledby={`sf-tab-${tab}`}>{children}</div>;

function Pills<T extends string>({ name, list, chosen, onChoose }: { name: string; list: Array<{ id: T; name: string; count: number }>; chosen: T; onChoose(id: T): void }) {
  return (
    <div className="pills" role="group" aria-label={name}>
      {list.map((f) => <button key={f.id} type="button" className={`pill${chosen === f.id ? ' on' : ''}`} aria-pressed={chosen === f.id} onClick={() => onChoose(f.id)}><b>{f.count}</b> {f.name}</button>)}
    </div>
  );
}

/** Nothing to show yet: what is being read, or why it could not be read. */
function Wait({ what, r }: { what: string; r: Pick<Resource<unknown>, 'error' | 'loading' | 'reload'> }) {
  if (!r.error || r.loading) return <p className="wait" role="status">{what}</p>;
  return <div className="note look" role="alert"><CircleAlert aria-hidden /><p>{sentence(r.error)}</p><B className="sm" onClick={r.reload}>Try again</B></div>;
}
/** A newer answer did not come: what is shown is the one from before. */
function Stale({ r }: { r: Resource<unknown> }) {
  if (!r.error || !r.data || r.loading) return null;
  return <div className="note look" role="alert"><CircleAlert aria-hidden /><p>Could not refresh this. {sentence(r.error)} What you see is from before.</p><B className="sm" onClick={r.reload}>Try again</B></div>;
}
/** A bar that stays in view over a list. In a narrow window the page scrolls under it, so whatever Tab reaches has to stop before it. */
function Bar({ at, className, children }: { at: 'top' | 'bottom'; className: string; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null), side = at === 'top' ? 'scrollPaddingTop' : 'scrollPaddingBottom';
  const fit = useCallback(() => {
    if (el.current) document.documentElement.style[side] = getComputedStyle(el.current).position === 'sticky' ? `${el.current.offsetHeight + 12}px` : '';
  }, [side]);
  useLayoutEffect(fit);
  useEffect(() => {
    const ro = new ResizeObserver(fit);
    if (el.current) ro.observe(el.current);
    return () => { ro.disconnect(); document.documentElement.style[side] = ''; };
  }, [fit, side]);
  return <div className={className} ref={el}>{children}</div>;
}
/** A path or a command that is too long for its line breaks after a backslash or a space, not at the hyphen of a short name. */
const Path = ({ children, after = /(?<=[\\\s])/ }: { children: string; after?: RegExp }) => <>{children.split(after).map((part, i) => <span key={i} className={part.includes('-') && part.length < 25 ? 'nw' : undefined}>{i > 0 && <wbr />}{part}</span>)}</>;
/** "24 Dec, 15:32 · High severity": breaks between the parts, not inside one. */
const Parts = ({ of }: { of: Array<string | null | false> }) => <>{of.filter((x): x is string => Boolean(x)).map((x, i) => <span key={i}>{i > 0 && ' · '}<span className="nb">{x}</span></span>)}</>;

/** Esc says no to a question, also with the keyboard elsewhere: only then it closes the panel. When the question goes, the button in its place has the keyboard. */
function useQuestion(el: RefObject<HTMLElement | null>, onNo: () => void) {
  const no = useRef(onNo);
  useEffect(() => { no.current = onNo; });
  useEffect(() => {
    const place = el.current?.closest('li, .pfoot, .jobs');
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); no.current(); } };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      setTimeout(() => { if (document.activeElement === document.body) place?.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true }); });
    };
  }, [el]);
  return (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onNo(); } };
}
/** A question in the place it is about: a short one with a note, or one longer sentence. It comes into full view, and Esc says no. */
function Question({ text, note, children, onNo }: { text: string; note?: string | null; children: ReactNode; onNo(): void }) {
  const el = useRef<HTMLDivElement>(null), onKeyDown = useQuestion(el, onNo);
  useEffect(() => { reveal(el.current); el.current?.querySelector('button')?.focus({ preventScroll: true }); }, []);
  return (
    <div className="quest" role="group" aria-label={text} ref={el} onKeyDown={onKeyDown}>
      <div role="alert">{note === undefined ? <p className="alone">{text}</p> : <><b>{text}</b>{note && <p>{note}</p>}</>}</div>
      <div className="btns">{children}</div>
    </div>
  );
}

// ------------------------------------------------------------ Protections

const CHECK_ICON: Record<string, LucideIcon> = {
  'security-updates': PackageCheck, antivirus: ScanSearch, firewall: Network, encryption: HardDrive, 'hardware-security': CircuitBoard, uac: UserRoundCheck, 'remote-access': Monitor,
};
/** "Drive C:", or "Drives C: and D:". */
const whereIs = (parts: Part[], drives: Drive[]) => (parts.length > 1 ? `Drives ${parts.map((x) => partName(x, drives).replace('Drive ', '')).join(' and ')}` : parts.length ? partName(parts[0], drives) : '');

export const ProtectionsPanel = memo(function ProtectionsPanel({ marked, onCheck, ...p }: PanelProps & { marked: string | null; onCheck(): void }) {
  const security = useSecurity(), windows = useWindowsPages(), now = useNow(60_000);
  const checks = security.data?.checks ?? [], { weak, unknown, fine } = splitChecks(checks);
  // why the one that was pointed at last matters
  const [last, setLast] = useState<string | null>(marked);
  useEffect(() => { if (marked) { setLast(marked); reveal(document.getElementById(`sf-check-${marked}`)); } }, [marked]);
  const point = (c: SecurityCheckItem) => ({ id: `sf-check-${c.id}`, onPointerEnter: () => setLast(c.id), onFocus: () => setLast(c.id), ...about(partsOfCheck(c.id, p.drives)) });
  const whyOf = (c: SecurityCheckItem) => `${isWeak(c) || fineText(c, now).all ? '' : `${sentence(c.explanation)} `}${sentence(c.whyItMatters)}`;
  // a panel as narrow as a phone has no room for that at its foot: there each row opens
  const [open, setOpen] = useState<string[]>([]);
  const badges = (c: SecurityCheckItem) => <span className="badges">{c.badges.map((x) => <i key={x.label} className={x.tone}>{x.label}</i>)}</span>;
  const list = useRef<HTMLDivElement>(null);
  useTight(list, checks.map((c) => `${c.headline}${c.explanation}`).join());
  const one = weak.length === 1, onlySwitches = weak.every((c) => c.id !== 'security-updates' && c.id !== 'remote-access');
  const say = weak.length
    ? `RigPulse can't ${onlySwitches ? `switch ${one ? 'this' : 'these'} on` : `change ${one ? 'this' : 'these'} for you`}. ${one ? 'The' : 'Each'} button opens the Windows page where you do it.`
    : unknown.length ? `Windows gave no answer for ${unknown.length === 1 ? 'it' : 'these'}. Look on ${unknown.length === 1 ? 'its page' : 'their pages'} in Windows, or check again.`
      : 'Each button opens the Windows page where you can see it or change it.';
  const openPage = (c: SecurityCheckItem) => void windows.open(c.settingId, windowsPage(c));
  const row = (c: SecurityCheckItem) => {
    const Icon = c.status === 'protected' ? CircleCheck : CircleHelp, text = c.status === 'protected' ? fineText(c, now).text : sentence(c.headline);
    return (
      <li key={c.id} {...point(c)} className={marked === c.id ? 'marked' : undefined}>
        <Icon className={c.status === 'protected' ? 'ok' : 'q'} aria-hidden />
        <div><b>{nameOf(c)}</b><small>{text}</small></div>
        <B className="sm ghost" aria-label={`${windowsPage(c)}: ${nameOf(c)}`} aria-describedby={`sf-why-${c.id}`} onClick={() => openPage(c)}>{windowsPage(c)}<ArrowUpRight aria-hidden /></B>
        <button type="button" className="unfold" aria-label={`Details: ${nameOf(c)}`} aria-expanded={open.includes(c.id)} onClick={() => setOpen((o) => (o.includes(c.id) ? o.filter((x) => x !== c.id) : [...o, c.id]))}>Details<ChevronDown aria-hidden /></button>
        {open.includes(c.id) && <small className="why">{whyOf(c)} {badges(c)}</small>}
      </li>
    );
  };
  // without a single answer the score would be a 0 that nobody measured
  const score = security.data && weak.length + fine.length > 0 && <span>Score {security.data.summary.scorePct}%</span>;
  return (
    <>
      <Head p={p} title={security.data ? protectionsTitle(checks) : 'Protections'} mark={<ChangesNothing />}
        say={security.data && (
          <Say said={windows.said?.wrong ? windows.said : null}>
            {windows.said ? <>{windows.said.text} Done there? <button type="button" className="link" onClick={() => { windows.clear(); onCheck(); p.headRef.current?.focus({ preventScroll: true }); }} disabled={security.loading}>Check again</button></> : say}
          </Say>
        )} />
      {!security.data ? <Wait what="Checking your protections. This takes a few seconds." r={security} /> : (
        <>
          <Stale r={security} />
          <div className="pbody checks" ref={list}>
            {weak.length > 0 && (
              <ul className="cards">
                {weak.map((c) => {
                  const Icon = CHECK_ICON[c.id] ?? CircleAlert, { title, text, saysWhy } = cardText(c);
                  return (
                    <li key={c.id} {...point(c)} className={marked === c.id ? 'marked' : undefined}>
                      <p className="chead"><Icon aria-hidden /><b>{nameOf(c)}</b><span>{whereIs(partsOfCheck(c.id, p.drives), p.drives)}</span></p>
                      <h3>{title}</h3>
                      <p className="ctext">{text}<span className="why">{saysWhy ? '' : `${whyOf(c)} `}{badges(c)}</span></p>
                      <B className="go" aria-describedby={`sf-why-${c.id}`} onClick={() => openPage(c)}>{c.actionLabel}<ArrowUpRight aria-hidden /></B>
                    </li>
                  );
                })}
              </ul>
            )}
            {unknown.length > 0 && <><h3 className="sub">{weak.length ? `${countInWords(unknown.length)} could not be checked` : 'No answer'}{!fine.length && score}</h3><ul className="list">{unknown.map(row)}</ul></>}
            {fine.length > 0 && <><h3 className="sub">{weak.length + unknown.length ? areFine(fine.length) : 'What is checked'}{score}</h3><ul className="list">{fine.map(row)}</ul></>}
          </div>
          <Bar at="bottom" className="pfoot">
            <div className="stack">
              <p className={last ? undefined : 'on'}>Point at one to see why it matters.</p>
              {checks.map((c) => <p key={c.id} id={`sf-why-${c.id}`} className={last === c.id ? 'on' : undefined}><b>{nameOf(c)}.</b> {whyOf(c)} {badges(c)}</p>)}
            </div>
            <B className="sm" onClick={onCheck} busy={security.loading}>{security.loading ? <Spin /> : <RefreshCw aria-hidden />}{security.loading ? 'Checking' : 'Check again'}</B>
          </Bar>
        </>
      )}
    </>
  );
});

// ------------------------------------------------------------ Virus scans

export const ScansPanel = memo(function ScansPanel(p: PanelProps) {
  const exceptions = p.tab === 'exceptions', threats = useThreats(), exclusions = useExclusions(), job = useDefenderJob(), windows = useWindowsPages();
  const [filter, setFilter] = useState<ExceptionFilter>('all');
  const { clear } = windows;
  useEffect(clear, [p.tab, clear]);
  const t = threats.data, x = exclusions.data;
  const say = exceptions
    ? x && !isHidden(x) && x.summary.totalCount > 0 && <Say>Windows Defender skips these (Windows calls them exclusions). Keep only what you put there yourself.</Say>
    : t && <Say said={windows.said}>{t.defenderAvailable ? 'Quick scans check the most common threat spots.' : 'If you use another antivirus app, check its own history or open Windows Security.'}</Say>;
  return (
    <>
      <Head p={p} title={exceptions ? (x ? exceptionsHeading(x) : 'Exceptions') : t ? findsHeading(t, job.data) : 'Virus scans'} mark={exceptions && x && !isHidden(x) && x.summary.totalCount > 0 ? <CanBeUndone /> : undefined}
        tabs={<Tabs panel="scans" name="Virus scans" tab={exceptions ? 'exceptions' : 'finds'} list={[['finds', 'Scans and finds'], ['exceptions', 'Exceptions']]} r={exceptions ? exclusions : threats} />} say={say} />
      <TabPanel tab={exceptions ? 'exceptions' : 'finds'}>
        {exceptions
          ? (x ? <Exceptions drives={p.drives} r={exclusions} x={x} filter={filter} onFilter={setFilter} windows={windows} /> : <Wait what="Reading what Windows Defender skips." r={exclusions} />)
          : (t ? <Finds drives={p.drives} r={threats} t={t} job={job} windows={windows} /> : <Wait what="Reading what Windows Defender found." r={threats} />)}
      </TabPanel>
    </>
  );
});

/** The two jobs of the virus scanner. What runs, how long, and how to stop it stand in the place of the two buttons. */
function ScanJobs({ job, windows }: { job: Resource<DefenderActionStatus>; windows: WindowsPages }) {
  const now = useNow(30_000), entry = useJobs().find((j) => j.kind === 'defender'), status = job.data, running = status?.running ? status : null;
  const [starting, setStarting] = useState(false), [error, setError] = useState(''), [stopping, setStopping] = useState(false);
  const [ask, setAsk] = useState<{ id: string; title: string; note: string | null } | null>(null);
  const start = async (what: () => Promise<unknown>) => {
    setStarting(true); setError('');
    try { await what(); } catch (e) { setError(errText(e) || 'Could not start Windows Defender scan or update.'); } finally { setStarting(false); setStopping(false); setAsk(null); }
  };
  const stop = async (id: string) => {
    setAsk(null); setStopping(true); setError('');
    try { await act.stopJob(id); job.reload(); } catch (e) { setError(errText(e)); setStopping(false); }
  };
  useEffect(() => { if (!running) { setStopping(false); setAsk(null); } }, [running]);
  const over = status && !running && status.outcome !== 'idle' ? status : null, bad = over && (over.outcome === 'needs-attention' || over.outcome === 'error');
  const ago = agoWithTime(over?.finishedAt, now), when = ago && ago.charAt(0).toUpperCase() + ago.slice(1);
  return (
    <Bar at="top" className="jobs">
      {running && ask ? (
        <Question text={`Stop ${running.action === 'update-definitions' ? 'the update' : 'the scan'}?`} note={ask.note} onNo={() => setAsk(null)}>
          <B className="go" onClick={() => void stop(ask.id)}>Stop it</B><B onClick={() => setAsk(null)}>Keep going</B>
        </Question>
      ) : running ? (
        <div className="job" role="status">
          <Spin /><p><b>{stopping || entry?.stopping ? 'Stopping' : entry?.title ?? (running.action === 'update-definitions' ? 'Updating the virus list' : 'Scanning for viruses')}</b><SoFar since={running.startedAt} /></p>
          {entry?.stopNote && !stopping && !entry.stopping && <B onClick={() => setAsk({ id: entry.id, title: entry.title, note: entry.stopNote })}><CircleStop aria-hidden />Stop</B>}
        </div>
      ) : (
        <div className="btns">
          <B className="go" onClick={() => void start(act.quickScan)} busy={starting}><ScanSearch aria-hidden />Run quick scan</B>
          <B onClick={() => void start(act.updateDefinitions)} busy={starting}><Download aria-hidden />Update virus list</B>
          {/* how the last one went stands beside the buttons, so the list below stays where it is */}
          {over && !bad && !error && <p className={`went${over.outcome === 'clean' ? ' good' : ''}`} role="status"><span>{over.outcome === 'clean' && <Check aria-hidden />}{jobSaid(over)}</span>{when && <small>{when}</small>}</p>}
        </div>
      )}
      {(error || (!running && over && bad)) && (
        <div className="note look" role="alert">
          <CircleAlert aria-hidden /><p>{sentence(error || over?.summary || 'Finished')}{!error && when && <small> {when}.</small>}</p>
          {!error && <B className="sm" onClick={() => void windows.open('virus-protection')}>Open Windows Security<ArrowUpRight aria-hidden /></B>}
        </div>
      )}
    </Bar>
  );
}

const TONE: Record<string, string> = { handled: 'ok', attention: 'look', allowed: 'look', ignored: 'look', unknown: 'look' };
function Finds({ drives, r, t, job, windows }: { drives: Drive[]; r: Resource<DefenderThreatHistorySnapshot>; t: DefenderThreatHistorySnapshot; job: Resource<DefenderActionStatus>; windows: WindowsPages }) {
  const now = useNow(60_000), n = t.summary.totalDetections, unread = !t.defenderAvailable || !t.historyReadable;
  return (
    <>
      <Stale r={r} />
      <dl className="facts3">{scanFacts(t, now).map((f) => <div key={f.name}><dt>{f.name}</dt><dd>{f.value}<small>{f.small}</small></dd></div>)}</dl>
      <ScanJobs job={job} windows={windows} />
      <h3 className="sub">
        <span className="t">{unread && !t.detections.length ? 'Finds' : findsTitle(t, now)}{n > 0 && <small>{findsCount(t)}</small>}</span>
        <button type="button" className="link" onClick={() => void windows.open('virus-protection')}>Protection History<ArrowUpRight aria-hidden /></button>
      </h3>
      <div className="pbody">
        {t.detections.length === 0 ? (
          <div className="none">
            <p>{!t.defenderAvailable ? 'Windows Defender did not report threat history on this PC.'
              : !t.historyReadable ? "Windows did not hand over its threat history, so RigPulse can't say whether anything was found. Try again, or check Protection History in Windows Security."
                : 'Windows Defender has not recorded any malware or unwanted app detections on this PC.'}</p>
            {t.defenderAvailable && !t.historyReadable && <B className="sm" onClick={r.reload} busy={r.loading}>Try again</B>}
          </div>
        ) : (
          <>
            {t.defenderAvailable && !t.historyReadable && <p className="aside look">Some records could not be read, so this list may be incomplete.</p>}
            <ul className="finds">
              {t.detections.map((d) => (
                <li key={d.id} {...about(partsOfFind(d, drives))}>
                  <p className="fname"><b><Path after={/(?<=[/:.])/}>{d.threatName}</Path></b><span className={`state ${TONE[d.outcome]}`}>{d.outcome === 'handled' ? <Check aria-hidden /> : <CircleAlert aria-hidden />}{resultOf(d)}</span></p>
                  {d.resources.map((x) => <p key={`${x.kind}${x.target}`} className="path">{x.kind !== 'File' && `${x.kind}: `}<Path>{x.target}</Path></p>)}
                  <p className="meta"><Parts of={findMeta(d, now)} /></p>
                  {d.actionNote && <p className="fnote">{d.actionNote}</p>}
                </li>
              ))}
            </ul>
            {n > t.detections.length && <p className="aside">Showing {t.detections.length} of {n}. Open Protection History to see the rest.</p>}
          </>
        )}
      </div>
    </>
  );
}

type Gone = { ids: string[]; error: string; force?: boolean };
function Exceptions({ drives, r, x, filter, onFilter, windows }: {
  drives: Drive[]; r: Resource<DefenderExclusionsSnapshot>; x: DefenderExclusionsSnapshot; filter: ExceptionFilter; onFilter(f: ExceptionFilter): void; windows: WindowsPages;
}) {
  const [ask, setAsk] = useState<string | null>(null), [errors, setErrors] = useState<Record<string, string>>({});
  /** Exceptions on their way out or back. They go one after another, so each knows its own Undo. */
  const [busy, setBusy] = useState<string[]>([]), queue = useRef<Promise<unknown>>(Promise.resolve());
  const later = (id: string, job: () => Promise<void>) => {
    setBusy((b) => [...b, id]);
    queue.current = queue.current.then(job).finally(() => setBusy((b) => b.filter((one) => one !== id)));
  };
  /** What was removed here and can be brought back, by its id. */
  const [gone, setGone] = useState<Record<string, Gone>>({});
  const rows = useKept(x.exclusions, (e) => e.id, (e) => fitsException(e, filter), filter, (id) => id in gone || busy.includes(id));
  /** How high a row was when it asked: it stays that high, so nothing moves under the mouse. */
  const [high, setHigh] = useState<Record<string, number>>({});
  const choose = (f: ExceptionFilter) => { onFilter(f); setAsk(null); setGone({}); setErrors({}); setHigh({}); };
  const question = (id: string, button: HTMLElement) => { const h = button.closest('li')?.offsetHeight; if (h) setHigh((o) => ({ ...o, [id]: h })); setAsk(id); };
  const remove = (e: DefenderExclusionItem) => {
    setAsk(null); setErrors((o) => ({ ...o, [e.id]: '' }));
    later(e.id, async () => {
      try {
        const { undoIds } = await act.removeExclusion(e);
        setGone((g) => ({ ...g, [e.id]: { ids: undoIds, error: '' } }));
      } catch (err) {
        setErrors((o) => ({ ...o, [e.id]: errText(err) || 'Failed to remove Windows Defender exclusion.' }));
      }
    });
  };
  const there = new Set(x.exclusions.map((e) => e.id));
  const bringBack = (id: string) => {
    const g = gone[id];
    setGone((o) => ({ ...o, [id]: { ...g, error: '' } }));
    later(id, async () => {
      try {
        await act.undo(g.ids, g.force);
        setGone((o) => { const n = { ...o }; delete n[id]; return n; });
      } catch (err) {
        setGone((o) => ({ ...o, [id]: { ...g, error: needsConfirm(err)?.message ?? (errText(err) || 'Rollback failed.'), force: Boolean(needsConfirm(err)) || g.force } }));
      }
    });
  };
  const settings = <B className="sm" onClick={() => void windows.open('virus-protection')}>Defender Settings<ArrowUpRight aria-hidden /></B>;
  const foot = (text: ReactNode) => <Bar at="bottom" className="pfoot"><Say said={windows.said}>{text}</Say>{settings}</Bar>;
  if (isHidden(x)) {
    return (
      <>
        <Stale r={r} />
        <div className="none"><Lock aria-hidden /><p>{x.requiresAdmin
          ? 'Windows hides Defender exclusions from standard apps so malware cannot peek at or tamper with them. Launch DGC_RigPulse.exe as Administrator to audit and safely clean exclusions right here, or inspect them directly in Windows Security.'
          : "A Windows policy on this PC hides Defender exclusions, even from administrators, so RigPulse can't say whether anything is being skipped. Companies set this on work PCs. If nobody set it on purpose here, run a full scan in Windows Security."}</p></div>
        {foot(x.requiresAdmin ? 'Needs administrator' : '')}
      </>
    );
  }
  if (x.summary.totalCount === 0 && !rows.length) {
    return (
      <>
        <Stale r={r} />
        <div className="none"><p>Windows Defender has zero skipped folders, file types, apps, or IP addresses. {x.realTimeEnabled ? 'Every location on your PC is being scanned normally.' : x.realTimeEnabled === false
          ? 'But it is not watching this PC right now. If another antivirus is protecting it, that is fine. If not, turn real-time protection on in Windows Security.'
          : "RigPulse could not check whether real-time protection is on, so it can't say that everything is being scanned."}</p></div>
        {foot('')}
      </>
    );
  }
  const why = x.isAdmin ? null : 'Needs administrator';
  return (
    <>
      <Stale r={r} />
      <Pills name="Show" list={exceptionFilters(x.exclusions, filter)} chosen={filter} onChoose={choose} />
      <div className="pbody lined">
        {rows.length === 0 && <p className="none">Nothing of this kind is left.</p>}
        <ul className="list exc">
          {rows.map((e) => {
            // the list is newer than the answer to a click: what it says counts
            const out = !there.has(e.id), g = gone[e.id], error = out ? g?.error : errors[e.id];
            return (
              <li key={e.id} style={high[e.id] ? { minHeight: high[e.id] } : undefined} {...about(partsOfException(e, drives))}>
                <div>
                  <p className="vname"><b className={out ? 'gone' : undefined}><Path>{e.value}</Path></b>{e.risk === 'high' && !out && <span className="state look"><CircleAlert aria-hidden />High risk</span>}</p>
                  {error ? <small className="look" role="alert">{sentence(error)}</small> : out ? <small className="good" role="status"><Check aria-hidden />Checked again from now on.</small>
                    : ask === e.id ? <small className="q" role="alert">Check it again from now on?</small> : <small>{sentence(e.reason)}</small>}
                </div>
                {out ? <B className="sm" onClick={() => bringBack(e.id)} busy={!g || busy.includes(e.id)} disabled={!g?.ids.length} aria-label={`${g?.force ? 'Undo anyway' : 'Undo'}: ${e.value}`}><Undo2 aria-hidden />{g?.force ? 'Undo anyway' : 'Undo'}</B>
                  : ask === e.id ? <AskHere onNo={() => setAsk(null)}><B className="sm go" onClick={() => remove(e)} aria-label={`Remove ${e.value}`}>Remove</B><B className="sm" onClick={() => setAsk(null)}>Keep</B></AskHere>
                    : <B className="sm ghost" onClick={(ev) => question(e.id, ev.currentTarget)} busy={busy.includes(e.id)} disabled={Boolean(why)} title={why ?? undefined} aria-label={`Remove ${e.value}`}>{why && <Lock aria-hidden />}{busy.includes(e.id) && !g ? 'Removing' : 'Remove'}</B>}
              </li>
            );
          })}
        </ul>
      </div>
      {foot(why ? <span className="state soft"><Lock aria-hidden />Removing needs administrator.</span> : 'Removing one means it is checked for viruses again.')}
    </>
  );
}
/** The two answers in a row that asks. The first one gets the keyboard, and Esc says no. */
function AskHere({ onNo, children }: { onNo(): void; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null), onKeyDown = useQuestion(el, onNo);
  useEffect(() => { reveal(el.current?.closest('li') ?? null); el.current?.querySelector('button')?.focus({ preventScroll: true }); }, []);
  return <div className="btns" ref={el} onKeyDown={onKeyDown}>{children}</div>;
}

// ------------------------------------------------------------ Apps with access

export const AccessPanel = memo(function AccessPanel(p: PanelProps) {
  const sensors = p.tab === 'sensors', firewall = useFirewall(), security = useSecurity(), windows = useWindowsPages();
  const off = usePersonalOffReason(), privacy = useResource<PrivacyAccessLogSnapshot>(off ? null : '/api/security/privacy');
  const f = firewall.data, s = privacy.data;
  // it opens with what is worth a look: the rules that are open in public. The choice is made once, when the list is there.
  const [chosen, setChosen] = useState<RuleFilter | null>(null), filter = chosen ?? 'public';
  const first: RuleFilter | null = f ? (f.summary.publicUserRules > 0 ? 'public' : 'all') : null;
  useEffect(() => { if (first) setChosen((c) => c ?? first); }, [first]);
  const [never, setNever] = useState(false);
  const { clear } = windows;
  useEffect(clear, [p.tab, clear]);
  const firewallOn = security.data?.checks.find((c) => c.id === 'firewall')?.status === 'protected';
  const idle = s ? SENSORS.reduce((n, x) => n + appsOf(s.entries, x.id).never.length, 0) : 0;
  const listed = useMemo(() => (f ? groupRules(f.rules.filter((x) => fitsRule(x, filter))).length : 0), [f, filter]);
  return (
    <>
      <Head p={p} title={sensors ? (off ? 'Camera, mic, location' : s ? sensorsHeading(s.entries) : 'Camera, mic, location') : f ? firewallTitle(f.summary.publicUserRules) : 'Firewall'} mark={sensors ? <ChangesNothing /> : undefined}
        tabs={<Tabs panel="access" name="Apps with access" tab={sensors ? 'sensors' : 'firewall'} list={[['firewall', 'Firewall'], ['sensors', 'Camera, mic, location']]} r={sensors ? (off ? null : privacy) : firewall} />}
        say={sensors ? s && !off && (
          <div className="sayrow">
            <Say said={windows.said}>Windows notes every time an app turns one on.</Say>
            {idle > 0 && <label className="swline"><span>Show {idle === 1 ? 'the one' : `the ${idle}`} that never did</span><Switch on={never} label={`Show the ${plural(idle, 'app')} that never used them`} onChange={setNever} /></label>}
          </div>
        ) : f && <Say>{rulesSay(filter, firewallOn, listed)}</Say>} />
      <TabPanel tab={sensors ? 'sensors' : 'firewall'}>
        {sensors ? (off ? <NotYours reason={off} /> : s ? <Sensors r={privacy} s={s} never={never} windows={windows} /> : <Wait what="Reading who used the camera, the microphone, and your location." r={privacy} />)
          : f ? <Rules r={firewall} f={f} filter={filter} onFilter={setChosen} windows={windows} /> : <Wait what="Reading the rules of the firewall." r={firewall} />}
      </TabPanel>
    </>
  );
});

/** RigPulse runs under another Windows account than the person's own. */
function NotYours({ reason }: { reason: string }) {
  const { account, checking } = useAccount();
  return (
    <div className="none"><Lock aria-hidden /><p>Camera, microphone and location history belongs to one person, so it is not shown {sentence(reason)}</p>
      {account?.status === 'unknown' && <B className="sm" onClick={() => void checkAccountAgain()} busy={checking}>Check again</B>}</div>
  );
}

type Done = { rule: string; ids: string[]; text: string; wrong: boolean; force?: boolean };
const switchId = (rule: string) => `sf-sw-${rule}`.replace(/[^\w-]/g, '_');
function Rules({ r, f, filter, onFilter, windows }: { r: Resource<FirewallAppRulesSnapshot>; f: FirewallAppRulesSnapshot; filter: RuleFilter; onFilter(f: RuleFilter): void; windows: WindowsPages }) {
  const rows = useKept(f.rules, (x) => x.name, (x) => fitsRule(x, filter), filter), groups = useMemo(() => groupRules(rows), [rows]);
  const [open, setOpen] = useState<string | null>(null);
  /** Rules on their way: where each one goes. They are switched one after another, so each knows its own Undo. */
  const [moving, setMoving] = useState<Record<string, boolean>>({}), queue = useRef<Promise<unknown>>(Promise.resolve());
  const [done, setDone] = useState<Record<string, Done>>({});
  const say = (row: RuleRow, d: Done | null) => setDone((o) => { const n = { ...o }; if (d) n[row.key] = d; else delete n[row.key]; return n; });
  const later = (rule: string, to: boolean, job: () => Promise<void>) => {
    setMoving((m) => ({ ...m, [rule]: to }));
    queue.current = queue.current.then(job).finally(() => setMoving((m) => { const n = { ...m }; delete n[rule]; return n; }));
  };
  const turn = (row: RuleRow, rule: FirewallAppRuleItem, on: boolean) => later(rule.name, on, async () => {
    const what = row.rules.length > 1 ? `${rule.protocol} is ` : '', said = on ? `${what}allowed again` : `${what}blocked now`;
    try { const { undoIds } = await act.setFirewallRule(rule, on); say(row, { rule: rule.name, ids: undoIds, text: what ? said : said.charAt(0).toUpperCase() + said.slice(1), wrong: false }); }
    catch (e) { say(row, { rule: rule.name, ids: [], text: errText(e) || 'Could not update that Windows Firewall rule.', wrong: true }); }
  });
  /** The rule whose Undo was used last, until the person goes on to something else. */
  const undone = useRef<string | null>(null);
  const undo = (row: RuleRow, d: Done) => {
    undone.current = d.rule;
    addEventListener('focusin', () => { undone.current = null; }, { once: true });
    later(d.rule, !row.rules.find((x) => x.name === d.rule)?.enabled, async () => {
      try { await act.undo(d.ids, d.force); say(row, null); }
      catch (e) { const q = needsConfirm(e); say(row, { ...d, text: q?.message ?? (errText(e) || 'Rollback failed.'), wrong: true, force: Boolean(q) || d.force }); }
    });
  };
  // Undo is locked while it works, and gone when it has worked: the keyboard goes to the switch that was set back, or to Undo again
  useEffect(() => {
    const rule = undone.current;
    if (rule === null || rule in moving) return;
    const sw = document.getElementById(switchId(rule));
    (sw?.closest('.rule')?.querySelector<HTMLElement>('.b') ?? sw)?.focus({ preventScroll: true });
    undone.current = null;
  }, [moving]);
  const choose = (x: RuleFilter) => { onFilter(x); setOpen(null); setDone({}); };
  const sw = (row: RuleRow, rule: FirewallAppRuleItem | null, app: string) => rule && (
    <Switch id={switchId(rule.name)} on={moving[rule.name] ?? rule.enabled} busy={rule.name in moving} label={`${app}, ${rule.protocol}`} why={rule.canToggle ? (f.isAdmin ? null : 'Needs administrator') : 'Protected by Windows'} onChange={(on) => turn(row, rule, on)} />
  );
  return (
    <>
      <Stale r={r} />
      <Pills name="Show" list={ruleFilters(f)} chosen={filter} onChoose={choose} />
      <p className="heads"><span>{!f.isAdmin && filter !== 'windows' && <span className="state soft"><Lock aria-hidden />Switching needs administrator</span>}</span><i>TCP</i><i>UDP</i></p>
      <div className="pbody lined">
        {!rows.length && <p className="none">{filter === 'public' ? 'No app is open to others on public Wi-Fi.' : filter === 'gone' ? 'Every app with a rule is still there.' : filter === 'blocked' ? 'No rule is blocked.' : 'There are no rules here.'}</p>}
        <ul className="list apps">
          {groups.map((g) => (
            <li key={g.key} {...about(['network'])}>
              {g.rows.map((row, i) => {
                const name = rowName(g, i), maker = makerOf(row.rules), d = done[row.key], isOpen = open === row.key, id = `sf-rule-${g.key}-${i}`.replace(/[^\w-]/g, '_');
                return (
                  <div key={row.key} className={i ? 'more' : undefined}>
                    <div className="rule">
                      <button type="button" className="nm" aria-expanded={isOpen} aria-controls={id} onClick={() => setOpen(isOpen ? null : row.key)}>
                        <b>{name}<ChevronDown aria-hidden /></b>
                        {d ? <small className={d.wrong ? 'look' : 'good'} role={d.wrong ? 'alert' : 'status'}>{!d.wrong && <Check aria-hidden />}{d.wrong ? sentence(d.text) : d.text}</small>
                          : <small className={maker.look ? 'look' : undefined}>{i && !row.rules[0].isSystemRule ? networksOf(row.rules[0]) : maker.text}</small>}
                      </button>
                      {d && d.ids.length > 0 && <B className="sm" onClick={() => undo(row, d)} busy={d.rule in moving} aria-label={`${d.force ? 'Undo anyway' : 'Undo'}: ${name}`}><Undo2 aria-hidden />{d.force ? 'Undo anyway' : 'Undo'}</B>}
                      <span className="sws">{row.other ? <><em>{row.other.protocol === 'ANY' ? 'All' : row.other.protocol}</em>{sw(row, row.other, name)}</> : <><span>{sw(row, row.tcp, name)}</span><span>{sw(row, row.udp, name)}</span></>}</span>
                    </div>
                    {isOpen && <RuleDetails id={id} row={row} />}
                  </div>
                );
              })}
            </li>
          ))}
        </ul>
        {f.truncated && <p className="aside">Showing the first {f.rules.length} of {f.summary.totalRules} inbound app rules (user app rules are listed first).</p>}
      </div>
      <Bar at="bottom" className="pfoot">
        <Say said={windows.said}>{f.isAdmin && filter !== 'windows' && <span className="state ok"><Undo2 aria-hidden />{filter === 'blocked' ? 'On lets others connect again. Can be undone.' : 'Off blocks it at once. Can be undone.'}</span>}</Say>
        <B className="sm" onClick={() => void windows.open('firewall')}>Firewall Settings<ArrowUpRight aria-hidden /></B>
      </Bar>
    </>
  );
}
function RuleDetails({ id, row }: { id: string; row: RuleRow }) {
  const el = useRef<HTMLDListElement>(null);
  useEffect(() => reveal(el.current), []);
  const line = (name: string, say: (x: FirewallAppRuleItem) => string) => <div><dt>{name}</dt><dd>{ofBoth(row.rules, say).map((t) => <span key={t}><Path>{t}</Path></span>)}</dd></div>;
  return (
    <dl className="details" id={id} ref={el}>
      {line('Networks', networksOf)}{line('Port', portOf)}{line('File', (x) => x.resolvedPath || x.program || 'Not known')}{line(row.rules[0].isSystemRule ? 'About' : 'What it means', (x) => sentence(x.riskReason))}
    </dl>
  );
}

const SENSOR_ICON: Record<PrivacyCapabilityId, LucideIcon> = { camera: Camera, microphone: Mic, location: MapPin };
function Sensors({ r, s, never, windows }: { r: Resource<PrivacyAccessLogSnapshot>; s: PrivacyAccessLogSnapshot; never: boolean; windows: WindowsPages }) {
  const now = useNow(60_000);
  const [picked, setPicked] = useState<string | null>(null), [busy, setBusy] = useState(false), [said, setSaid] = useState<{ text: string; wrong: boolean } | null>(null);
  const app = s.entries.find((e) => e.id === picked) ?? null;
  const pick = (id: string) => { setPicked(id); setSaid(null); };
  // in a narrow window the box may have grown over the row
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (picked) reveal(list.current?.querySelector<HTMLElement>('li button.on') ?? null); }, [picked]);
  const show = async () => {
    if (!app?.executablePath) return;
    setBusy(true);
    try { await act.openFolder(app.executablePath, true); setSaid({ text: `Opened app location for ${app.appName} in File Explorer.`, wrong: false }); }
    catch { setSaid({ text: 'Could not open that app folder (the file may have been uninstalled or moved).', wrong: true }); }
    finally { setBusy(false); }
  };
  const lists = SENSORS.map((x) => ({ ...x, ...appsOf(s.entries, x.id) }));
  return (
    <>
      <Stale r={r} />
      <div className="pbody">
        <div className="sensors" ref={list}>
          {lists.map((x) => {
            const Icon = SENSOR_ICON[x.id], c = s.capabilities[x.id], apps = never ? [...x.used, ...x.never] : x.used;
            return (
              <section key={x.id} aria-label={x.name} {...about([])}>
                <h3><Icon aria-hidden />{x.name}</h3>
                <p>{accessOf(c)}</p>
                <button type="button" className="link" onClick={() => void windows.open(c.settingId, `the ${x.name.toLowerCase()} settings`)}>Windows settings<ArrowUpRight aria-hidden /></button>
                {apps.length ? (
                  <ul>
                    {apps.map((e) => (
                      <li key={e.id}><button type="button" aria-pressed={picked === e.id} className={picked === e.id ? 'on' : undefined} onClick={() => pick(e.id)}><b>{e.appName}</b><small className={e.isActiveNow ? 'live' : undefined}>{lastUse(e, now)}</small></button></li>
                    ))}
                  </ul>
                ) : <p className="none">No app has used it yet.</p>}
              </section>
            );
          })}
        </div>
        {s.truncated && <p className="aside">Showing the {s.entries.length} most recent records out of {s.summary.totalEntries} logged by Windows.</p>}
      </div>
      <Bar at="bottom" className="pfoot appbox">
        {app ? (
          <div role="status"><p><b>{app.appName}</b> <Parts of={aboutApp(app, now)} /></p><p className={said?.wrong ? 'look' : undefined}><Path>{said?.text ?? app.executablePath ?? 'Windows names no file for an app from the Microsoft Store.'}</Path></p></div>
        ) : <p>Click an app to see what it may do, and where its file is.</p>}
        {app?.executablePath && <B className="sm" onClick={() => void show()} busy={busy}><FolderOpen aria-hidden />Show File</B>}
      </Bar>
    </>
  );
}

// ------------------------------------------------------------ Undo

export const UndoPanel = memo(function UndoPanel({ undoAll, restore, ...p }: PanelProps & { undoAll: ReturnType<typeof useUndoAll>; restore: ReturnType<typeof useRestorePoint> }) {
  const points = p.tab === 'restore', history = useHistory(), now = useNow(60_000), entries = history.data?.entries;
  const counts = useMemo(() => undoCounts(entries ?? []), [entries]), made = useMemo(() => restorePoints(entries ?? []), [entries]);
  const [chosen, setChosen] = useState<'can' | 'all' | null>(null), first = entries ? (counts.can ? 'can' : 'all') : null;
  useEffect(() => { if (first) setChosen((c) => c ?? first); }, [first]);
  const [name, setName] = useState('DGC_RigPulse Safety Checkpoint');
  const oldest = entries?.at(-1), newestPoint = made[0];
  return (
    <>
      <Head p={p} title={points ? (entries ? (newestPoint ? `Last restore point on ${day(newestPoint.timestamp, now)}` : 'No restore point yet') : 'Restore point') : entries ? changesHeading(counts) : 'Undo'}
        tabs={<Tabs panel="undo" name="Undo" tab={points ? 'restore' : 'changes'} list={[['changes', 'Changes'], ['restore', 'Restore point']]} r={history} />}
        say={points ? <Say>Save a built-in Windows recovery checkpoint before making major driver or system changes.</Say>
          : entries && entries.length > 0 && <Say>RigPulse made {plural(counts.all, 'change')}{oldest ? ` since ${day(oldest.timestamp, now)}` : ''}. Undo puts a setting back to how it was.</Say>} />
      <TabPanel tab={points ? 'restore' : 'changes'}>
        {points ? <Points r={history} made={made} restore={restore} name={name} onName={setName} />
          : entries ? <Changes drives={p.drives} r={history} entries={entries} filter={chosen ?? 'can'} onFilter={setChosen} undoAll={undoAll} /> : <Wait what="Reading what RigPulse changed." r={history} />}
      </TabPanel>
    </>
  );
});

/** How many changes one Undo takes back when newer ones are on top of it. Null: the setting was changed outside RigPulse. */
const newerOf = (e: unknown) => Number((e as { payload?: { newerCount?: unknown } })?.payload?.newerCount) || null;
function Changes({ drives, r, entries, filter, onFilter, undoAll }: {
  drives: Drive[]; r: Resource<AuditHistory>; entries: AuditEntry[]; filter: 'can' | 'all'; onFilter(f: 'can' | 'all'): void; undoAll: ReturnType<typeof useUndoAll>;
}) {
  const now = useNow(60_000), profile = useProfile(), admin = Boolean(profile?.isAdmin), off = usePersonalOffReason(), counts = undoCounts(entries);
  const rows = useKept(entries, (e) => e.id, (e) => filter === 'all' || canUndo(e), filter);
  const [busy, setBusy] = useState<string | null>(null), [errors, setErrors] = useState<Record<string, string>>({});
  const [ask, setAsk] = useState<{ id: string; message: string; newer: number | null } | null>(null);
  /** The question of Undo all, about what was there when it came up. */
  const [all, setAll] = useState<{ n: number; leaves: string | null } | null>(null);
  const undo = async (id: string, force = false) => {
    setAsk(null); setBusy(id); setErrors((o) => ({ ...o, [id]: '' }));
    try { await act.undo(id, force); } catch (e) {
      const q = needsConfirm(e);
      if (q && !force) setAsk({ id, message: q.message, newer: newerOf(e) }); else { setErrors((o) => ({ ...o, [id]: errText(e) || 'Rollback failed.' })); r.reload(); }
    } finally { setBusy((b) => (b === id ? null : b)); }
  };
  // the history knows that it worked before everything else is read again: then the next one can go
  const waiting = busy !== null && entries.find((e) => e.id === busy)?.status !== 'reverted';
  const yes = (newer: number | null) => (newer === null ? 'Undo anyway' : newer === 1 ? 'Undo both' : `Undo all ${newer + 1}`);
  const result = typeof undoAll.result === 'string' ? { ok: false, text: undoAll.result, failures: [] } : undoAll.result && undoneSaid(undoAll.result, (id) => { const e = entries.find((x) => x.id === id); return e && sayChange(e, drives).name; });
  const why = (e: AuditEntry) => (isSecurityChange(e) && profile && !admin ? 'Needs administrator' : null);
  if (!entries.length) return <><Stale r={r} /><p className="none">No changes recorded yet. What you change with RigPulse will be listed here.</p></>;
  return (
    <>
      <Stale r={r} />
      {off && <p className="aside">Undoing a personal setting below changes it for the Windows account that DGC_RigPulse is running as.</p>}
      <Pills name="Show" list={[{ id: 'can', name: 'Can be undone', count: counts.can }, { id: 'all', name: 'All', count: counts.all }]} chosen={filter} onChoose={(f) => { onFilter(f); setAsk(null); setErrors({}); }} />
      <div className="pbody lined">
        {!rows.length && <p className="none">Nothing here can be undone now.</p>}
        <ul className="list changes">
          {rows.map((e) => {
            const said = sayChange(e, drives), lock = why(e), pending = e.status === 'pending', name = said.name;
            return (
              <li key={e.id} {...about(said.parts)}>
                <div className="row">
                  <div>
                    <b><Path>{name}</Path></b><small><Parts of={[said.what, dayTime(e.timestamp, now)]} /></small>
                    {pending && <small className="look">RigPulse could not confirm that this change went through. Undo makes sure the setting is back to how it was.</small>}
                    {errors[e.id] && <small className="look" role="alert">{sentence(errors[e.id])}</small>}
                  </div>
                  {pending && <span className="state look"><CircleAlert aria-hidden />Not confirmed</span>}
                  {canUndo(e)
                    ? <B className="sm" onClick={() => void undo(e.id)} busy={busy === e.id || (undoAll.busy && !isSecurityChange(e))} disabled={Boolean(lock) || waiting || ask?.id === e.id} title={lock ?? undefined} aria-label={`Undo: ${name}, ${said.what}`}>{lock ? <Lock aria-hidden /> : <Undo2 aria-hidden />}{lock ?? 'Undo'}</B>
                    : <span className={`state ${e.status === 'reverted' ? 'ok' : 'soft'}`}>{e.status === 'reverted' && <Check aria-hidden />}{whyNoUndo(e, now)}</span>}
                </div>
                {ask?.id === e.id && (
                  <Question text={sentence(ask.message)} onNo={() => setAsk(null)}>
                    <B className="sm go" onClick={() => void undo(e.id, true)}>{yes(ask.newer)}</B><B className="sm" onClick={() => setAsk(null)}>Not now</B>
                  </Question>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {(counts.bulk > 0 || undoAll.busy || result || counts.can > 0) && (
        <Bar at="bottom" className="pfoot all">
          {result && !undoAll.busy && !all && (
            <div className={`note ${result.ok ? 'good' : 'look'}`} role={result.ok ? 'status' : 'alert'}>
              {result.ok ? <CircleCheck aria-hidden /> : <CircleAlert aria-hidden />}<div><p>{sentence(result.text)}</p>{result.failures.length > 0 && <ul>{result.failures.map((t) => <li key={t}>{sentence(t)}</li>)}</ul>}</div>
            </div>
          )}
          {undoAll.busy ? (
            <div className="job" role="status">
              <Spin /><p><b>{undoAll.progress ? countUp(undoAll.progress) : 'Undoing all'}</b><small>{leavesAlone(counts)}</small></p>
              {undoAll.progress && undoAll.progress.total > 0 && <span className="meter" style={{ '--part': undoAll.progress.done / undoAll.progress.total } as CSSProperties} />}
            </div>
          ) : all ? (
            <Question text={`Undo ${all.n === 1 ? 'this one change' : `all ${all.n} changes`}?`} note={`Each setting goes back to how it was before.${all.leaves ? ` ${all.leaves}` : ''}`} onNo={() => setAll(null)}>
              <B className="go" onClick={() => { setAll(null); void undoAll.run(); }}><Undo2 aria-hidden />Undo {all.n === 1 ? 'it' : `all ${all.n}`}</B><B onClick={() => setAll(null)}>Not now</B>
            </Question>
          ) : counts.bulk > 0 ? (
            <div className="allrow"><B className="go" onClick={() => setAll({ n: counts.bulk, leaves: leavesAlone(counts) })} disabled={waiting}><Undo2 aria-hidden />Undo all {counts.bulk}</B><p>{leavesAlone(counts) ?? 'It asks once more first.'}</p></div>
          ) : counts.can > 0 && !result && <p>What is left belongs to the firewall and the virus scanner. Undo those one by one.</p>}
        </Bar>
      )}
    </>
  );
}

function Points({ r, made, restore, name, onName }: { r: Resource<AuditHistory>; made: AuditEntry[]; restore: ReturnType<typeof useRestorePoint>; name: string; onName(name: string): void }) {
  const profile = useProfile(), locked = Boolean(profile && !profile.isAdmin), now = useNow(60_000), job = useJobs().find((j) => j.kind === 'restore-point'), busy = restore.busy || Boolean(job);
  return (
    <>
      <form className="point" onSubmit={(e) => { e.preventDefault(); if (!busy && !locked && name.trim()) void restore.create(name.trim()); }}>
        <label><span>Name</span><input type="text" value={name} onChange={(e) => onName(e.target.value)} maxLength={80} disabled={locked} spellCheck={false} /></label>
        {busy ? <p className="job" role="status"><Spin /><span><b>Creating a restore point</b><SoFar since={job?.startedAt} /></span></p>
          : <button type="submit" className="b go" disabled={locked || !profile || !name.trim()} onClick={(e) => { if (e.detail > 1) e.preventDefault(); }}>{locked && <Lock aria-hidden />}Create restore point</button>}
        {locked && <p className="aside look">Requires Administrator permissions to create a Windows Restore Point.</p>}
        {restore.said && !busy && <div className={`note ${restore.said.wrong ? 'look' : 'good'}`} role={restore.said.wrong ? 'alert' : 'status'}>{restore.said.wrong ? <CircleAlert aria-hidden /> : <CircleCheck aria-hidden />}<p>{sentence(restore.said.text)}</p></div>}
      </form>
      <h3 className="sub">Made with RigPulse</h3>
      {!r.data ? <Wait what="Reading what RigPulse made." r={r} /> : (
        <div className="pbody lined">
          {!made.length && <p className="none">None yet.</p>}
          <ul className="list">{made.map((e) => <li key={e.id} {...about(['driveC'])}><div><b>{nameOfPoint(e)}</b><small>{dayTime(e.timestamp, now)}</small></div></li>)}</ul>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------ RigPulse

const INSTALLED: Record<string, string> = { installed: 'Windows Installer', portable: 'Portable Mode', scoop: 'Scoop Package' };
const AUTO = 'Check for updates when RigPulse opens';
const FROM_GITHUB = 'Looks for new versions on the RigPulse page on GitHub. Before installing one, it makes sure that your download matches the file published there.';

/** The notes of a new version. Plain text in every place: nothing in them becomes part of the page. */
const News = ({ notes }: { notes: Note[] }) => (
  <div>
    {notes.map((n, i) => (n.is === 'list'
      ? <ul key={i}>{n.points.map((x, j) => <li key={j}>{x.text}{x.more.length > 0 && <ul>{x.more.map((y, k) => <li key={k}>{y}</li>)}</ul>}</li>)}</ul>
      : n.is === 'heading' ? <h5 key={i}>{n.text}</h5> : <p key={i}>{n.text}</p>))}
  </div>
);

export const RigPulsePanel = memo(function RigPulsePanel(p: PanelProps) {
  const u = useUpdater(), updatingTo = useUpdatingToVersion(), profile = useProfile(), off = usePersonalOffReason(), now = useNow(60_000);
  const [busy, setBusy] = useState<'check' | 'auto' | 'install' | null>(null), [error, setError] = useState('');
  const version = u?.currentVersion ?? __APP_VERSION__, step = u?.installState, moving = Boolean(updatingTo) || busy === 'install' || (step ? ['downloading', 'verifying', 'installing'].includes(step.phase) : false);
  const run = async (what: 'check' | 'auto' | 'install', job: () => Promise<unknown>, failed: string) => {
    setBusy(what); setError('');
    // an install that fails says so in installState, below
    try { await job(); } catch (e) { if (what !== 'install' || !(e instanceof Error)) setError(errText(e) || failed); } finally { setBusy(null); }
  };
  const fresh = u?.updateAvailable && u.latestVersion ? u.latestVersion : null, notes = useMemo(() => notesOf(u?.releaseNotes ?? ''), [u?.releaseNotes]), releases = u && safeHttpsUrl(u.releaseUrl);
  const title = updatingTo || moving ? `Updating to ${updatingTo ?? step?.targetVersion ?? fresh ?? 'the new version'}` : fresh ? `Version ${fresh} is ready` : u?.state === 'up-to-date' ? `Version ${version}, up to date` : `Version ${version}`;
  const news = u?.state === 'disabled' ? 'Automatic update checks are turned off. Click “Check for updates” anytime to check manually.' : !u || u.state === 'up-to-date' || fresh ? FROM_GITHUB : u.message || FROM_GITHUB;
  const looked = agoWithTime(u?.lastCheckedAt, now), failed = u?.state === 'error' || u?.state === 'offline';
  const say = u ? <Parts of={[(fresh || moving) && `You have ${version}`, INSTALLED[u.installMode] ?? 'Source Checkout', looked ? `last checked ${looked}` : 'not checked yet']} /> : 'Not known yet whether there is a newer one.';

  const [hide, setHide] = useState(true), [making, setMaking] = useState<'markdown' | 'json' | 'copy' | null>(null), [report, setReport] = useState<{ text: string; wrong: boolean } | null>(null);
  const make = async (what: 'markdown' | 'json' | 'copy') => {
    setMaking(what); setReport(null);
    try {
      const made = await act.exportReport(what === 'json' ? 'json' : 'markdown', hide);
      if (what === 'copy') { await navigator.clipboard.writeText(made.content); setReport({ text: 'Copied.', wrong: false }); } else { saveReport(made); setReport({ text: `Saved as ${made.filename}.`, wrong: false }); }
    } catch (e) { setReport({ text: errText(e) || 'Failed to generate health report.', wrong: true }); } finally { setMaking(null); }
  };
  return (
    <>
      <Head p={p} title={title} say={<Say>{say}</Say>} />
      <div className="pbody parts">
        <section aria-label="Updates" {...about(['driveC'])}>
          <h3>Updates</h3>
          {!fresh && <p className={failed ? 'look' : undefined}>{news}</p>}
          {fresh && u && (
            <div className="fresh">
              <p><b>DGC_RigPulse {fresh}</b><small><Parts of={[u.publishedAt && day(u.publishedAt, now), u.assetSize > 0 && formatBytes(u.assetSize), u.hasChecksums && 'Checked before it is installed']} /></small></p>
              {moving && step ? (
                <div className="job" role="status"><Spin /><p><b>{(step.message || 'Preparing update').replace(/\s*(\.{2,}|…)$/, '')}</b><small>{step.totalBytes > 0 ? `${formatBytes(step.bytesDownloaded)} of ${formatBytes(step.totalBytes)} (${step.progressPct}%)` : `${step.progressPct}%`}</small></p><span className="meter" style={{ '--part': step.progressPct / 100 } as CSSProperties} /></div>
              ) : u.canAutoInstall ? <B className="go" onClick={() => void run('install', act.installUpdate, 'Update installation failed.')} disabled={busy !== null}><Download aria-hidden />Download and install</B>
                : <p className="cmd">Run this to get it: <code>{u.installMode === 'scoop' ? 'scoop update dgc-rigpulse' : 'git pull; npm.cmd run build:exe'}</code></p>}
              {step?.phase === 'error' && step.error && !moving && <div className="note look" role="alert"><CircleAlert aria-hidden /><p>{sentence(step.error)}</p></div>}
              {notes.length > 0 && <div className="news"><h4>What is new</h4><News notes={notes} /></div>}
            </div>
          )}
          <div className="btns">
            <B onClick={() => void run('check', act.checkForUpdate, 'Failed to check for updates.')} busy={busy === 'check'} disabled={busy !== null || moving}>{busy === 'check' ? <Spin /> : <RefreshCw aria-hidden />}{busy === 'check' ? 'Checking' : 'Check for updates'}</B>
            {releases && <a className="link" href={releases} target="_blank" rel="noopener noreferrer">Releases<ArrowUpRight aria-hidden /></a>}
          </div>
          {(error || (!fresh && step?.phase === 'error' && !moving && step.error)) && (
            <div className="note look" role="alert"><CircleAlert aria-hidden /><p>{sentence(error || step!.error!)}</p></div>
          )}
          {u ? <label className="swline"><span>{AUTO}</span><Switch on={u.autoCheckUpdates} label={AUTO} busy={busy !== null || moving} onChange={(on) => void run('auto', () => act.setAutoUpdate(on), 'Failed to update preference.')} /></label>
            : <div className="swline"><span>{AUTO}</span><em>Not known yet</em></div>}
        </section>
        <section aria-label="Health report" {...about([])}>
          <h3>Health report</h3>
          <p>One summary of your hardware, drive health, battery, security checkup, system tuning, diagnostics, and drivers, to share with tech support or keep. It stays on this PC until you share it.</p>
          <button type="button" role="checkbox" aria-checked={hide} className={`tickline${hide ? ' on' : ''}`} disabled={making !== null} onClick={() => setHide(!hide)}><i>{hide && <Check aria-hidden strokeWidth={3} />}</i><span><b>Hide personal details</b><small>PC name, username, device and folder names, and network addresses</small></span></button>
          <div className="btns">
            <B onClick={() => void make('markdown')} busy={making === 'markdown'} disabled={making !== null}><Download aria-hidden />{making === 'markdown' ? 'Saving' : 'Save report'}</B>
            <B onClick={() => void make('copy')} busy={making === 'copy'} disabled={making !== null}><Copy aria-hidden />{making === 'copy' ? 'Copying' : 'Copy summary'}</B>
            <B onClick={() => void make('json')} busy={making === 'json'} disabled={making !== null}><Download aria-hidden />{making === 'json' ? 'Saving' : 'Save data (.json)'}</B>
            {report && <p className={report.wrong ? 'look' : 'good'} role={report.wrong ? 'alert' : 'status'}>{report.text}</p>}
          </div>
        </section>
        <section aria-label="Administrator" {...about([])}>
          <h3>{!profile ? 'Administrator' : profile.isAdmin ? 'Runs as administrator' : 'Runs as a standard user'}</h3>
          {!profile ? <p>Not known yet whether RigPulse runs as one.</p> : (profile.isAdmin
            ? <p>{off ? `Features for the whole PC are unlocked. Features that belong to one person are turned off ${sentence(off)}` : 'All features are unlocked, including system-wide optimizations, Windows file repairs, antivirus exclusion cleanup, driver backups, and Restore Points.'}</p>
            : <p>Most features work right now, including live monitoring, cache cleanup, security checkup, and app updates. To unlock system-wide settings, Windows file repairs, antivirus exclusion cleanup, driver backups, and Restore Points, close this window and open DGC_RigPulse.exe (right-click and choose Run as administrator).</p>)}
        </section>
      </div>
    </>
  );
});
