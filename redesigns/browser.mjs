// A hidden Edge or Chrome of its own, driven without any dependency. check.mjs and look.mjs use it.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { constants, setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';

export const PORTS = { current: 5180, starter: 5180, 'chart-paper': 5181, 'exploded-view': 5182, 'plain-english': 5183, faceplate: 5184, 'flight-deck': 5185, 'your-pc': 5186 };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function reachable(url) { try { return (await fetch(url, { signal: AbortSignal.timeout(8000) })).ok; } catch { return false; } }

export function addressOf(base, scenario, theme, route) {
  const u = new URL(base); u.searchParams.set('scenario', scenario); u.searchParams.set('theme', theme); u.hash = `#/${route.replace(/^#?\/?/, '')}`; return u.href;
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
    const failAll = (reason) => {
      for (const [, w] of cdp.#waiting) w.no(new Error(`${w.method}: ${reason}`));
      cdp.#waiting.clear();
    };
    cdp.ws.onclose = () => failAll('Browser connection closed.');
    cdp.ws.onerror = () => failAll('Browser connection error.');
    return cdp;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.#id;
    return new Promise((ok, no) => { this.#waiting.set(id, { ok, no, method }); this.ws.send(JSON.stringify({ id, method, params, sessionId })); });
  }
  listen(sessionId, fn) { const s = this.#listeners.get(sessionId) ?? new Set(); s.add(fn); this.#listeners.set(sessionId, s); }
}

/** Starts the browser. `open(...)` gives a page in a window of its own, `close()` ends everything. */
export async function startBrowser() {
  const exe = [process.env.RIG_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => p && existsSync(p));
  if (!exe) throw new Error('No Edge or Chrome found.');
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
      try { const [port, path] = readFileSync(file, 'utf8').trim().split(/\r?\n/); if (path) return `ws://127.0.0.1:${port}${path}`; } catch { /* not yet */ }
      await sleep(100);
    }
    throw new Error('The browser did not start.');
  }
  const cdp = await Cdp.connect(await endpoint());
  return {
    open: (options) => openPage(cdp, options),
    async close() {
      try { await Promise.race([cdp.send('Browser.close'), sleep(2000)]); } catch { /* already closed */ }
      await sleep(400); if (!gone) browser.kill();
      for (let i = 0; i < 5; i++) { try { rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); break; } catch { await sleep(400); } }
    },
  };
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

/** Runs inside the page. Waits until the screen has stopped filling up: at least `least` ms, then no new elements for half a second. */
export const settled = (least, most) => new Promise((done) => {
  const start = performance.now(); let last = -1; let same = 0;
  const look = () => {
    const count = document.querySelectorAll('body *').length;
    same = count === last ? same + 1 : 0; last = count;
    const gone = performance.now() - start;
    if ((gone > least && same >= 4) || gone > most) done(Math.round(gone)); else setTimeout(look, 125);
  };
  look();
});
