// The PC of the Hardware screen: the layers of light from art/hardware-layers.mjs, added up the way scene.ts does it for
// the Overview, with seven parts in the map instead of five. Draws only when something changed. No frame loop at rest.
import { PARTS, PART_INDEX, sameLook, type Look, type Manifest, type PartLight, type View } from './scene';

const files = import.meta.glob('./hardware-img/*.{webp,png}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const manifests = import.meta.glob('./hardware-img/*.json', { eager: true, import: 'default' }) as Record<string, Manifest & { wide?: boolean }>;
const urlOf = (file: string) => files[`./hardware-img/${file}`];

/** The two pictures: the chosen one (1600 x 1000 units) and its ultrawide twin (3440 x 1290 units). */
export type Shot = 'hw' | 'hw-wide';
export const FRAME: Record<Shot, [number, number]> = { hw: [1600, 1000], 'hw-wide': [3440, 1290] };

/** How far the parts that are not pointed at go down: the Overview uses .85, which here hid the lid and the edges of the case. */
const DIM = .55;
const VERT = '#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}';
const LUM = 'const vec3 LUM = vec3(.2126, .7152, .0722);';
// One-time edge-preserving blur baked into an RGBA16F linear texture on load: preserves lossless VP8L floor smoothness with zero 8-bit banding.
const ROOM_BLUR = `#version 300 es
precision highp float;
uniform sampler2D uSrc; uniform vec2 uSize; uniform float uScale;
out vec4 o; ${LUM}
vec3 readL(vec2 uv) { vec3 v = texture(uSrc, clamp(uv, vec2(0), vec2(1))).rgb; v *= v; return v * v * uScale; }
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 c = readL(uv); float l = dot(c, LUM), s = 1.; vec3 sum = c;
  for (int i = 0; i < 16; i++) { float a = float(i) * 2.39996, r = 3. + float(i) * 1.1; vec3 n = readL(uv + vec2(cos(a), sin(a)) * r / uSize); float d = (dot(n, LUM) - l) / (l * .12 + .0004); float w = exp(-d * d); sum += n * w; s += w; }
  o = vec4(sum / s, 1);
}`;
// The same as COMPOSE in scene.ts: the map now has parts 6 (mainboard) and 7 (network), which have no light of their own
const COMPOSE = `#version 300 es
precision highp float;
uniform sampler2D uL0, uL1, uL2, uL3, uL4, uL5, uL6, uL7, uId;
uniform vec4 uRect[8]; uniform float uW[8], uSpill[8], uValue[8]; uniform vec4 uTint[8];
uniform float uFocus[8]; uniform float uDim, uScale; uniform vec2 uSize; const float DIM = ${DIM.toFixed(2)};
out vec4 o; ${LUM}
vec3 layer(sampler2D s, int g, vec2 uv) { vec4 r = uRect[g]; if (r.z <= 0.) return vec3(0); vec2 q = (uv - r.xy) / r.zw; if (any(lessThan(q, vec2(0))) || any(greaterThan(q, vec2(1)))) return vec3(0); vec3 v = texture(s, q).rgb; v *= v; return v * v * uScale; }
vec3 roomLinear(vec2 uv) { vec4 r = uRect[0]; if (r.z <= 0.) return vec3(0); vec2 q = (uv - r.xy) / r.zw; if (any(lessThan(q, vec2(0))) || any(greaterThan(q, vec2(1)))) return vec3(0); return texture(uL0, q).rgb; }
vec3 paint(vec3 c, vec4 t) { return mix(c, dot(c, LUM) * t.rgb / max(dot(t.rgb, LUM), 1e-3), t.a); }
void main() {
  vec2 uv = vec2(gl_FragCoord.x / uSize.x, 1. - gl_FragCoord.y / uSize.y);
  vec4 id = texture(uId, uv); float r = floor(id.r * 255. + .5); float part = floor(r / 32.), cov = mod(r, 32.) / 31., bar = id.g, along = id.b; int pg = int(part) + 1;
  vec3 room = roomLinear(uv) * uW[0], light = layer(uL1, 1, uv) * uW[1];
#define PART(S, G) { float b = pg == G ? bar : 0.; float lit = clamp((uValue[G] - along) * 300. + .5, 0., 1.); light += paint(layer(S, G, uv), uTint[G]) * uW[G] * mix(uSpill[G], lit, b); }
  PART(uL2, 2) PART(uL3, 3) PART(uL4, 4) PART(uL5, 5) PART(uL6, 6)
  { float b = 0., lit = 0.; vec4 t = vec4(1, 1, 1, 0); if (pg >= 2 && pg <= 6) { b = bar; lit = clamp((uValue[pg] - along) * 300. + .5, 0., 1.); t = uTint[pg]; } light += paint(layer(uL7, 7, uv), t) * uW[7] * mix(1., 1. - lit, b); }
  // the part pointed at keeps its own surface lit by the room, while the room around it goes down
  vec3 c = room * mix(1., 1. / max(1. - DIM * uDim, .05), uFocus[int(part)] * cov) + light;
  o = vec4(c, 1);
}`;
const PRESENT = `#version 300 es
precision highp float;
uniform sampler2D uBase; uniform vec2 uBaseSize; uniform vec4 uMap; uniform vec2 uCanvas;
uniform float uExposure, uBloom, uSaturation, uFloor;
out vec4 o; ${LUM}
vec3 neutral(vec3 c) { const float s = .76, d = .15; float x = min(c.r, min(c.g, c.b)); float k = x < .08 ? x - 6.25 * x * x : .04; c -= k; float p = max(c.r, max(c.g, c.b)); if (p < s) return c; float dd = 1. - s, np = 1. - dd * dd / (p + dd - s); c *= np / p; float g = 1. - 1. / (d * (p - np) + 1.); return mix(c, vec3(np), g); }
vec3 look(sampler2D t, vec2 uv, vec2 size) {
  vec3 c = texture(t, uv).rgb, b = vec3(0); float base = log2(size.y / 1000.);
  for (int i = 1; i < 8; i++) { float l = float(i) + base; vec2 px = exp2(l) / size; vec3 s = vec3(0); for (int j = 0; j < 8; j++) { float a = float(j) * .7854 + float(i); s += textureLod(t, uv + vec2(cos(a), sin(a)) * px * .9, l).rgb; } b += s / 8. * (i < 3 ? .6 : 1.); }
  return mix(c, b / 6.2, uBloom);
}
void main() {
  vec2 p = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y); vec2 uv = p * uMap.xy + uMap.zw;
  vec3 c = look(uBase, vec2(clamp(uv.x, 0., 1.), 1. - clamp(uv.y, 0., 1.)), uBaseSize);
  // past an edge of the picture it runs into a wide blur of its last rows or columns, never into streaks
  float out_ = max(smoothstep(.995, 1.06, uv.y), max(smoothstep(.005, -.04, uv.x), smoothstep(.995, 1.04, uv.x)));
  if (out_ > 0.) { vec3 s = vec3(0); for (int j = -4; j <= 4; j++) s += textureLod(uBase, vec2(clamp(uv.x, .03, .97) + float(j) * .03, 1. - clamp(uv.y + float(j) * .02, .03, .97)), 6.5).rgb; c = mix(c, s / 9., out_); }
  c *= uExposure; c = neutral(c); float g = dot(c, LUM); c = clamp(mix(vec3(g), c, uSaturation), 0., 1.);
  c = max(c, vec3(.0006, .004, .013) * uFloor);
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c));
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))); o = vec4(c + (n - .5) / 255., 1);
}`;

interface LayerSet {
  m: Manifest;
  layers: (WebGLTexture | null)[];
  rects: Float32Array;
  id: WebGLTexture;
  comp: WebGLTexture;
  fb: WebGLFramebuffer;
  picks: { data: Uint8ClampedArray; w: number; h: number } | null;
  used?: Look;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  return img.decode().then(() => img);
}

export class HardwareScene {
  private gl: WebGL2RenderingContext;
  private compose: WebGLProgram;
  private present: WebGLProgram;
  private roomBlur: WebGLProgram;
  private composeU = new Map<string, WebGLUniformLocation | null>();
  private presentU = new Map<string, WebGLUniformLocation | null>();
  private roomBlurU = new Map<string, WebGLUniformLocation | null>();
  private loaded = new Map<Shot, LayerSet>();
  private loading = new Map<Shot, Promise<LayerSet | null>>();
  private set: LayerSet | null = null;
  private shot: Shot = 'hw';
  private look: Look | null = null;
  private target: Look | null = null;
  private lastStep = 0;
  private view: View = { s: 1, tx: 0, ty: 0 };
  private frame = 0;
  private floor = true;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: 'high-performance' });
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw new Error('This browser cannot draw the PC.');
    this.gl = gl;
    this.compose = this.program(COMPOSE);
    this.present = this.program(PRESENT);
    this.roomBlur = this.program(ROOM_BLUR);
    canvas.addEventListener('webglcontextlost', this.lost);
  }

  /** Called when the graphics card drops the picture: the screen then makes a fresh canvas and scene. */
  onLost: (() => void) | null = null;
  private gone = false;
  private readonly lost = (e: Event) => {
    e.preventDefault();
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.loaded.clear();
    this.loading.clear();
    this.set = null;
    if (!this.gone) this.onLost?.();
  };

  private uniform(p: WebGLProgram, cache: Map<string, WebGLUniformLocation | null>, name: string): WebGLUniformLocation | null {
    if (!cache.has(name)) cache.set(name, this.gl.getUniformLocation(p, name));
    return cache.get(name) ?? null;
  }

  private program(fs: string): WebGLProgram {
    const { gl } = this;
    const p = gl.createProgram()!;
    const shaders: WebGLShader[] = [];
    try {
      for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, fs]] as const) {
        const s = gl.createShader(type)!;
        shaders.push(s);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
        gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
      return p;
    } catch (err) {
      gl.deleteProgram(p);
      throw err;
    } finally {
      for (const s of shaders) gl.deleteShader(s);
    }
  }

  private texture(img: TexImageSource, nearest = false): WebGLTexture {
    const { gl } = this;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    const f = nearest ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  /** Pre-filters the invariant room layer once into linear RGBA16F, deleting the raw texture so VRAM stays flat and dark floors keep full precision. */
  private filterRoom(raw: WebGLTexture, w: number, h: number, scale: number): WebGLTexture {
    const { gl } = this;
    const out = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, out);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.roomBlur);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, raw);
    gl.uniform1i(this.uniform(this.roomBlur, this.roomBlurU, 'uSrc'), 0);
    gl.uniform2f(this.uniform(this.roomBlur, this.roomBlurU, 'uSize'), w, h);
    gl.uniform1f(this.uniform(this.roomBlur, this.roomBlurU, 'uScale'), scale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(raw);
    return out;
  }

  private load(name: Shot): Promise<LayerSet | null> {
    if (this.gone || this.gl.isContextLost()) return Promise.resolve(null);
    const ready = this.loaded.get(name);
    if (ready) return Promise.resolve(ready);
    const known = this.loading.get(name);
    if (known) return known;
    const m = manifests[`./hardware-img/${name}.json`];
    const job = (async () => {
      if (!m) return null;
      const [idImg, ...imgs] = await Promise.all([loadImage(urlOf(m.id)), ...m.layers.map((l) => (l.file ? loadImage(urlOf(l.file)) : Promise.resolve(null)))]);
      if (this.gone || this.gl.isContextLost()) return null;
      const { gl } = this;
      const rects = new Float32Array(32);
      m.layers.forEach((l, i) => { if (l.file) rects.set([l.x! / m.width, l.y! / m.height, l.w! / m.width, l.h! / m.height], i * 4); });
      const layers = imgs.map((img, i) => {
        if (!img) return null;
        const tex = this.texture(img);
        if (i === 0 && m.layers[0]?.w && m.layers[0]?.h) return this.filterRoom(tex, m.layers[0].w, m.layers[0].h, m.scale);
        return tex;
      });
      const id = this.texture(idImg, true);
      // for pointing: which part is where
      let picks: LayerSet['picks'] = null;
      const c = document.createElement('canvas');
      const w = Math.round(m.width / 2), h = Math.round(m.height / 2);
      c.width = w; c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true });
      if (g) {
        g.imageSmoothingEnabled = false;
        g.drawImage(idImg, 0, 0, w, h);
        picks = { data: g.getImageData(0, 0, w, h).data, w, h };
      }
      const levels = Math.floor(Math.log2(Math.max(m.width, m.height))) + 1;
      const comp = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, comp);
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, m.width, m.height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, comp, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (this.gone || gl.isContextLost()) {
        layers.forEach((t) => t && gl.deleteTexture(t));
        gl.deleteTexture(id);
        gl.deleteTexture(comp);
        gl.deleteFramebuffer(fb);
        return null;
      }
      const set: LayerSet = { m, layers, rects, id, comp, fb, picks };
      this.loaded.set(name, set);
      return set;
    })()
      .catch(() => null)
      .then((res) => {
        if (!res && this.loading.get(name) === job) this.loading.delete(name);
        return res;
      });
    this.loading.set(name, job);
    return job;
  }

  /** Shows one of the two pictures. Resolves false if it could not be loaded. */
  use(name: Shot): Promise<boolean> {
    this.shot = name;
    return this.load(name).then((set) => {
      if (this.gone) return false;
      if (this.shot !== name) return Boolean(set);
      if (set) { this.set = set; this.schedule(); }
      return Boolean(set);
    });
  }

  /** Which part is at a point of the picture (0 to 1, y down), as PART_INDEX (6 mainboard, 7 network), or 0. */
  partAt(x: number, y: number): number {
    const p = this.set?.picks;
    if (!p || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= 1 || y >= 1) return 0;
    const r = p.data[(Math.floor(y * p.h) * p.w + Math.floor(x * p.w)) * 4];
    return Math.floor(r / 32);
  }

  /** The light moves to this over about a fifth of a second (at once with reduced motion). */
  setLook(look: Look): void {
    if (this.target && sameLook(this.target, look)) return;
    this.target = look;
    if (!this.look || matchMedia('(prefers-reduced-motion: reduce)').matches) this.look = look;
    this.schedule();
  }

  private stepLook(now: number): boolean {
    const target = this.target, from = this.look;
    if (!target) return false;
    if (!from || sameLook(from, target)) { this.look = target; this.lastStep = 0; return false; }
    const dt = this.lastStep ? Math.min(.1, Math.max(0, (now - this.lastStep) / 1000)) : 1 / 60;
    this.lastStep = now;
    const k = 1 - Math.exp(-dt / .07);
    let moving = false;
    const go = (a: number, b: number) => { if (Math.abs(b - a) < .012) return b; moving = true; return a + (b - a) * k; };
    const parts = { ...target.parts };
    for (const id of PARTS) {
      const a = from.parts[id], b = target.parts[id];
      parts[id] = { on: go(a.on, b.on), value: go(a.value, b.value), recolor: go(a.recolor, b.recolor), tint: a.tint.map((x, i) => go(x, b.tint[i])) as PartLight['tint'] };
    }
    const dim = go(from.dim, target.dim);
    const hover = target.hover.length ? target.hover : dim > 0 ? from.hover : [];
    this.look = { room: go(from.room, target.room), fans: go(from.fans, target.fans), parts, hover, dim, reveal: -1, low: 1, unlit: go(from.unlit, target.unlit) };
    if (!moving) this.look = target;
    return moving;
  }

  setView(view: View): void {
    if (view.s === this.view.s && view.tx === this.view.tx && view.ty === this.view.ty) return;
    this.view = view;
    this.schedule();
  }

  getView(): View {
    return this.view;
  }

  /** The navy night under the page: only where the PC fills the window. */
  setFloor(on: boolean): void {
    if (on === this.floor) return;
    this.floor = on;
    this.schedule();
  }

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(this.canvas.clientWidth * dpr), h = Math.round(this.canvas.clientHeight * dpr);
    if (w > 0 && h > 0 && (this.canvas.width !== w || this.canvas.height !== h)) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.schedule();
    }
  }

  private schedule(): void {
    if (this.frame || this.gone) return;
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0;
      this.draw(now);
    });
  }

  private composeSet(set: LayerSet, look: Look): void {
    const { gl } = this;
    const p = this.compose;
    gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, set.fb);
    gl.viewport(0, 0, set.m.width, set.m.height);
    const u = (n: string) => this.uniform(p, this.composeU, n);
    set.layers.forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(u(`uL${i}`), i); });
    gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D, set.id); gl.uniform1i(u('uId'), 8);
    const rects = new Float32Array(set.rects);
    set.layers.forEach((t, i) => { if (!t) rects[i * 4 + 2] = 0; });
    gl.uniform4fv(u('uRect'), rects);
    const w = new Float32Array(8), spill = new Float32Array(8), value = new Float32Array(8), tint = new Float32Array(32);
    w[0] = look.room; w[1] = look.fans; w[7] = look.room > 0 ? look.unlit : 0;
    for (let g = 0; g < 8; g++) tint.set([1, 1, 1, 0], g * 4);
    for (const id of PARTS) {
      const g = PART_INDEX[id] + 1, l = look.parts[id];
      w[g] = l.on;
      spill[g] = l.value;
      value[g] = l.value;
      tint.set([...l.tint, l.recolor], g * 4);
    }
    // pointing: only parts 1..5 have dedicated light groups (2..6); part 6 (mainboard) must never boost group 7 (hw-off.webp)
    if (look.dim > 0) {
      const lit = new Set(look.hover.filter((n) => n >= 1 && n <= 5).map((n) => n + 1));
      for (let g = 0; g < 8; g++) w[g] *= lit.has(g) ? 1 + .5 * look.dim : 1 - DIM * look.dim;
    }
    gl.uniform1fv(u('uW'), w);
    gl.uniform1fv(u('uSpill'), spill);
    gl.uniform1fv(u('uValue'), value);
    gl.uniform4fv(u('uTint'), tint);
    const focus = new Float32Array(8);
    for (const n of look.hover) if (n >= 0 && n < 8) focus[n] = 1;
    gl.uniform1fv(u('uFocus'), focus);
    gl.uniform1f(u('uDim'), look.dim);
    gl.uniform1f(u('uScale'), set.m.scale);
    gl.uniform2f(u('uSize'), set.m.width, set.m.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, set.comp);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  private draw(now = performance.now()): void {
    if (this.gone) return;
    const moving = this.stepLook(now);
    const { gl, look, set } = this;
    if (!set || !look || gl.isContextLost()) return;
    if (this.canvas.clientWidth <= 0 || this.canvas.clientHeight <= 0) return;
    const targetDpr = Math.min(window.devicePixelRatio || 1, 2);
    const needW = Math.round(this.canvas.clientWidth * targetDpr), needH = Math.round(this.canvas.clientHeight * targetDpr);
    if (needW > 0 && needH > 0 && (this.canvas.width !== needW || this.canvas.height !== needH)) {
      this.canvas.width = needW;
      this.canvas.height = needH;
    }
    if (moving) this.schedule(); else this.lastStep = 0;
    if (!set.used || !sameLook(set.used, look)) { this.composeSet(set, look); set.used = look; }
    const p = this.present;
    gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const u = (n: string) => this.uniform(p, this.presentU, n);
    const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
    const { s, tx, ty } = this.view;
    if (!(s > 0)) return;
    const [fw, fh] = FRAME[this.shot];
    gl.uniform4f(u('uMap'), 1 / (dpr * s * fw), 1 / (dpr * s * fh), -tx / (s * fw), -ty / (s * fh));
    gl.uniform2f(u('uCanvas'), this.canvas.width, this.canvas.height);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, set.comp); gl.uniform1i(u('uBase'), 0);
    gl.uniform2f(u('uBaseSize'), set.m.width, set.m.height);
    gl.uniform1f(u('uExposure'), 1.5);
    gl.uniform1f(u('uBloom'), .1);
    gl.uniform1f(u('uSaturation'), 1.08);
    gl.uniform1f(u('uFloor'), this.floor ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  destroy(): void {
    this.gone = true;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    const { gl } = this;
    if (!gl.isContextLost()) {
      for (const set of this.loaded.values()) {
        for (const t of set.layers) if (t) gl.deleteTexture(t);
        gl.deleteTexture(set.id);
        gl.deleteTexture(set.comp);
        gl.deleteFramebuffer(set.fb);
      }
      gl.deleteProgram(this.compose);
      gl.deleteProgram(this.present);
      gl.deleteProgram(this.roomBlur);
    }
    this.loaded.clear();
    this.loading.clear();
    this.composeU.clear();
    this.presentU.clear();
    this.roomBlurU.clear();
    this.set = null;
    this.look = null;
    this.target = null;
    this.onLost = null;
  }
}
