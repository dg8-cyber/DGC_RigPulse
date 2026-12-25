// node redesigns/your-pc/contrast.mjs [--size 1600x1000] [--scenario typical] [Part …]
// Text covered by something else (a list scrolling under a bar that stays in place) is not measured.
// Opens the dev page, opens each part named (or rests when none), and measures every piece of text
// against the pixels really behind it, the way redesigns/home/contrast.mjs does.
import { PORTS, addressOf, sleep, startBrowser } from '../browser.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const [width, height] = opt('size', '1600x1000').split('x').map(Number);
const scenario = opt('scenario', 'typical');
const parts = args.length ? args : [''];
const base = `http://127.0.0.1:${PORTS['your-pc']}/redesigns/your-pc/`;
const browser = await startBrowser();
let worst = 0;
try {
  for (const part of parts) {
    const page = await browser.open({ width, height, theme: 'dark' });
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await page.send('Page.navigate', { url: addressOf(base, scenario, 'dark', 'overview') });
    await sleep(3000);
    if (part) {
      await page.evaluate((name) => { const b = [...document.querySelectorAll('.numbers button')].find((x) => x.querySelector('h3')?.textContent?.startsWith(name)); b?.click(); }, part);
      await sleep(1800);
    }
    const texts = await page.evaluate(async () => { await document.fonts.ready; const out = []; const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); while (walk.nextNode()) { const n = walk.currentNode, e = n.parentElement; if (!n.data.trim() || ['SCRIPT', 'STYLE'].includes(e.tagName) || e.closest('[hidden], .gone, [aria-hidden="true"]')) continue; const s = getComputedStyle(e); if (s.visibility === 'hidden' || +s.opacity === 0) continue; const r = document.createRange(); r.selectNodeContents(n); for (const b of r.getClientRects()) if (b.width > 2 && b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth && e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))) out.push({ t: n.data.trim().slice(0, 34), c: e.closest('svg') ? s.fill : s.color, size: parseFloat(s.fontSize), bold: +s.fontWeight >= 700, r: [b.x, b.y, b.width, b.height].map(Math.round) }); }
      const st = document.createElement('style'); st.textContent = '*{color:transparent!important;text-shadow:none!important;border-color:transparent!important}svg text{fill:transparent!important}'; document.head.append(st); return out; });
    await sleep(250);
    const shot = (await page.send('Page.captureScreenshot', { format: 'png' })).data;
    const rows = await page.evaluate(async ({ shot, texts }) => { const i = new Image(); i.src = 'data:image/png;base64,' + shot; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); const lin = (v) => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4, lum = (p) => .2126 * lin(p[0]) + .7152 * lin(p[1]) + .0722 * lin(p[2]);
      return texts.map((t) => { const [x, y, w, h] = t.r; const d = g.getImageData(Math.max(0, x), Math.max(0, y), Math.max(1, w), Math.max(1, h)).data; const m = t.c.match(/[\d.]+/g).map(Number), a = m[3] ?? 1; const all = []; for (let k = 0; k < d.length; k += 4 * 7) { const bg = [d[k], d[k + 1], d[k + 2]], fg = m.slice(0, 3).map((v, j) => v * a + bg[j] * (1 - a)), A = lum(bg), B = lum(fg); all.push((Math.max(A, B) + .05) / (Math.min(A, B) + .05)); } all.sort((p, q) => p - q); return { ...t, low: all[Math.floor(all.length * .08)] }; }); }, { shot, texts });
    const need = (r) => r.size >= 24 || (r.size >= 18.66 && r.bold) ? 3 : 4.5;
    const bad = rows.filter((r) => r.low < need(r));
    worst += bad.length;
    const lowest = [...rows].sort((a, b) => a.low / need(a) - b.low / need(b)).slice(0, 4);
    console.log(`${part || 'at rest'} ${width}x${height} ${scenario}: ${rows.length} texts, ${bad.length} too weak${bad.map((r) => `\n  ${r.low.toFixed(2)} needs ${need(r)}: "${r.t}" ${r.size}px at ${r.r.slice(0, 2)}`).join('')}\n  closest: ${lowest.map((r) => `${r.low.toFixed(1)} "${r.t}"`).join(', ')}`);
    await page.close();
  }
} finally { await browser.close(); }
process.exit(worst ? 1 : 0);
