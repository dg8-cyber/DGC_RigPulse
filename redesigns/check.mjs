#!/usr/bin/env node
// Opens every screen of one redesign in a hidden browser and reports what can be measured:
// errors, sideways scroll, cut-off, covered or overlapping text, low contrast, small text,
// small hit areas, controls without a name, missing focus marks and what it costs while idle.
// It also saves screenshots and contact sheets to look at. No dependencies.
//
//   node redesigns/check.mjs chart-paper                     the usual round
//   node redesigns/check.mjs chart-paper --routes overview,security/firewall --widths 420x900
//   node redesigns/check.mjs chart-paper --full              every scenario, theme and width
//
// The design's dev server must be running (or pass --url http://127.0.0.1:5180/redesigns/chart-paper/).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants, setPriority, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORTS = { current: 5180, starter: 5180, 'chart-paper': 5181, 'exploded-view': 5182, 'plain-english': 5183, faceplate: 5184, 'flight-deck': 5185 };
const ROUTES = ['overview', 'hardware', 'cleaner/caches', 'cleaner/storage', 'optimizer/tweaks', 'optimizer/startup', 'optimizer/tasks', 'optimizer/services',
  'security/checkup', 'security/threats', 'security/firewall', 'security/exclusions', 'security/privacy', 'diagnostics/integrity', 'diagnostics/network',
  'diagnostics/sockets', 'diagnostics/reliability', 'drivers/inventory', 'drivers/wua', 'drivers/winget', 'safety'];

// ---------------------------------------------------------------- arguments
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const option = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback; };
const list = (name, fallback) => { const v = option(name); return v ? v.split(',').map((s) => s.trim()).filter(Boolean) : fallback; };
const slug = argv[0] && !argv[0].startsWith('--') ? argv[0] : null;
if (!slug) { console.log('Usage: node redesigns/check.mjs <design> [--full] [--routes a,b] [--scenarios typical,healthy] [--themes light,dark] [--widths 420x900,1600x1000] [--out folder] [--url address] [--no-shots]'); process.exit(2); }
const base = option('url', `http://127.0.0.1:${option('port', PORTS[slug] ?? 5180)}/redesigns/${slug}/`);
const full = flag('full');
const routes = list('routes', ROUTES);
const themes = list('themes', ['light', 'dark']);
const widths = list('widths', ['1600x1000', '420x900']);
const scenarios = list('scenarios', ['typical']);
const out = resolve(option('out', join(tmpdir(), 'rigpulse-check', slug)));
const shots = !flag('no-shots');
const limit = Number(option('limit', 45));

const plans = [];
const add = (scenario, theme, size, some = routes) => plans.push({ scenario, theme, size, routes: some });
for (const scenario of scenarios) for (const theme of themes) for (const size of widths) add(scenario, theme, size);
if (full) {
  const key = routes.filter((r) => ['overview', 'cleaner/caches', 'optimizer/tweaks', 'security/checkup', 'diagnostics/reliability', 'drivers/inventory', 'safety', 'hardware'].includes(r));
  add('typical', 'light', '1000x900'); add('typical', 'dark', '3440x1440'); add('typical', 'light', '3440x1440', key); add('typical', 'light', '1920x1080', key);
  for (const s of ['healthy', 'trouble']) { add(s, 'light', '1600x1000'); add(s, 'dark', '1600x1000', key); add(s, 'light', '420x900', key); }
  for (const s of ['checking', 'offline']) { add(s, 'light', '1600x1000', key); add(s, 'dark', '420x900', ['overview']); }
}

// ---------------------------------------------------------------- browser
const exe = [process.env.RIG_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => p && existsSync(p));
if (!exe) { console.log('No Edge or Chrome found.'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function reachable(url) { try { return (await fetch(url, { signal: AbortSignal.timeout(8000) })).ok; } catch { return false; } }
if (base.startsWith('http') && !(await reachable(base))) {
  console.log(`Nothing answers at ${base}. Start the design's dev server first.`);
  process.exit(2);
}

const profile = mkdtempSync(join(tmpdir(), 'rig-check-'));
const browser = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update', '--force-color-profile=srgb', '--force-device-scale-factor=1',
  '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', 'about:blank'], { stdio: 'ignore' });
let gone = false;
browser.on('exit', () => { gone = true; });
try { setPriority(browser.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it only keeps the PC responsive meanwhile */ }

async function endpoint() {
  const file = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100; i++) {
    if (gone) throw new Error('The browser closed right away.');
    try { const [port, path] = readFileSync(file, 'utf8').trim().split('\n'); if (path) return `ws://127.0.0.1:${port}${path}`; } catch { /* not yet */ }
    await sleep(100);
  }
  throw new Error('The browser did not start.');
}

class Cdp {
  #id = 0; #waiting = new Map(); #listeners = new Map();
  static async connect(url) {
    const cdp = new Cdp();
    cdp.ws = new WebSocket(url);
    await new Promise((ok, no) => { cdp.ws.onopen = ok; cdp.ws.onerror = () => no(new Error('No connection to the browser.')); });
    cdp.ws.onmessage = (event) => {
      const m = JSON.parse(event.data);
      if (m.id) { const w = cdp.#waiting.get(m.id); cdp.#waiting.delete(m.id); if (m.error) w?.no(new Error(`${w.method}: ${m.error.message}`)); else w?.ok(m.result); }
      else cdp.#listeners.get(m.sessionId)?.forEach((fn) => fn(m.method, m.params));
    };
    return cdp;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.#id;
    return new Promise((ok, no) => { this.#waiting.set(id, { ok, no, method }); this.ws.send(JSON.stringify({ id, method, params, sessionId })); });
  }
  listen(sessionId, fn) { const s = this.#listeners.get(sessionId) ?? new Set(); s.add(fn); this.#listeners.set(sessionId, s); }
}

async function openPage(cdp, { width, height, theme, reduced = false }) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  const page = { send, errors: [], width, height,
    async evaluate(fn, ...args) {
      const expression = typeof fn === 'string' ? fn : `(${fn})(${args.map((a) => JSON.stringify(a)).join(',')})`;
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
    async size(w, h) { this.width = w; this.height = h; await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); },
    async shot(clip) { return (await send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, ...(clip ? { clip: { ...clip, scale: 1 } } : {}) })).data; },
    close: () => cdp.send('Target.closeTarget', { targetId }),
  };
  cdp.listen(sessionId, (method, p) => {
    if (method === 'Runtime.exceptionThrown') page.errors.push(p.exceptionDetails.exception?.description?.split('\n').slice(0, 2).join(' ') ?? p.exceptionDetails.text);
    if (method === 'Runtime.consoleAPICalled' && p.type === 'error') page.errors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 260));
    if (method === 'Log.entryAdded' && p.entry.level === 'error') page.errors.push(`${p.entry.text} ${p.entry.url ?? ''}`.slice(0, 260));
  });
  await Promise.all([send('Page.enable'), send('Runtime.enable'), send('Log.enable'), send('Performance.enable')]);
  await page.size(width, height);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const raf = window.requestAnimationFrame.bind(window); window.__frames = 0; window.requestAnimationFrame = (fn) => raf((t) => { window.__frames++; fn(t); }); })();` });
  return page;
}

const address = (scenario, theme, route) => { const u = new URL(base); u.searchParams.set('scenario', scenario); u.searchParams.set('theme', theme); u.hash = `#/${route}`; return u.href; };

/** Waits until the screen has stopped filling up: at least `least` ms, then no new elements for half a second. */
const settled = (least, most) => new Promise((done) => {
  const start = performance.now(); let last = -1; let same = 0;
  const look = () => {
    const now = document.querySelectorAll('body *').length + document.body.innerText.length / 1e6;
    const count = Math.floor(now);
    same = count === last ? same + 1 : 0; last = count;
    const gone = performance.now() - start;
    if ((gone > least && same >= 4) || gone > most) done(Math.round(gone)); else setTimeout(look, 125);
  };
  look();
});

// ---------------------------------------------------------------- what is measured inside the page
function inspect(narrow) {
  const result = { overflow: [], under: [], texts: [], cut: [], small: [], unnamed: [], animations: [], h1: 0, chars: 0, charsUnder15: 0, charsUnder12: 0 };
  const W = innerWidth; const H = innerHeight;
  const place = (el) => {
    const one = (e) => { if (!e || e === document.body) return ''; const c = (e.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.'); return e.tagName.toLowerCase() + (c ? `.${c}` : ''); };
    return [one(el.parentElement), one(el)].filter(Boolean).join(' > ');
  };
  const seen = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
  const forReadersOnly = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); if ((r.width <= 2 || r.height <= 2) && s.overflow !== 'visible') return true; if (s.clipPath === 'inset(50%)' || s.clip === 'rect(0px, 0px, 0px, 0px)') return true; } return false; };
  const scrollsSideways = (el) => { for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) { const s = getComputedStyle(e); if (s.overflowX !== 'visible') return true; } return false; };

  // Sideways scroll
  const wide = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  if (wide > document.documentElement.clientWidth + 1) {
    const out = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > document.documentElement.clientWidth + 1 && !scrollsSideways(e) && seen(e); });
    const deepest = out.filter((e) => !out.some((o) => o !== e && e.contains(o))).slice(0, 4);
    result.overflow = [{ by: wide - document.documentElement.clientWidth, who: deepest.map(place) }];
  }

  // Text
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement; const text = node.data.replace(/\s+/g, ' ').trim();
    if (!text || !el || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TITLE', 'DESC', 'OPTION', 'TEXTAREA'].includes(el.tagName.toUpperCase()) || !seen(el)) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    const boxes = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
    if (!boxes.length || forReadersOnly(el)) continue;
    const s = getComputedStyle(el); const svg = el.namespaceURI === 'http://www.w3.org/2000/svg';
    let scale = 1; if (svg && el.getScreenCTM) { const m = el.getScreenCTM(); if (m) scale = Math.hypot(m.b, m.d) || Math.hypot(m.a, m.c); }
    let opacity = 1; for (let e = el; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
    const size = parseFloat(s.fontSize) * scale;
    const r = boxes[0]; const cx = r.left + Math.min(r.width / 2, 60); const cy = r.top + r.height / 2;
    const inside = cx >= 0 && cy >= 0 && cx < W && cy < H;
    let covered = false;
    if (inside && s.pointerEvents !== 'none') { const top = document.elementFromPoint(cx, cy); covered = !!top && !(top === el || top.contains(el) || el.contains(top)); if (covered) { const clear = getComputedStyle(top).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(top).backgroundImage === 'none'; const words = [...top.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data.trim()).join(' ').trim(); if (clear && words && el.namespaceURI === top.namespaceURI) result.under.push({ a: text.slice(0, 60), b: words.slice(0, 60), where: place(el) }); covered = place(top); } }
    const off = !!el.closest(':disabled, [aria-disabled="true"], [inert]');
    result.chars += text.length; if (size < 14.95) result.charsUnder15 += text.length; if (size < 11.95) result.charsUnder12 += text.length;
    texts.push({ text: text.slice(0, 60), where: place(el), size: Math.round(size * 10) / 10, weight: Number(s.fontWeight), color: svg ? s.fill : s.color, opacity, off, covered, inside, el, boxes: boxes.slice(0, 3).map((b) => [b.left, b.top, b.width, b.height]) });
  }
  // Two pieces of text on top of each other (only the middle of each line counts, tight line heights are fine)
  const open = texts.filter((t) => t.inside && !t.covered && t.opacity > 0.15);
  const core = open.map((t) => { const [x, y, w, h] = t.boxes[0]; return { x, y: y + h * 0.25, w, h: h * 0.5 }; });
  const clash = [];
  for (let i = 0; i < open.length && clash.length < 12; i++) for (let j = i + 1; j < open.length; j++) {
    const a = core[i]; const b = core[j];
    const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x); const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (ox > 3 && oy > 2 && ox * oy > 0.12 * Math.min(a.w * a.h, b.w * b.h) && open[i].el !== open[j].el) { clash.push({ a: open[i].text, b: open[j].text, where: open[i].where }); break; }
  }
  result.clash = [...clash, ...result.under];
  result.texts = texts.map(({ el, ...t }) => t);

  // Text that is cut off without an ellipsis, or shortened with no way to read the rest
  for (const el of document.querySelectorAll('body *')) {
    if (el.scrollWidth <= el.clientWidth + 2 || !el.clientWidth || el.clientWidth < 4) continue;
    const s = getComputedStyle(el); if (!['hidden', 'clip'].includes(s.overflowX) || !seen(el) || forReadersOnly(el)) continue;
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue;
    if (s.textOverflow === 'ellipsis') { if (!el.title && !el.closest('[title]')) result.cut.push({ kind: 'short', where: place(el), text: el.textContent.trim().slice(0, 50) }); }
    else result.cut.push({ kind: 'cut', where: place(el), text: el.textContent.trim().slice(0, 50) });
  }

  // Controls
  const controls = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=switch], [role=tab], [role=radio], [role=checkbox], [role=slider], [role=menuitem], [role=option], [tabindex="0"]')]
    .filter((e) => seen(e) && !forReadersOnly(e));
  const least = narrow ? 44 : 36;
  result.controls = controls.length;
  for (const el of controls) {
    const label = el.labels?.length ? el.labels[0] : null;
    const name = (el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim() || label?.textContent || el.innerText || el.textContent || el.title || el.querySelector('img')?.alt || '').trim();
    if (!name) result.unnamed.push({ where: place(el) });
    if (el.matches('[tabindex="0"]:not(button):not(a):not([role])')) continue;
    const box = (label ?? el).getBoundingClientRect(); if (!box.width || !box.height) continue;
    let { width: w, height: h } = box;
    const s = getComputedStyle(el);
    const inText = s.display === 'inline' && [...(el.parentElement?.childNodes ?? [])].some((n) => n.nodeType === 3 && n.data.trim());
    if (inText || el.disabled) continue;
    const cx = box.left + w / 2; const cy = box.top + h / 2;
    if ((w < least || h < least) && cx > 0 && cy > 0 && cx < W && cy < H) { // the real hit area may be larger than the box
      const owner = label ?? el; const hits = (x, y) => { const t = document.elementFromPoint(x, y); return !!t && (owner.contains(t) || el.contains(t)); };
      if (hits(cx, cy)) { const reach = (dx, dy) => { let n = 0; while (n < 30 && hits(cx + dx * (n + 1), cy + dy * (n + 1))) n++; return n; }; w = Math.max(w, reach(-1, 0) + reach(1, 0) + 1); h = Math.max(h, reach(0, -1) + reach(0, 1) + 1); }
    }
    if (w < least - 0.5 || h < least - 0.5) result.small.push({ where: place(el), name: name.slice(0, 40), w: Math.round(w), h: Math.round(h), hard: w < 24 || h < 24 });
  }
  result.h1 = [...document.querySelectorAll('h1')].filter(seen).length;
  result.animations = document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations === Infinity).map((a) => `${a.animationName ?? a.constructor.name} on ${a.effect.target ? place(a.effect.target) : '?'}`).slice(0, 8);
  result.nodes = document.querySelectorAll('*').length;
  return result;
}

/** How much taller the window must be for everything inside its scrolling areas to show. */
function missingHeight() {
  let most = document.documentElement.scrollHeight - document.documentElement.clientHeight;
  for (const el of document.querySelectorAll('body *')) {
    if (el.scrollHeight <= el.clientHeight + 4 || el.clientHeight < 120) continue;
    if (['auto', 'scroll'].includes(getComputedStyle(el).overflowY)) most = Math.max(most, el.scrollHeight - el.clientHeight);
  }
  return most;
}

// ---------------------------------------------------------------- pictures are measured in a blank page of their own
async function measureContrast(png, texts) {
  const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height); const g = canvas.getContext('2d', { willReadFrequently: true }); g.drawImage(image, 0, 0);
  const probe = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const parse = (css) => { probe.clearRect(0, 0, 1, 1); probe.fillStyle = '#000'; probe.fillStyle = css; probe.fillRect(0, 0, 1, 1); const [r, gg, b, a] = probe.getImageData(0, 0, 1, 1).data; return [r, gg, b, a / 255]; };
  const lum = ([r, gg, b]) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(gg) + 0.0722 * f(b); };
  const ratio = (a, b) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hex = (c) => `#${c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  return texts.map((t) => {
    if (t.off || t.covered || !t.inside) return null;
    const [x, y, w, h] = t.boxes[0]; const X = Math.max(0, Math.floor(x) - 1); const Y = Math.max(0, Math.floor(y)); const ww = Math.min(image.width - X, Math.min(400, Math.ceil(w) + 2)); const hh = Math.min(image.height - Y, Math.ceil(h));
    if (ww < 2 || hh < 2) return null;
    const color = parse(t.color); if (color[3] < 0.05) return null;
    const { data } = g.getImageData(X, Y, ww, hh); const counts = new Map();
    for (let i = 0; i < data.length; i += 4) { const k = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]; counts.set(k, (counts.get(k) ?? 0) + 1); }
    const best = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => [k >> 16, (k >> 8) & 255, k & 255]);
    const near = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 24;
    const ground = best.find((c) => !near(c, color)) ?? best[0];
    const alpha = color[3] * t.opacity; const ink = [0, 1, 2].map((i) => color[i] * alpha + ground[i] * (1 - alpha));
    return { ratio: Math.round(ratio(ink, ground) * 100) / 100, ink: hex(ink), ground: hex(ground) };
  });
}
async function contactSheet(cells, columns, cellWidth, title) {
  const pictures = await Promise.all(cells.map(async (c) => { const i = new Image(); i.src = `data:image/png;base64,${c.png}`; await i.decode(); return i; }));
  const heights = []; pictures.forEach((p, i) => { const row = Math.floor(i / columns); heights[row] = Math.max(heights[row] ?? 0, Math.min(p.height / p.width * cellWidth, cellWidth * 2.2)); });
  const gap = 14; const label = 24; const total = heights.reduce((a, b) => a + b + label + gap, 40 + gap);
  const canvas = new OffscreenCanvas(columns * (cellWidth + gap) + gap, Math.ceil(total)); const g = canvas.getContext('2d');
  g.fillStyle = '#777'; g.fillRect(0, 0, canvas.width, canvas.height); g.fillStyle = '#fff'; g.font = '600 20px "Segoe UI"'; g.fillText(title, gap, 28);
  g.font = '15px "Segoe UI"'; let y = 40;
  heights.forEach((h, row) => {
    for (let c = 0; c < columns; c++) { const i = row * columns + c; const p = pictures[i]; if (!p) break; const x = gap + c * (cellWidth + gap); g.fillStyle = '#fff'; g.fillText(cells[i].label, x, y + 17); g.imageSmoothingQuality = 'high'; const ph = p.height / p.width * cellWidth; g.drawImage(p, 0, 0, p.width, p.height * Math.min(1, h / ph), x, y + label, cellWidth, Math.min(h, ph)); }
    y += h + label + gap;
  });
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 }); const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s);
}

// ---------------------------------------------------------------- the round
const issues = new Map();
function note(level, kind, detail, where) {
  const key = `${kind}|${detail}`; const old = issues.get(key);
  if (old) { old.count++; if (old.where.size < 4) old.where.add(where); } else issues.set(key, { level, kind, detail, where: new Set([where]), count: 1 });
}
const stats = { screens: 0, chars: 0, under15: 0, under12: 0, worst: 99 };

let failed = null;
const cdp = await Cdp.connect(await endpoint());
try {
  mkdirSync(out, { recursive: true });
  const queue = [...plans];
  const work = async () => {
    const lab = await openPage(cdp, { width: 400, height: 300, theme: 'light' });
    for (let plan = queue.shift(); plan; plan = queue.shift()) {
      const [width, height] = plan.size.split('x').map(Number); const narrow = width <= 520;
      const page = await openPage(cdp, { width, height, theme: plan.theme });
      const cells = []; const tag = `${plan.scenario}-${plan.theme}-${plan.size}`;
      await page.send('Page.navigate', { url: address(plan.scenario, plan.theme, plan.routes[0]) });
      await sleep(400);
      for (const [index, route] of plan.routes.entries()) {
        const at = `${route} (${plan.scenario}, ${plan.theme}, ${width})`;
        try {
          if (index) await page.evaluate((r) => { location.hash = `#/${r}`; }, route);
          await page.evaluate(settled, index ? 900 : 3200, plan.scenario === 'checking' ? 2500 : 9000);
          await sleep(350); // let transitions finish
          if (index === 0) { const mode = await page.evaluate(() => document.documentElement.dataset.theme ?? ''); if (['light', 'dark'].includes(mode) && mode !== plan.theme) note('fail', 'wrong theme', `asked for ${plan.theme}, got ${mode}`, at); }
          const first = await page.shot(); cells.push({ label: route, png: first });
          if (shots) writeFileSync(join(out, `${tag}-${route.replace('/', '_')}.png`), Buffer.from(first, 'base64'));
          const missing = Math.min(5200, await page.evaluate(missingHeight));
          let png = first;
          if (missing > 8) { await page.size(width, height + missing + 40); await sleep(260); png = await page.shot(); if (shots && narrow) writeFileSync(join(out, `${tag}-${route.replace('/', '_')}-all.png`), Buffer.from(png, 'base64')); }
          const r = await page.evaluate(inspect, narrow);
          const contrast = await lab.evaluate(measureContrast, png, r.texts);
          if (missing > 8) await page.size(width, height);
          stats.screens++; stats.chars += r.chars; stats.under15 += r.charsUnder15; stats.under12 += r.charsUnder12;
          if (r.chars < 40) note('fail', 'nearly empty screen', route, at);
          for (const o of r.overflow) note('fail', 'scrolls sideways', `by ${o.by}px: ${o.who.join(' | ') || 'unknown element'}`, at);
          for (const c of r.clash) note('fail', 'text on top of text', `"${c.a}" and "${c.b}" in ${c.where}`, at);
          for (const c of r.cut) if (c.kind === 'cut') note('fail', 'text cut off', `"${c.text}" in ${c.where}`, at); else note('note', 'shortened, no title', c.where, at);
          for (const u of r.unnamed) note('fail', 'control without a name', u.where, at);
          for (const s of r.small) note(s.hard ? 'fail' : 'note', s.hard ? 'tiny hit area' : 'small hit area', `${s.where} "${s.name}" ${s.w}x${s.h}`, at);
          if (r.h1 !== 1) note('note', 'main headings', `${r.h1} visible h1`, at);
          r.texts.forEach((t, i) => {
            if (t.size < 11.95) note('fail', 'text under 12px', `${t.size}px ${t.where} "${t.text.slice(0, 30)}"`, at);
            if (t.covered && t.inside) note('note', 'text covered', `"${t.text.slice(0, 30)}" in ${t.where} by ${t.covered}`, at);
            const c = contrast[i]; if (!c) return; stats.worst = Math.min(stats.worst, c.ratio);
            const large = t.size >= 24 || (t.size >= 18.6 && t.weight >= 600);
            if (c.ratio < (large ? 3 : 4.5)) note('fail', 'low contrast', `${c.ratio} ${c.ink} on ${c.ground}, ${t.size}px ${t.where} "${t.text.slice(0, 28)}"`, at);
            else if (c.ratio < 4.5) note('note', 'large text under 4.5', `${c.ratio} ${c.ink} on ${c.ground} ${t.where}`, at);
          });
        } catch (error) { note('fail', 'could not check', String(error.message).split('\n')[0], at); }
        for (const e of page.errors.splice(0)) note('fail', 'console error', e, at);
      }
      if (cells.length) {
        const columns = Math.min(cells.length, narrow ? 7 : width > 2000 ? 3 : 4); const cell = narrow ? 260 : width > 2000 ? 640 : 470;
        const sheet = await lab.evaluate(contactSheet, cells, columns, cell, `${slug}: ${plan.scenario}, ${plan.theme}, ${plan.size}`);
        writeFileSync(join(out, `sheet-${tag}.jpg`), Buffer.from(sheet, 'base64'));
      }
      await page.close();
    }
  };
  // Keyboard: does everything Tab reaches on the home screen show a focus mark?
  const keyboard = async () => {
    if (!routes.includes('overview') || flag('no-focus')) return;
    const page = await openPage(cdp, { width: 1600, height: 1000, theme: 'light', reduced: true });
    await page.send('Page.navigate', { url: address('typical', 'light', 'overview') }); await sleep(400); await page.evaluate(settled, 2500, 9000);
    const key = async (type) => page.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    let reached = 0; const names = new Set();
    for (let i = 0; i < 40; i++) {
      await key('keyDown'); await key('keyUp'); await sleep(40);
      const where = await page.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); const c = (e.getAttribute('class') || '').split(/\s+/)[0]; const x = Math.max(0, r.x - 14); const y = Math.max(0, r.y - 14); return { x, y, width: Math.max(4, Math.min(innerWidth - x, r.width + 28)), height: Math.max(4, Math.min(innerHeight - y, r.height + 28)), id: `${e.tagName.toLowerCase()}${c ? `.${c}` : ''} "${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30)}"` }; });
      if (!where) continue; if (names.has(where.id)) { if (i > 30) break; continue; } names.add(where.id); reached++;
      const { id, ...clip } = where; const on = await page.shot(clip);
      await page.evaluate(() => { window.__was = document.activeElement; window.__was.blur(); }); await sleep(30); const offShot = await page.shot(clip);
      await page.evaluate(() => { window.__was.focus({ focusVisible: true }); });
      if (on === offShot) note('fail', 'no visible focus', id, 'overview, Tab');
    }
    stats.tabStops = reached; if (reached < 5) note('fail', 'keyboard', `Tab reaches only ${reached} controls on the home screen`, 'overview');
    await page.close();
  };

  // What the home screen costs while nobody touches it
  const idle = async () => {
    if (!routes.includes('overview') || flag('no-idle')) return;
    const page = await openPage(cdp, { width: 1600, height: 1000, theme: 'light' });
    await page.send('Page.navigate', { url: address('typical', 'light', 'overview') }); await sleep(400); await page.evaluate(settled, 4000, 12000);
    const read = async () => Object.fromEntries((await page.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    const a = await read(); const f = await page.evaluate(() => window.__frames); await sleep(6000); const b = await read(); const g = await page.evaluate(() => window.__frames);
    const looping = await page.evaluate(() => document.getAnimations().filter((x) => x.playState === 'running').length);
    stats.idle = { busy: `${((b.TaskDuration - a.TaskDuration) / 6 * 100).toFixed(1)}%`, script: `${((b.ScriptDuration - a.ScriptDuration) / 6 * 100).toFixed(1)}%`, frames: ((g - f) / 6).toFixed(1), animations: looping, layouts: ((b.LayoutCount - a.LayoutCount) / 6).toFixed(1), nodes: b.Nodes, heapMB: Math.round(b.JSHeapUsedSize / 1e6) };
    if ((g - f) / 6 > 8) note('note', 'frame loop while idle', `${((g - f) / 6).toFixed(0)} animation frames a second on the home screen`, 'overview');
    await page.close();
  };

  await Promise.all([keyboard(), idle(), ...Array.from({ length: Math.min(6, plans.length) }, work)]);
} catch (error) { failed = error; } finally {
  try { await Promise.race([cdp.send('Browser.close'), sleep(2000)]); } catch { /* already closed */ }
  await sleep(400); if (!gone) browser.kill();
  for (let i = 0; i < 5; i++) { try { rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); break; } catch { await sleep(400); } }
}
if (failed) { console.log(`The check stopped: ${failed.message}`); process.exit(2); }

// ---------------------------------------------------------------- the report
const all = [...issues.values()].sort((a, b) => b.count - a.count);
const fails = all.filter((i) => i.level === 'fail'); const notes = all.filter((i) => i.level === 'note');
writeFileSync(join(out, 'report.json'), JSON.stringify({ slug, base, stats, issues: all.map((i) => ({ ...i, where: [...i.where] })) }, null, 1));
const byKind = (items) => { const m = new Map(); for (const i of items) m.set(i.kind, [...(m.get(i.kind) ?? []), i]); return [...m]; };
console.log(`${slug}: ${stats.screens} screens checked, ${fails.length} problems, ${notes.length} notes`);
console.log(`Text under 15px: ${(stats.under15 / Math.max(1, stats.chars) * 100).toFixed(0)}% of all characters, under 12px: ${(stats.under12 / Math.max(1, stats.chars) * 100).toFixed(1)}%. Lowest contrast seen: ${stats.worst}`);
if (stats.idle) console.log(`Home screen while idle: main thread busy ${stats.idle.busy} (script ${stats.idle.script}), ${stats.idle.frames} animation frames and ${stats.idle.layouts} layouts a second, ${stats.idle.animations} running animations, ${stats.idle.nodes} nodes, ${stats.idle.heapMB} MB`);
if (stats.tabStops !== undefined) console.log(`Tab reaches ${stats.tabStops} different controls on the home screen`);
let left = limit;
for (const [kind, items] of byKind(fails)) { if (left <= 0) break; console.log(`\n${kind} (${items.length})`); for (const i of items.slice(0, Math.min(8, left))) { left--; console.log(`  ${i.count}x ${i.detail}  @ ${[...i.where].slice(0, 2).join('; ')}`); } if (items.length > 8) console.log(`  … ${items.length - 8} more in report.json`); }
if (notes.length) console.log(`\nNotes: ${byKind(notes).map(([k, v]) => `${k} ${v.length}`).join(', ')} (details in report.json)`);
console.log(`\nPictures and report: ${out}`);
process.exit(fails.length ? 1 : 0);
