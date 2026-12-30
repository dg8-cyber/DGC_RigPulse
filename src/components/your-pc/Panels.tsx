import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown } from 'lucide-react';
import {
  type CleanerTarget, type PcFinding, type RunningApp, type SlowCheckAction, act, formatBitrate, formatBytes, formatTransferRate,
  useAdmin, useDrivers, useHardware, useJunk, useProfile, useRoute, useRunningApps, useSecurity, useSignals, useSlow, useThreads,
} from './rigBridge';
import type { RowData } from './Overview';
import { PAGE as SAFETY_PAGE } from './safety-data';

const pct = (x: number) => `${Math.round(x)}%`;
const TB = 1024 ** 4;

/** The head of every panel: Back, the name, what it is, the value now. */
function Head({ name, product, value, note, onBack, look, reason }: { name: string; product?: string | null; value?: string; note?: string; onBack(): void; look?: boolean; reason?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return (
    <header className="phead">
      <button ref={ref} className="back" onClick={onBack}><ArrowLeft size={18} strokeWidth={2.2} aria-hidden />Back</button>
      <h2>{name}</h2>
      {product && <p className="product">{product}</p>}
      {value && <p className={`now${look ? ' look' : ''}`}><strong>{value}</strong>{note && <span>{note}</span>}</p>}
      {reason && <p className="reason">{reason}</p>}
    </header>
  );
}

/** The last four minutes, on a scale you can read. Point or use the arrow keys to read a value. */
/** A round top for the scale, in the steps the unit counts in (1000 or 1024). */
export function niceCeil(v: number, base: number) {
  if (!(v > 0)) return base;
  const unit = base ** Math.floor(Math.log(v) / Math.log(base));
  const r = v / unit, p = 10 ** Math.floor(Math.log10(r)), m = r / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p * unit;
}

export function Chart({ values, max: given, format, label, nice }: { values: number[]; max: number; format(x: number): string; label: string; nice?: number }) {
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => setAt(null), [label]);
  const W = 460, H = 154, bottom = 24, top = 12;
  const n = values.length;
  // Minimum 2*base keeps half-tick at 1 KB/s or 1 Kbps so formatTransferRate/formatBitrate never repeat "0 MB/s" / "0 Mbps"
  const max = nice ? Math.max(nice * 2, niceCeil(Math.max(...values, 0) * 1.05, nice)) : given;
  const tick = (v: number) => format(v).replace(/\.0(?= )/, '');
  const left = Math.max(...[0, .5, 1].map((f) => tick(max * f).length)) * 9 + 18;
  const desc = useId();
  if (n < 2) return <p className="soft">Not enough readings yet.</p>;
  const safeAt = at !== null && at < n ? at : null;
  const x = (i: number) => left + (i / (n - 1)) * (W - left - 8);
  const y = (v: number) => top + (1 - Math.min(1, v / max)) * (H - top - bottom);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  const hi = values.indexOf(Math.max(...values));
  const minutes = Math.round((n - 1) * 1.5 / 60);
  const shown = safeAt ?? n - 1;
  const ago = Math.round((n - 1 - shown) * 1.5);
  return (
    <figure className="chart">
      <figcaption id={desc}>{label}, the last {minutes >= 1 ? `${minutes} minute${minutes === 1 ? '' : 's'}` : `${Math.round((n - 1) * 1.5)} seconds`}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={desc} tabIndex={0}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); const px = (e.clientX - r.left) / r.width * W; setAt(Math.max(0, Math.min(n - 1, Math.round((px - left) / (W - left - 8) * (n - 1))))); }}
        onPointerLeave={() => setAt(null)}
        onKeyDown={(e) => { if (e.key === 'ArrowLeft') { setAt(Math.max(0, shown - 1)); e.preventDefault(); } if (e.key === 'ArrowRight') { setAt(Math.min(n - 1, shown + 1)); e.preventDefault(); } }}
        onBlur={() => setAt(null)}>
        {[0, .5, 1].map((f) => (
          <g key={f}>
            <line x1={left} x2={W - 8} y1={y(max * f)} y2={y(max * f)} className="grid" />
            <text x={left - 8} y={y(max * f) + 5} textAnchor="end" className="tick">{tick(max * f)}</text>
          </g>
        ))}
        <text x={left} y={H - 4} className="tick">{minutes >= 1 ? `${minutes} min ago` : 'then'}</text>
        <text x={W - 8} y={H - 4} textAnchor="end" className="tick">now</text>
        <path d={d} className="line" />
        {safeAt === null && <circle cx={x(n - 1)} cy={y(values[n - 1])} r="3.5" className="dot" />}
        {safeAt !== null && (
          <g>
            <line x1={x(safeAt)} x2={x(safeAt)} y1={top} y2={H - bottom} className="cursor" />
            <circle cx={x(safeAt)} cy={y(values[safeAt])} r="4" className="dot" />
          </g>
        )}
      </svg>
      <p className="reading" aria-live={safeAt === null ? 'off' : 'polite'}>{safeAt === null ? `Now ${format(values[n - 1])}. Highest ${format(values[hi])}.` : `${format(values[safeAt])}, ${ago ? `${ago} seconds ago` : 'now'}`}</p>
    </figure>
  );
}

function Facts({ items }: { items: Array<[string, ReactNode]> }) {
  const shown = items.filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== '—');
  if (!shown.length) return null;
  return <dl className="facts">{shown.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

// ------------------------------------------------------------ the parts

export function PartPanel({ row, onBack, findings }: { row: RowData; onBack(): void; findings: PcFinding[] }) {
  const profile = useProfile();
  const { data: hw } = useHardware();
  const signals = useSignals();
  const disk = signals.find((s) => s.id === 'disk')!;
  const { id } = row;
  const product =
    id === 'cpu' ? profile?.cpuName :
    id === 'gpu' ? profile?.gpus[0]?.name :
    id === 'memory' ? (hw?.memory.modules.length ? `${formatBytes(hw.memory.totalInstalledBytes, 0)} ${hw.memory.modules[0].typeLabel}${hw.memory.modules[0].speedMhz ? `, ${hw.memory.modules[0].speedMhz} MHz` : ''}, ${hw.memory.modules.length} sticks` : null) :
    (id === 'driveC' || id === 'driveD') ? (hw?.storage[id === 'driveC' ? 0 : 1]?.model ?? null) : null;
  const sig = row.signal;
  return (
    <div className="panel">
      <Head name={row.name} product={product} value={row.value} note={row.note} onBack={onBack} look={row.look} reason={row.reason} />
      {sig && <Chart key={row.id} values={sig.history} max={sig.max} format={pct} label={`${row.name} in use`} />}
      {id === 'cpu' && <Processor />}
      {id === 'memory' && <Apps />}
      {id === 'gpu' && sig && <Facts items={[['Busy now', sig.value], ['Temperature', row.note || null], ...sig.details.filter(([k]) => k !== 'Highest so far')]} />}
      {(id === 'driveC' || id === 'driveD') && <DrivePart key={row.id} row={row} findings={findings} storage={hw?.storage[id === 'driveC' ? 0 : 1] ?? null} disk={disk} />}
    </div>
  );
}

function Processor() {
  const threads = useThreads();
  const profile = useProfile();
  return (
    <section className="block">
      <h3>Load per thread</h3>
      <div className="threads" role="list" aria-label="How busy each thread is">
        {threads.map((t, i) => (
          <div role="listitem" key={i} className="thread" title={`Thread ${i + 1}: ${pct(t)}`} aria-label={`Thread ${i + 1}: ${pct(t)}`}>
            <span style={{ height: `${Math.max(2, t)}%` }} />
          </div>
        ))}
      </div>
      <Facts items={[
        ['Speed', profile?.cpuMaxMhz ? `${(profile.cpuMaxMhz / 1000).toFixed(1)} GHz` : null],
        ['Cores and threads', profile ? `${profile.cpuCores} cores, ${profile.cpuThreads} threads` : null],
        ['Temperature', 'Windows does not report it for this processor'],
      ]} />
    </section>
  );
}

/** Apps by memory. Closing one takes two steps. */
function Apps() {
  const apps = useRunningApps();
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const top = Math.max(1, ...apps.map((a) => a.memoryBytes));
  const close = async (app: RunningApp) => {
    setBusy(app.id);
    try { await act.closeApp(app); setSaid(`${app.name} was closed.`); } catch (e) { setSaid(e instanceof Error ? e.message : String(e)); }
    setBusy(null); setAsking(null);
  };
  return (
    <section className="block">
      <h3>Apps by memory</h3>
      {said && <p className="said" role="status">{said}</p>}
      <ul className="apps">
        {apps.slice(0, 8).map((a) => (
          <li key={a.id}>
            <div className="app">
              <span className="name">{a.name}{a.programCount > 1 && <small> {a.programCount} programs</small>}</span>
              <span className="mem">{formatBytes(a.memoryBytes)}</span>
              <span className="bar" aria-hidden><i style={{ width: `${(a.memoryBytes / top) * 100}%` }} /></span>
            </div>
            {a.canClose && (asking === a.id ? (
              <div className="confirm" role="group" aria-label={`Close ${a.name}?`}>
                <span>Unsaved work in it is lost.</span>
                <button className="b go" disabled={busy === a.id} onClick={() => void close(a)}>{busy === a.id ? 'Closing…' : 'Close it'}</button>
                <button className="b" autoFocus onClick={() => setAsking(null)}>Keep it</button>
              </div>
            ) : <button className="b small" onClick={() => { setAsking(a.id); setSaid(null); }} aria-label={`Close ${a.name}`}>Close</button>)}
          </li>
        ))}
      </ul>
    </section>
  );
}

function DrivePart({ row, findings, storage, disk }: { row: RowData; findings: PcFinding[]; storage: { smart?: { temperatureC: number | null; healthRemainingPct: number | null; powerOnHours: number | null } ; healthStatus: string } | null; disk: { history: number[]; max: number } }) {
  const d = row.drive;
  const finding = findings.find((f) => d && f.id === `space:${d.drive}`);
  const smart = storage?.smart;
  return (
    <>
      {d && (
        <section className="block">
          <div className="space" aria-label={`${pct(d.usedPct)} of the drive is used`}>
            <span className={`used${row.look ? ' look' : ''}`} style={{ width: `${d.usedPct}%` }} />
          </div>
        </section>
      )}
      {d && (row.id === 'driveC' || finding) && <Cleaner key={d.drive} drive={d.drive} finding={finding ?? null} />}
      {d && (
        <section className="block">
          <Facts items={[
            ['Free', `${formatBytes(d.freeBytes)} (${pct(d.freePct)})`],
            ['Used', `${formatBytes(d.totalBytes - d.freeBytes)} of ${formatBytes(d.totalBytes, d.totalBytes >= TB ? 1 : 0)}`],
            ['Temperature', smart?.temperatureC != null ? `${smart.temperatureC} °C` : null],
            ['Life left', smart?.healthRemainingPct != null ? pct(smart.healthRemainingPct) : null],
            ['Health', storage?.healthStatus ?? null],
          ]} />
        </section>
      )}
      {row.id === 'driveD' && <Chart key="disk" values={disk.history} max={disk.max} nice={1024} format={(x) => formatTransferRate(x)} label="All drives, reading and writing" />}
    </>
  );
}

const KINDS: Record<CleanerTarget['category'], string> = { system: 'Windows', browser: 'Browsers', gpu: 'Graphics drivers', dev: 'Developer tools' };

export function matchesDriveTarget(t: CleanerTarget, drive: string): boolean {
  if (t.ok === false || t.exists === false || !(t.bytes > 0) || !t.paths.length) return false;
  const prefix = drive.toUpperCase();
  if (t.id === 'recycle-bin' && prefix.startsWith('C:')) return true;
  return t.paths.every((p) => p.toUpperCase().startsWith(prefix));
}

/** What can go on one drive, and "Free up space" in two steps. */
function Cleaner({ drive, finding }: { drive: string; finding: PcFinding | null }) {
  const { data, loading, error } = useJunk();
  const isAdmin = useAdmin();
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [step, setStep] = useState<'pick' | 'ask' | 'busy'>('pick');
  const [done, setDone] = useState<{ freed: number; files: number; failed: Array<{ name: string; why: string }> } | null>(null);
  const [fail, setFail] = useState<string | null>(null);
  const here = (data?.targets ?? []).filter((t) => matchesDriveTarget(t, drive));
  const lockedWhy = (t: CleanerTarget) => t.blockedReason ?? (t.requiresAdmin && !isAdmin ? 'Needs an administrator.' : null);
  const free = here.filter((t) => !lockedWhy(t));
  const chosen = picked ?? new Set(free.filter((t) => t.risk === 'safe').map((t) => t.id));
  const selectedTargets = free.filter((t) => chosen.has(t.id));
  const selectedIds = selectedTargets.map((t) => t.id);
  const total = selectedTargets.reduce((a, t) => a + t.bytes, 0);
  const groups = Object.entries(KINDS).map(([k, name]) => ({ k, name, items: here.filter((t) => t.category === k).sort((a, b) => b.bytes - a.bytes) })).filter((g) => g.items.length);
  const clean = async () => {
    if (!selectedIds.length) { setStep('pick'); return; }
    setStep('busy'); setFail(null);
    try {
      const r = await act.clean(selectedIds);
      setDone({ freed: r.totalBytesFreed, files: r.outcomes.reduce((a, o) => a + (o.skipped || 0), 0), failed: r.outcomes.filter((o) => !o.ok).map((o) => ({ name: o.name, why: o.error ?? 'It could not be cleaned.' })) });
      setPicked(null);
    } catch (e) { setFail(e instanceof Error ? e.message : String(e)); }
    setStep('pick');
  };
  const allFailed = done !== null && done.freed === 0 && done.failed.length > 0;
  return (
    <section className="block cleaner">
      <h3>{done ? (allFailed ? 'Could not clean' : 'Cleaned') : 'What can go'}</h3>
      {done && (
        <div className={`result${allFailed ? ' warn' : ''}`} role={allFailed ? 'alert' : 'status'}>
          {allFailed ? (
            <p><strong>Nothing could be freed.</strong> Every selected area was skipped or locked.</p>
          ) : (
            <p><strong>{formatBytes(done.freed)} freed.</strong> {done.files === 0 ? 'Nothing was skipped.' : `${done.files.toLocaleString()} recent or in-use ${done.files === 1 ? 'file was' : 'files were'} skipped.`}</p>
          )}
          {done.failed.length > 0 && <ul className="skipped">{done.failed.map((s) => <li key={s.name}><b>{s.name}</b> could not be cleaned. {s.why}</li>)}</ul>}
        </div>
      )}
      {fail && <p className="said" role="alert">{fail}</p>}
      {loading && !data && <p className="soft">Looking for files that can go…</p>}
      {error && !data && <p className="soft">{error}</p>}
      {data && here.length === 0 && !done && <p className="soft">Nothing on {drive} can go right now.</p>}
      {groups.map((g) => (
        <fieldset key={g.k} className="kind">
          <legend>{g.name} <span>{formatBytes(g.items.reduce((a, t) => a + t.bytes, 0))}</span></legend>
          {g.items.map((t) => {
            const why = lockedWhy(t);
            return (
              <label key={t.id} className={why ? 'locked' : ''} title={t.description}>
                <input type="checkbox" disabled={Boolean(why) || step !== 'pick'} checked={!why && chosen.has(t.id)} onChange={(e) => { const n = new Set(chosen); if (e.target.checked) n.add(t.id); else n.delete(t.id); setPicked(n); }} />
                <span className="what">{t.name}{t.risk === 'moderate' && !why && <em> Look first</em>}{why && <em> {why}</em>}</span>
                <span className="size">{formatBytes(t.bytes)}</span>
              </label>
            );
          })}
        </fieldset>
      ))}
      {free.length > 0 && <div className="act">{step === 'ask' ? (
        <div className="confirm" role="group" aria-label="Delete these files?">
          <span>Delete {formatBytes(total)} of files? This can't be undone.</span>
          <button className="b go" disabled={selectedIds.length === 0} onClick={() => void clean()}>Yes, delete them</button>
          <button className="b" autoFocus onClick={() => setStep('pick')}>Cancel</button>
        </div>
      ) : (
        <button className="b go wide" disabled={selectedIds.length === 0 || total === 0 || step === 'busy'} onClick={() => setStep('ask')}>{step === 'busy' ? 'Freeing up space…' : `Free up ${formatBytes(total)}`}</button>
      )}</div>}
      {finding && !done && <p className="soft small">{finding.detail}</p>}
    </section>
  );
}

export function NetworkPanel({ row, onBack }: { row: RowData; onBack(): void }) {
  const { data: hw } = useHardware();
  const sig = row.signal!;
  const adapter = hw?.network.find((n) => /up|connected/i.test(n.status)) ?? hw?.network[0];
  return (
    <div className="panel">
      <Head name="Network" product={adapter?.description ?? adapter?.name} value={row.value} note={row.note} onBack={onBack} />
      <Chart key="network" values={sig.history} max={sig.max} nice={1000} format={(x) => formatBitrate(x)} label="Down and up together" />
      <Facts items={[...sig.details.filter(([k]) => k !== 'Highest so far'), ['Adapter', adapter?.name ?? null], ['Link', adapter?.linkSpeed ?? (sig.note || null)]]} />
    </div>
  );
}

// ------------------------------------------------------------ findings without a part

const SECTION_NAMES: Record<string, string> = {
  hardware: 'Hardware',
  cleaner: 'Clean & Tune',
  optimizer: 'Clean & Tune',
  security: SAFETY_PAGE,
  diagnostics: 'Diagnostics',
  drivers: 'Drivers & Apps',
  safety: SAFETY_PAGE,
};

export function FindingPanel({ finding, onBack }: { finding: PcFinding | null; onBack(): void }) {
  const { go } = useRoute();
  if (!finding) return <div className="panel"><Head name="This is fixed" onBack={onBack} /><p className="soft">It no longer needs a look.</p></div>;
  const areaName = SECTION_NAMES[finding.section] ?? finding.section;
  return (
    <div className="panel">
      <Head name={finding.title} onBack={onBack} />
      {finding.section === 'security' ? <Protections findingId={finding.id} /> : finding.id === 'devices' ? <Devices /> : (
        <div className="block">
          <p className="soft">{finding.detail}</p>
          <button type="button" className="b go" style={{ marginTop: '1.8rem' }} onClick={() => go(finding.section, finding.tab)}>
            Open {finding.tab === 'reliability' ? 'Crash History' : areaName}
          </button>
        </div>
      )}
    </div>
  );
}

function Protections({ findingId }: { findingId: string }) {
  const { data, loading } = useSecurity();
  const [opened, setOpened] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const off = (data?.checks ?? []).filter((c) => {
    if (c.status !== 'off' && c.status !== 'attention') return false;
    return findingId === 'security-updates' ? c.id === 'security-updates' : c.id !== 'security-updates';
  });
  const open = async (id: string, settingId: Parameters<typeof act.openSetting>[0]) => {
    setErr(null);
    try {
      await act.openSetting(settingId);
      setOpened(id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  if (loading && !data) return <p className="soft">Looking at your protections…</p>;
  return (
    <>
      {err && <p className="said err" role="alert">{err}</p>}
      <ul className="items">
        {off.map((c) => (
          <li key={c.id}>
            <h3>{c.headline}</h3>
            <p>{c.explanation}</p>
            <p className="why"><b>Why it matters.</b> {c.whyItMatters}</p>
            <button className="b go" onClick={() => void open(c.id, c.settingId)}>{c.actionLabel}</button>
            {opened === c.id && <p className="said" role="status">Windows opened the setting.</p>}
          </li>
        ))}
      </ul>
    </>
  );
}

function Devices() {
  const { data, loading } = useDrivers();
  if (loading && !data) return <p className="soft">Looking at your devices…</p>;
  return (
    <ul className="items">
      {(data?.problems ?? []).map((p) => (
        <li key={p.deviceId}>
          <h3>{p.deviceName}</h3>
          <p>{p.meaning}</p>
          <p className="why"><b>Next step.</b> {p.nextStep}</p>
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------ why is my PC slow?

export function SlowAnswer({ onBack }: { onBack(): void }) {
  const slow = useSlow();
  const apps = useRunningApps();
  const { go } = useRoute();
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const r = slow.result;
  if (!r) return null;
  const run = async (a: SlowCheckAction, key: string) => {
    if (a.kind === 'open') { go(a.section, a.tab); return; }
    if (asking !== key) { setAsking(key); return; }
    if (busy === key) return;
    setBusy(key);
    const app = apps.find((x) => x.programs.some((p) => p.pid === a.pid));
    try {
      if (!app) throw new Error(`${a.appName} is no longer running.`);
      if (!app.canClose) throw new Error('Windows or RigPulse needs this program, so it cannot be closed here.');
      await act.closeApp(app);
      setSaid(`${a.appName} was closed.`);
    } catch (e) { setSaid(e instanceof Error ? e.message : String(e)); }
    setBusy(null);
    setAsking(null);
  };
  return (
    <div className="panel slowanswer">
      <Head name={r.title} onBack={onBack} />
      {r.detail && <p className="lead2">{r.detail}</p>}
      {said && <p className="said" role="status">{said}</p>}
      <ul className="items">
        {r.findings.map((f, i) => (
          <li key={i} className={`lvl-${f.level}`}>
            <h3>{f.title}</h3>
            <p>{f.detail}</p>
            {f.apps && f.apps.length > 0 && (
              <ul className="behind" aria-label="The apps behind it">
                {f.apps.map((a) => <li key={a.file}><span>{a.name}</span><span className="soft">{a.amount}</span><span className="bar" aria-hidden><i style={{ width: `${a.sharePct}%` }} /></span></li>)}
              </ul>
            )}
            <p className="why"><b>What to do.</b> {f.advice}</p>
            {f.actions.length > 0 && (
              <div className="acts">
                {f.actions.map((a, j) => {
                  const key = `${i}:${j}`;
                  return asking === key ? (
                    <div className="confirm" key={key} role="group" aria-label={`End ${a.kind === 'end-task' ? a.appName : ''}?`}>
                      <span>End {a.kind === 'end-task' ? a.appName : 'it'}? Unsaved work in it is lost.</span>
                      <button className="b go" disabled={busy === key} onClick={() => void run(a, key)}>{busy === key ? 'Ending…' : 'End it'}</button>
                      <button className="b" autoFocus onClick={() => setAsking(null)}>Keep it</button>
                    </div>
                  ) : <button key={key} className="b" onClick={() => void run(a, key)}>{a.label}</button>;
                })}
              </div>
            )}
          </li>
        ))}
      </ul>
      {r.note && <p className="soft small">{r.note}</p>}
      <details className="looked">
        <summary><span>Everything that was looked at</span><ChevronDown size={18} strokeWidth={2.2} aria-hidden /></summary>
        <dl className="facts">{r.areas.map((a) => <div key={a.id} className={`lvl-${a.level}`}><dt>{a.label}</dt><dd>{a.value ?? 'Windows gave no answer'}</dd></div>)}</dl>
      </details>
      <button className="b" onClick={() => { slow.close(); onBack(); slow.start(); }}>Check again</button>
    </div>
  );
}
