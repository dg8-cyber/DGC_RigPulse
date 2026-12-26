import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Gauge, HardDrive, LockOpen, ShieldAlert, Unplug, X, type LucideIcon } from 'lucide-react';
import {
  type Drive, type PcFinding, type Signal, formatBitrate, formatBytes,
  useConnection, useDrives, useHardware, useProfile, useSignals, useSlow, useVerdict,
} from '../shared/rig';
import { driveOf, lightsFor, partOfFinding, reasonsFor } from './lights';
import { FindingPanel, NetworkPanel, PartPanel, SlowAnswer } from './Panels';
import { FALLBACK, ORANGE, PART_INDEX, PARTS, type PartId, Scene, type View } from './scene';
import { type Layout, PLACES, ROW_TOPS, between, ease, measure, partView, restView } from './stage';

export type Row = PartId | 'network';
export type Open = { kind: 'part'; id: Row } | { kind: 'finding'; id: string } | { kind: 'slow' } | null;
const ROWS: Row[] = ['cpu', 'memory', 'driveC', 'gpu', 'driveD', 'network'];
const NAMES: Record<Row, string> = { cpu: 'Processor', memory: 'Memory', driveC: 'Drive C:', gpu: 'Graphics', driveD: 'Drive D:', network: 'Network' };
export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const sentence = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

function useWindow() {
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight });
  useEffect(() => {
    const on = () => setSize({ w: innerWidth, h: innerHeight });
    addEventListener('resize', on);
    return () => removeEventListener('resize', on);
  }, []);
  return size;
}

/** A small line of the last minutes, as in the picture. */
function Spark({ values, color }: { values: number[]; color: string }) {
  const v = values.slice(-60);
  if (v.length < 2) return null;
  const hi = Math.max(...v) * 1.15 || 1, lo = Math.min(...v) * .6;
  const sm = v.map((_, i) => { const a = v.slice(Math.max(0, i - 1), i + 2); return a.reduce((x, y) => x + y, 0) / a.length; });
  const d = sm.map((y, i) => `${i ? 'L' : 'M'}${(i / (sm.length - 1) * 72).toFixed(1)} ${(1 + 28 - ((y - lo) / Math.max(1e-6, hi - lo)) * 28).toFixed(1)}`).join('');
  return <svg className="spark" width="72" height="30" viewBox="0 0 72 30" preserveAspectRatio="none" fill="none" aria-hidden><path d={d} stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export interface RowData { id: Row; name: string; value: string; note: string; look: boolean; reason?: string; history: number[] | null; spread: string | null; signal?: Signal; drive?: Drive }

const TB = 1024 ** 4;

function useRows(drives: Drive[], findings: PcFinding[], models: string[]): RowData[] {
  const signals = useSignals();
  const profile = useProfile();
  const sig = (id: Signal['id']) => signals.find((s) => s.id === id)!;
  const pct = (x: number) => `${Math.round(x)}%`;
  const spread = (values: number[], f: (x: number) => string) => (values.length > 1 ? `Highest ${f(Math.max(...values))}, average ${f(values.reduce((a, b) => a + b, 0) / values.length)}` : null);
  // the number is orange only when it is the trouble itself: a drive that is getting full
  const lookParts = new Set(findings.filter((f) => f.id.startsWith('space:')).map((f) => partOfFinding(f, drives, models)));
  return ROWS.map((id): RowData => {
    if (id === 'driveC' || id === 'driveD') {
      const d = driveOf(id, drives);
      return { id, name: d ? `Drive ${d.drive}` : NAMES[id], value: d ? `${formatBytes(d.freeBytes, 0)} free` : '—', note: d ? `of ${formatBytes(d.totalBytes, d.totalBytes >= TB ? 1 : 0)}` : '', look: lookParts.has(id), history: null, spread: d ? `${Math.round(d.usedPct)}% full` : null, drive: d };
    }
    const s = sig(id === 'cpu' ? 'cpu' : id === 'memory' ? 'memory' : id === 'gpu' ? 'gpu' : 'network');
    const f = id === 'network' ? formatBitrate : pct;
    let note = s.note;
    if (id === 'memory' && s.note) {
      const inUse = s.details.find(([k]) => k === 'In use')?.[1];
      const usableTotal = inUse?.split(' of ')[1];
      const totalLabel = usableTotal ?? (profile?.totalRamBytes ? formatBytes(profile.totalRamBytes, 0) : null);
      if (totalLabel) note = `${s.note} of ${totalLabel}`;
    }
    if (id === 'network' && s.note) note = `on a ${s.note} line`;
    return { id, name: NAMES[id], value: s.value, note, look: false, history: s.history, spread: spread(s.history, f), signal: s };
  });
}

const FINDING_ICONS: Record<string, LucideIcon> = { security: LockOpen, devices: Unplug, 'security-updates': ShieldAlert };
const iconOf = (f: PcFinding) => (f.id.startsWith('space:') || f.id.startsWith('drive:') ? HardDrive : FINDING_ICONS[f.id] ?? ShieldAlert);
/** The detail of a finding without what the number on the right already says. */
const detailOf = (f: PcFinding) => (f.id.startsWith('space:') ? f.detail.replace(/^[^.]* left\.\s*/, '') || f.detail : f.detail);

export function Overview({ openMemoryTick = 0 }: { openMemoryTick?: number }) {
  const verdict = useVerdict();
  const { retry } = useConnection();
  const drives = useDrives();
  const signals = useSignals();
  const slow = useSlow();
  const profile = useProfile();
  const laptop = Boolean(profile?.hasBattery);
  const { w, h } = useWindow();
  const [open, setOpen] = useState<Open>(null);
  const [hover, setHover] = useState<PartId | null>(null);
  const [hoverRow, setHoverRow] = useState<Row | null>(null);
  // when the findings don't fit above the fine list, show the first few and a way to the rest
  const [fit, setFit] = useState(99);
  const [all, setAll] = useState(false);
  const [noFine, setNoFine] = useState(false);
  const words = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const models = useHardware().data?.storage.map((d) => d.model) ?? [];
  const rows = useRows(drives, verdict.findings, models);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene | null>(null);
  const [broken, setBroken] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const partOpen = open?.kind === 'part' && open.id !== 'network';
  const layout = measure(w, h, partOpen);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const L: Layout = layout.wide ? layout : { ...layout, box: { x: 0, y: 0, w: box?.w ?? 1, h: box?.h ?? 1 } };
  const offline = verdict.mood === 'offline';

  // open Memory panel when a running app is picked from Finder
  useEffect(() => {
    if (openMemoryTick > 0) { setOpen({ kind: 'part', id: 'memory' }); setHover(null); }
  }, [openMemoryTick]);

  // the slow check's answer takes the left column
  useEffect(() => {
    if (slow.result) setOpen({ kind: 'slow' });
  }, [slow.result]);
  useEffect(() => {
    if (open?.kind === 'slow' && !slow.result) setOpen(null);
  }, [open, slow.result]);

  const openRef = useRef(open);
  openRef.current = open;
  const slowCloseRef = useRef(slow.close);
  slowCloseRef.current = slow.close;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      if (openRef.current?.kind === 'slow') slowCloseRef.current();
      setOpen(null);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const reasons = reasonsFor(verdict.findings, slow.result?.state === 'slowed' ? slow.result.findings : null, drives, models);
  const openPart = open?.kind === 'part' && open.id !== 'network' ? open.id : null;
  const lit = hover ?? (hoverRow && hoverRow !== 'network' ? hoverRow : null) ?? null;
  const look = lightsFor({ signals, drives, findings: verdict.findings, offline, checked: verdict.progress.total ? verdict.progress.done / verdict.progress.total : 1, slow, hover: lit && lit !== openPart ? lit : null, models });
  const lookRef = useRef(look);
  lookRef.current = look;

  // ------------------------------------------------------------ the PC
  const viewRef = useRef<View | null>(null);
  const flight = useRef(0);
  const [sceneSeq, setSceneSeq] = useState(0);
  useEffect(() => {
    if (laptop || broken || !canvas.current) return;
    let alive = true;
    viewRef.current = null;
    try {
      const sc = new Scene(canvas.current);
      scene.current = sc;
      sc.onLost = () => { if (alive) setContextLost(true); };
      sc.onRestored = () => { if (alive) { setContextLost(false); sc.setLook(lookRef.current); } };
      // the size observer may have fired before the scene was there: take the size now
      sc.resize();
      sc.setLook(lookRef.current);
      sc.setFloor(layout.wide);
      setSceneSeq((n) => n + 1);
      sc.ready.catch(() => { if (alive) setBroken(true); });
    } catch {
      setBroken(true);
    }
    return () => {
      alive = false;
      cancelAnimationFrame(flight.current);
      scene.current?.destroy();
      scene.current = null;
      viewRef.current = null;
      setContextLost(false);
    };
  }, [laptop, broken, layout.wide]);

  useEffect(() => {
    scene.current?.setLook(look);
    scene.current?.setFloor(L.wide);
  }, [look, L.wide, sceneSeq]);

  // canvas size
  useLayoutEffect(() => {
    const c = canvas.current;
    if (laptop || broken || !c) return;
    const sync = () => { setBox({ w: c.clientWidth, h: c.clientHeight }); scene.current?.resize(); };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(c);
    return () => ro.disconnect();
  }, [laptop, broken, layout.wide]);

  // the camera
  const target = openPart ? partView(L, openPart) : restView(L);
  const targetKey = `${sceneSeq}|${openPart}|${target.s.toFixed(4)}|${target.tx.toFixed(1)}|${target.ty.toFixed(1)}`;
  const lastPart = useRef<PartId | null>(null);
  useEffect(() => {
    const sc = scene.current;
    if (!sc) return;
    const from = viewRef.current;
    const to = target;
    const focusPart = openPart ?? lastPart.current;
    lastPart.current = openPart;
    cancelAnimationFrame(flight.current);
    sc.setNear(null);
    const clear: [number, number, number, number] = L.wide ? [(L.panel + 530) * L.s, L.oy + 90 * L.s, (L.numbers - 40) * L.s, L.oy + 975 * L.s] : [0, 0, 1e5, 1e5];
    const shadeFrom = from && from.s > restView(L).s * 1.01 ? 1 : 0, shadeTo = openPart && L.wide ? 1 : 0;
    const land = () => { viewRef.current = to; sc.setView(to); sc.setShade(clear, shadeTo); placeWires(); if (openPart) { if (reduced()) sc.setNear(openPart, 1); else { sc.setNear(openPart, 0); fadeNear(openPart); } } };
    if (!from || !focusPart || reduced() || (from.s === to.s && from.tx === to.tx && from.ty === to.ty)) { land(); return () => cancelAnimationFrame(flight.current); }
    const t0 = performance.now(), ms = 520;
    const focus = PLACES[focusPart].focus;
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      const v = between(from, to, focus, ease(t));
      viewRef.current = v;
      sc.setView(v);
      sc.setShade(clear, shadeFrom + (shadeTo - shadeFrom) * ease(t));
      placeWires();
      if (t < 1) flight.current = requestAnimationFrame(step); else land();
    };
    flight.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(flight.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey]);
  const fadeNear = (id: PartId) => {
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / 180);
      scene.current?.setNear(id, t);
      if (t < 1) flight.current = requestAnimationFrame(step);
    };
    flight.current = requestAnimationFrame(step);
  };

  // pointing at the PC
  const pick = (e: { clientX: number; clientY: number }) => {
    const v = viewRef.current, sc = scene.current, c = canvas.current;
    if (!v || !sc || !c || !(v.s > 0)) return null;
    const r = c.getBoundingClientRect();
    const x = (e.clientX - r.left - v.tx) / v.s, y = (e.clientY - r.top - v.ty) / v.s;
    const n = sc.partAt(x / 1600, y / 1000);
    return n ? PARTS.find((p) => PART_INDEX[p] === n) ?? null : null;
  };

  // ------------------------------------------------------------ lines from the numbers to the parts
  const wires = useRef<SVGSVGElement>(null);
  const pins = useRef<HTMLDivElement>(null);
  const placeWires = () => {
    const v = viewRef.current, svg = wires.current, box = pins.current;
    if (!v || !svg || !box || !layout.wide) return;
    const s = layout.s;
    for (const id of PARTS) {
      const [px, py] = PLACES[id].pin;
      const x = v.s * px + v.tx, y = v.s * py + v.ty;
      const row = ROWS.indexOf(id);
      const hx = layout.numbers * s - 12 * s, ey = layout.oy + (ROW_TOPS[row] + 11) * s, kx = layout.numbers * s - 34 * s;
      const shown = !openPart || openPart === id;
      const ang = Math.atan2(ey - y, kx - x), r = 9 * s;
      const g = svg.querySelector<SVGGElement>(`[data-part="${id}"]`);
      g?.querySelector('path')?.setAttribute('d', `M${hx} ${ey}H${kx}L${(x + r * Math.cos(ang)).toFixed(1)} ${(y + r * Math.sin(ang)).toFixed(1)}`);
      g?.querySelectorAll('circle').forEach((c) => { c.setAttribute('cx', String(x)); c.setAttribute('cy', String(y)); });
      g?.setAttribute('opacity', shown ? '1' : '0');
      const pin = box.querySelector<HTMLElement>(`[data-part="${id}"]`);
      if (pin) { pin.style.transform = `translate(${x}px, ${y}px)`; pin.hidden = !shown; }
    }
  };
  // when a panel closes, the keyboard goes back to whatever opened it
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onFocus = (e: FocusEvent) => { const t = e.target as HTMLElement; if (t instanceof HTMLElement && !t.closest('.panelbox, dialog')) opener.current = t; };
    addEventListener('focusin', onFocus);
    return () => removeEventListener('focusin', onFocus);
  }, []);
  // a column's scrollbar shows only while pointing at it or scrolling it
  useEffect(() => {
    const timers = new WeakMap<Element, number>();
    const onScroll = (e: Event) => {
      const t = e.target;
      if (!(t instanceof HTMLElement) || !t.classList.contains('col')) return;
      t.classList.add('scrolling');
      clearTimeout(timers.get(t));
      timers.set(t, window.setTimeout(() => t.classList.remove('scrolling'), 900));
    };
    addEventListener('scroll', onScroll, true);
    return () => removeEventListener('scroll', onScroll, true);
  }, []);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) {
      const el = opener.current;
      if (el?.isConnected && (el.offsetParent || getComputedStyle(el).position === 'fixed')) {
        el.focus({ preventScroll: true });
      } else {
        headingRef.current?.focus({ preventScroll: true });
      }
    }
    wasOpen.current = !!open;
  }, [open]);

  useLayoutEffect(placeWires);
  const findingsKey = verdict.findings.map((f) => f.id).join() + verdict.title;
  useLayoutEffect(() => { setFit(99); setAll(false); setNoFine(false); }, [findingsKey, layout.s, layout.wide]);
  useLayoutEffect(() => {
    const el = words.current;
    if (!layout.wide || all || !el || fit <= 1) return;
    const hasFine = (verdict.fine.length || verdict.unknown.length) && !noFine;
    const limit = layout.oy + (hasFine ? 780 : 975) * layout.s;
    if (el.getBoundingClientRect().bottom <= limit) return;
    if (hasFine) setNoFine(true); else setFit(Math.min(fit, verdict.findings.length) - 1);
  }, [layout.wide, layout.oy, layout.s, all, fit, noFine, findingsKey, verdict.findings.length, verdict.fine.length, verdict.unknown.length]);

  // ------------------------------------------------------------ what each control does
  const openRow = (id: Row) => { setOpen({ kind: 'part', id }); setHover(null); };
  const openFinding = (f: PcFinding) => {
    const part = partOfFinding(f, drives, models);
    setOpen(part ? { kind: 'part', id: part } : { kind: 'finding', id: f.id });
  };
  const back = () => { if (open?.kind === 'slow') slow.close(); setOpen(null); };

  const s = layout.s;
  const stageStyle = { '--s': s } as CSSProperties;
  const finding = open?.kind === 'finding' ? verdict.findings.find((f) => f.id === open.id) : null;
  let panel: ReactNode = null;
  if (open?.kind === 'part' && open.id === 'network') panel = <NetworkPanel row={rows[5]} onBack={back} />;
  else if (open?.kind === 'part') panel = <PartPanel row={{ ...rows[ROWS.indexOf(open.id)], reason: reasons[open.id as PartId] }} onBack={back} findings={verdict.findings} />;
  else if (open?.kind === 'finding') panel = <FindingPanel finding={finding ?? null} onBack={back} />;
  else if (open?.kind === 'slow') panel = <SlowAnswer onBack={back} />;
  const panelOver = panel !== null && !(layout.wide && layout.roomy && partOpen);

  const listed = layout.wide && !all ? verdict.findings.slice(0, fit) : verdict.findings;
  const hidden = verdict.findings.length - listed.length;
  const verdictColumn = (
    <div ref={words} className="words" aria-hidden={panelOver && layout.wide ? true : undefined} inert={panelOver && layout.wide ? true : undefined}>
      <h1 ref={headingRef} tabIndex={-1}>{verdict.mood === 'look' || verdict.mood === 'clear' || verdict.mood === 'act' ? verdict.title.replace(' is ', ' is\u00a0').replace('Your PC ', 'Your PC\n') : verdict.title}</h1>
      <p className="lead">{verdict.text}</p>
      {offline && <button className="b go retry" onClick={retry}>Try again</button>}
      {verdict.findings.length > 0 && (
        <ul className="look">
          {listed.map((f, i) => {
            const Icon = iconOf(f);
            const part = partOfFinding(f, drives, models);
            return (
              <li key={f.id} onPointerEnter={() => part && setHoverRow(part)} onPointerLeave={() => setHoverRow(null)}>
                <Icon size={23} strokeWidth={1.8} className="ic" aria-hidden />
                <div><h2>{f.title}</h2><p>{detailOf(f)}</p></div>
                <button className={`b${i === 0 ? ' go' : ''}`} onClick={() => openFinding(f)} onFocus={() => part && setHoverRow(part)} onBlur={() => setHoverRow(null)}>{sentence(f.button)}</button>
              </li>
            );
          })}
          {hidden > 0 && <li className="more"><button className="b" onClick={() => setAll(true)}>Show {hidden} more</button></li>}
        </ul>
      )}
      {!offline && <SlowButton onShowResult={() => setOpen({ kind: 'slow' })} />}
    </div>
  );
  const fine = verdict.fine.length > 0 || verdict.unknown.length > 0 ? (
    <footer className="fine" aria-label="What is fine">
      {verdict.fine.map((t) => <span key={t}><Check size={17} strokeWidth={2.6} aria-hidden />{t}</span>)}
      {verdict.unknown.map((t) => <span key={t} className="unknown"><X size={17} strokeWidth={2.2} aria-hidden />{t}</span>)}
    </footer>
  ) : null;

  const numbers = (
    <div className="numbers" role="list" aria-label="Live numbers">
      {rows.map((r, i) => {
        if (laptop && r.id === 'driveD' && !r.drive && drives.length) return null;
        const reason = reasons[r.id as PartId];
        const active = (hover ?? hoverRow) === r.id || openPart === r.id || (open?.kind === 'part' && open.id === r.id);
        const labelParts = [
          `${r.name.replace(/:$/, '')}: ${r.value}`,
          r.note,
          reason,
          r.look && !reason ? 'Needs a look' : '',
        ].filter(Boolean);
        return (
          <div role="listitem" key={r.id} className={`part${r.look ? ' look' : ''}${r.id === 'network' ? ' net' : ''}${active ? ' on' : ''}${reason ? ' why' : ''}`} style={{ '--top': ROW_TOPS[i] } as CSSProperties}>
            <button onClick={() => openRow(r.id)} onPointerEnter={() => setHoverRow(r.id)} onPointerLeave={() => setHoverRow(null)} onFocus={() => setHoverRow(r.id)} onBlur={() => setHoverRow(null)} aria-current={open?.kind === 'part' && open.id === r.id ? 'true' : undefined} aria-label={labelParts.join(', ')}>
              <h3>{r.name}</h3>
              <strong>{r.value}</strong>
              <small>{r.note}</small>
              {reason && <em className="reason">{reason}</em>}
              {laptop && r.drive && <span className="dbar" aria-hidden><i className={r.look ? 'look' : ''} style={{ width: `${r.drive.usedPct}%` }} /></span>}
              {r.history && <Spark values={r.history} color={r.id === 'network' ? '#7f93c9' : '#38e8d2'} />}
            </button>
            <p className="spread" aria-live="off" title={active && r.spread ? r.spread : undefined}>{active && r.spread ? r.spread : ''}</p>
          </div>
        );
      })}
    </div>
  );

  const showFallback = broken || contextLost;

  if (!layout.wide) {
    return (
      <div className={`narrow${laptop ? ' laptop' : ''}`} style={stageStyle}>
        <div className="flow">
          {panel ? <section className="panelbox">{panel}</section> : verdictColumn}
          {!laptop && (
            <div className={openPart ? 'pcbox near' : 'pcbox'}>
              {!broken && <canvas ref={canvas} className="pc" onPointerMove={(e) => setHover(pick(e))} onPointerLeave={() => setHover(null)} onClick={(e) => { const p = pick(e); if (p) openRow(p); }} style={{ cursor: hover ? 'pointer' : undefined, visibility: contextLost ? 'hidden' : 'visible' }} aria-hidden />}
              {showFallback && <img src={FALLBACK} alt="" className="fallback" />}
            </div>
          )}
          {numbers}
          {!panel && fine}
        </div>
      </div>
    );
  }
  const shiftLeft = layout.roomy && partOpen ? layout.left - (layout.ox / s + 72) : 0;
  const shiftRight = layout.numbers - (layout.ox / s + 1352);
  const roomyOpen = layout.roomy && partOpen;
  return (
    <div className={`wide${laptop ? ' laptop' : ''}${open ? ' opened' : ''}${roomyOpen ? ' roomy-open' : ''}`} style={stageStyle}>
      {!laptop && (
        <>
          {!broken && <canvas ref={canvas} className="pc" aria-hidden onPointerMove={(e) => setHover(pick(e))} onPointerLeave={() => setHover(null)} onClick={(e) => { const p = pick(e); if (p) openRow(p); }} style={{ cursor: hover ? 'pointer' : undefined, visibility: contextLost ? 'hidden' : 'visible' }} />}
          {showFallback && <img src={FALLBACK} alt="" className="pc fallback" style={{ left: layout.ox, top: layout.oy, width: 1600 * s, height: 1000 * s }} />}
        </>
      )}
      {!laptop && !showFallback && (
        <svg ref={wires} className="wires" aria-hidden>
          {PARTS.map((id) => (
            <g key={id} data-part={id} className={`${look.parts[id].tint === ORANGE ? 'look' : ''}${(hover ?? hoverRow) === id || openPart === id ? ' on' : ''}`}>
              <path /><circle r={9 * s} /><circle r={3 * s} />
            </g>
          ))}
        </svg>
      )}
      <div className={`col left${all ? ' all' : ''}`} style={{ left: `${(layout.ox / s + 72) / 10}rem`, transform: `translateX(${shiftLeft * s}px)` }}>
        <div className={`fade${panelOver ? ' gone' : ''}`}>{verdictColumn}{laptop && fine}</div>
      </div>
      {!laptop && <div className={`col fineCol${panelOver || all || noFine ? ' gone' : ''}`} style={{ left: `${(layout.ox / s + 72) / 10}rem`, transform: `translateX(${shiftLeft * s}px)` }}>{fine}</div>}
      {panel && <section className="col panelbox" style={{ left: `${layout.panel / 10}rem` }} key={open?.kind === 'part' ? 'part' : open?.kind}>{panel}</section>}
      {!laptop && !showFallback && (
        <div ref={pins} className="pins">
          {PARTS.map((id) => (
            <button key={id} data-part={id} className="pin" aria-label={`${rows[ROWS.indexOf(id)].name.replace(/:$/, '')} in the PC`} onClick={() => openRow(id)} onPointerEnter={() => setHover(id)} onPointerLeave={() => setHover(null)} onFocus={() => setHover(id)} onBlur={() => setHover(null)} />
          ))}
        </div>
      )}
      <div className="col right" style={{ left: `${(layout.ox / s + 1352) / 10}rem`, transform: `translateX(${shiftRight * s}px)` }}>{numbers}</div>
    </div>
  );
}

/** "Why is my PC slow?", and its countdown while it runs. */
function SlowButton({ onShowResult }: { onShowResult(): void }) {
  const slow = useSlow();
  if (slow.running && !slow.result) {
    return (
      <div className="ask running" role="status">
        <div className="clock" style={{ '--p': slow.progress } as CSSProperties} aria-hidden><Gauge size={23} strokeWidth={2} /></div>
        <p><b>Watching your PC.</b> {slow.left} seconds left.</p>
        <button className="b" onClick={slow.close}>Cancel</button>
      </div>
    );
  }
  if (slow.result) {
    return (
      <div className="ask">
        <button className="slow" onClick={onShowResult}><Gauge size={23} strokeWidth={2} aria-hidden />See what we found</button>
        <p>Your last slow check<br />answer is ready.</p>
      </div>
    );
  }
  return (
    <div className="askWrap">
      <div className="ask">
        <button className="slow" onClick={slow.start}><Gauge size={23} strokeWidth={2} aria-hidden />Why is my PC slow?</button>
        <p>Watches your PC for<br />30 seconds and tells you.</p>
      </div>
      {slow.error && <p className="said err" role="alert">{slow.error}</p>}
    </div>
  );
}
