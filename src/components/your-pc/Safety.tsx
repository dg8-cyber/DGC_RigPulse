// Safety, design A: one page in place of Security and Safety & Updates. It opens with one answer and one main button; five
// lines below them each open a panel beside the PC. What is worth a look is orange in the PC, and pointing at anything lights
// the part it is about. What the page says is in safety-data.ts, the panels are in SafetyPanels.tsx.
import { type CSSProperties, type FocusEvent, type PointerEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Activity, AppWindow, ArrowRight, ArrowUpRight, Camera, Check, ChevronRight, CircleAlert, CircleHelp, Download, Eye, History, ListChecks, MapPin, Mic, ScanSearch, Undo2,
  type LucideIcon,
} from 'lucide-react';
import {
  type PrivacyAccessLogSnapshot,
  useConnection, useDefenderJob, useDrives, useExclusions, useFirewall, useHistory, usePersonalOffReason, useProfile, useResource, useSectionFindings, useSecurity,
  useSignals, useThreats, useUpdater, useUpdatingToVersion, useVerdict,
} from './rigBridge';
import { driveOf } from './lights';
import { type View, FALLBACK } from './scene';
import { between, ease } from './stage';
import {
  type Line, type PanelId, type Part, type PartLabel, type State,
  HOME, accessLine, addressOf, agoWithTime, answerOf, labelsOf, orangeParts, partName, partsOfCheck, placeOf, protectionsLine, rigpulseLine, scannedDrives,
  drivesWithThreat, scansLine, sentence, splitChecks, undoLine,
} from './safety-data';
import { type Shot, SPOT, SafetyScene, lightOf, onPicture, viewIn } from './safety-scene';
import { AccessPanel, B, ProtectionsPanel, RigPulsePanel, ScansPanel, UndoPanel, about, reduced, useNow, useRestorePoint, useUndoAll, useWindowsPages } from './SafetyPanels';
import './safety.css';

const MAX_CONTEXT_RETRIES = 2;

// ------------------------------------------------------------ where everything goes

interface Frame {
  narrow: boolean;
  ultra: boolean;
  /** The picture that fits the window, so that nothing is enlarged at rest. */
  shot: Shot;
  /** Pixels per unit of the picture, and the left top corner of the frame, in px. */
  u: number;
  ox: number;
  oy: number;
  /** The frame in units: 1600 x 1000, or as wide as the window and 1290 high in an ultrawide one. */
  W: number;
  H: number;
  /** The left edge of the words. */
  edge: number;
}
function frameOf(vw: number, vh: number): Frame {
  const s = Math.min(vw / 1600, vh / 1000);
  if (s < .85) return { narrow: true, ultra: false, shot: 'base', u: 1, ox: 0, oy: 0, W: vw, H: vh, edge: 0 };
  if (vw / vh > 2.4) {
    const u = vh / 1290, W = vw / u;
    return { narrow: false, ultra: true, shot: 'base-wide', u, ox: 0, oy: 0, W, H: 1290, edge: Math.max(72, (W - 2600) / 2) };
  }
  return { narrow: false, ultra: false, shot: 'base', u: s, ox: (vw - 1600 * s) / 2, oy: (vh - 1000 * s) / 2, W: 1600, H: 1000, edge: 72 };
}
/** Where the panel stands, in units. */
function panelBox(F: Frame) {
  if (F.ultra) return { x: F.W - F.edge - 860, y: 134, w: 860, h: F.H - 134 - 56 };
  return { x: 762, y: 78, w: 790, h: F.H - 78 - 40 };
}
/** The camera on the PC, in px: as in the pictures, and moved left while a panel is open. */
function viewOf(F: Frame, open: boolean): View {
  // in the ultrawide picture the PC stands around x 1813; an open panel moves it to the middle between the words and the panel
  const [s, tx, ty] = F.ultra ? [1, open ? (F.edge + 500 + panelBox(F).x) / 2 + 40 - 1813 : (F.W - 3440) / 2, 0] : open ? [1.02, -606, -18] : [1, 33, 18];
  return { s: s * F.u, tx: F.ox + tx * F.u, ty: F.oy + ty * F.u };
}

function useWindow() {
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight });
  useEffect(() => {
    const on = () => setSize({ w: innerWidth, h: innerHeight });
    addEventListener('resize', on);
    return () => removeEventListener('resize', on);
  }, []);
  return size;
}
/** The words get a little smaller when there are too many for the window, so the page never scrolls away under the PC. */
function useFit(el: RefObject<HTMLElement | null>, room: number | null, words: string) {
  useLayoutEffect(() => {
    const box = el.current;
    if (!box) return;
    let last = -1;
    const fit = () => {
      const h = box.offsetHeight;
      if (h === last || !h) return;
      let f = 1;
      box.style.setProperty('--fit', '1');
      while (room !== null && f > .7 && box.offsetHeight > room) box.style.setProperty('--fit', String(f = Math.round((f - .02) * 100) / 100));
      last = box.offsetHeight;
    };
    fit();
    // also when the letters arrive
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    return () => ro.disconnect();
  }, [el, room, words]);
}
const onHash = (on: () => void) => { addEventListener('hashchange', on); return () => removeEventListener('hashchange', on); };
const hashNow = () => location.hash;

const STATE_ICON: Record<State['icon'], LucideIcon> = { alert: CircleAlert, check: Check, question: CircleHelp, camera: Camera, microphone: Mic, location: MapPin, scan: ScanSearch, undo: Undo2, download: Download };
function StateMark({ state }: { state: State }) {
  const Icon = STATE_ICON[state.icon];
  return <span className={`state ${state.tone}`}><Icon aria-hidden />{state.text}</span>;
}

// ------------------------------------------------------------ the page

export function Safety() {
  const { w, h } = useWindow();
  const F = frameOf(w, h);
  const place = placeOf(useSyncExternalStore(onHash, hashNow));
  const panelId = place?.panel ?? null;

  const offline = useVerdict().mood === 'offline';
  const { retry } = useConnection();
  const profile = useProfile();
  const laptop = profile ? Boolean(profile.hasBattery) : null;
  const drives = useDrives();
  const signals = useSignals();
  const security = useSecurity(), threats = useThreats(), job = useDefenderJob(), firewall = useFirewall(), exclusions = useExclusions(), history = useHistory();
  // the history of camera, microphone and location belongs to one person: it is not even asked for when RigPulse runs as another
  const personalOff = usePersonalOffReason();
  const privacy = useResource<PrivacyAccessLogSnapshot>(personalOff ? null : '/api/security/privacy');
  const updater = useUpdater(), updatingTo = useUpdatingToVersion();
  const undoAll = useUndoAll(history), restore = useRestorePoint();
  const windows = useWindowsPages();
  const now = useNow(30_000);

  const checks = security.data?.checks ?? [];
  const { weak, unknown } = splitChecks(checks);
  // the orange dot in the menu counts what the checkup found
  const dot = useSectionFindings('security').reduce((n, f) => n + f.count, 0);
  const answer = answerOf({ offline, checkup: security, threats, dot });
  const scanning = !offline && Boolean(job.data?.running);

  // ------------------------------------------------------------ opening and closing
  const [marked, setMarked] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  /** For one column, where the words are gone while a panel is open: the id of what opened each one, and where the page was. */
  const openers = useRef<Partial<Record<PanelId, { id: string; y: number }>>>({});
  const open = (by: string, panel: PanelId, tab?: string, mark: string | null = null) => {
    const from = document.activeElement;
    if (!(from instanceof HTMLElement && from.closest('.panel'))) opener.current = from instanceof HTMLElement && from !== document.body ? from : null;
    openers.current[panel] = { id: by, y: (panelId && openers.current[panelId]?.y) ?? scrollY };
    setMarked(mark);
    location.hash = addressOf(panel, tab);
  };
  const close = useCallback(() => { location.hash = HOME; }, []);

  // Esc closes the panel
  useEffect(() => {
    if (!panelId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) close(); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [panelId, close]);

  // the keyboard goes into a panel when it opens, and back to what opened it when it closes
  const panelHead = useRef<HTMLHeadingElement>(null);
  const h1 = useRef<HTMLHeadingElement>(null);
  const was = useRef(panelId);
  useEffect(() => {
    const closed = was.current;
    if (panelId === closed) return;
    was.current = panelId;
    if (F.narrow) scrollTo({ top: 0 });
    if (panelId) { panelHead.current?.focus({ preventScroll: true }); return; }
    // the labels at the PC are drawn anew when a panel closes, so the one that opened it is found by its id. In one column the words are too
    const from = opener.current, before = F.narrow && closed ? openers.current[closed] : undefined;
    const to = F.narrow ? before && document.getElementById(before.id) : from?.isConnected ? from : from?.id && document.getElementById(from.id);
    (to || h1.current)?.focus({ preventScroll: true });
    if (before && to) {
      // the page is where it was, and no further from there than it takes to see the button with some air around it
      scrollTo({ top: before.y });
      const r = to.getBoundingClientRect(), air = 16;
      scrollBy({ top: Math.min(0, r.top - air) + Math.max(0, r.bottom + air - innerHeight) });
    }
    openers.current = {};
    setMarked(null);
  }, [panelId, F.narrow]);

  // ------------------------------------------------------------ pointing: the part something is about lights up at once
  const [hover, setHover] = useState<string | null>(null), [focus, setFocus] = useState<string | null>(null), [keys, setKeys] = useState(false);
  const [onPc, setOnPc] = useState<Part | null>(null);
  const partsAt = (t: EventTarget) => (t instanceof Element ? t.closest<HTMLElement>('[data-parts]')?.dataset.parts ?? null : null);
  const pointing = {
    onPointerOver: (e: PointerEvent) => setHover(partsAt(e.target)),
    onPointerMove: (e: PointerEvent) => { if (keys && (e.movementX || e.movementY)) setKeys(false); },
    onPointerLeave: () => setHover(null),
    onFocus: (e: FocusEvent) => { if (e.target.matches(':focus-visible')) { setKeys(true); setFocus(partsAt(e.target)); } },
    onBlur: () => setFocus(null),
  };
  const at = keys ? focus : onPc ?? hover;
  const pointed = at ? at.split(' ') as Part[] : null;

  // ------------------------------------------------------------ the light of the PC
  const partsOf = (list: typeof checks) => [...new Set(list.flatMap((c) => partsOfCheck(c.id, drives)))];
  const orange = orangeParts(checks, threats.data, drives), all = scannedDrives(drives);
  const load = (id: string) => signals.find((s) => s.id === id)?.load ?? null;
  const inProtections = panelId === 'protections' && weak.length > 0;
  const scanned = scanning ? all : [];
  const light = lightOf({
    numbers: { cpu: load('cpu'), memory: load('memory'), gpu: load('gpu'), driveC: driveOf('driveC', drives)?.usedPct ?? null, driveD: driveOf('driveD', drives)?.usedPct ?? null },
    orange, offline,
    hover: pointed ? [...pointed, ...scanned] : inProtections ? [...partsOf(weak), ...scanned] : scanned,
    dim: pointed?.length ? 1 : inProtections ? .7 : .55,
  });

  // ------------------------------------------------------------ the PC
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<SafetyScene | null>(null);
  const [broken, setBroken] = useState(false);
  const [gen, setGen] = useState(0);
  const [seq, setSeq] = useState(0);
  const lost = useRef(0);
  const lightNow = useRef(light);
  lightNow.current = light;
  const showPc = !laptop;
  const viewNow = useRef<View | null>(null);
  const flight = useRef(0);
  useEffect(() => {
    if (!showPc || broken || !canvas.current) return;
    let alive = true;
    try {
      const sc = new SafetyScene(canvas.current);
      scene.current = sc;
      // a lost graphics context gets a fresh canvas twice, then the still picture
      sc.onLost = () => {
        if (!alive) return;
        lost.current += 1;
        if (lost.current > MAX_CONTEXT_RETRIES) setBroken(true); else setGen((g) => g + 1);
      };
      sc.resize();
      sc.setLook(lightNow.current);
      setSeq((n) => n + 1);
    } catch {
      setBroken(true);
    }
    return () => {
      alive = false;
      cancelAnimationFrame(flight.current);
      scene.current?.destroy();
      scene.current = null;
      viewNow.current = null;
    };
  }, [showPc, broken, F.narrow, gen]);
  useEffect(() => {
    let alive = true;
    void scene.current?.use(F.shot).then((ok) => { if (alive && !ok) setBroken(true); });
    return () => { alive = false; };
  }, [F.shot, seq]);
  // in the one-column page the PC stands in a box, which stays when the still picture takes the place of the canvas
  const artbox = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const room = artbox.current;
    const ro = new ResizeObserver(() => { if (room) setBox({ w: room.clientWidth, h: room.clientHeight }); scene.current?.resize(); });
    for (const el of [canvas.current, room]) if (el) ro.observe(el);
    return () => ro.disconnect();
  }, [showPc, broken, F.narrow, gen]);

  const target: View = F.narrow
    ? (() => { const bw = box?.w ?? 1, bh = box?.h ?? 1, s = Math.min(bw / 760, bh / 770); return { s, tx: bw / 2 - 955 * s, ty: bh / 2 - 545 * s }; })()
    : viewOf(F, panelId !== null);
  useEffect(() => {
    scene.current?.setLook(light);
    scene.current?.setFloor(!F.narrow);
  });

  // the PC moves aside when a panel opens, and back when it closes
  const [flying, setFlying] = useState(false);
  const isOpen = panelId !== null;
  const last = useRef(isOpen);
  useEffect(() => {
    const sc = scene.current;
    if (!sc) return;
    const from = viewNow.current, to = target, moved = last.current !== isOpen;
    last.current = isOpen;
    cancelAnimationFrame(flight.current);
    if (!from || !moved || F.narrow || reduced()) { viewNow.current = to; sc.setView(to); setFlying(false); return; }
    const t0 = performance.now(), focusOn = onPicture(F.shot, SPOT.driveC);
    setFlying(true);
    const tick = (time: number) => {
      const t = Math.min(1, (time - t0) / 450), v = between(from, to, focusOn, ease(t));
      viewNow.current = v;
      sc.setView(v);
      if (t < 1) flight.current = requestAnimationFrame(tick); else setFlying(false);
    };
    flight.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(flight.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, target.s, target.tx, target.ty, seq]);

  // ------------------------------------------------------------ what the page says
  const lineError = (r: { data?: unknown; error?: string }) => (r.error && !r.data ? sentence(r.error) : '');
  const line = (l: Line, ...sources: Array<{ data?: unknown; error?: string }>): Line => (offline ? { state: null, text: '' } : { state: l.state, text: l.text || sources.map(lineError).find(Boolean) || '' });
  const rows: Array<{ id: PanelId; icon: LucideIcon; name: string; line: Line; button: string; parts: Part[] }> = [
    { id: 'protections', icon: ListChecks, name: 'Protections', button: 'See all', parts: partsOf(weak.length ? weak : unknown.length ? unknown : checks), line: line(protectionsLine(checks), security) },
    { id: 'scans', icon: ScanSearch, name: 'Virus scans', button: 'Open', parts: all, line: line(scansLine({ threats, exclusions: exclusions.data, job: job.data, now }), threats) },
    { id: 'access', icon: AppWindow, name: 'Apps with access', button: 'Review', parts: ['network'], line: line(accessLine(privacy.data, firewall.data), privacy, firewall) },
    { id: 'undo', icon: History, name: 'Undo', button: 'Choose', parts: ['driveC'], line: line(undoLine(history.data?.entries, undoAll.progress, now), history) },
    { id: 'rigpulse', icon: Activity, name: 'RigPulse', button: 'Open', parts: ['driveC'], line: line(rigpulseLine(updater, updater?.currentVersion ?? __APP_VERSION__, profile?.isAdmin ?? null, updatingTo)) },
  ];
  const act = () => {
    if (answer.button?.does === 'retry') retry();
    else if (answer.button?.does === 'again') security.reload();
    else if (answer.button?.does === 'threats') open('sf-go', 'scans', 'finds');
    else open('sf-go', 'protections');
  };
  const actParts = answer.button?.does === 'threats' ? (orange.length ? drivesWithThreat(threats.data, drives) : all) : answer.button?.does === 'protections' ? rows[0].parts : [];
  const sources = useRef([security]);
  sources.current = [security, threats, firewall, exclusions, privacy] as unknown as Array<typeof security>;
  const again = useCallback(() => { for (const r of sources.current) if (!r.loading) r.reload(); }, []);

  const px = (x: number) => F.ox + x * F.u, py = (y: number) => F.oy + y * F.u;
  const introTop = F.ultra ? 134 : 132;
  // the panel takes the place of the words, except where there is room for both: an ultrawide window, or no PC to show
  const hideIntro = !F.narrow && !F.ultra && isOpen && showPc;
  const introbox = useRef<HTMLDivElement>(null);
  useFit(introbox, F.narrow || hideIntro ? null : h - py(introTop) - 14 * F.u, [answer.title, answer.lead, answer.dot, ...rows.map((r) => `${r.line.state?.text} ${r.line.text}`)].join('|'));

  // ------------------------------------------------------------ the parts that are named beside the PC
  const labels = offline ? [] : labelsOf(checks, threats.data, drives, laptop);
  const openLabel = (l: PartLabel) => (l.opens === 'threats' ? open(`sf-label-${l.part}`, 'scans', 'finds') : open(`sf-label-${l.part}`, 'protections', undefined, l.opens));
  const spot = (part: Part): [number, number] => { const [x, y] = onPicture(F.shot, SPOT[part]); return [target.s * x + target.tx, target.s * y + target.ty]; };
  const drawn = showPc && !F.narrow;
  const labelAt = (l: PartLabel): [number, number] => [px(F.ultra ? 2331 + (F.W - 3440) / 2 : 1356), spot(l.part)[1] + (l.part === 'board' ? -66 : 84) * F.u];
  const side = labels.map((l) => (
    <button key={l.part} id={`sf-label-${l.part}`} type="button" className={`side${l.look ? ' look' : ''}${pointed?.includes(l.part) ? ' on' : ''}`} onClick={() => openLabel(l)} {...about([l.part])}
      style={drawn ? { left: labelAt(l)[0], top: labelAt(l)[1] } : undefined}>
      <span className="eyebrow">{l.eyebrow}</span>
      <strong>{l.strong}</strong>
      {l.small && <small>{l.small}</small>}
    </button>
  ));
  const sides = isOpen || !side.length ? null : drawn ? side : <div className="sides">{side}</div>;

  // ------------------------------------------------------------ the words
  const intro = (
    <section className={`intro${answer.kind === 'checking' ? ' checking' : ''}`} aria-labelledby="sf-h1" inert={hideIntro ? true : undefined} hidden={hideIntro}>
      <h1 id="sf-h1" ref={h1} tabIndex={-1}>{answer.title}</h1>
      <p className="lead" role="status">{answer.lead}</p>
      {answer.dot && <p className="dotline"><i aria-hidden />{answer.dot}</p>}
      {answer.button && (
        <div className="acts">
          <B id="sf-go" className={`big${answer.button.quiet ? '' : ' go'}`} onClick={act} busy={answer.button.does === 'again' && security.loading} {...about(actParts)}>{answer.button.label}{(answer.button.does === 'protections' || answer.button.does === 'threats') && <ArrowRight aria-hidden />}</B>
          {(answer.button.does === 'protections' || answer.button.does === 'threats') && <span className="state soft"><Eye aria-hidden />Changes nothing</span>}
        </div>
      )}
      <div className="rowbox">
        <ul className="rows" aria-label="What this page does">
          {rows.map((r) => (
            <li key={r.id} className={panelId === r.id ? 'on' : undefined} {...about(r.parts)}>
              <r.icon className="ri" aria-hidden />
              <div><h2>{r.name}{r.line.state && <StateMark state={r.line.state} />}</h2>{!offline && <p>{r.line.text}</p>}</div>
              <B id={`sf-open-${r.id}`} className={`sm${panelId === r.id ? ' go' : ''}`} aria-expanded={panelId === r.id} aria-controls="sf-panel" aria-label={`${r.button}: ${r.name}`} onClick={() => (panelId === r.id ? close() : open(`sf-open-${r.id}`, r.id))}>{r.button}<ChevronRight aria-hidden /></B>
            </li>
          ))}
        </ul>
        {!drawn && !F.narrow && sides}
      </div>
      {security.data && !offline && (
        <div className="foot">
          <p role="status">{security.loading ? 'Checking again now' : `Checked ${agoWithTime(security.data.scannedAt, now) ?? 'just now'}`}</p>
          <button type="button" className="link" onClick={again} disabled={security.loading}>Check again</button>
          <button type="button" className="link" onClick={() => void windows.open('windows-security')}>Windows Security<ArrowUpRight aria-hidden /></button>
          {security.error && !security.loading && <p className="wrong" role="alert">Could not check again. {sentence(security.error)}</p>}
          {windows.said && <p className={windows.said.wrong ? 'wrong' : ''} role={windows.said.wrong ? 'alert' : 'status'}>{windows.said.text}</p>}
        </div>
      )}
    </section>
  );

  // ------------------------------------------------------------ the marks on the PC
  // at rest the two labels hang on a line; a small label names any other part that is pointed at, on its left (the mainboard's on
  // its right)
  const names: Array<{ part: Part; value: string | null; look: boolean }> = [];
  if (panelId === 'protections') for (const l of labels) if (l.look) names.push({ part: l.part, value: l.pin, look: true });
  for (const part of pointed ?? []) if (part in SPOT && !(isOpen ? names : labels).some((n) => n.part === part)) names.push({ part, value: null, look: false });
  const wire = (l: PartLabel) => {
    const [x0, y0] = spot(l.part), [x, y] = labelAt(l), x1 = x - 16 * F.u, y1 = y + 10 * F.u, mx = (x0 + 12 * F.u + x1) / 2;
    return `M${x0 + 12 * F.u} ${y0}C${mx} ${y0} ${mx} ${y1} ${x1} ${y1}`;
  };
  const marks = drawn && !flying && (
    <>
      {!isOpen && <svg className="wires" aria-hidden>{labels.map((l) => <path key={l.part} className={l.look ? 'look' : ''} d={wire(l)} />)}</svg>}
      {!isOpen && labels.map((l) => <div key={l.part} className={`dot${l.look ? ' look' : ''}`} style={{ left: spot(l.part)[0], top: spot(l.part)[1] }} aria-hidden />)}
      {names.map((n) => (
        <div key={n.part} className={`tag${n.part === 'board' ? ' right' : ''}${n.look ? ' look' : ''}${pointed?.includes(n.part) ? ' on' : ''}`} style={{ left: spot(n.part)[0], top: spot(n.part)[1] }} aria-hidden>
          <i /><span>{partName(n.part, drives)}{n.value && <b>{n.value}</b>}</span>
        </div>
      ))}
    </>
  );

  // the PC itself: pointing at drive C: or the mainboard does what their labels do
  const labelUnder = (e: PointerEvent<HTMLCanvasElement> | React.MouseEvent<HTMLCanvasElement>): PartLabel | null => {
    const sc = scene.current, v = sc?.getView();
    if (!sc || !v || flying || (isOpen && panelId !== 'protections')) return null;
    const r = e.currentTarget.getBoundingClientRect(), n = sc.partAt((e.clientX - r.left - v.tx) / v.s, (e.clientY - r.top - v.ty) / v.s);
    return labels.find((l) => l.part === (n === 6 ? 'board' : n === 3 ? 'driveC' : null)) ?? null;
  };
  const art = showPc && !broken && (
    <canvas key={gen} ref={canvas} className="art" aria-hidden style={onPc ? { cursor: 'pointer' } : undefined}
      onPointerMove={(e) => setOnPc(labelUnder(e)?.part ?? null)} onPointerLeave={() => setOnPc(null)} onClick={(e) => { const l = labelUnder(e); if (l) openLabel(l); }} />
  );
  // the still picture is the smaller one of the two, from the same camera
  const still = viewIn(target, F.shot, 'base');
  const fallback = showPc && broken && <img src={FALLBACK} alt="" className="art fallback" style={{ left: still.tx, top: still.ty, width: 1600 * still.s, height: 1000 * still.s }} />;

  // ------------------------------------------------------------ the panel
  let panel: ReactNode = null;
  if (place) {
    const D = panelBox(F), p = { main: F.narrow || hideIntro, headRef: panelHead, onClose: close, tab: place.tab, narrow: F.narrow, drives };
    const onPart = onPc && labels.find((l) => l.part === onPc)?.opens;
    panel = (
      <aside key={place.panel} id="sf-panel" className={`panel p-${place.panel}`} aria-label={rows.find((r) => r.id === place.panel)!.name}
        style={F.narrow ? undefined : { left: px(D.x), top: py(D.y), width: D.w * F.u, maxHeight: D.h * F.u }}>
        {place.panel === 'protections' ? <ProtectionsPanel {...p} marked={onPart ?? marked} onCheck={again} />
          : place.panel === 'scans' ? <ScansPanel {...p} />
            : place.panel === 'access' ? <AccessPanel {...p} />
              : place.panel === 'undo' ? <UndoPanel {...p} undoAll={undoAll} restore={restore} />
                : <RigPulsePanel {...p} />}
      </aside>
    );
  }

  const style = { '--u': F.u } as CSSProperties;
  if (F.narrow) {
    return (
      <main className="sf narrow-sf" style={style} {...pointing}>
        {panel ?? intro}
        {showPc && (
          <div className="artbox" ref={artbox}>
            {art}{fallback}
            {isOpen && pointed && pointed.length > 0 && <p className="tag static" aria-hidden>{pointed.map((part) => partName(part, drives)).join(', ')}</p>}
          </div>
        )}
        {sides}
      </main>
    );
  }
  return (
    <main className={`sf wide-sf${F.ultra ? ' ultra' : ''}`} style={style} {...pointing}>
      {art}{fallback}
      {marks}
      <div className="introbox" ref={introbox} style={{ left: px(F.edge), top: py(introTop) }}>{intro}</div>
      {drawn && sides}
      {panel}
    </main>
  );
}
