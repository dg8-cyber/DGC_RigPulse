// Clean & Tune, design A: "One answer". One page in place of Cleaner and Optimizer. What can go is the headline, with one
// button; four lines below it each open a panel beside the PC. Ticked junk shows on drive C: in the PC at once.
import { type CSSProperties, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUp, Check, File as FileIcon, ChevronLeft, ChevronRight, CircleAlert, Download, ExternalLink, Eye, Folder, FolderOpen, HardDrive, Minus, Power, Settings2, Shield,
  Trash2, TriangleAlert, Undo2, Upload, X, type LucideIcon,
} from 'lucide-react';
import {
  type CleanerTarget, type Drive, type OptimizerPreset, type ScheduledTaskItem, type StartupItem, type ThirdPartyServiceItem, type Undoable,
  act, countInWords, formatBytes, needsConfirm, useAdmin, useConnection, useDrives, useFolder, useHardware, useJunk, usePowerPlans, usePresets,
  useProfile, useRoute, useServices, useSignals, useSlow, useStartup, useStorage, useTasks, useTweaks, useVerdict,
} from './rigBridge';
import { driveOf, lightsFor } from './lights';
import { PAGE as SAFETY_PAGE } from './safety-data';
import { FALLBACK, Scene, type View } from './scene';
import { PLACES, between, ease } from './stage';
import './clean-tune.css';

type Drawer = 'junk' | 'folders' | 'settings' | 'runs';
const NAME = 'Clean & Tune';
const MAX_CONTEXT_RETRIES = 2;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// a terabyte always gets a decimal: 1.8 TB, never a rounded 2 TB
const GB = (b: number, d = 0) => formatBytes(b, b >= 1023.5 * 1024 ** 3 ? Math.max(d, 1) : d);
/** "3.7 of 5.8 GB", or "512 MB of 5.8 GB" when the units differ. */
const partOf = (part: number, whole: number) => {
  const [a, ua] = formatBytes(part, 1).split(' '), b = formatBytes(whole, 1);
  return ua === b.split(' ')[1] ? `${a} of ${b}` : `${a} ${ua} of ${b}`;
};
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const when = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
};

/** Which panel each address opens. Cleaner and Optimizer both land here. */
export function drawerOf(section: string, tab: string | undefined): Drawer | null {
  if (section === 'optimizer') return tab === 'startup' || tab === 'tasks' || tab === 'services' ? 'runs' : 'settings';
  return tab === 'caches' ? 'junk' : tab === 'storage' ? 'folders' : null;
}

// ------------------------------------------------------------ where everything goes

interface Frame {
  narrow: boolean;
  ultra: boolean;
  /** Pixels per unit of the picture, and the picture's left top corner, in px. */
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
  if (s < .85) return { narrow: true, ultra: false, u: 1, ox: 0, oy: 0, W: vw, H: vh, edge: 0 };
  // as on Hardware: only a truly wide window gets the ultrawide picture; just past 2:1 the words line up with the Overview
  if (vw / vh > 2.4) {
    const u = vh / 1290, W = vw / u;
    return { narrow: false, ultra: true, u, ox: 0, oy: 0, W, H: 1290, edge: Math.max(72, (W - 2600) / 2) };
  }
  return { narrow: false, ultra: false, u: s, ox: (vw - 1600 * s) / 2, oy: (vh - 1000 * s) / 2, W: 1600, H: 1000, edge: 72 };
}
/** Where the panel stands, in units. */
function drawerBox(F: Frame) {
  if (F.ultra) { const w = 860; return { x: F.W - F.edge - w, y: 150, w, h: F.H - 150 - 56 }; }
  const w = 790; return { x: F.W - 48 - w, y: 104, w, h: F.H - 104 - 40 };
}
/** The camera on the PC, in units of the frame: as the picture has it, and moved left while a panel is open. */
function viewOf(F: Frame, open: boolean): View {
  let s: number, tx: number, ty: number;
  if (F.ultra) {
    s = 1.29;
    const cx = open ? (F.edge + 500 + drawerBox(F).x) / 2 + 40 : F.W * .53;
    tx = cx - s * 952; ty = open ? 18 : 70 + (s - 1) * -40;
  } else if (open) {
    s = 1.02; tx = drawerBox(F).x / 2 + 10 - s * 952; ty = -10;
  } else {
    s = 1; tx = 985 - 952; ty = 20;
  }
  return { s: s * F.u, tx: F.ox + tx * F.u, ty: F.oy + ty * F.u };
}

/** Brings a part of a panel into sight by scrolling the panel only: never the page, which would slide under the header. */
function reveal(el: HTMLElement | null, where: 'start' | 'nearest', instant = false) {
  if (!el) return;
  const behavior: ScrollBehavior = instant || reduced() ? 'auto' : 'smooth';
  const box = el.closest<HTMLElement>('.wide-ct .panel');
  if (!box) { el.scrollIntoView({ block: where, behavior }); return; }
  const b = box.getBoundingClientRect(), r = el.getBoundingClientRect(), pad = 16;
  // a bar that stays at the top of the panel (the jumps in Runs by itself) covers what lands under it, wherever it sits now
  const bar = box.querySelector<HTMLElement>('.jumps');
  const d = where === 'start' ? r.top - b.top - (bar && !bar.contains(el) ? bar.offsetHeight : 0) - pad : r.bottom > b.bottom - pad ? Math.min(r.bottom - b.bottom + pad, r.top - b.top - pad) : r.top < b.top + pad ? r.top - b.top - pad : 0;
  if (d) box.scrollTo({ top: box.scrollTop + d, behavior });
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

// ------------------------------------------------------------ junk files

const GROUPS: Array<[CleanerTarget['category'], string]> = [['system', 'Windows'], ['gpu', 'Graphics cache'], ['browser', 'Browsers'], ['dev', 'Developer tools']];
const isHere = (t: CleanerTarget) => t.exists && t.bytes > 0;
/** Why a kind can't be cleaned now, or null. */
const lockOf = (t: CleanerTarget, admin: boolean) =>
  t.blockedReason ?? (t.ok === false ? 'RigPulse could not read it.' : t.requiresAdmin && !admin ? 'Start RigPulse as administrator to clean it.' : null);
/** What goes when nobody chooses: never what should be looked at first (the Recycle Bin). */
const goesFirst = (t: CleanerTarget, admin: boolean) => isHere(t) && t.risk === 'safe' && !lockOf(t, admin);
/** Matches a target to a drive; Recycle Bin uses Shell:RecycleBin on the real server and maps to Drive C:. */
export const onDrive = (t: CleanerTarget, drive: string) => {
  const prefix = drive.toUpperCase();
  if (t.id === 'recycle-bin' && prefix.startsWith('C:')) return true;
  return t.paths.length > 0 && t.paths.every((p) => p.toUpperCase().startsWith(prefix));
};

interface Clean { totalBytesFreed: number; totalFilesDeleted: number; totalSkipped: number; outcomes: Array<{ id: string; name: string; ok: boolean; bytesFreed: number; skipped: number; error?: string | null }> }
type Step = 'pick' | 'ask' | 'busy';

// ------------------------------------------------------------ the page

export function CleanTune() {
  const { section, tab, go } = useRoute();
  const drawer = drawerOf(section, tab);
  const { w, h } = useWindow();
  const F = frameOf(w, h);
  const verdict = useVerdict();
  const { retry } = useConnection();
  const drives = useDrives();
  const signals = useSignals();
  const slow = useSlow();
  const admin = useAdmin();
  const laptop = Boolean(useProfile()?.hasBattery);
  const models = useHardware().data?.storage.map((d) => d.model) ?? [];
  const junk = useJunk();
  const storage = useStorage();
  const tweaks = useTweaks();
  const plans = usePowerPlans();
  const presets = usePresets();
  const startup = useStartup();
  const tasks = useTasks();
  const services = useServices();
  const offline = verdict.mood === 'offline';

  // ticks: what someone chose, over what goes by default
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [step, setStep] = useState<Step>('pick');
  // Snapshot of exact target IDs confirmed for permanent delete so a background rescan can never sneak in unticked kinds.
  const [askIds, setAskIds] = useState<string[] | null>(null);
  const [result, setResult] = useState<Clean | string | null>(null);
  const targets = junk.data?.targets ?? [];
  const ticked = (t: CleanerTarget) => isHere(t) && !lockOf(t, admin) && (picked[t.id] ?? goesFirst(t, admin));
  const canGo = targets.filter((t) => goesFirst(t, admin));
  const canGoBytes = canGo.reduce((a, t) => a + t.bytes, 0);
  const bin = targets.find((t) => isHere(t) && t.risk !== 'safe');
  const tickedList = targets.filter(ticked);
  const tickedBytes = tickedList.reduce((a, t) => a + t.bytes, 0);
  const askTargets = askIds ? targets.filter((t) => isHere(t) && !lockOf(t, admin) && askIds.includes(t.id)) : tickedList;
  const askBytes = askTargets.reduce((a, t) => a + t.bytes, 0);

  // If every item is unticked (or vanishes) while the confirm prompt is open, return to picking instead of showing "Delete 0 B for good?"
  // Also close an open confirm prompt if the user leaves the junk panel via browser Back/Forward.
  useEffect(() => {
    if (step === 'ask' && (askTargets.length === 0 || drawer !== 'junk')) {
      setStep('pick');
      setAskIds(null);
    }
  }, [step, askTargets.length, drawer]);

  // drive C: as it is, and as it would be with what is ticked gone
  const c = driveOf('driveC', drives);
  const cTicked = c ? tickedList.filter((t) => onDrive(t, c.drive)).reduce((a, t) => a + t.bytes, 0) : 0;
  const preview = drawer === 'junk' && c && cTicked > 0 && step !== 'busy';
  const after = c ? Math.min(c.totalBytes, c.freeBytes + (preview ? cTicked : 0)) : 0;
  const full = (free: number) => (c && c.totalBytes > 0 ? free / c.totalBytes < .2 : false);
  const cDrives: Drive[] = preview && c && c.totalBytes > 0
    ? drives.map((d) => (d === c ? { ...d, freeBytes: after, usedPct: (1 - after / d.totalBytes) * 100, freePct: after / d.totalBytes * 100 } : d))
    : drives;
  const cFindings = preview && c && !full(after) ? verdict.findings.filter((f) => f.id !== `space:${c.drive}`) : verdict.findings;
  const look = lightsFor({ signals, drives: cDrives, findings: cFindings, offline, checked: verdict.progress.total ? verdict.progress.done / verdict.progress.total : 1, slow, hover: null, models });
  const cLook = Boolean(c && verdict.findings.some((f) => f.id === `space:${c.drive}`));
  const afterLook = preview ? full(after) : cLook;
  // the panel keeps saying what the ticked kinds free while they are being deleted; the PC waits for the result
  const panelAfter = c ? Math.min(c.totalBytes, c.freeBytes + cTicked) : 0;

  // On a background rescan, prune only targets that disappeared or became locked — never wipe active user tick/untick choices.
  useEffect(() => {
    if (!junk.data) return;
    const active = new Set(junk.data.targets.filter((t) => isHere(t) && !lockOf(t, admin)).map((t) => t.id));
    setPicked((prev) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const [id, val] of Object.entries(prev)) {
        if (active.has(id)) next[id] = val;
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [junk.data?.scannedAt, admin]);

  const open = (d: Drawer | null, ask = false) => {
    // the second step belongs to the junk panel: it is asked again each time
    if (step !== 'busy') {
      if (d === 'junk' && ask) {
        // "Free up X GB" on landing confirms the exact default-safe set shown on that button
        setPicked({});
        setAskIds(canGo.map((t) => t.id));
        setStep('ask');
      } else {
        setAskIds(null);
        setStep('pick');
      }
    }
    if (ask) setResult(null);
    if (!d) go('cleaner');
    else if (d === 'junk') go('cleaner', 'caches');
    else if (d === 'folders') go('cleaner', 'storage');
    else if (d === 'settings') go('optimizer', 'tweaks');
    else go('optimizer', 'startup');
  };
  const clean = async () => {
    const toDelete = askTargets.map((t) => t.id);
    if (toDelete.length === 0) {
      setAskIds(null);
      setStep('pick');
      return;
    }
    setStep('busy');
    try {
      const r = await act.clean(toDelete);
      setResult(r);
    } catch (e) {
      setResult(errText(e));
    }
    setPicked({});
    setAskIds(null);
    setStep('pick');
  };

  // Esc closes the panel
  const drawerRef = useRef(drawer);
  drawerRef.current = drawer;
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drawerRef.current && !document.querySelector('dialog[open]')) {
        openRef.current(null);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  // the keyboard goes into a panel when it opens, and back to what opened it when it closes
  const opener = useRef<HTMLElement | null>(null);
  const panelHead = useRef<HTMLHeadingElement>(null);
  const h1 = useRef<HTMLHeadingElement>(null);
  const was = useRef<Drawer | null>(drawer);
  useEffect(() => {
    if (drawer && drawer !== was.current) panelHead.current?.focus({ preventScroll: true });
    if (!drawer && was.current) (opener.current?.isConnected ? opener.current : h1.current)?.focus({ preventScroll: true });
    was.current = drawer;
  }, [drawer]);
  const remember = () => { if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement; };

  // ------------------------------------------------------------ the PC
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene | null>(null);
  const [broken, setBroken] = useState(false);
  const [gen, setGen] = useState(0);
  const [seq, setSeq] = useState(0);
  const lostCountRef = useRef(0);
  const lookRef = useRef(look);
  lookRef.current = look;
  const showPc = !laptop;
  useEffect(() => {
    if (!showPc || broken || !canvas.current) return;
    let alive = true;
    try {
      const sc = new Scene(canvas.current);
      scene.current = sc;
      sc.onLost = () => {
        if (!alive) return;
        lostCountRef.current += 1;
        if (lostCountRef.current > MAX_CONTEXT_RETRIES) setBroken(true);
        else setGen((g) => g + 1);
      };
      sc.resize();
      sc.setLook(lookRef.current);
      sc.ready.catch(() => { if (alive) setBroken(true); });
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPc, broken, F.narrow, gen]);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { setBox({ w: el.clientWidth, h: el.clientHeight }); scene.current?.resize(); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [showPc, broken, F.narrow, gen]);

  const target: View = F.narrow
    ? (() => { const bw = box?.w ?? 1, bh = box?.h ?? 1, s = Math.min(bw / 760, bh / 770); return { s, tx: bw / 2 - 955 * s, ty: bh / 2 - 545 * s }; })()
    : viewOf(F, drawer !== null);
  useEffect(() => {
    scene.current?.setLook(look);
    scene.current?.setFloor(!F.narrow);
  }, [look, F.narrow, seq]);

  // the PC moves aside when a panel opens, and back when it closes
  const viewNow = useRef<View | null>(null);
  const flight = useRef(0);
  const [flying, setFlying] = useState(false);
  const openKey = `${drawer !== null}`;
  const lastOpen = useRef(openKey);
  useEffect(() => {
    const sc = scene.current;
    if (!sc) return;
    const from = viewNow.current, to = target;
    const moved = lastOpen.current !== openKey;
    lastOpen.current = openKey;
    cancelAnimationFrame(flight.current);
    if (!from || !moved || F.narrow || reduced()) { viewNow.current = to; sc.setView(to); setFlying(false); return; }
    const t0 = performance.now(), ms = 450;
    setFlying(true);
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      const v = between(from, to, PLACES.driveC.focus, ease(t));
      viewNow.current = v;
      sc.setView(v);
      if (t < 1) flight.current = requestAnimationFrame(tick); else setFlying(false);
    };
    flight.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(flight.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey, target.s, target.tx, target.ty, seq]);

  // ------------------------------------------------------------ what the opening lines say
  const tw = tweaks.data?.tweaks ?? [];
  const twSup = tw.filter((t) => t.supported), twOn = twSup.filter((t) => t.isOptimized).length;
  const plan = plans.data?.plans.find((p) => p.active)?.name;
  const ready = (presets.data?.presets ?? []).filter((p) => !p.isCustom).length;
  const st = startup.data?.items ?? [], tk = tasks.data?.tasks ?? [], sv = services.data?.services ?? [];
  const cRoot = storage.data?.drives.find((d) => c && d.drive.toUpperCase().startsWith(c.drive.slice(0, 2).toUpperCase()))?.rootPath ?? (c ? `${c.drive.slice(0, 2)}\\` : null);
  const top = useFolder(cRoot);
  const top3 = (top.data?.children ?? []).filter((x) => x.kind === 'directory').sort((a, b) => b.bytes - a.bytes).slice(0, 3);

  const kind = (k: 'gone' | 'show' | 'undo') => (k === 'gone'
    ? <span className="kind gone"><CircleAlert aria-hidden />Deleted for good</span>
    : k === 'undo' ? <span className="kind undo"><Undo2 aria-hidden />Can be undone</span>
      : <span className="kind show"><Eye aria-hidden />Changes nothing</span>);
  const kindsHere = canGo.length;
  const rows: Array<{ id: Drawer; icon: LucideIcon; name: string; kind: 'gone' | 'show' | 'undo'; text: string; button: string }> = [
    { id: 'junk', icon: Trash2, name: 'Junk files', kind: 'gone', button: 'Choose',
      text: junk.data ? `${canGoBytes > 0 ? `${GB(canGoBytes, 1)} in ${plural(kindsHere, 'kind')}.` : 'Nothing to clean now.'}${bin ? ` Recycle Bin, ${GB(bin.bytes, 1)}: look first.` : ''}` : offline ? '' : junk.error ?? 'Looking for junk files…' },
    { id: 'folders', icon: Folder, name: 'Big folders', kind: 'show', button: 'Look inside',
      text: top3.length ? `${top3.map((x) => `${x.name} ${GB(x.bytes)}`).join(', ')}.` : offline ? '' : top.error ?? storage.error ?? 'Measuring the folders on drive C:…' },
    { id: 'settings', icon: Settings2, name: 'Windows settings', kind: 'undo', button: 'Change',
      text: tweaks.data ? `${twOn} of ${twSup.length} on.${plan ? ` Power plan ${plan}.` : ''}${ready ? ` ${countInWords(ready).replace(/^./, (x) => x.toUpperCase())} ${ready === 1 ? 'profile' : 'profiles'} to pick from.` : ''}` : offline ? '' : tweaks.error ?? 'Reading the settings…' },
    { id: 'runs', icon: Power, name: 'Runs by itself', kind: 'undo', button: 'Review',
      text: startup.data || tasks.data || services.data
        ? [startup.data && `${st.filter((s) => s.enabled).length} of ${plural(st.length, 'startup app')}`, tasks.data && `${tk.filter((t) => t.enabled).length} of ${plural(tk.length, 'task')}`, services.data && `${plural(sv.filter((s) => s.startType === 'Automatic').length, 'service')} on automatic`].filter(Boolean).join(', ') + '.'
        : offline ? '' : startup.error ?? 'Reading what starts with Windows…' },
  ];

  const cFree = c?.freeBytes ?? 0;
  const lead = !c ? (offline ? 'RigPulse cannot reach your PC right now.' : 'Reading drive C:…')
    : `Drive ${c.drive} ${cLook ? 'is getting full' : 'has room'}: ${GB(cFree)} of ${GB(c.totalBytes)} left. What can go: temporary files and app caches, never your own files.`;
  const headline = !junk.data ? (junk.error ? 'Junk files could not be read.' : 'Looking for what can go.') : canGoBytes > 0 ? `${GB(canGoBytes, 1)} can go.` : 'Nothing to clean now.';

  // the panel takes the place of the words, except where there is room for both: an ultrawide window, or no PC to show
  const hideIntro = !F.narrow && !F.ultra && drawer !== null && showPc;
  const intro = (
    <section className="intro" aria-labelledby="ct-h1" inert={hideIntro ? true : undefined} hidden={hideIntro}>
      <h1 id="ct-h1" ref={h1} tabIndex={-1}>{headline}</h1>
      <p className="lead">{lead}</p>
      {offline ? <div className="acts"><button type="button" className="b go big" onClick={retry}>Try again</button></div> : canGoBytes > 0 && (
        <div className="acts">
          <button type="button" className="b go big" onClick={() => { remember(); open('junk', true); }} disabled={step === 'busy'}><Trash2 aria-hidden />Free up {GB(canGoBytes, 1)}</button>
          {kind('gone')}
        </div>
      )}
      <ul className="rows" aria-label="What this page does">
        {rows.map((r) => (
          <li key={r.id} className={drawer === r.id ? 'on' : undefined}>
            <r.icon className="ri" aria-hidden />
            <div><h2>{r.name}{kind(r.kind)}</h2>{r.text && <p>{r.text}</p>}</div>
            <button type="button" className={`b sm${drawer === r.id ? ' go' : ''}`} aria-expanded={drawer === r.id} aria-controls="ct-panel" aria-label={`${r.button}: ${r.name}`} onClick={() => { remember(); open(drawer === r.id ? null : r.id); }}>{r.button}<ChevronRight aria-hidden /></button>
          </li>
        ))}
      </ul>
      <p className="foot">
        Every change to Windows is also in{' '}
        <a href="#/safety" onClick={(e) => { e.preventDefault(); go('safety'); }}>{SAFETY_PAGE}</a>, with Undo.
      </p>
    </section>
  );

  // ------------------------------------------------------------ the panel
  let panel: ReactNode = null;
  if (drawer) {
    const D = drawerBox(F);
    const head = (k: 'gone' | 'show' | 'undo') => (
      <div className="ptop">
        <button type="button" className="back" onClick={() => open(null)}><ChevronLeft aria-hidden />{NAME}</button>
        {kind(k)}
      </div>
    );
    const main = F.narrow || hideIntro;
    let body: ReactNode;
    if (drawer === 'junk') {
      body = (
        <JunkPanel head={head('gone')} headRef={panelHead} main={main} targets={targets} loading={junk.loading && !junk.data} error={junk.error} onReload={junk.reload} admin={admin} ticked={ticked} c={c} cTicked={cTicked} tickedBytes={tickedBytes} tickedCount={tickedList.length}
          confirmBytes={askBytes} confirmCount={askTargets.length}
          stays={c ? Math.max(0, c.totalBytes - c.freeBytes - cTicked) : 0} after={panelAfter} wasLook={cLook} afterLook={cTicked > 0 ? full(panelAfter) : cLook}
          setTick={(ids, on) => {
            setPicked((p) => ({ ...p, ...Object.fromEntries(ids.map((id) => [id, on])) }));
            if (step === 'ask') { setAskIds(null); setStep('pick'); }
          }}
          step={step} onAsk={() => { setAskIds(tickedList.map((t) => t.id)); setStep('ask'); }} onCancelAsk={() => { setAskIds(null); setStep('pick'); }} onClean={() => void clean()} result={result} onDismiss={() => setResult(null)} />
      );
    } else if (drawer === 'folders') body = <FoldersPanel head={head('show')} headRef={panelHead} main={main} />;
    else if (drawer === 'settings') body = <SettingsPanel head={head('undo')} headRef={panelHead} main={main} />;
    else body = <RunsPanel head={head('undo')} headRef={panelHead} main={main} tab={tab} narrow={F.narrow} />;
    panel = (
      <aside id="ct-panel" className={`panel ct-${drawer}`} aria-label={rows.find((r) => r.id === drawer)!.name} key={drawer}
        style={F.narrow ? undefined : { left: F.ox + D.x * F.u, top: F.oy + D.y * F.u, width: D.w * F.u, maxHeight: D.h * F.u, '--ph': `${D.h * F.u}px` } as CSSProperties}>
        {body}
      </aside>
    );
  }

  // ------------------------------------------------------------ drive C: beside the PC
  const pin: [number, number] = [target.s * PLACES.driveC.pin[0] + target.tx, target.s * PLACES.driveC.pin[1] + target.ty];
  const px = (x: number) => F.ox + x * F.u, py = (y: number) => F.oy + y * F.u;
  const cCanGo = c ? canGoBytesOn(canGo, c.drive) : 0;
  const side = c && (
    <div className="side" style={F.narrow ? undefined : drawer ? { display: 'none' } : showPc && !broken
      ? { left: F.ultra ? target.s * 1300 + target.tx + 60 * F.u : px(1356), top: pin[1] - 34 * F.u }
      : { left: px(F.ultra ? F.W / 2 : 960), top: py(F.ultra ? 520 : 420) }}>
      <span className="eyebrow">Drive {c.drive}</span>
      <strong className={cLook ? 'look' : undefined}>{GB(cFree)} free</strong>
      <small>of {GB(c.totalBytes)}</small>
      <DriveBar total={c.totalBytes} used={Math.max(0, c.totalBytes - cFree - cCanGo)} goes={cCanGo} look={cLook}
        label={`${GB(c.totalBytes - cFree)} used, ${GB(cCanGo, 1)} can go, ${GB(cFree)} free`} />
      {cCanGo > 0 && <p className="legend"><i aria-hidden />{GB(cCanGo, 1)} can go</p>}
    </div>
  );
  const showMarks = showPc && !broken && !F.narrow && c && !flying;
  const sideAt: [number, number] = [F.ultra ? target.s * 1300 + target.tx + 60 * F.u : px(1356), pin[1] - 34 * F.u];
  const marks = showMarks && (
    <>
      {!drawer && <svg className="ctwire" aria-hidden><path className={cLook ? 'look' : ''} d={`M${pin[0] + 12 * F.u} ${pin[1]}L${sideAt[0] - 14 * F.u} ${sideAt[1] + 14 * F.u}`} /></svg>}
      {drawer !== 'settings' && drawer !== 'runs' && <div className={`dot${(drawer === 'junk' ? afterLook : cLook) ? ' look' : drawer === 'junk' ? ' keep' : ''}`} style={{ left: pin[0], top: pin[1] }} aria-hidden />}
      {drawer === 'junk' && (
        <div className={`tag${afterLook ? ' look' : ' keep'}`} style={{ left: pin[0] - 6 * F.u, top: pin[1] }} role="status">
          Drive {c.drive}<b>{GB(after)} free{preview ? ' after' : ''}</b>
        </div>
      )}
    </>
  );

  const art = showPc && !broken && <canvas key={gen} ref={canvas} className="art" aria-hidden />;
  const style = { '--u': F.u } as CSSProperties;

  if (F.narrow) {
    return (
      <main className="ct narrow-ct" style={style}>
        {panel ?? intro}
        {showPc && (
          <div className="artbox">
            {art}
            {broken && <img src={FALLBACK} alt="" className="fallback" />}
            {drawer === 'junk' && c && <p className={`tag static${afterLook ? ' look' : ' keep'}`} role="status">Drive {c.drive}<b>{GB(after)} free{preview ? ' after' : ''}</b></p>}
          </div>
        )}
        {!drawer && side}
      </main>
    );
  }
  return (
    <main className={`ct wide-ct${F.ultra ? ' ultra' : ''}${drawer ? ' opened' : ''}`} style={style}>
      {art}
      {showPc && broken && <img src={FALLBACK} alt="" className="art fallback" style={{ left: target.tx, top: target.ty, width: 1600 * target.s, height: 1000 * target.s }} />}
      {marks}
      <div className="introbox" style={{ left: px(F.edge), top: py(132) }}>{intro}</div>
      {side}
      {panel}
    </main>
  );
}
const canGoBytesOn = (list: CleanerTarget[], drive: string) => list.filter((t) => onDrive(t, drive)).reduce((a, t) => a + t.bytes, 0);

function DriveBar({ total, used, goes, look, label }: { total: number; used: number; goes: number; look?: boolean; label: string }) {
  const safeTotal = total > 0 ? total : 1;
  const usedPct = Math.min(100, (Math.max(0, used) / safeTotal) * 100);
  const goesPct = Math.min(100 - usedPct, (Math.max(0, goes) / safeTotal) * 100);
  return (
    <div className={`drive${look ? ' look' : ''}`} role="img" aria-label={label}>
      <i className="u" style={{ width: `${usedPct}%` }} />
      {goes > 0 && <i className="j" style={{ width: `${goesPct}%` }} />}
    </div>
  );
}

// ------------------------------------------------------------ small shared pieces

function Tick({ state, label, about, disabled, onChange }: { state: 'on' | 'off' | 'part'; label: string; about?: string; disabled?: boolean; onChange(on: boolean): void }) {
  return (
    <button type="button" role="checkbox" aria-checked={state === 'part' ? 'mixed' : state === 'on'} aria-label={label} aria-description={about} className={`tick ${state}`} disabled={disabled} onClick={() => onChange(state !== 'on')}>
      {state === 'on' ? <Check aria-hidden strokeWidth={3} /> : state === 'part' ? <Minus aria-hidden strokeWidth={3} /> : null}
    </button>
  );
}
function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange(on: boolean): void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`sw${on ? ' on' : ''}`} disabled={disabled} onClick={() => onChange(!on)} />;
}

/** Changes that can be undone: who is busy, what each one can undo, and what went wrong, by a key of the row. */
function useChanges() {
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, { ids: string[]; note: string }>>({});
  const [err, setErr] = useState<Record<string, string>>({});
  const [ask, setAsk] = useState<{ key: string; message: string } | null>(null);
  const revealedRef = useRef(new WeakSet<HTMLElement>());
  const run = async <T extends Undoable & { rebootRequired?: boolean }>(key: string, fn: () => Promise<T>, note: string): Promise<T | null> => {
    setBusy(key); setErr((e) => ({ ...e, [key]: '' })); setAsk((a) => (a?.key === key ? null : a));
    try {
      const r = await fn();
      const restart = r.rebootRequired ? ' It takes effect after a restart.' : '';
      setDone((d) => ({ ...d, [key]: { ids: r.undoIds, note: note + restart } }));
      return r;
    } catch (e) {
      setErr((x) => ({ ...x, [key]: errText(e) }));
      return null;
    } finally { setBusy(null); }
  };
  const undo = async (key: string, force = false) => {
    const ids = done[key]?.ids;
    if (!ids?.length) return;
    setBusy(key); setAsk(null); setErr((e) => ({ ...e, [key]: '' }));
    const revertedSoFar = new Set<string>();
    try {
      await act.undo(ids, force, (completed) => {
        for (const cid of completed) revertedSoFar.add(cid);
      });
      setDone((d) => { const n = { ...d }; delete n[key]; return n; });
    } catch (e) {
      if (revertedSoFar.size > 0) {
        setDone((d) => {
          const cur = d[key];
          if (!cur) return d;
          const remaining = cur.ids.filter((id) => !revertedSoFar.has(id));
          if (remaining.length === 0) { const n = { ...d }; delete n[key]; return n; }
          return { ...d, [key]: { ...cur, ids: remaining } };
        });
      }
      const q = needsConfirm(e);
      if (q) setAsk({ key, message: q.message }); else setErr((x) => ({ ...x, [key]: errText(e) }));
    } finally { setBusy(null); }
  };
  /** A new line under a row comes into sight once when it appears, without hijacking scroll on live ticks. */
  const seen = useCallback((el: HTMLElement | null) => {
    if (el && !revealedRef.current.has(el)) {
      revealedRef.current.add(el);
      reveal(el, 'nearest');
    }
  }, []);
  /** The line under a row: what changed and Undo, or what went wrong. */
  const line = (key: string) => {
    const d = done[key], e = err[key];
    if (ask?.key === key) {
      return <div className="said warnbox" role="alert"><p>{ask.message}</p><div className="acts"><button type="button" className="b sm warn" onClick={() => void undo(key, true)}>Undo anyway</button><button type="button" className="b sm ghost" onClick={() => setAsk(null)}>Not now</button></div></div>;
    }
    if (e) return <p className="said err" role="alert" ref={seen}>{e}</p>;
    if (d) {
      return (
        <p className="said ok" role="status" ref={seen}><Check aria-hidden />{d.note}
          {d.ids.length > 0 && <button type="button" className="b sm" onClick={() => void undo(key)} disabled={busy === key}><Undo2 aria-hidden />Undo</button>}
        </p>
      );
    }
    return null;
  };
  return { busy, run, line };
}

function Loading({ what, error, reload }: { what: string; error?: string | null; reload?(): void }) {
  return error ? <div className="said err" role="alert"><p>{error}</p>{reload && <button type="button" className="b sm" onClick={reload}>Try again</button>}</div> : <p className="soft wait" role="status">{what}</p>;
}

interface PanelProps { head: ReactNode; headRef: RefObject<HTMLHeadingElement | null>; /** The page heading, when the words with the h1 are hidden. */ main: boolean }
function Title({ p, children }: { p: PanelProps; children: ReactNode }) {
  return p.main ? <h1 className="ph" ref={p.headRef} tabIndex={-1}>{children}</h1> : <h2 className="ph" ref={p.headRef} tabIndex={-1}>{children}</h2>;
}

// ------------------------------------------------------------ junk files

function JunkPanel(p: PanelProps & {
  targets: CleanerTarget[]; loading: boolean; error?: string | null; onReload(): void; admin: boolean; ticked(t: CleanerTarget): boolean; setTick(ids: string[], on: boolean): void;
  c: Drive | undefined; cTicked: number; tickedBytes: number; tickedCount: number; confirmBytes: number; confirmCount: number; stays: number; after: number; wasLook: boolean; afterLook: boolean;
  step: Step; onAsk(): void; onCancelAsk(): void; onClean(): void; result: Clean | string | null; onDismiss(): void;
}) {
  const { targets, admin, ticked, setTick, step } = p;
  const groups = GROUPS.map(([g, name]) => {
    const all = targets.filter((t) => t.category === g);
    // absent kinds are not on this PC; kinds that are there but hold nothing (just cleaned, say) are empty now
    const here = all.filter(isHere), not = all.filter((t) => !t.exists), empty = all.filter((t) => t.exists && !isHere(t));
    const free = here.filter((t) => !lockOf(t, admin));
    const on = free.filter(ticked);
    const sum = on.reduce((a, t) => a + t.bytes, 0), total = here.reduce((a, t) => a + t.bytes, 0);
    const state: 'on' | 'off' | 'part' = !on.length ? 'off' : on.length === free.length ? 'on' : 'part';
    return { g, name, here, not, empty, free, state, sum, total };
  }).filter((x) => x.here.length || x.not.length || x.empty.length);
  const say = !p.c ? '' : p.cTicked <= 0 ? `Drive ${p.c.drive} keeps ${GB(p.c.freeBytes)} free.`
    : `Drive ${p.c.drive} goes from ${GB(p.c.freeBytes)} to ${GB(p.after)} free${p.wasLook ? (p.afterLook ? ', and stays orange: under a fifth of it is free' : ', and stops being orange') : ''}.`;
  // the group's own size; "3.7 of 5.8 GB" when only part of it is ticked
  const sizeOf = (x: (typeof groups)[number]) => (x.sum > 0 && x.sum < x.total ? partOf(x.sum, x.total) : formatBytes(x.total, 1));
  // what a kind holds, in one line of its own above Delete, for the row under the mouse or focus: no row grows or moves
  const [hint, setHint] = useState<CleanerTarget | null>(null);
  const r = p.result;
  const left = Math.ceil(GROUPS.length / 2);
  const col = (list: typeof groups) => list.map((x) => (
    <div className="group" key={x.g}>
      <h3>
        <Tick state={x.state} label={`All of ${x.name}`} disabled={!x.free.length || step === 'busy'}
          onChange={() => {
            // a group ticks what may go without a look; what should be looked at first is only ticked on its own
            const safe = x.free.filter((t) => t.risk === 'safe');
            const off = x.state === 'on' || (x.state === 'part' && safe.length > 0 && safe.every(ticked));
            setTick((off || !safe.length ? x.free : safe).map((t) => t.id), !off);
          }} />
        <span className="n">{x.name}</span><em>{x.here.length ? sizeOf(x) : ''}</em>
      </h3>
      <ul className="kinds">
        {x.here.map((t) => {
          const lock = lockOf(t, admin), on = ticked(t);
          return (
            <li key={t.id} className={!on ? 'off' : undefined} onPointerEnter={() => setHint(t)} onFocus={() => setHint(t)}>
              <Tick state={on ? 'on' : 'off'} label={t.name} about={t.description} disabled={Boolean(lock) || step === 'busy'} onChange={(v) => setTick([t.id], v)} />
              <div>
                <b>{t.name}</b>
                <small>
                  {plural(t.files, 'file')}{t.truncated ? ' or more' : ''}
                  {t.risk !== 'safe' && <> · <span className="flag lookfirst"><Eye aria-hidden />look first</span></>}
                </small>
                {t.requiresAdmin && !lock && <small className="flag"><Shield aria-hidden />needs administrator</small>}
                {lock && <small className="flag lookfirst">{lock}</small>}
              </div>
              <em>{formatBytes(t.bytes, 1)}</em>
            </li>
          );
        })}
      </ul>
      {x.empty.length > 0 && <p className="absent">Empty now: {x.empty.map((t) => t.name).join(', ')}.</p>}
      {x.not.length > 0 && <p className="absent">Not on this PC: {x.not.map((t) => t.name).join(', ')}.</p>}
    </div>
  ));
  return (
    <>
      {p.head}
      <Title p={p}>{p.tickedCount ? `${GB(p.tickedBytes, 1)} ticked` : 'Nothing ticked'}</Title>
      <p className="say">{say} Never passwords, cookies, logins or your own folders.</p>
      {p.c && (
        <>
          <DriveBar total={p.c.totalBytes} used={p.stays} goes={p.cTicked} look={p.afterLook} label={`Drive ${p.c.drive}: ${GB(p.stays)} stays, ${p.cTicked > 0 ? `${GB(p.cTicked, 1)} ticked, ${GB(p.after)} free after` : `${GB(p.after)} free`}`} />
          <div className="scale"><span>{GB(p.stays)} stays</span><span>{p.cTicked > 0 ? `${GB(p.cTicked, 1)} goes · ${GB(p.after)} free after` : `${GB(p.after)} free`}</span></div>
        </>
      )}
      {r && (
        typeof r === 'string' ? <div className="said err" role="alert"><p>{r}</p><button type="button" className="b sm ghost" onClick={p.onDismiss}>Close</button></div> : (
          <div className="said ok result" role="status">
            <p><b>Freed {formatBytes(r.totalBytesFreed, 1)}.</b> {plural(r.totalFilesDeleted ?? 0, 'file')} deleted{r.totalSkipped ? `, ${plural(r.totalSkipped, 'file')} skipped because Windows or an app was using ${r.totalSkipped === 1 ? 'it' : 'them'}` : ''}.</p>
            {r.outcomes.some((o) => !o.ok) && (
              <ul className="skipped">{r.outcomes.filter((o) => !o.ok).map((o) => <li key={o.id}><b>{o.name}</b> was left: {o.error ?? 'it could not be cleaned'}</li>)}</ul>
            )}
            <button type="button" className="b sm ghost" onClick={p.onDismiss}><X aria-hidden />Close</button>
          </div>
        )
      )}
      {p.loading || p.error ? <Loading what="Looking for junk files…" error={p.error} reload={p.onReload} /> : (
        <div className="groups"><div>{col(groups.slice(0, left))}</div><div>{col(groups.slice(left))}</div></div>
      )}
      {/* what a kind holds and Delete stay at the foot of the panel; only the list above them scrolls */}
      <div className="junkfoot">
        {!p.loading && !p.error && targets.length > 0 && (
          <div className="about" aria-hidden>
            <p className={hint ? undefined : 'on'}>Point at a kind, or move to it with Tab, to see what it holds.</p>
            {targets.filter(isHere).map((t) => <p key={t.id} className={hint?.id === t.id ? 'on' : undefined}><b>{t.name}:</b> {t.description}</p>)}
          </div>
        )}
        {step === 'ask' || step === 'busy' ? (
          <div className="confirm" role="alertdialog" aria-labelledby="ct-ask">
            <TriangleAlert className="ci" aria-hidden />
            <div><b id="ct-ask">{step === 'busy' ? `Deleting ${GB(p.confirmBytes, 1)}…` : `Delete ${GB(p.confirmBytes, 1)} for good?`}</b><p>Deleted files can't be brought back. Windows settings on this page can be undone; this can't.</p></div>
            <button type="button" className="b warn" onClick={p.onClean} disabled={step === 'busy' || p.confirmCount === 0}>{step === 'busy' ? 'Deleting…' : 'Delete for good'}</button>
            <button type="button" className="b ghost" onClick={p.onCancelAsk} disabled={step === 'busy'}>Not now</button>
          </div>
        ) : (
          <div className="go1">
            <button type="button" className="b go big" onClick={p.onAsk} disabled={p.tickedCount === 0}><Trash2 aria-hidden />{p.tickedCount ? `Delete ${GB(p.tickedBytes, 1)}` : 'Delete'}</button>
            <span className="soft">{p.tickedCount ? `${plural(p.tickedCount, 'kind')} ticked. Asks once more first.` : 'Tick what may go.'}</span>
          </div>
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------ big folders

function FoldersPanel(p: PanelProps) {
  const storage = useStorage();
  const drivesNow = storage.data?.drives ?? [];
  const [path, setPath] = useState<string | null>(null);
  const root = path ?? drivesNow.find((d) => /^C:/i.test(d.drive))?.rootPath ?? drivesNow[0]?.rootPath ?? null;
  const f = useFolder(root);
  const [said, setSaid] = useState<string | null>(null);
  const explore = async (where: string, file = false) => {
    try { await act.openFolder(where, file); setSaid(`Opened ${where} in Explorer.`); } catch (e) { setSaid(errText(e)); }
  };
  const crumbs = (() => {
    if (!root) return [];
    const parts = root.replace(/\\+$/, '').split('\\');
    return parts.map((name, i) => ({ name: i === 0 ? `${name}\\` : name, path: i === 0 ? `${name}\\` : parts.slice(0, i + 1).join('\\') }));
  })();
  const kids = [...(f.data?.children ?? [])].sort((a, b) => b.bytes - a.bytes);
  const most = kids[0]?.bytes || 1;
  return (
    <>
      {p.head}
      <Title p={p}>Big folders</Title>
      <p className="say">What takes the space, biggest first. Looking changes nothing; open a folder in Explorer to decide yourself.</p>
      {!storage.data ? <Loading what="Measuring your drives…" error={storage.error} reload={storage.reload} /> : (
        <>
          <ul className="drives" aria-label="Drives">
            {drivesNow.map((d) => (
              <li key={d.drive}>
                <button type="button" className={root?.toUpperCase().startsWith(d.drive.slice(0, 2).toUpperCase()) ? 'on' : undefined} onClick={() => setPath(d.rootPath)} aria-label={`Drive ${d.drive}${d.label ? ` ${d.label}` : ''}: ${GB(d.freeBytes)} free of ${GB(d.totalBytes)}`}>
                  <HardDrive aria-hidden /><span><b>Drive {d.drive}{d.label ? ` ${d.label}` : ''}</b><small>{GB(d.freeBytes)} free of {GB(d.totalBytes)}</small></span>
                  <span className="dbar" aria-hidden><i className={d.freePct < 20 ? 'look' : ''} style={{ width: `${d.usedPct}%` }} /></span>
                </button>
              </li>
            ))}
          </ul>
          {storage.data.shortcuts.length > 0 && (
            <div className="shortcuts" role="group" aria-label="Go straight to">
              {storage.data.shortcuts.map((s) => <button type="button" key={s.id} className="b sm ghost" onClick={() => setPath(s.path)}>{s.label}</button>)}
            </div>
          )}
        </>
      )}
      {root && (
        <section className="block" aria-label="Folders">
          <div className="where">
            <button type="button" className="b sm" onClick={() => f.data?.parentPath && setPath(f.data.parentPath)} disabled={!f.data?.parentPath} aria-label="Up one folder"><ArrowUp aria-hidden />Up</button>
            <nav className="crumbs" aria-label="Path">
              {crumbs.map((x, i) => <span key={x.path}>{i > 0 && <i aria-hidden>\</i>}<button type="button" onClick={() => setPath(x.path)} aria-current={i === crumbs.length - 1 ? 'location' : undefined}>{x.name}</button></span>)}
            </nav>
            <button type="button" className="b sm ghost" onClick={() => void explore(root)}><FolderOpen aria-hidden />Open in Explorer</button>
          </div>
          {said && <p className="said" role="status">{said}</p>}
          {!f.data ? <Loading what="Measuring the folders…" error={f.error} reload={f.reload} /> : (
            <>
              <p className="soft small">{GB(f.data.totalBytes, 1)} in {plural(f.data.scannedFiles, 'file')}.{f.data.truncated ? ' RigPulse stopped measuring early, so some sizes may be smaller than they are.' : ''}{f.loading ? ' Measuring again…' : ''}</p>
              <ul className="folders">
                {kids.slice(0, 40).map((k) => (
                  <li key={k.path}>
                    {k.kind === 'directory' && !k.accessDenied
                      ? <button type="button" className="nm" onClick={() => setPath(k.path)}><Folder aria-hidden /><span><b>{k.name}</b><small>{plural(k.fileCount, 'file')}{k.truncated ? ' or more' : ''}</small></span><ChevronRight aria-hidden className="go" /></button>
                      : <span className="nm">{k.kind === 'file' ? <FileIcon aria-hidden /> : <Folder aria-hidden />}<span><b>{k.name}</b><small>{k.accessDenied ? 'Windows does not let RigPulse look inside' : k.kind === 'file' ? 'A file' : plural(k.fileCount, 'file')}</small></span></span>}
                    {k.accessDenied
                      ? <span className="sz"><em className="soft">Size not known</em></span>
                      : <span className="sz"><em>{GB(k.bytes, 1)}</em><span className="bar" aria-hidden><i style={{ width: `${k.bytes / most * 100}%` }} /></span></span>}
                    <button type="button" className="b sm ghost icon" onClick={() => void explore(k.path, k.kind === 'file')} aria-label={`Open ${k.name} in Explorer`} title="Open in Explorer"><FolderOpen aria-hidden /></button>
                  </li>
                ))}
                {!kids.length && <li className="soft">This folder is empty.</li>}
              </ul>
              {f.data.largestFiles.length > 0 && (
                <>
                  <h3>Largest files here</h3>
                  <ul className="folders files">
                    {f.data.largestFiles.slice(0, 10).map((x) => (
                      <li key={x.path}>
                        <span className="nm"><span><b>{x.name}</b><small>{x.relativePath}</small></span></span>
                        <span className="sz"><em>{GB(x.bytes, 1)}</em></span>
                        <button type="button" className="b sm ghost icon" onClick={() => void explore(x.path, true)} aria-label={`Show ${x.name} in Explorer`} title="Show in Explorer"><FolderOpen aria-hidden /></button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </section>
      )}
      {storage.data && storage.data.systemHogs.length > 0 && (
        <section className="block">
          <h3>Windows' own big files</h3>
          <p className="soft small">Windows keeps these itself. Change them in Windows settings, not by deleting them.</p>
          <ul className="folders files">
            {storage.data.systemHogs.map((x) => (
              <li key={x.id}>
                <span className="nm"><span><b>{x.label}</b><small>{x.note}</small></span></span>
                <span className="sz"><em>{GB(x.bytes, 1)}</em></span>
                <button type="button" className="b sm ghost icon" onClick={() => void explore(x.path, x.kind === 'file')} aria-label={`Show ${x.label} in Explorer`} title="Show in Explorer"><FolderOpen aria-hidden /></button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

// ------------------------------------------------------------ Windows settings

function profileFile(preset: OptimizerPreset) {
  const payload = { schema: 'dgc-rigpulse-profile-v1', exportedAt: new Date().toISOString(), profile: { title: preset.title, description: preset.description, tweakIds: preset.tweakIds, preferredPlan: preset.preferredPlan, recommendedForBattery: preset.recommendedForBattery } };
  const slug = preset.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'profile';
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = `rigpulse-profile-${slug}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SettingsPanel(p: PanelProps) {
  const tweaks = useTweaks();
  const plans = usePowerPlans();
  const presets = usePresets();
  const ch = useChanges();
  const [pick, setPick] = useState<string | null>(null);
  const [applied, setApplied] = useState<{ id: string; text: string } | null>(null);
  const [own, setOwn] = useState<{ mode: 'save' | 'said'; text?: string } | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [title, setTitle] = useState('');
  const [about, setAbout] = useState('');
  const [drop, setDrop] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const list = tweaks.data?.tweaks ?? [];
  const all = presets.data?.presets ?? [];
  const chosen = all.find((x) => x.id === pick) ?? null;
  const activePlan = plans.data?.plans.find((x) => x.active);

  const apply = async (x: OptimizerPreset) => {
    const r = await ch.run(`preset:${x.id}`, () => act.applyPreset(x.id), `Applied "${x.title}".`);
    if (r) {
      const bits = [r.applied.length && `${plural(r.applied.length, 'setting')} changed`, r.powerPlanSwitched && `power plan now ${r.powerPlanSwitched}`, r.alreadyOptimized.length && `${r.alreadyOptimized.length} already set`, r.skipped.length && `${r.skipped.length} left out`, r.failed.length && `${r.failed.length} failed: ${r.failed.map((f) => `${f.title} (${f.error})`).join(', ')}`].filter(Boolean);
      setApplied({ id: x.id, text: bits.join(', ') + '.' });
    }
  };
  const save = async () => {
    const name = title.trim();
    if (!name || savingProfile) return;
    setSavingProfile(true);
    const on = list.filter((t) => t.supported && t.isOptimized).map((t) => t.id);
    const planName = activePlan?.name.toLowerCase() ?? '';
    try {
      const r = await act.saveProfile({ title: name, description: about.trim(), tweakIds: on, preferredPlan: /high|ultimate/.test(planName) ? 'high' : /balanced/.test(planName) ? 'balanced' : null });
      setOwn({ mode: 'said', text: `Saved "${r.profile.title}" with ${plural(on.length, 'setting')}.` }); setTitle(''); setAbout(''); setPick(r.profile.id);
    } catch (e) { setOwn({ mode: 'save', text: errText(e) }); }
    finally { setSavingProfile(false); }
  };
  const load = async (f: File | null) => {
    if (!f) return;
    try {
      if (f.size > 256 * 1024) throw new Error('This file is too large for a profile (256 KB at most).');
      const parsed = JSON.parse(await f.text()) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('This file is not a RigPulse profile.');
      const r = await act.importProfile(parsed as Record<string, unknown>);
      const unknown = r.unknownTweakIds.length;
      setOwn({ mode: 'said', text: `Imported "${r.profile.title}".${unknown ? ` ${plural(unknown, 'setting')} left out, because this version of RigPulse doesn't have ${unknown === 1 ? 'it' : 'them'}.` : ''}` });
      setPick(r.profile.id);
    } catch (e) { setOwn({ mode: 'said', text: e instanceof SyntaxError ? 'This file is not a RigPulse profile.' : errText(e) }); }
    if (file.current) file.current.value = '';
  };
  const remove = async (x: OptimizerPreset) => {
    try { await act.deleteProfile(x.id); setDrop(null); if (pick === x.id) setPick(null); setOwn({ mode: 'said', text: `Deleted the profile "${x.title}".` }); } catch (e) { setOwn({ mode: 'said', text: errText(e) }); }
  };

  const detail = (x: OptimizerPreset) => {
    const nothing = x.pendingCount === 0 && !x.powerPlanChange;
    return (
      <div className="pdetail" id="ct-preset">
        <p className="soft">{x.description}</p>
        {x.changes.length > 0 && (
          <>
            <h4>What changes on this PC</h4>
            <ul className="changes">{x.changes.map((c) => <li key={c.id}><b>{c.title}</b><span>{c.effect}{c.rebootRequired ? ' Takes effect after a restart.' : ''}</span></li>)}</ul>
          </>
        )}
        {x.powerPlanChange && <p className="small">The power plan changes{x.powerPlanChange.from ? ` from ${x.powerPlanChange.from}` : ''} to {x.powerPlanChange.to}.</p>}
        {x.optimizedCount > 0 && <p className="soft small">{plural(x.optimizedCount, 'setting')} {x.optimizedCount === 1 ? 'is' : 'are'} already as this profile wants.</p>}
        {x.skipped.length > 0 && <ul className="soft small skipped">{x.skipped.map((s) => <li key={s.id}>{s.title}: {s.reason}</li>)}</ul>}
        {x.unknownTweakCount > 0 && <p className="soft small">{plural(x.unknownTweakCount, 'setting')} from another version of RigPulse {x.unknownTweakCount === 1 ? 'is' : 'are'} left out.</p>}
        <div className="acts">
          <button type="button" className="b go" disabled={nothing || ch.busy !== null} onClick={() => void apply(x)}>{ch.busy === `preset:${x.id}` ? 'Applying…' : nothing ? 'Nothing to change' : `Apply ${plural(x.pendingCount + (x.powerPlanChange ? 1 : 0), 'change')}`}</button>
          {x.isCustom && <button type="button" className="b ghost" onClick={() => profileFile(x)}><Download aria-hidden />Export</button>}
          {x.isCustom && (drop === x.id
            ? <span className="really"><span>Delete "{x.title}"?</span><button type="button" className="b sm warn" onClick={() => void remove(x)}>Delete</button><button type="button" className="b sm ghost" onClick={() => setDrop(null)}>Not now</button></span>
            : <button type="button" className="b ghost" onClick={() => setDrop(x.id)}><Trash2 aria-hidden />Delete</button>)}
        </div>
        {applied?.id === x.id && <p className="soft small">{applied.text}</p>}
        {ch.line(`preset:${x.id}`)}
      </div>
    );
  };
  const presetButtons = (items: OptimizerPreset[]) => (
    <div className="presets" role="group">
      {items.map((x) => (
        <button type="button" key={x.id} className={`preset${pick === x.id ? ' on' : ''}`} aria-pressed={pick === x.id} aria-controls="ct-preset" onClick={() => setPick(pick === x.id ? null : x.id)}>
          <b>{x.title}</b><small>{x.pendingCount ? `${plural(x.pendingCount, 'change')} here` : 'Already set'}{x.badge ? ` · ${x.badge}` : ''}</small>
        </button>
      ))}
    </div>
  );

  return (
    <>
      {p.head}
      <Title p={p}>Windows settings</Title>
      <p className="say">Each one can be switched back here, or undone in {SAFETY_PAGE}.{tweaks.data ? ` This PC runs ${tweaks.data.osInfo.label}.` : ''}</p>

      <section className="block" aria-labelledby="ct-pp">
        <h3 id="ct-pp">Power plan</h3>
        {!plans.data ? <Loading what="Reading the power plans…" error={plans.error} reload={plans.reload} /> : (
          <>
            <div className="plans" role="radiogroup" aria-label="Power plan">
              {plans.data.plans.map((x) => (
                <button type="button" key={x.guid} role="radio" aria-checked={x.active} className={`plan${x.active ? ' on' : ''}`} disabled={ch.busy !== null}
                  onClick={() => { if (!x.active) void ch.run('plan', () => act.setPowerPlan(x.guid), `Power plan now ${x.name}.`); }}>{x.name}</button>
              ))}
            </div>
            {!plans.data.hasUltimatePerformance && plans.data.supportsUltimateUnlock && (
              <button type="button" className="b sm ghost unlock" disabled={ch.busy !== null} onClick={() => void ch.run('ultimate', () => act.unlockUltimatePlan(), 'Ultimate Performance is in the list now.')}>Unlock Ultimate Performance</button>
            )}
            {ch.line('plan')}{ch.line('ultimate')}
          </>
        )}
      </section>

      <section className="block" aria-labelledby="ct-pr">
        <h3 id="ct-pr">Profiles</h3>
        <p className="soft small">Pick one to see exactly what it changes before anything happens.</p>
        {!presets.data ? <Loading what="Reading the profiles…" error={presets.error} reload={presets.reload} /> : (
          <>
            {presetButtons(all.filter((x) => !x.isCustom))}
            {chosen && !chosen.isCustom && detail(chosen)}
            <h4>Your own</h4>
            {all.some((x) => x.isCustom) ? presetButtons(all.filter((x) => x.isCustom)) : <p className="soft small">None yet.</p>}
            {chosen?.isCustom && detail(chosen)}
            <div className="acts">
              <button type="button" className="b sm ghost" onClick={() => setOwn(own?.mode === 'save' ? null : { mode: 'save' })} aria-expanded={own?.mode === 'save'}>Save these settings</button>
              <button type="button" className="b sm ghost" onClick={() => file.current?.click()}><Upload aria-hidden />Import</button>
              <input ref={file} type="file" accept=".json,application/json" hidden aria-label="Profile file to import" onChange={(e) => void load(e.target.files?.[0] ?? null)} />
            </div>
            {own?.mode === 'save' && (
              <form className="saveform" onSubmit={(e) => { e.preventDefault(); void save(); }}>
                <label>Name<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} required /></label>
                <label>What it is for (optional)<input value={about} onChange={(e) => setAbout(e.target.value)} maxLength={200} /></label>
                <p className="soft small">Saves the {list.filter((t) => t.supported && t.isOptimized).length} settings that are on now{activePlan ? ` and the power plan ${activePlan.name}` : ''}.</p>
                <button type="submit" className="b go sm" disabled={!title.trim() || savingProfile}>{savingProfile ? 'Saving…' : 'Save profile'}</button>
              </form>
            )}
            {own?.text && <p className={`said${own.mode === 'save' ? ' err' : ''}`} role="status">{own.text}</p>}
          </>
        )}
      </section>

      <section className="block" aria-labelledby="ct-tw">
        <h3 id="ct-tw">One by one</h3>
        {!tweaks.data ? <Loading what="Reading the settings…" error={tweaks.error} reload={tweaks.reload} /> : (
          <ul className="items">
            {list.map((t) => {
              const lockedAdmin = t.requiresAdmin && !tweaks.data!.isAdmin;
              return (
                <li key={t.id} className={!t.supported ? 'off' : undefined}>
                  <div className="row">
                    <div>
                      <b>{t.title}</b>
                      <p>{t.effect}</p>
                      <p className="flags">
                        {t.requiresAdmin && <span className={lockedAdmin ? 'lookfirst' : undefined}><Shield aria-hidden />{lockedAdmin ? 'Needs administrator: start RigPulse as administrator' : 'Needs administrator'}</span>}
                        {t.rebootRequired && <span><Power aria-hidden />Needs a restart</span>}
                        {!t.supported && <span className="lookfirst"><CircleAlert aria-hidden />Not for your Windows{t.unsupportedReason ? `: ${t.unsupportedReason}` : ''}</span>}
                      </p>
                    </div>
                    <Switch on={t.isOptimized} label={t.title} disabled={!t.supported || !t.canApply || lockedAdmin || ch.busy !== null}
                      onChange={(on) => void ch.run(`tw:${t.id}`, () => act.setTweak(t.id, on), `${on ? 'On' : 'Off'}: ${t.title}.`)} />
                  </div>
                  {ch.line(`tw:${t.id}`)}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

// ------------------------------------------------------------ runs by itself

const IMPACT: Record<string, string> = { high: 'Slows the start a lot', medium: 'Slows the start a little', low: 'Hardly slows the start', orphaned: 'Its program is gone' };
/** An app that is off slows nothing: say what it would do. */
const IMPACT_OFF: Record<string, string> = { high: 'Would slow the start a lot', medium: 'Would slow the start a little', low: 'Would hardly slow the start', orphaned: 'Its program is gone' };
const JUMPS = [['startup', 'Startup apps'], ['tasks', 'Scheduled tasks'], ['services', 'Services']] as const;

export function serviceQuestion(s: ThirdPartyServiceItem, to: ThirdPartyServiceItem['startType']): { title: string; effects: string[]; label: string } | null {
  if (to === s.startType) return null;
  const off = to === 'Disabled', less = to === 'Manual' && s.startType === 'Automatic';
  if (!off && !(less && s.kind === 'security')) return null;
  const effects = [s.kind === 'security' ? 'It looks like part of a security program. Your PC may not be protected without it.'
    : s.kind === 'anti-cheat' ? "It looks like part of an anti-cheat program. Games that need it won't start." : 'Programs that need it may stop working.'];
  const later = off ? "won't start again" : 'only starts when something needs it';
  effects.push(s.state === 'Running' ? `It keeps running until you restart the PC. After that it ${later}.` : `It ${later}.`);
  return { title: off ? `Disable ${s.displayName}?` : `Set ${s.displayName} to Manual?`, effects, label: off ? 'Disable' : 'Set to Manual' };
}

function RunsPanel(p: PanelProps & { tab?: string; narrow: boolean }) {
  const startup = useStartup();
  const tasks = useTasks();
  const services = useServices();
  const admin = useAdmin();
  const ch = useChanges();
  const [ask, setAsk] = useState<{ name: string; to: ThirdPartyServiceItem['startType'] } | null>(null);
  const st = startup.data?.items ?? [], tk = tasks.data?.tasks ?? [], sv = services.data?.services ?? [];
  const refs = { startup: useRef<HTMLElement>(null), tasks: useRef<HTMLElement>(null), services: useRef<HTMLElement>(null) };
  const { go } = useRoute();
  const tab = p.tab === 'tasks' || p.tab === 'services' ? p.tab : null;
  // the marked jump follows the list in view: the last one whose heading has passed under the jumps
  const jumps = useRef<HTMLElement>(null);
  const [inView, setInView] = useState<(typeof JUMPS)[number][0]>(tab ?? 'startup');
  const pickRef = useRef<() => void>(() => {});
  const initialMountRef = useRef(true);
  const clickedJumpRef = useRef(false);
  useEffect(() => {
    const bar = jumps.current;
    if (!bar) return;
    const box = bar.closest<HTMLElement>('.wide-ct .panel');
    const scroller: HTMLElement | Window = box ?? window;
    const pick = () => {
      const line = bar.getBoundingClientRect().bottom + 40;
      const atEnd = box ? box.scrollTop + box.clientHeight >= box.scrollHeight - 2 : innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
      let now: (typeof JUMPS)[number][0] = 'startup';
      for (const [id] of JUMPS) { const el = refs[id].current; if (el && el.getBoundingClientRect().top <= line) now = id; }
      if (atEnd && refs.services.current && refs.services.current.getBoundingClientRect().top < (box ? box.getBoundingClientRect().bottom : innerHeight)) now = 'services';
      setInView(now);
    };
    pickRef.current = pick;
    pick();
    scroller.addEventListener('scroll', pick, { passive: true });
    addEventListener('resize', pick, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', pick);
      removeEventListener('resize', pick);
    };
  }, [p.narrow, Boolean(startup.data), Boolean(tasks.data), Boolean(services.data)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!tab) {
      initialMountRef.current = false;
      clickedJumpRef.current = false;
      return;
    }
    const instant = initialMountRef.current || !clickedJumpRef.current;
    initialMountRef.current = false;
    clickedJumpRef.current = false;
    reveal(refs[tab].current, 'start', instant);
    if (instant) pickRef.current();
  }, [tab, Boolean(startup.data), Boolean(tasks.data), Boolean(services.data)]); // eslint-disable-line react-hooks/exhaustive-deps
  // Windows lets only its own Settings and Task Manager switch apps from the Microsoft Store
  const [winSaid, setWinSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const openWin = async () => {
    try { await act.openSetting('startup-apps'); setWinSaid({ ok: true, text: 'Opened Windows Settings. Switch the app there; this list shows the change when it is read again.' }); }
    catch (e) { setWinSaid({ ok: false, text: errText(e) }); }
  };
  const winButton = (name?: string) => <button type="button" className="b sm ghost" onClick={() => void openWin()} aria-label={name ? `Open Windows Settings to switch ${name}` : undefined}><ExternalLink aria-hidden />Open Windows Settings</button>;

  const setStart = (s: StartupItem, on: boolean) => void ch.run(`st:${s.id}`, () => act.setStartup(s, on), `${s.displayName} ${on ? 'starts with Windows again' : 'no longer starts with Windows'}.`);
  const setTask = (t: ScheduledTaskItem, on: boolean) => void ch.run(`tk:${t.id}`, () => act.setTask(t, on), `${t.taskName} is ${on ? 'on' : 'off'}.`);
  const setService = (s: ThirdPartyServiceItem, to: ThirdPartyServiceItem['startType']) => { setAsk(null); void ch.run(`sv:${s.name}`, () => act.setService(s, to), `${s.displayName} starts ${to === 'Automatic' ? 'automatically' : to === 'Manual' ? 'only when needed' : 'never'} now.`); };
  const chooseService = (s: ThirdPartyServiceItem, to: ThirdPartyServiceItem['startType']) => { if (serviceQuestion(s, to)) setAsk({ name: s.name, to }); else setService(s, to); };

  return (
    <>
      {p.head}
      <Title p={p}>Runs by itself</Title>
      <p className="say">Apps that start with Windows, tasks that run on a schedule, and services of other companies. Each change can be switched back here.</p>
      <nav className="jumps" aria-label="Go to" ref={jumps}>
        {JUMPS.map(([id, name]) => (
          <button type="button" key={id} className="b sm ghost" aria-current={inView === id ? 'true' : undefined}
            onClick={() => {
              clickedJumpRef.current = true;
              if (id === 'startup' || p.tab === id) reveal(refs[id].current, 'start');
              go('optimizer', id);
            }}>{name}</button>
        ))}
      </nav>

      <section className="block" ref={refs.startup} aria-labelledby="ct-st">
        <h3 id="ct-st">Startup apps{startup.data && <span className="count">{st.filter((s) => s.enabled).length} of {st.length} on</span>}</h3>
        {startup.data && <p className="soft small">How much each app slows the start is only an estimate, from its name and size. Task Manager shows what Windows measured.</p>}
        {winSaid && <p className={`said ${winSaid.ok ? 'ok' : 'err'}`} role={winSaid.ok ? 'status' : 'alert'}>{winSaid.text}</p>}
        {startup.data && !startup.data.storeAppsRead && (
          <div className="said warnbox"><p>Apps from the Microsoft Store could not be checked, so they are missing here. Windows Settings lists them.</p><div className="acts">{winButton()}</div></div>
        )}
        {!startup.data ? <Loading what="Reading what starts with Windows…" error={startup.error} reload={startup.reload} /> : (
          <ul className="items">
            {st.map((s) => {
              const locked = s.requiresAdmin && !admin;
              const unsigned = s.signatureStatus === 'unsigned' || s.signatureStatus === 'invalid';
              const store = s.runKey === 'StoreApp';
              // the estimate is said once above the list; a row keeps only a reason of its own
              const why = s.impactReason && !/^Estimated from/i.test(s.impactReason) ? s.impactReason : null;
              const warn = s.impact === 'orphaned' || (s.enabled && s.impact === 'high');
              return (
                <li key={s.id} className={!s.enabled ? 'off' : undefined}>
                  <div className="row">
                    <div>
                      <b>{s.displayName}</b>
                      <p>{s.publisher ?? s.signerName ?? 'Maker unknown'}{s.fileDescription && s.fileDescription !== s.displayName ? ` · ${s.fileDescription}` : ''}</p>
                      {s.impact && <p><b className={warn ? 'impact lookfirst' : 'impact'}>{(s.enabled ? IMPACT : IMPACT_OFF)[s.impact]}</b>{why ? `: ${why}` : ''}</p>}
                      {store && <p className="soft">From the Microsoft Store: only Windows can switch it.</p>}
                      <p className="flags">
                        {unsigned && <span className="lookfirst"><CircleAlert aria-hidden />{s.signatureStatus === 'invalid' ? 'Its signature is not valid' : 'Not signed by its maker'}</span>}
                        {s.targetExists === false && <span className="lookfirst"><CircleAlert aria-hidden />Its file is missing</span>}
                        {locked && <span className="lookfirst"><Shield aria-hidden />Needs administrator: start RigPulse as administrator</span>}
                      </p>
                    </div>
                    {store ? winButton(s.displayName) : <Switch on={s.enabled} label={`${s.displayName} starts with Windows`} disabled={locked || ch.busy !== null} onChange={(on) => setStart(s, on)} />}
                  </div>
                  {ch.line(`st:${s.id}`)}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="block" ref={refs.tasks} aria-labelledby="ct-tk">
        <h3 id="ct-tk">Scheduled tasks{tasks.data && <span className="count">{tk.filter((t) => t.enabled).length} of {tk.length} on</span>}</h3>
        {!tasks.data ? <Loading what="Reading the scheduled tasks…" error={tasks.error} reload={tasks.reload} /> : (
          <ul className="items">
            {tk.map((t) => {
              const locked = t.requiresAdmin && !tasks.data!.isAdmin;
              const last = when(t.lastRunTime), next = when(t.nextRunTime);
              return (
                <li key={t.id} className={!t.enabled ? 'off' : undefined}>
                  <div className="row">
                    <div>
                      <b>{t.taskName}</b>
                      <p>{t.author ?? 'Maker unknown'}{t.description ? ` · ${t.description}` : ''}</p>
                      <p className="soft">{[t.state, last && `last ran ${last}`, next && t.enabled && `next ${next}`].filter(Boolean).join(', ')}</p>
                      {locked && <p className="flags"><span className="lookfirst"><Shield aria-hidden />Needs administrator: start RigPulse as administrator</span></p>}
                    </div>
                    <Switch on={t.enabled} label={`${t.taskName} runs`} disabled={locked || ch.busy !== null} onChange={(on) => setTask(t, on)} />
                  </div>
                  {ch.line(`tk:${t.id}`)}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="block" ref={refs.services} aria-labelledby="ct-sv">
        <h3 id="ct-sv">Services of other companies{services.data && <span className="count">{sv.filter((s) => s.startType === 'Automatic').length} of {sv.length} automatic</span>}</h3>
        {!services.data ? <Loading what="Reading the services…" error={services.error} reload={services.reload} /> : (
          <ul className="items">
            {sv.map((s) => {
              const locked = s.requiresAdmin && !services.data!.isAdmin;
              const q = ask?.name === s.name ? serviceQuestion(s, ask.to) : null;
              return (
                <li key={s.name}>
                  <div className="row">
                    <div>
                      <b>{s.displayName}</b>
                      <p>{s.company ?? 'Maker unknown'} · {s.state === 'Running' ? 'Running now' : s.state}</p>
                      {s.description && <p className="soft">{s.description}</p>}
                      <p className="flags">
                        {s.kind === 'security' && <span className="lookfirst"><Shield aria-hidden />Part of a security program</span>}
                        {s.kind === 'anti-cheat' && <span className="lookfirst"><CircleAlert aria-hidden />Part of an anti-cheat program: games that need it won't start without it</span>}
                        {locked && <span className="lookfirst"><Shield aria-hidden />Needs administrator: start RigPulse as administrator</span>}
                      </p>
                    </div>
                    <label className="mode"><span className="sr-only">How {s.displayName} starts</span>
                      <select value={s.startType} disabled={locked || ch.busy !== null} onChange={(e) => chooseService(s, e.target.value as ThirdPartyServiceItem['startType'])}>
                        <option value="Automatic">Automatic</option><option value="Manual">Manual</option><option value="Disabled">Disabled</option>
                      </select>
                    </label>
                  </div>
                  {q && ask && (
                    <div className="said warnbox" role="alertdialog" aria-label={q.title}>
                      <b>{q.title}</b>
                      <ul>{q.effects.map((x) => <li key={x}>{x}</li>)}</ul>
                      <div className="acts"><button type="button" className="b sm warn" onClick={() => setService(s, ask.to)}>{q.label}</button><button type="button" className="b sm ghost" onClick={() => setAsk(null)}>Not now</button></div>
                    </div>
                  )}
                  {ch.line(`sv:${s.name}`)}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
