// Renders one of the 3D scenes next to this file to a picture, in a hidden browser on the graphics card.
// node redesigns/home/art/trace.mjs <scene> [--size 1600x1000] [--spp 200] [--out file.webp] [--exposure 1] [--bloom .06] [--clean 1.6, 0 = keep the noise] [--balls file.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBrowser } from '../../browser.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const [name, ...rest] = process.argv.slice(2); const opt = {}; for (let i = 0; i < rest.length; i += 2) opt[rest[i].slice(2)] = rest[i + 1];
const [w, h] = (opt.size ?? '800x500').split('x').map(Number); const spp = Number(opt.spp ?? 48);
const scene = readFileSync(join(here, `${name}.glsl`), 'utf8').replace('//STUDIO', () => readFileSync(join(here, 'studio.glsl'), 'utf8')); const defaults = Object.fromEntries([...scene.matchAll(/^\/\/! (\w+) (.+)$/gm)].map((m) => [m[1], m[2].trim()]));
const get = (k, d) => opt[k] ?? defaults[k] ?? d; const balls = get('balls') ? JSON.parse(readFileSync(join(here, get('balls')), 'utf8')) : [];
const out = opt.out ?? join(here, `${name}.webp`); const started = Date.now(); const browser = await startBrowser();
try {
  const page = await browser.open({ width: 400, height: 300, theme: 'light' });
  const r = await page.evaluate(async (a) => {
    const canvas = new OffscreenCanvas(a.w, a.h); const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false, powerPreference: 'high-performance' });
    for (const e of ['EXT_color_buffer_float', 'EXT_float_blend', 'OES_texture_float_linear']) if (!gl.getExtension(e)) return { error: `${e} is missing` };
    const program = (fs) => { const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, '#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}'], [gl.FRAGMENT_SHADER, fs]]) { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); gl.attachShader(p, x); } gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link failed'); return p; };
    const t0 = performance.now(); const main = program(a.fs); const post = program(a.post); const compiled = performance.now() - t0;
    const texture = (format, type, levels) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, levels, format, a.w, a.h); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, levels > 1 ? gl.LINEAR : gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; };
    const target = (t) => { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return f; };
    const layers = [0, 1, 2].map(() => { const t = texture(gl.RGBA32F, 0, 1); return [t, target(t)]; }); const sumTex = layers[0][0]; gl.clearColor(0, 0, 0, 0); gl.viewport(0, 0, a.w, a.h); for (const [, f] of layers) { gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.clear(gl.COLOR_BUFFER_BIT); }
    gl.useProgram(main); const u = (n) => gl.getUniformLocation(main, n); gl.uniform2f(u('uSize'), a.w, a.h); gl.uniform1i(u('uCount'), a.balls.length);
    if (a.balls.length) { gl.uniform4fv(u('uBalls'), a.balls.flatMap((b) => b.slice(0, 4))); gl.uniform1fv(u('uKinds'), a.balls.map((b) => b[4])); }
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.enable(gl.SCISSOR_TEST); const px = new Float32Array(4); const tile = a.tile;
    const guide = 24; for (const mode of a.clean ? [1, 2, 0] : [0]) { gl.bindFramebuffer(gl.FRAMEBUFFER, layers[mode][1]); gl.uniform1i(u('uMode'), mode); for (let s = 0; s < (mode ? guide : a.spp); s += a.per) for (let y = 0; y < a.h; y += tile) for (let x = 0; x < a.w; x += tile) {
      gl.scissor(x, y, tile, tile); gl.uniform1i(u('uFirst'), s); gl.uniform1i(u('uPer'), a.per); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(x, y, 1, 1, gl.RGBA, gl.FLOAT, px); if (gl.isContextLost()) return { error: 'the graphics card gave up' };
    } }
    gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST);
    const levels = Math.floor(Math.log2(Math.max(a.w, a.h))) + 1; const avgTex = texture(gl.RGBA16F, 0, levels), avgFb = target(avgTex);
    const avg = program('#version 300 es\nprecision highp float;uniform sampler2D t;uniform float n;out vec4 o;void main(){vec4 c=texelFetch(t,ivec2(gl_FragCoord.xy),0)/n;float l=dot(c.rgb,vec3(.2126,.7152,.0722));o=vec4(c.rgb,max(0.,c.a-l*l)/n);}');
    if (!a.clean) { gl.bindFramebuffer(gl.FRAMEBUFFER, avgFb); gl.useProgram(avg); gl.uniform1f(gl.getUniformLocation(avg, 'n'), a.spp); gl.bindTexture(gl.TEXTURE_2D, sumTex); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    else {
      const swap = [0, 1].map(() => { const t = texture(gl.RGBA32F, 0, 1); return [t, target(t)]; }); gl.bindFramebuffer(gl.FRAMEBUFFER, swap[0][1]); gl.useProgram(avg); gl.uniform1f(gl.getUniformLocation(avg, 'n'), a.spp); gl.bindTexture(gl.TEXTURE_2D, sumTex); gl.drawArrays(gl.TRIANGLES, 0, 3);
      const clean = program(a.filter); gl.useProgram(clean); const c = (n) => gl.getUniformLocation(clean, n); gl.uniform1i(c('uColor'), 0); gl.uniform1i(c('uShape'), 1); gl.uniform1i(c('uPaint'), 2); gl.uniform1f(c('uGuide'), guide); gl.uniform1f(c('uLoose'), a.clean);
      for (const i of [1, 2]) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, layers[i][0]); } gl.activeTexture(gl.TEXTURE0);
      const passes = [0, 1, 2, 4, 8, 16]; passes.forEach((step, i) => { gl.bindFramebuffer(gl.FRAMEBUFFER, i === passes.length - 1 ? avgFb : swap[(i + 1) % 2][1]); gl.bindTexture(gl.TEXTURE_2D, swap[i % 2][0]); gl.uniform1i(c('uStep'), step); gl.drawArrays(gl.TRIANGLES, 0, 3); });
    } gl.bindTexture(gl.TEXTURE_2D, avgTex); gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.useProgram(post); gl.uniform2f(gl.getUniformLocation(post, 'uSize'), a.w, a.h); for (const [k, v] of Object.entries({ uExposure: a.exposure, uBloom: a.bloom, uSaturation: a.saturation })) gl.uniform1f(gl.getUniformLocation(post, k), v); gl.drawArrays(gl.TRIANGLES, 0, 3);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: a.type, quality: .95 })).arrayBuffer()); let str = ''; for (let i = 0; i < bytes.length; i += 32768) str += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return { compiled: Math.round(compiled), took: Math.round(performance.now() - t0), data: btoa(str) };
  }, { w, h, spp, per: Number(opt.per ?? 4), tile: Number(opt.tile ?? 256), clean: Number(get('clean', 1.6)), filter: readFileSync(join(here, 'clean.glsl'), 'utf8'), balls, fs: readFileSync(join(here, 'base.glsl'), 'utf8').replace('//SCENE', () => (opt.define ?? '').split(';').filter(Boolean).map((d) => `#define ${d.trim()}\n`).join('') + scene), post: readFileSync(join(here, 'post.glsl'), 'utf8'), exposure: Number(get('exposure', 1)), bloom: Number(get('bloom', .05)), saturation: Number(get('saturation', 1.05)), type: out.endsWith('.png') ? 'image/png' : out.endsWith('.jpg') ? 'image/jpeg' : 'image/webp' });
  if (r.error) throw new Error(r.error); writeFileSync(out, Buffer.from(r.data, 'base64')); console.log(`${out}: ${w}x${h}, ${spp} spp, compiled in ${r.compiled} ms, ${Date.now() - started} ms in all`);
} finally { await browser.close(); }
