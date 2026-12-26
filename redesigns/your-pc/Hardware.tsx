// Hardware, design A: "Inside your PC". The whole PC seen straight on, a pin on each part, the list of parts on the
// left and the chosen part's details on the right. From hardware/pictures/a-inside-your-pc.png (and -wide.png).
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, BatteryCharging, CircleAlert, CircleCheck, CircuitBoard, Copy, Check, Cpu, Eye, EyeOff,
  HardDrive, MemoryStick, Monitor, Network, RefreshCw, X, type LucideIcon,
} from 'lucide-react';
import {
  type HardwareInventory, type Signal, formatBytes, useConnection, useDrives, useHardware, useProfile, useSignals, useSlow, useVerdict,
} from '../shared/rig';
import {
  type DiskInfo, type HwRow, type Kind, PIN_POINTS, boardName, makerOf, formatWh, inWords, mainAdapter, rowsOf, scannedAgo, shortCpu, sizeOf, specSheet, summaryOf,
} from './hardware-data';
import { FRAME, HardwareScene, type Shot } from './hardware-scene';
import { lightsFor } from './lights';
import { PART_INDEX, PARTS, type Look, type PartId, type View } from './scene';
import './hardware.css';

const ICONS: Record<Kind, LucideIcon> = { cpu: Cpu, board: CircuitBoard, memory: MemoryStick, gpu: Monitor, drive: HardDrive, network: Network, battery: BatteryCharging };
const date = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
};
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
const said = (v: boolean | null | undefined, on: string, off: string) => (v === true ? on : v === false ? off : 'Windows did not say');

// ------------------------------------------------------------ where everything goes

/** The two cameras of the pictures, from hardware/art/final.sh. They must match art/hardware-layers.mjs. */
const CAMS: Record<Shot, { zoom: number; shift: [number, number] }> = { hw: { zoom: 3.15, shift: [.02, -.085] }, 'hw-wide': { zoom: 3.6, shift: [0, -.06] } };
function project(shot: Shot, p: [number, number, number]): [number, number] {
  const { zoom, shift } = CAMS[shot];
  const [W, H] = FRAME[shot];
  const A = 11 * Math.PI / 180, E = 15 * Math.PI / 180, look = [.05, 2.5, .1];
  const dir = [Math.sin(A) * Math.cos(E), Math.sin(E), Math.cos(A) * Math.cos(E)];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const eye = look.map((x, i) => x + dir[i] * 26), f = dir.map((x) => -x);
  const rr = [f[1] * 0 - f[2] * 1, f[2] * 0 - f[0] * 0, f[0] * 1 - f[1] * 0], n = Math.hypot(...rr), r = rr.map((x) => x / n);
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const v = p.map((x, i) => x - eye[i]), z = dot(v, f);
  return [W / 2 + (dot(v, r) / z * zoom + shift[0]) * H, H / 2 - (dot(v, u) / z * zoom + shift[1]) * H];
}

interface Frame {
  narrow: boolean;
  shot: Shot;
  /** Pixels per unit of the picture, and where the frame's left top corner is, in px. */
  u: number;
  ox: number;
  oy: number;
  /** The frame in units: as wide as the window in the ultrawide one. */
  W: number;
  H: number;
  /** Where the picture's left edge is in the frame. */
  artX: number;
  /** The left edge of the words, the panel's left edge and its top, in units. */
  edge: number;
  panelX: number;
  panelY: number;
  listY: number;
}
/** On a laptop: the list (356 units), a gap, and the panel (1008 units). */
const LAPTOP = 1456;
function frameOf(vw: number, vh: number, laptop: boolean): Frame {
  const s = Math.min(vw / 1600, vh / 1000);
  if (s < .85) return { narrow: true, shot: 'hw', u: 1, ox: 0, oy: 0, W: vw, H: vh, artX: 0, edge: 0, panelX: 0, panelY: 0, listY: 0 };
  // only a truly wide window gets the ultrawide picture: just past 2:1 the normal one lines the words up with the Overview
  if (vw / vh > 2.4) {
    // the ultrawide picture: 1290 units high, as wide as the window
    // a laptop has no PC to show: the list and a wide panel stand side by side, as one group in the middle
    const u = vh / 1290, W = vw / u, edge = laptop ? (W - LAPTOP) / 2 : Math.max(72, (W - 2600) / 2);
    return { narrow: false, shot: 'hw-wide', u, ox: 0, oy: 0, W, H: 1290, artX: (W - 3440) / 2, edge, panelX: laptop ? edge + 448 : W - edge - 392, panelY: 170, listY: 420 };
  }
  return { narrow: false, shot: 'hw', u: s, ox: (vw - 1600 * s) / 2, oy: (vh - 1000 * s) / 2, W: 1600, H: 1000, artX: 0, edge: 72, panelX: laptop ? 72 + 448 : 1144, panelY: 150, listY: 392 };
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

/** The part that was open last, while the app runs: coming back shows it again. The chosen picture opens on Memory. */
let remembered: string | null = 'memory';

// ------------------------------------------------------------ small pieces

function Spark({ values }: { values: number[] }) {
  const v = values.slice(-60);
  if (v.length < 2) return null;
  const hi = Math.max(...v) * 1.15 || 1, lo = Math.min(...v) * .6;
  const sm = v.map((_, i) => { const a = v.slice(Math.max(0, i - 1), i + 2); return a.reduce((x, y) => x + y, 0) / a.length; });
  const d = sm.map((y, i) => `${i ? 'L' : 'M'}${(i / (sm.length - 1) * 96).toFixed(1)} ${(1 + 30 - ((y - lo) / Math.max(1e-6, hi - lo)) * 30).toFixed(1)}`).join('');
  return <svg className="spark" viewBox="0 0 96 32" preserveAspectRatio="none" fill="none" aria-hidden><path d={d} stroke="#38e8d2" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function Facts({ items, title }: { items: Array<[string, ReactNode] | null | false | '' | undefined>; title?: string }) {
  const list = items.filter(Boolean) as Array<[string, ReactNode]>;
  if (!list.length) return null;
  return (
    <>
      {title && <h3 className="fhead">{title}</h3>}
      <dl className="hfacts">{list.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    </>
  );
}

function Live({ big, lines, chart }: { big: string; lines: [string, string]; chart?: ReactNode }) {
  return <div className="live"><strong className={big.length > 5 ? 'long' : undefined}>{big}</strong><p>{lines[0]}<br />{lines[1]}</p>{chart}</div>;
}

// ------------------------------------------------------------ what each panel shows

interface PanelData { head: string; text: string; live?: ReactNode; body: ReactNode }

function cpuPanel(hw: HardwareInventory, sig: Signal | undefined): PanelData {
  const c = hw.cpu;
  const ghz = c.maxClockMhz ? `${(c.maxClockMhz / 1000).toFixed(1)} GHz` : null;
  const cache = (kb: number | null) => (kb === null || kb <= 0 ? null : kb >= 1024 ? `${(kb / 1024).toFixed(kb % 1024 === 0 ? 0 : 1)} MB` : `${kb} KB`);
  return {
    head: shortCpu(c.name),
    text: `${inWords(c.cores)} cores and ${c.threads} threads${ghz ? `, up to ${ghz}` : ''}.`,
    live: sig && sig.load !== null ? <Live big={sig.value} lines={['busy now', sig.peak !== '—' ? `highest ${sig.peak}` : '']} chart={<Spark values={sig.history} />} /> : null,
    body: <Facts items={[['Full name', c.name], ['Socket', c.socket || '—'], ['Cores', String(c.cores)], ['Threads', String(c.threads)], ghz && ['Top speed', ghz], ['Level 2 cache', cache(c.l2CacheKb) ?? '—'], ['Level 3 cache', cache(c.l3CacheKb) ?? '—'], ['Virtualization', said(c.virtualizationEnabled, 'On', 'Off')]]} />,
  };
}

function boardPanel(hw: HardwareInventory): PanelData {
  const m = hw.motherboard, os = hw.os;
  const tpm = m.tpmReady ? 'Ready' : m.tpmPresent ? 'There, not ready' : m.tpmPresent === false ? 'None found' : 'Windows did not say';
  const sb = m.secureBoot === true ? 'Secure Boot is on' : m.secureBoot === false ? 'Secure Boot is off' : 'Windows did not say whether Secure Boot is on';
  const tpmText = m.tpmReady ? ' and the security chip (TPM) is ready' : m.tpmPresent ? ', and the security chip (TPM) is there but not ready' : m.tpmPresent === false ? ', and no security chip (TPM) was found' : '';
  return {
    head: boardName(hw),
    text: `${m.manufacturer ? `Made by ${makerOf(m.manufacturer)}. ` : ''}${sb}${tpmText}.`,
    body: (
      <>
        <Facts items={[['Revision', m.version || '—'], m.systemModel && m.systemModel !== m.product ? ['System', m.systemModel] : null, ['BIOS', [m.biosVendor, m.biosVersion].filter(Boolean).join(' ') || '—'], ['BIOS date', date(m.biosDate) ?? '—'], ['Secure Boot', said(m.secureBoot, 'On', 'Off')], ['TPM', tpm]]} />
        <Facts title="Windows" items={[['Edition', (os.caption || 'Windows').replace(/^Microsoft\s+/, '')], ['Version', os.version || '—'], ['Build', os.build || '—'], ['Type', os.architecture || '—'], ['Installed', date(os.installDate) ?? '—']]} />
      </>
    ),
  };
}

function memoryPanel(hw: HardwareInventory, sig: Signal | undefined): PanelData {
  const mods = hw.memory.modules;
  const makers = [...new Set(mods.map((m) => makerOf(m.manufacturer ?? undefined)).filter(Boolean))];
  const speeds = [...new Set(mods.map((m) => m.speedMhz).filter(Boolean))];
  const n = mods.length;
  const sticks = n ? `${inWords(n)} ${makers.length === 1 ? `${makers[0]} ` : ''}stick${n === 1 ? '' : 's'}${speeds.length === 1 ? ` at ${speeds[0]} MHz` : ''}. ` : '';
  return {
    head: `${formatBytes(hw.memory.totalInstalledBytes, 0)} ${mods[0]?.typeLabel ?? ''}`.trim(),
    text: `${sticks}Windows can use ${formatBytes(hw.memory.usableBytes, 1)} of it.`,
    live: sig && sig.load !== null ? <Live big={sig.value} lines={['in use now', sig.note]} chart={<Spark values={sig.history} />} /> : null,
    body: n ? (
      <ul className="cards">
        {mods.map((m, i) => (
          <li key={i}>
            <MemoryStick className="ci" aria-hidden />
            <div><h3>{[m.slot, m.bank && sentence(m.bank)].filter(Boolean).join(' · ') || `Stick ${i + 1}`}</h3><p>{m.manufacturer || m.partNumber ? <>{m.manufacturer}{m.partNumber && <span className="pn" title={m.partNumber}>{m.partNumber}</span>}</> : m.formFactorLabel}</p></div>
            <em>{formatBytes(m.capacityBytes, 0)}<small>{m.speedMhz ? `${m.speedMhz} MHz` : m.formFactorLabel}</small></em>
          </li>
        ))}
      </ul>
    ) : <p className="note">Windows did not list the sticks.</p>,
  };
}

function gpuPanel(hw: HardwareInventory, i: number, sig: Signal | undefined): PanelData {
  const g = hw.gpus[i];
  const temp = sig?.note ? sig.note.replace(/°C$/, ' °C') : '';
  return {
    head: g.name,
    text: `${g.vramBytes > 0 ? `${formatBytes(g.vramBytes, 0)} of its own memory.` : 'It shares the memory of the PC.'}${g.resolution ? ` Screen ${g.resolution.replace('x', ' × ')}${g.refreshRateHz ? ` at ${g.refreshRateHz} Hz` : ''}.` : ''}`,
    live: i === 0 && sig && sig.load !== null ? <Live big={sig.value} lines={['busy now', temp]} chart={<Spark values={sig.history} />} /> : null,
    body: <Facts items={[['Maker', g.vendor || '—'], ['Driver', g.driverVersion || '—'], ['Driver date', date(g.driverDate) ?? '—'], g.videoProcessor && g.videoProcessor !== g.name ? ['Chip', g.videoProcessor] : null, ['Status', g.status ? (/^ok$/i.test(g.status) ? 'Working' : g.status) : 'Windows did not say']]} />,
  };
}

function hours(h: number | null): string {
  if (h === null || h < 0) return '—';
  const days = Math.round(h / 24);
  return `${h.toLocaleString('en-GB')} hours${h >= 24 ? `, ${days < 365 ? `${days.toLocaleString('en-GB')} days` : `${(h / 8760).toFixed(1)} years`}` : ''}`;
}

function drivePanel(d: DiskInfo, reason: string | undefined): PanelData {
  const { disk } = d, s = disk.smart;
  const v = d.volumes[0];
  // the size is that of its drive letter, as the Overview shows it; the whole disk only when no letter is matched
  const kind = [disk.busType, disk.mediaType].filter((x) => x && !/unspecified/i.test(x)).join(' ');
  const where = v
    ? `${kind} drive. ${d.volumes.map((x) => `Drive ${x.drive}${x.label ? ` (${x.label})` : ''}`).join(' and ')} ${d.volumes.length > 1 ? 'are' : 'is'} on it: ${formatBytes(v.freeBytes, 0)} free of ${sizeOf(v.totalBytes)}.`
    : `${kind} drive of ${sizeOf(disk.sizeBytes)}. RigPulse cannot tell which drive letter is on it.`;
  const errors = s?.uncorrectedErrors ?? null;
  const total = s && (s.readErrorsTotal !== null || s.writeErrorsTotal !== null) ? (s.readErrorsTotal ?? 0) + (s.writeErrorsTotal ?? 0) : null;
  const temp = s?.temperatureC != null ? `${s.temperatureC} °C${s.thermalStatus ? `, ${s.thermalStatus}` : ''}` : null;
  return {
    head: disk.model,
    text: `${where}${reason === 'may be failing' ? ' Windows reports a problem with it: copy your important files now.' : ''}`,
    live: v ? (
      <div className="live">
        <strong>{Math.round(v.usedPct)}%</strong><p>full<br />{formatBytes(v.freeBytes, 0)} free</p>
        <span className={`bar${reason === 'getting full' || reason === 'almost full' ? ' look' : ''}`} aria-hidden><i style={{ width: `${v.usedPct}%` }} /></span>
      </div>
    ) : null,
    body: (
      <>
        <Facts items={[
          ['Health', disk.healthStatus || '—'],
          s?.status === 'available' && s.healthRemainingPct !== null && ['Life left', `${s.healthRemainingPct}%${s.wearPct !== null ? ` (${s.wearPct}% worn)` : ''}`],
          s?.status === 'available' && temp && ['Temperature', temp],
          s?.status === 'available' && s.powerOnHours !== null && ['Powered on', hours(s.powerOnHours)],
          s?.status === 'available' && (errors !== null || total !== null) && ['Errors', errors !== null ? (errors === 0 ? 'None' : `${errors.toLocaleString('en-GB')} it could not fix`) : `${total!.toLocaleString('en-GB')} read and write`],
          s?.status === 'available' && errors !== null && total !== null && total > 0 && ['Read and write errors', total.toLocaleString('en-GB')],
          ['Firmware', disk.firmwareVersion || '—'],
          disk.operationalStatus && !/^ok$/i.test(disk.operationalStatus) && ['Windows says', disk.operationalStatus],
        ]} />
        {s?.status === 'requires-admin' && <p className="note">Run RigPulse as administrator to see its temperature, wear and errors.</p>}
        {(!s || s.status === 'unavailable') && <p className="note">This drive does not report its temperature, wear or errors.</p>}
      </>
    ),
  };
}

function NetworkBody({ hw }: { hw: HardwareInventory }) {
  const [mac, setMac] = useState(false);
  return (
    <>
      <ul className="cards">
        {hw.network.map((n, i) => (
          <li key={i}>
            <Network className="ci" aria-hidden />
            <div><h3>{n.name}</h3><p>{n.description}</p><p className="mac">{mac ? `MAC ${n.mac || '—'}` : 'MAC hidden'}</p></div>
            <em className={/^up$/i.test(n.status) ? '' : 'off'}>{/^up$/i.test(n.status) ? 'Connected' : 'Not connected'}<small>{n.linkSpeed ?? ''}</small></em>
          </li>
        ))}
      </ul>
      <button className="b small macb" onClick={() => setMac(!mac)} aria-pressed={mac}>{mac ? <EyeOff aria-hidden /> : <Eye aria-hidden />}{mac ? 'Hide MAC addresses' : 'Show MAC addresses'}</button>
    </>
  );
}

function networkPanel(hw: HardwareInventory, sig: Signal | undefined): PanelData {
  const a = mainAdapter(hw);
  const up = /^up$/i.test(a.status);
  return {
    head: a.description || a.name,
    text: up ? `${a.name} is connected${a.linkSpeed ? ` at ${a.linkSpeed}` : ''}.` : 'No adapter is connected.',
    live: sig && sig.value !== '—' && up ? <Live big={sig.value} lines={['moving now', sig.note ? `on a ${sig.note} line` : '']} chart={<Spark values={sig.history} />} /> : null,
    body: <NetworkBody hw={hw} />,
  };
}

function batteryPanel(b: NonNullable<HardwareInventory['batteries']>[number]): PanelData {
  const runtime = b.estimatedRunTimeMin && b.estimatedRunTimeMin > 0 ? `${Math.floor(b.estimatedRunTimeMin / 60)}h ${b.estimatedRunTimeMin % 60}m` : null;
  return {
    head: b.healthPct !== null ? `${b.healthPct}% health` : b.name,
    text: `${b.fullChargedCapacityMwh !== null && b.designCapacityMwh !== null ? `It holds ${formatWh(b.fullChargedCapacityMwh)} of the ${formatWh(b.designCapacityMwh)} it was made for. ` : ''}${b.isPluggedIn ? 'Plugged in' : 'On battery'}${b.isCharging ? ', charging' : ''}.`,
    live: b.chargePct !== null ? (
      <div className="live"><strong>{b.chargePct}%</strong><p>charged<br />{runtime ? `${runtime} left` : b.statusLabel}</p><span className="bar" aria-hidden><i style={{ width: `${b.chargePct}%` }} /></span></div>
    ) : null,
    body: <Facts items={[['Name', b.name], b.manufacturer && ['Maker', b.manufacturer], ['Status', b.statusLabel], b.cycleCount !== null && ['Charge cycles', String(b.cycleCount)], b.wearPct !== null && ['Worn', `${b.wearPct}%`], b.chemistryLabel && ['Kind', b.chemistryLabel], b.voltageMv !== null && ['Voltage', `${(b.voltageMv / 1000).toFixed(2)} V`]]} />,
  };
}

function panelOf(row: HwRow, hw: HardwareInventory, signals: Signal[]): PanelData {
  const sig = (id: Signal['id']) => signals.find((s) => s.id === id);
  switch (row.kind) {
    case 'cpu': return cpuPanel(hw, sig('cpu'));
    case 'board': return boardPanel(hw);
    case 'memory': return memoryPanel(hw, sig('memory'));
    case 'gpu': return gpuPanel(hw, Number(row.id.split(':')[1]), sig('gpu'));
    case 'drive': return drivePanel(row.disk!, row.reason);
    case 'network': return networkPanel(hw, sig('network'));
    case 'battery': return batteryPanel(row.battery!);
  }
}

/** The number on a part's pin. */
function pinValue(row: HwRow, hw: HardwareInventory, signals: Signal[]): string {
  const sig = (id: Signal['id']) => signals.find((s) => s.id === id);
  if (row.kind === 'cpu' || row.kind === 'memory') { const s = sig(row.kind); return s && s.load !== null ? s.value : '—'; }
  if (row.kind === 'gpu') { const s = sig('gpu'); return s?.note ? s.note.replace(/°C$/, ' °C') : s && s.load !== null ? s.value : '—'; }
  if (row.kind === 'board') return hw.motherboard.secureBoot === true ? 'Secure Boot on' : hw.motherboard.secureBoot === false ? 'Secure Boot off' : 'BIOS ' + (hw.motherboard.biosVersion ?? '');
  if (row.kind === 'drive') { const v = row.disk!.volumes[0]; return v ? `${formatBytes(v.freeBytes, 0)} free` : sizeOf(row.disk!.disk.sizeBytes); }
  if (row.kind === 'network') return mainAdapter(hw).linkSpeed ?? (row.look ? 'Not connected' : '—');
  return '';
}

// ------------------------------------------------------------ the screen

export function Hardware() {
  const res = useHardware();
  const hw = res.data;
  const volumes = useDrives();
  const signals = useSignals();
  const verdict = useVerdict();
  const slow = useSlow();
  const { retry } = useConnection();
  const profile = useProfile();
  const laptop = Boolean(profile?.hasBattery);
  const offline = verdict.mood === 'offline';
  const { w, h } = useWindow();
  const F = frameOf(w, h, laptop);
  const rows = hw ? rowsOf(hw, volumes) : [];
  const [chosen, setChosenState] = useState<string | null>(remembered);
  const setChosen = (id: string | null) => { remembered = id; setChosenState(id); };
  const [hover, setHover] = useState<string | null>(null);
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const open = rows.find((r) => r.id === chosen) ?? null;
  const index = open ? rows.indexOf(open) : -1;
  const canvas = useRef<HTMLCanvasElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // A warning is never cut: where it does not fit after the model, it goes on a line of its own
  useLayoutEffect(() => {
    for (const li of listRef.current?.querySelectorAll<HTMLLIElement>('li.why') ?? []) {
      li.classList.remove('two');
      const md = li.querySelector<HTMLElement>('.md');
      if (md && md.scrollWidth > md.clientWidth + 1) li.classList.add('two');
    }
  });
  const scene = useRef<HardwareScene | null>(null);
  const [broken, setBroken] = useState(false);
  // a new canvas each time the graphics card drops the old one's picture
  const [canvasGen, setCanvasGen] = useState(0);
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);

  // ← → and Esc
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape' && open) { setChosen(null); return; }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && open && rows.length) {
        e.preventDefault();
        const next = rows[(index + (e.key === 'ArrowRight' ? 1 : rows.length - 1)) % rows.length];
        setChosen(next.id);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  // ------------------------------------------------------------ the PC
  useEffect(() => {
    if (laptop || !canvas.current) return;
    try {
      const sc = new HardwareScene(canvas.current);
      scene.current = sc;
      sc.onLost = () => setCanvasGen((g) => g + 1);
      sc.resize();
    } catch {
      setBroken(true);
    }
    return () => { scene.current?.destroy(); scene.current = null; };
  }, [laptop, F.narrow, canvasGen]);
  useEffect(() => {
    const sc = scene.current;
    if (!sc) return;
    void sc.use(F.shot).then((ok) => { if (!ok) setBroken(true); });
  }, [F.shot, laptop, F.narrow, canvasGen]);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ro = new ResizeObserver(() => { setBox({ w: c.clientWidth, h: c.clientHeight }); scene.current?.resize(); });
    ro.observe(c);
    return () => ro.disconnect();
  }, [laptop, F.narrow, canvasGen]);

  const view: View = F.narrow
    ? (() => { const bw = box?.w ?? 1, bh = box?.h ?? 1, s = Math.min(bw / 660, bh / 700); return { s, tx: bw / 2 - 804 * s, ty: bh / 2 - 598 * s }; })()
    : { s: F.u, tx: F.ox + F.artX * F.u, ty: F.oy };
  // pointing lights a part and dims the rest; the chosen one stays as it is, as in the picture
  const lit = rows.find((r) => r.id === hover && r.part > 0);
  const five = lit && PARTS.find((p) => PART_INDEX[p] === lit.part);
  const base = lightsFor({ signals, drives: volumes, findings: verdict.findings, offline, checked: verdict.progress.total ? verdict.progress.done / verdict.progress.total : 1, slow, hover: (five as PartId | undefined) ?? null, models: hw?.storage.map((d) => d.model) ?? [] });
  const look: Look = { ...base, parts: { ...base.parts } };
  if (lit && !five) { look.hover = [lit.part]; look.dim = 1; }
  // the bars of the two drives follow the drive letters matched to them by size
  for (const [part, id] of [[3, 'driveC'], [5, 'driveD']] as const) {
    const row = rows.find((r) => r.part === part);
    const v = row?.disk?.volumes[0];
    if (!hw) continue;
    const l = look.parts[id];
    look.parts[id] = v && l.on > 0 ? { ...l, value: Math.max(.02, Math.min(1, v.usedPct / 100)) } : { ...l, on: v ? l.on : 0, value: v ? l.value : 0 };
  }
  useEffect(() => {
    const sc = scene.current;
    if (!sc) return;
    sc.setLook(look);
    sc.setView(view);
    sc.setFloor(!F.narrow);
  });

  const pick = (e: { clientX: number; clientY: number }): HwRow | null => {
    const sc = scene.current;
    if (!sc) return null;
    const r = canvas.current!.getBoundingClientRect();
    const [fw, fh] = FRAME[F.shot];
    const x = (e.clientX - r.left - view.tx) / view.s, y = (e.clientY - r.top - view.ty) / view.s;
    const n = sc.partAt(x / fw, y / fh);
    return n ? rows.find((row) => row.part === n) ?? null : null;
  };

  // ------------------------------------------------------------ the wire from the chosen pin to the panel
  const panelRef = useRef<HTMLElement>(null);
  const [panelTop, setPanelTop] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = panelRef.current;
    setPanelTop(el && !F.narrow ? el.getBoundingClientRect().top : null);
  });

  const px = (x: number) => F.ox + x * F.u, py = (y: number) => F.oy + y * F.u;
  const pinAt = (row: HwRow): [number, number] | null => {
    const p = PIN_POINTS[row.part];
    if (!p) return null;
    const [x, y] = project(F.shot, p.p);
    return [px(F.artX + x), py(y)];
  };
  const showArt = !laptop && !broken;
  const openPin = open && showArt && !F.narrow ? pinAt(open) : null;
  let wire: string | null = null;
  if (openPin && panelTop !== null) {
    const x0 = openPin[0] + 15 * F.u, y0 = openPin[1], x1 = px(F.panelX), y1 = panelTop + 92 * F.u;
    wire = `M${x0} ${y0}C${(x0 + x1) / 2} ${y0} ${(x0 + x1) / 2} ${y1} ${x1} ${y1}`;
  }

  // ------------------------------------------------------------ what the controls do
  const copy = async () => {
    if (!hw) return;
    try { await navigator.clipboard.writeText(specSheet(hw)); setCopied('yes'); } catch { setCopied('no'); }
    setTimeout(() => setCopied(null), 2400);
  };
  const scanning = res.loading && Boolean(hw);
  const choose = (id: string) => setChosen(chosen === id ? null : id);

  const style = { '--u': F.u, '--ox': `${F.ox}px`, '--oy': `${F.oy}px` } as CSSProperties;
  const lead = hw ? summaryOf(rows) : offline ? 'RigPulse cannot reach your PC right now, so it cannot list its parts.' : res.error ? res.error : 'Reading the parts of your PC. This takes a few seconds.';

  const intro = (
    <section className="intro" style={F.narrow ? undefined : { left: px(F.edge), top: py(128) }}>
      <h1>Inside your PC</h1>
      <p className="lead">{lead}</p>
      <div className="acts">
        {hw ? (
          <>
            <button className="b go" onClick={() => void copy()}>{copied === 'yes' ? <Check aria-hidden /> : <Copy aria-hidden />}{copied === 'yes' ? 'Copied' : 'Copy PC specs'}</button>
            <button className="b ghost" onClick={res.reload} disabled={scanning}><RefreshCw aria-hidden className={scanning ? 'spin' : ''} />{scanning ? 'Scanning…' : 'Scan again'}</button>
          </>
        ) : (offline || res.error) && !res.loading ? (
          <button className="b go" onClick={() => { retry(); res.reload(); }}>Try again</button>
        ) : null}
      </div>
      <p className="when" role="status">{copied === 'no' ? 'The browser did not let RigPulse copy. Try again.' : copied === 'yes' ? 'The specs are on the clipboard.' : scanning ? 'Scanning your parts again…' : hw ? scannedAgo(hw.scannedAt, now) : ''}</p>
    </section>
  );

  const list = rows.length > 0 && (
    <ul ref={listRef} className="index" aria-label="Parts" style={F.narrow ? undefined : { left: px(F.edge), top: py(F.listY) }}>
      {rows.map((r) => {
        const Icon = ICONS[r.kind];
        return (
          <li key={r.id} className={`${r.look ? 'look' : ''}${r.reason ? ' why' : ''}${open?.id === r.id ? ' on' : ''}${hover === r.id ? ' hot' : ''}`}>
            <button onClick={() => choose(r.id)} onPointerEnter={() => setHover(r.id)} onPointerLeave={() => setHover(null)} onFocus={() => setHover(r.id)} onBlur={() => setHover(null)} aria-current={open?.id === r.id ? 'true' : undefined} aria-expanded={open?.id === r.id} aria-controls="hw-panel">
              <Icon className="ki" aria-hidden />
              <span className="nm"><b>{r.name}</b><span className="md" title={r.model}>{r.model}</span>{r.reason && <span className="rs"><i>, </i>{r.reason}</span>}</span>
              {r.look ? <CircleAlert className="st" aria-label="Worth a look" /> : <CircleCheck className="st" aria-label="Fine" />}
            </button>
          </li>
        );
      })}
    </ul>
  );

  let panel: ReactNode = null;
  if (open && hw) {
    const d = panelOf(open, hw, signals);
    const Icon = ICONS[open.kind];
    const prev = rows[(index + rows.length - 1) % rows.length], next = rows[(index + 1) % rows.length];
    panel = (
      <aside id="hw-panel" ref={panelRef} className={`panel${open.look ? ' look' : ''}`} aria-label={open.name} style={F.narrow ? undefined : { left: px(F.panelX), top: py(F.panelY), maxHeight: `${(F.H - F.panelY - 24) * F.u}px` }} key={open.id}>
        <div className="ptop">
          <span className="eyebrow"><Icon aria-hidden />{open.name}</span>
          <small>{index + 1} of {rows.length}</small>
          <button className="close" onClick={() => setChosen(null)} aria-label="Close the details"><X aria-hidden /></button>
        </div>
        <div className="pmain">
          <div className="phead">
            <h2 className={d.head.length > 22 ? 'long' : undefined}>{d.head}</h2>
            <p className="say">{d.text}</p>
            {d.live}
          </div>
          <div className="pbody">{d.body}</div>
        </div>
        {rows.length > 1 && (
          <div className="step">
            <button className="b" onClick={() => setChosen(prev.id)}><ArrowLeft aria-hidden />{prev.name}</button>
            <button className="b" onClick={() => setChosen(next.id)}>{next.name}<ArrowRight aria-hidden /></button>
          </div>
        )}
      </aside>
    );
  }

  const pins = showArt && !F.narrow && hw && (
    <div className="pins">
      {rows.filter((r) => r.part > 0).map((r) => {
        const at = pinAt(r);
        if (!at) return null;
        const left = PIN_POINTS[r.part].left;
        return (
          <button key={r.id} className={`pin${left ? ' left' : ''}${r.look ? ' look' : ''}${open?.id === r.id ? ' on' : ''}${hover === r.id ? ' hot' : ''}`} style={{ left: at[0], top: at[1] }}
            onClick={() => choose(r.id)} onPointerEnter={() => setHover(r.id)} onPointerLeave={() => setHover(null)} onFocus={() => setHover(r.id)} onBlur={() => setHover(null)}
            aria-label={`${r.name.replace(/:$/, '')} in the PC: ${pinValue(r, hw, signals)}`} tabIndex={-1}>
            <i /><span>{r.name}<b>{pinValue(r, hw, signals)}</b></span>
          </button>
        );
      })}
    </div>
  );

  const art = !laptop && (broken ? null : (
    <canvas key={canvasGen} ref={canvas} className="art" aria-hidden onPointerMove={(e) => { const r = pick(e); setHover(r?.id ?? null); }} onPointerLeave={() => setHover(null)}
      onClick={(e) => { const r = pick(e); if (r) setChosen(r.id); }} style={{ cursor: hover && rows.find((r) => r.id === hover)?.part ? 'pointer' : undefined }} />
  ));

  if (F.narrow) {
    return (
      <main className={`hw narrow-hw${laptop ? ' laptop' : ''}`} style={style}>
        {intro}
        {!laptop && !broken && <div className="artbox">{art}</div>}
        {panel}
        {list}
      </main>
    );
  }
  return (
    <main className={`hw wide-hw${laptop ? ' laptop' : ''}${F.shot === 'hw-wide' ? ' ultra' : ''}`} style={style}>
      {art}
      {wire && <svg className="wire" aria-hidden><path d={wire} /></svg>}
      {pins}
      {intro}
      {list}
      {panel ?? (laptop && hw && <p className="panel none" style={{ left: px(F.panelX), top: py(F.panelY) }}>Choose a part on the left to see everything RigPulse reads about it.</p>)}
    </main>
  );
}
