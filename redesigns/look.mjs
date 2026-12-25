#!/usr/bin/env node
// Opens one screen of a design in a hidden browser, does what you tell it, and takes a picture to look at.
//
//   node redesigns/look.mjs chart-paper overview
//   node redesigns/look.mjs chart-paper cleaner/caches click:Clean wait:400 shot click:"Yes, delete" wait:3000 go:overview
//   node redesigns/look.mjs chart-paper overview click:"Why is my PC slow?" wait:5000 shot skip wait:1500
//
// Steps, one after another:
//   click:Name    presses the first visible control whose name starts with that (or has it, or css:.selector)
//   hover:Name    moves the mouse there
//   drag:Name,dx,dy   presses it, moves by so many pixels, lets go
//   key:Escape    presses a key: Tab, Enter, Escape, Space, ArrowDown, /, Ctrl+K ...
//   type:chrome   types into what has the focus
//   wait:800      milliseconds
//   go:safety     another screen, without loading the page again
//   skip          finishes a running "Why is my PC slow?" check at once
//   shot          takes a picture now. There is always one at the end
//   film:8x60     8 pictures about 60 ms apart in one sheet, to judge a motion
//   text          prints the visible text. text:.selector prints a part
//   eval:code     prints the result of an expression
//
// Options: --scenario typical  --theme light  --size 1600x1000  --out folder  --all (the whole length)  --reduced  --url address
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PORTS, addressOf, reachable, settled, sleep, startBrowser } from './browser.mjs';

const argv = process.argv.slice(2);
const options = { scenario: 'typical', theme: 'light', size: '1600x1000' };
const plain = [];
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) plain.push(argv[i]);
  else if (['--all', '--reduced'].includes(argv[i])) options[argv[i].slice(2)] = true;
  else options[argv[i].slice(2)] = argv[++i];
}
const [slug, route = 'overview', ...steps] = plain;
if (!slug) { console.log('Usage: node redesigns/look.mjs <design> [screen] [steps] [options]. The steps are listed at the top of the file.'); process.exit(2); }
const base = options.url ?? `http://127.0.0.1:${options.port ?? PORTS[slug] ?? 5180}/redesigns/${slug}/`;
if (!(await reachable(base))) { console.log(`Nothing answers at ${base}. Start the design's dev server first.`); process.exit(2); }
const out = resolve(options.out ?? join(tmpdir(), 'rigpulse-look', slug));
mkdirSync(out, { recursive: true });
const [width, height] = options.size.split('x').map(Number);
const stem = `${route.replace(/\W+/g, '_')}-${options.scenario}-${options.theme}-${width}`;

/** Runs inside the page: where a control is, by its name or a selector. */
function locate(wanted) {
  const shows = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }); };
  const nameOf = (e) => (e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim() || e.labels?.[0]?.textContent || e.textContent || e.title || '').replace(/\s+/g, ' ').trim();
  let found;
  if (wanted.startsWith('css:')) found = [...document.querySelectorAll(wanted.slice(4))].find(shows);
  else {
    const all = [...document.querySelectorAll('button, a[href], input, select, textarea, summary, label, [role=button], [role=switch], [role=tab], [role=radio], [role=checkbox], [role=slider], [role=menuitem], [role=option], [tabindex="0"]')].filter(shows);
    const w = wanted.toLowerCase(); const names = all.map((e) => nameOf(e).toLowerCase());
    found = all[names.indexOf(w)] ?? all[names.findIndex((n) => n.startsWith(w))] ?? all[names.findIndex((n) => n.includes(w))];
    if (!found) return { missing: all.map(nameOf).filter(Boolean).slice(0, 60) };
  }
  if (!found) return { missing: [] };
  found.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const r = (found.getClientRects()[0] ?? found.getBoundingClientRect());
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, name: nameOf(found).slice(0, 60) };
}
const missingHeight = () => { let most = document.documentElement.scrollHeight - document.documentElement.clientHeight; for (const e of document.querySelectorAll('body *')) if (e.clientHeight > 120 && ['auto', 'scroll'].includes(getComputedStyle(e).overflowY)) most = Math.max(most, e.scrollHeight - e.clientHeight); return most; };
async function strip(pictures, cell) {
  const images = await Promise.all(pictures.map(async (p) => { const i = new Image(); i.src = `data:image/png;base64,${p}`; await i.decode(); return i; }));
  const columns = Math.min(4, images.length); const h = Math.round(images[0].height / images[0].width * cell); const c = new OffscreenCanvas(columns * (cell + 8), Math.ceil(images.length / columns) * (h + 8)); const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  images.forEach((i, n) => g.drawImage(i, (n % columns) * (cell + 8), Math.floor(n / columns) * (h + 8), cell, h));
  const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()); let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s);
}
const KEYS = { Tab: 9, Enter: 13, Escape: 27, Space: 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, Backspace: 8, Delete: 46, PageDown: 34, PageUp: 33 };

const browser = await startBrowser();
let failed = 0;
try {
  const page = await browser.open({ width, height, theme: options.theme, reduced: options.reduced });
  const mouse = (type, x, y, more = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !more.buttons ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...more });
  const find = async (name) => { const spot = await page.evaluate(locate, name); if (spot.missing) { failed++; console.log(`Not found: "${name}". On this screen: ${spot.missing.join(' · ')}`); return null; } await sleep(60); return page.evaluate(locate, name); };
  let count = 0;
  const shot = async (label = '') => {
    let extra = 0; if (options.all) { extra = Math.min(6000, await page.evaluate(missingHeight)); if (extra > 8) { await page.size(width, height + extra + 40); await sleep(250); } }
    const file = join(out, `${stem}-${String(++count).padStart(2, '0')}${label}.png`); writeFileSync(file, Buffer.from(await page.shot(), 'base64')); if (extra > 8) await page.size(width, height); console.log(file);
  };
  await page.send('Page.navigate', { url: addressOf(base, options.scenario, options.theme, route) });
  await sleep(300); await page.evaluate(settled, options.scenario === 'checking' ? 1200 : 3000, 9000); await sleep(250);

  for (const step of steps) {
    const at = step.indexOf(':'); const what = at < 0 ? step : step.slice(0, at); const value = at < 0 ? '' : step.slice(at + 1);
    if (what === 'wait') await sleep(Number(value));
    else if (what === 'go') { await page.evaluate((r) => { location.hash = `#/${r}`; }, value.replace(/^#?\/?/, '')); await page.evaluate(settled, 800, 6000); await sleep(300); }
    else if (what === 'skip') await page.evaluate(() => window.postMessage({ type: 'rig:skip-slow-check' }, '*'));
    else if (what === 'shot') await shot();
    else if (what === 'text') console.log(await page.evaluate((s) => [...document.querySelectorAll(s || 'body')].map((e) => e.innerText).join('\n---\n').replace(/\n{2,}/g, '\n').slice(0, 6000), value));
    else if (what === 'eval') console.log(JSON.stringify(await page.evaluate(value)));
    else if (what === 'type') await page.send('Input.insertText', { text: value });
    else if (what === 'key') {
      const parts = value.split('+'); const key = parts.pop() || '+'; const modifiers = (parts.includes('Alt') ? 1 : 0) + (parts.includes('Ctrl') ? 2 : 0) + (parts.includes('Shift') ? 8 : 0);
      const code = KEYS[key]; const real = key === 'Space' ? ' ' : key; const letter = real.length === 1 && !modifiers ? { text: real } : key === 'Enter' ? { text: '\r' } : {};
      const press = { key: real, code: code ? key : real.length === 1 && /[a-z]/i.test(real) ? `Key${real.toUpperCase()}` : real === '/' ? 'Slash' : real, windowsVirtualKeyCode: code ?? real.toUpperCase().charCodeAt(0), modifiers };
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...press, ...letter }); await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...press });
    } else if (what === 'click' || what === 'hover') {
      const spot = await find(value); if (!spot) break;
      await mouse('mouseMoved', spot.x, spot.y);
      if (what === 'click') { await mouse('mousePressed', spot.x, spot.y); await sleep(40); await mouse('mouseReleased', spot.x, spot.y); }
    } else if (what === 'drag') {
      const [name, dx, dy] = value.split(','); const spot = await find(name); if (!spot) break;
      await mouse('mouseMoved', spot.x, spot.y); await mouse('mousePressed', spot.x, spot.y);
      for (let i = 1; i <= 10; i++) { await mouse('mouseMoved', spot.x + Number(dx) * i / 10, spot.y + Number(dy) * i / 10, { buttons: 1 }); await sleep(16); }
      await mouse('mouseReleased', spot.x + Number(dx), spot.y + Number(dy));
    } else if (what === 'film') {
      const [n, gap] = value.split('x').map(Number); const pictures = [];
      for (let i = 0; i < n; i++) { const t = Date.now(); pictures.push(await page.shot()); await sleep(Math.max(0, gap - (Date.now() - t))); }
      const file = join(out, `${stem}-${String(++count).padStart(2, '0')}-film.png`); writeFileSync(file, Buffer.from(await page.evaluate(strip, pictures, 480), 'base64')); console.log(file);
    } else { failed++; console.log(`Unknown step: ${step}`); }
    if (!['wait', 'shot', 'text', 'eval', 'film'].includes(what)) await sleep(120);
  }
  await shot();
  for (const e of [...new Set(page.errors)]) { failed++; console.log(`Console error: ${e}`); }
} catch (error) { failed++; console.log(`Stopped: ${error.message}`); } finally { await browser.close(); }
process.exit(failed ? 1 : 0);
