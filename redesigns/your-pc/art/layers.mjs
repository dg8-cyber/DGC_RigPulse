// Renders the PC of the chosen picture as separate layers of light, one for each group of lights, plus a map of
// which part each pixel shows. The page adds the layers up again, each with its own weight and colour.
//
//   node redesigns/your-pc/art/layers.mjs base --size 800x500 --spp 32
//   node redesigns/your-pc/art/layers.mjs memory --k 2.2 --center -.05,.1 --size 2304x1440 --spp 900
//
// The scene and look are those of the chosen picture: home/pictures/4-your-pc-in-3d.png, rendered with
//   --define "NIGHT 1;ZOOM 3.12;SHIFT .15, -.012;SHELL vec3(.03,.033,.04);FILL 1.35;EDGE 7." --clean 1.25
// A close-up only changes ZOOM and SHIFT: the same picture, scaled by k around `center` (in the base picture's
// units: height 1, origin in the middle, y up), so it lines up exactly.
//
// Writes into img/: <name>-<layer>.webp, <name>-id.png and <name>.json. Each layer is stored as v = (light / SCALE)^(1/4),
// cut to the part of the picture where it gives any light.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBrowser } from '../../browser.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const [name, ...rest] = process.argv.slice(2); const opt = {}; let idOnly = false;
for (let i = 0; i < rest.length; i++) { if (rest[i] === '--id-only') { idOnly = true; } else { opt[rest[i].slice(2)] = rest[++i]; } }
if (!name) { console.log('Usage: node layers.mjs <name> [--size 800x500] [--spp 48] [--per 2] [--k 1] [--center x,y] [--clean 1.25] [--out folder] [--id-only]'); process.exit(2); }
const [w, h] = (opt.size ?? '800x500').split('x').map(Number); const spp = Number(opt.spp ?? 48);
const ZOOM = 3.12, SHIFT = [.15, -.012], k = Number(opt.k ?? 1), center = (opt.center ?? `${SHIFT[0]},${SHIFT[1]}`).split(',').map(Number);
const shift = k === 1 && !opt.center ? SHIFT : [k * (SHIFT[0] - center[0]), k * (SHIFT[1] - center[1])];
const define = `NIGHT 1;ZOOM ${ZOOM * k};SHIFT ${shift[0].toFixed(6)}, ${shift[1].toFixed(6)};SHELL vec3(.03,.033,.04);FILL 1.35;EDGE 7.`;
export const SCALE = 16, GROUPS = ['room', 'fans', 'cpu', 'memory', 'driveC', 'gpu', 'driveD', 'off'];
const out = opt.out ?? join(here, '..', 'img'); mkdirSync(out, { recursive: true });
const scene = readFileSync(join(here, 'pc.glsl'), 'utf8');
const started = Date.now(); const browser = await startBrowser();
try {
  const page = await browser.open({ width: 400, height: 300, theme: 'dark' });
  const r = await page.evaluate(async (a) => {
    const canvas = new OffscreenCanvas(a.w, a.h); const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false, premultipliedAlpha: false, powerPreference: 'high-performance' });
    for (const e of ['EXT_color_buffer_float', 'EXT_float_blend']) if (!gl.getExtension(e)) return { error: `${e} is missing` };
    const program = (fs) => { const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, '#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}'], [gl.FRAGMENT_SHADER, fs]]) { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); gl.attachShader(p, x); } gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link failed'); return p; };
    const t0 = performance.now(); const main = program(a.fs); const compiled = performance.now() - t0;
    const texture = (format) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, format, a.w, a.h); for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v); return t; };
    const target = (...ts) => { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); ts.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0)); gl.drawBuffers(ts.map((_, i) => gl.COLOR_ATTACHMENT0 + i)); return f; };
    const NG = a.groups.length;
    const sums = a.idOnly ? [] : a.groups.map(() => texture(gl.RGBA32F));
    const sumFb = a.idOnly ? null : target(...sums);
    const guides = a.idOnly ? [] : [1, 2].map(() => { const t = texture(gl.RGBA32F); return [t, target(t)]; });
    gl.viewport(0, 0, a.w, a.h); gl.clearColor(0, 0, 0, 0);
    if (!a.idOnly) for (const f of [sumFb, ...guides.map((g) => g[1])]) { gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.clear(gl.COLOR_BUFFER_BIT); }
    gl.useProgram(main); const u = (n) => gl.getUniformLocation(main, n); gl.uniform2f(u('uSize'), a.w, a.h); gl.uniform1i(u('uCount'), 0);
    const px = new Float32Array(4); const tile = a.tile; const guide = 24;
    if (!a.idOnly) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.enable(gl.SCISSOR_TEST);
      const run = (mode, fb, count) => { gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.uniform1i(u('uMode'), mode); for (let s = 0; s < count; s += a.per) for (let y = 0; y < a.h; y += tile) for (let x = 0; x < a.w; x += tile) {
        gl.scissor(x, y, tile, tile); gl.uniform1i(u('uFirst'), s); gl.uniform1i(u('uPer'), a.per); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(x, y, 1, 1, gl.RGBA, gl.FLOAT, px); if (gl.isContextLost()) throw new Error('the graphics card gave up');
      } };
      run(0, sumFb, a.spp); run(1, guides[0][1], guide); run(2, guides[1][1], guide);
      gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST);
    }
    // which part each pixel shows
    const idTex = texture(gl.RGBA8), idFb = target(idTex); gl.bindFramebuffer(gl.FRAMEBUFFER, idFb); gl.uniform1i(u('uMode'), 3); gl.enable(gl.SCISSOR_TEST);
    for (let y = 0; y < a.h; y += tile) for (let x = 0; x < a.w; x += tile) { gl.scissor(x, y, tile, tile); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    gl.disable(gl.SCISSOR_TEST); const idPx = new Uint8Array(a.w * a.h * 4); gl.readPixels(0, 0, a.w, a.h, gl.RGBA, gl.UNSIGNED_BYTE, idPx);
    const save = async (data, x0, y0, cw, ch, type) => { // data is bottom-up
      const c2 = new OffscreenCanvas(cw, ch); const g2 = c2.getContext('2d'); const img = g2.createImageData(cw, ch);
      for (let y = 0; y < ch; y++) { const from = ((a.h - 1 - (y0 + y)) * a.w + x0) * 4; img.data.set(data.subarray(from, from + cw * 4), y * cw * 4); }
      for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255; g2.putImageData(img, 0, 0);
      const b = new Uint8Array(await (await c2.convertToBlob({ type, quality: a.quality })).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s);
    };
    if (a.idOnly) {
      const id = await save(idPx, 0, 0, a.w, a.h, 'image/png');
      return { compiled: Math.round(compiled), took: Math.round(performance.now() - t0), files: [], id };
    }
    // average, take the noise out, store each layer
    const avg = program('#version 300 es\nprecision highp float;uniform sampler2D t;uniform float n;out vec4 o;void main(){vec4 c=texelFetch(t,ivec2(gl_FragCoord.xy),0)/n;float l=dot(c.rgb,vec3(.2126,.7152,.0722));o=vec4(c.rgb,max(0.,c.a-l*l)/n);}');
    const clean = program(a.filter); const encode = program(`#version 300 es\nprecision highp float;uniform sampler2D t;out vec4 o;void main(){vec3 c=texelFetch(t,ivec2(gl_FragCoord.xy),0).rgb;float n=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));o=vec4(pow(clamp(c/${a.scale.toFixed(1)},0.,1.),vec3(.25))+(n-.5)/255.,1);}`);
    const swap = [0, 1].map(() => { const t = texture(gl.RGBA32F); return [t, target(t)]; }); const encTex = texture(gl.RGBA8), encFb = target(encTex);
    const bytes = new Uint8Array(a.w * a.h * 4); const files = [];
    for (let g = 0; g < NG; g++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, swap[0][1]); gl.useProgram(avg); gl.uniform1f(gl.getUniformLocation(avg, 'n'), a.spp); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, sums[g]); gl.drawArrays(gl.TRIANGLES, 0, 3);
      let last = swap[0][0];
      if (a.clean) {
        gl.useProgram(clean); const c = (n) => gl.getUniformLocation(clean, n); gl.uniform1i(c('uColor'), 0); gl.uniform1i(c('uShape'), 1); gl.uniform1i(c('uPaint'), 2); gl.uniform1f(c('uGuide'), guide); gl.uniform1f(c('uLoose'), a.clean);
        for (const i of [1, 2]) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, guides[i - 1][0]); } gl.activeTexture(gl.TEXTURE0);
        [0, 1, 2, 4, 8, 16].forEach((step, i) => { gl.bindFramebuffer(gl.FRAMEBUFFER, swap[(i + 1) % 2][1]); gl.bindTexture(gl.TEXTURE_2D, swap[i % 2][0]); gl.uniform1i(c('uStep'), step); gl.drawArrays(gl.TRIANGLES, 0, 3); last = swap[(i + 1) % 2][0]; });
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, encFb); gl.useProgram(encode); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, last); gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, a.w, a.h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      // the box outside which this layer gives no light worth keeping
      let x0 = a.w, y0 = a.h, x1 = -1, y1 = -1; const floor = g === 0 ? -1 : a.floor;
      for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) { const i = ((a.h - 1 - y) * a.w + x) * 4; if (bytes[i] > floor || bytes[i + 1] > floor || bytes[i + 2] > floor) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
      if (x1 < 0) { files.push({ group: a.groups[g], empty: true }); continue; }
      const m = 8; x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(a.w - 1, x1 + m); y1 = Math.min(a.h - 1, y1 + m);
      files.push({ group: a.groups[g], x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, data: await save(bytes, x0, y0, x1 - x0 + 1, y1 - y0 + 1, 'image/webp') });
    }
    const id = await save(idPx, 0, 0, a.w, a.h, 'image/png');
    return { compiled: Math.round(compiled), took: Math.round(performance.now() - t0), files, id };
  }, { w, h, spp, idOnly, per: Number(opt.per ?? 2), tile: Number(opt.tile ?? 256), clean: Number(opt.clean ?? 1.25), filter: readFileSync(join(here, 'clean.glsl'), 'utf8'), scale: SCALE, groups: GROUPS, floor: Number(opt.floor ?? 12), quality: Number(opt.quality ?? .92),
    fs: readFileSync(join(here, 'base.glsl'), 'utf8').replace('//SCENE', () => define.split(';').filter(Boolean).map((d) => `#define ${d.trim()}\n`).join('') + scene) });
  if (r.error) throw new Error(r.error);
  const idb = Buffer.from(r.id, 'base64'); writeFileSync(join(out, `${name}-id.png`), idb);
  if (idOnly) {
    console.log(`${name} (id-only): ${w}x${h}, ${(idb.length / 1024).toFixed(0)} KB, compiled in ${r.compiled} ms, ${Math.round((Date.now() - started) / 1000)} s`);
  } else {
    const manifest = { name, width: w, height: h, k, center, scale: SCALE, layers: [] }; let bytes = idb.length;
    for (const f of r.files) { if (f.empty) { manifest.layers.push({ group: f.group, empty: true }); continue; } const file = `${name}-${f.group}.webp`; const b = Buffer.from(f.data, 'base64'); bytes += b.length; writeFileSync(join(out, file), b); manifest.layers.push({ group: f.group, file, x: f.x, y: f.y, w: f.w, h: f.h }); }
    manifest.id = `${name}-id.png`;
    writeFileSync(join(out, `${name}.json`), JSON.stringify(manifest, null, 1));
    console.log(`${name}: ${w}x${h}, ${spp} spp, ${(bytes / 1024).toFixed(0)} KB, compiled in ${r.compiled} ms, ${Math.round((Date.now() - started) / 1000)} s in all`);
    for (const l of manifest.layers) console.log(`  ${l.group}: ${l.empty ? 'empty' : `${l.w}x${l.h} at ${l.x},${l.y}`}`);
  }
} finally { await browser.close(); }
