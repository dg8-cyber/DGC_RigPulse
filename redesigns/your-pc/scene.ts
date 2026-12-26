// The PC on the screen: the layers of light from art/layers.mjs, added up with weights that follow the live numbers.
// Draws only when something changed. No frame loop at rest.

export type PartId = 'cpu' | 'memory' | 'driveC' | 'gpu' | 'driveD';
export const PARTS: PartId[] = ['cpu', 'memory', 'driveC', 'gpu', 'driveD'];
/** The number of a part in the part map; its light group is one more. */
export const PART_INDEX: Record<PartId, number> = { cpu: 1, memory: 2, driveC: 3, gpu: 4, driveD: 5 };

interface LayerInfo { group: string; file?: string; empty?: boolean; x?: number; y?: number; w?: number; h?: number }
export interface Manifest { name: string; width: number; height: number; k: number; center: [number, number]; scale: number; layers: LayerInfo[]; id: string }

const files = import.meta.glob('./img/*.{webp,png}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const manifests = import.meta.glob('./img/*.json', { eager: true, import: 'default' }) as Record<string, Manifest>;
const urlOf = (file: string) => files[`./img/${file}`];
export const manifestOf = (name: string): Manifest | undefined => manifests[`./img/${name}.json`];
export const FALLBACK = files['./img/fallback.webp'];

export interface PartLight {
  /** 0 to 1: how much of its light is on. */
  on: number;
  /** 0 to 1: how far along its bar is lit. */
  value: number;
  /** The colour of its light, linear, and how much of it replaces the colour it was drawn with. */
  tint: [number, number, number];
  recolor: number;
}
export interface Look {
  room: number;
  fans: number;
  parts: Record<PartId, PartLight>;
  /** The parts that stand out (pointed at, or to blame), as PART_INDEX. */
  hover: number[];
  /** 0 to 1: how much the rest dims. */
  dim: number;
  /** Light below this height of the picture (0 bottom, 1 top) is on, or -1 for all of it. */
  reveal: number;
  /** How much light is left above `reveal`. */
  low: number;
  /** The glow of the bars where they are not lit: 0 when the PC is offline and everything is out. */
  unlit: number;
}
/** Where the base picture is on the canvas: a point of it at (x, y) in picture units (1600 x 1000) is at s * (x, y) + (tx, ty) css px. */
export interface View { s: number; tx: number; ty: number }

const lin = (hex: number): [number, number, number] => [16, 8, 0].map((sh) => { const c = ((hex >> sh) & 255) / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; }) as [number, number, number];
const mixc = (a: number[], b: number[], t: number) => a.map((x, i) => x + (b[i] - x) * t) as [number, number, number];
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** The colours of the lights in the scene (pc.glsl `led`). */
export const led = (y: number) => mixc(mixc(lin(0x2f55ff), lin(0x10a8ff), smooth(.4, 2.4, y)), lin(0x2ff0cf), smooth(2.2, 4.6, y));
export const ORANGE = lin(0xff7a10);

const VERT = '#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}';
const LUM = 'const vec3 LUM = vec3(.2126, .7152, .0722);';
// One-time edge-preserving blur baked into the room layer (uL0) on load so composeSet stays cheap.
const ROOM_BLUR = `#version 300 es
precision highp float;
uniform sampler2D uSrc; uniform vec2 uSize; uniform float uScale;
out vec4 o; ${LUM}
vec3 readL(vec2 uv) { vec3 v = texture(uSrc, clamp(uv, vec2(0), vec2(1))).rgb; v *= v; return v * v * uScale; }
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 c = readL(uv); float l = dot(c, LUM), s = 1.; vec3 sum = c;
  for (int i = 0; i < 16; i++) { float a = float(i) * 2.39996, r = 3. + float(i) * 1.1; vec3 n = readL(uv + vec2(cos(a), sin(a)) * r / uSize); float d = (dot(n, LUM) - l) / (l * .12 + .0004); float w = exp(-d * d); sum += n * w; s += w; }
  vec3 avg = sum / s;
  o = vec4(pow(clamp(avg / uScale, 0., 1.), vec3(.25)), 1);
}`;
const COMPOSE = `#version 300 es
precision highp float;
uniform sampler2D uL0, uL1, uL2, uL3, uL4, uL5, uL6, uL7, uId;
uniform vec4 uRect[8]; uniform float uW[8], uSpill[8], uValue[8]; uniform vec4 uTint[8];
uniform float uFocus[8]; uniform float uDim, uReveal, uLow, uScale; uniform vec2 uSize;
out vec4 o; ${LUM}
vec3 layer(sampler2D s, int g, vec2 uv) { vec4 r = uRect[g]; if (r.z <= 0.) return vec3(0); vec2 q = (uv - r.xy) / r.zw; if (any(lessThan(q, vec2(0))) || any(greaterThan(q, vec2(1)))) return vec3(0); vec3 v = texture(s, q).rgb; v *= v; return v * v * uScale; }
vec3 paint(vec3 c, vec4 t) { return mix(c, dot(c, LUM) * t.rgb / max(dot(t.rgb, LUM), 1e-3), t.a); }
void main() {
  vec2 uv = vec2(gl_FragCoord.x / uSize.x, 1. - gl_FragCoord.y / uSize.y);
  vec4 id = texture(uId, uv); float r = floor(id.r * 255. + .5); float part = floor(r / 32.), cov = mod(r, 32.) / 31., bar = id.g, along = id.b; int pg = int(part) + 1;
  vec3 room = layer(uL0, 0, uv) * uW[0], light = layer(uL1, 1, uv) * uW[1];
#define PART(S, G) { float b = pg == G ? bar : 0.; float lit = clamp((uValue[G] - along) * 300. + .5, 0., 1.); light += paint(layer(S, G, uv), uTint[G]) * uW[G] * mix(uSpill[G], lit, b); }
  PART(uL2, 2) PART(uL3, 3) PART(uL4, 4) PART(uL5, 5) PART(uL6, 6)
  { float b = 0., lit = 0.; vec4 t = vec4(1, 1, 1, 0); if (pg >= 2 && pg <= 6) { b = bar; lit = clamp((uValue[pg] - along) * 300. + .5, 0., 1.); t = uTint[pg]; } light += paint(layer(uL7, 7, uv), t) * uW[7] * mix(1., 1. - lit, b); }
  if (uReveal >= 0.) light *= mix(1., uLow, smoothstep(uReveal - .02, uReveal + .02, 1. - uv.y));
  // the part pointed at keeps its own surface lit by the room, while the room around it goes down
  vec3 c = room * mix(1., 1. / max(1. - .85 * uDim, .05), uFocus[int(part)] * cov) + light;
  o = vec4(c, 1);
}`;
// The end of home/art/post.glsl, with the bloom of the render, for the base picture and a close-up over it
const PRESENT = `#version 300 es
precision highp float;
uniform sampler2D uBase, uNear; uniform vec2 uBaseSize, uNearSize; uniform float uNearK, uNearMix; uniform vec4 uNearRect, uMap; uniform vec2 uCanvas;
uniform float uExposure, uBloom, uSaturation, uShade, uFloor; uniform vec4 uClear;
out vec4 o; ${LUM}
vec3 neutral(vec3 c) { const float s = .76, d = .15; float x = min(c.r, min(c.g, c.b)); float k = x < .08 ? x - 6.25 * x * x : .04; c -= k; float p = max(c.r, max(c.g, c.b)); if (p < s) return c; float dd = 1. - s, np = 1. - dd * dd / (p + dd - s); c *= np / p; float g = 1. - 1. / (d * (p - np) + 1.); return mix(c, vec3(np), g); }
vec3 look(sampler2D t, vec2 uv, vec2 size, float k) {
  vec3 c = texture(t, uv).rgb, b = vec3(0); float base = log2(size.y * k / 1000.);
  for (int i = 1; i < 8; i++) { float l = float(i) + base; vec2 px = exp2(l) / size; vec3 s = vec3(0); for (int j = 0; j < 8; j++) { float a = float(j) * .7854 + float(i); s += textureLod(t, uv + vec2(cos(a), sin(a)) * px * .9, l).rgb; } b += s / 8. * (i < 3 ? .6 : 1.); }
  return mix(c, b / 6.2, uBloom);
}
void main() {
  vec2 p = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y); vec2 uv = p * uMap.xy + uMap.zw;
  vec3 c = look(uBase, vec2(uv.x, 1. - uv.y), uBaseSize, 1.);
  // in a tall window the picture ends above the lower edge: it runs into a wide blur first, or its last row is drawn out into streaks
  float below = smoothstep(.93, 1., uv.y);
  if (below > 0.) { vec3 s = vec3(0); for (int j = -4; j <= 4; j++) s += textureLod(uBase, vec2(uv.x + float(j) * .03, 1. - min(uv.y, .97)), 6.5).rgb; c = mix(c, s / 9., below); }
  if (uNearMix > 0.) { vec2 q = (uv - uNearRect.xy) / uNearRect.zw; vec2 e = abs(q - .5) * 2.; float m = uNearMix * (1. - smoothstep(.72, 1., pow(pow(e.x, 4.) + pow(e.y, 4.), .25))); if (m > 0.) c = mix(c, look(uNear, vec2(q.x, 1. - q.y), uNearSize, uNearK), m); }
  c *= uExposure; c = neutral(c); float g = dot(c, LUM); c = clamp(mix(vec3(g), c, uSaturation), 0., 1.);
  // round and wide: the dark comes in long before the edge of the clear space and is full at it, where the text starts
  if (uShade > 0.) { vec2 a = abs(p - (uClear.xy + uClear.zw) * .5) / max((uClear.zw - uClear.xy) * .5, vec2(1)); float n = pow(pow(a.x, 3.) + pow(a.y, 3.), 1. / 3.); c *= 1. - uShade * .97 * smoothstep(.4, 1., n); }
  // the night around the PC never goes fully black: the navy of the chosen picture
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
  /** Where it lies in the base picture, 0 to 1, y down. */
  rect: [number, number, number, number];
  dirty: boolean;
  used?: Look;
}

export function sameLook(a: Look, b: Look): boolean {
  if (a === b) return true;
  if (a.room !== b.room || a.fans !== b.fans || a.dim !== b.dim || a.reveal !== b.reveal || a.low !== b.low || a.unlit !== b.unlit) return false;
  if (a.hover.length !== b.hover.length) return false;
  for (let i = 0; i < a.hover.length; i++) if (a.hover[i] !== b.hover[i]) return false;
  for (const id of PARTS) {
    const p = a.parts[id], q = b.parts[id];
    if (p.on !== q.on || p.value !== q.value || p.recolor !== q.recolor) return false;
    if (p.tint[0] !== q.tint[0] || p.tint[1] !== q.tint[1] || p.tint[2] !== q.tint[2]) return false;
  }
  return true;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  return img.decode().then(() => img);
}

export class Scene {
  private gl: WebGL2RenderingContext;
  private compose!: WebGLProgram;
  private present!: WebGLProgram;
  private roomBlur!: WebGLProgram;
  private composeU = new Map<string, WebGLUniformLocation | null>();
  private presentU = new Map<string, WebGLUniformLocation | null>();
  private roomBlurU = new Map<string, WebGLUniformLocation | null>();
  private sets = new Map<string, LayerSet>();
  private loading = new Map<string, Promise<LayerSet | null>>();
  private look: Look | null = null;
  private target: Look | null = null;
  private lastStep = 0;
  private shade: { rect: [number, number, number, number]; amount: number } = { rect: [0, 0, 0, 0], amount: 0 };
  private view: View = { s: 1, tx: 0, ty: 0 };
  private near: { name: string; mix: number } | null = null;
  private frame = 0;
  private destroyed = false;
  private picks: { data: Uint8ClampedArray; w: number; h: number } | null = null;
  private readonly handleLost: (e: Event) => void;
  private readonly handleRestored: () => void;
  readonly ready: Promise<void>;
  onDraw: (() => void) | null = null;
  onLost: (() => void) | null = null;
  onRestored: (() => void) | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: 'high-performance' });
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw new Error('This browser cannot draw the PC.');
    this.gl = gl;
    this.initPrograms();
    this.handleLost = (e: Event) => {
      e.preventDefault();
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.sets.clear();
      this.loading.clear();
      this.onLost?.();
    };
    this.handleRestored = () => {
      if (this.destroyed || this.gl.isContextLost()) return;
      if (!this.gl.getExtension('EXT_color_buffer_float')) return;
      try {
        this.sets.clear();
        this.loading.clear();
        this.initPrograms();
        this.resize();
        void this.load('base').then((set) => {
          if (!set || this.destroyed) return;
          if (this.near) void this.load(this.near.name);
          this.onRestored?.();
          this.schedule();
        });
      } catch {
        this.onLost?.();
      }
    };
    canvas.addEventListener('webglcontextlost', this.handleLost);
    canvas.addEventListener('webglcontextrestored', this.handleRestored);
    this.ready = this.load('base').then((set) => {
      if (!set && !this.destroyed) throw new Error('The picture of the PC is missing.');
    });
  }

  private initPrograms(): void {
    this.compose = this.program(COMPOSE);
    this.present = this.program(PRESENT);
    this.roomBlur = this.program(ROOM_BLUR);
    this.composeU.clear();
    this.presentU.clear();
    this.roomBlurU.clear();
  }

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

  /** Pre-filters the invariant room layer once on load, deleting the raw texture so VRAM stays flat. */
  private filterRoom(raw: WebGLTexture, w: number, h: number, scale: number): WebGLTexture {
    const { gl } = this;
    const out = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, out);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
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

  /** Loads a set of layers: 'base' or the close-up of a part. */
  load(name: string): Promise<LayerSet | null> {
    if (this.destroyed || this.gl.isContextLost()) return Promise.resolve(null);
    const known = this.loading.get(name);
    if (known) return known;
    const m = manifestOf(name);
    const job = (async () => {
      if (!m) return null;
      const [idImg, ...imgs] = await Promise.all([loadImage(urlOf(m.id)), ...m.layers.map((l) => (l.file ? loadImage(urlOf(l.file)) : Promise.resolve(null)))]);
      if (this.destroyed || this.gl.isContextLost()) return null;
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
      if (name === 'base') {
        // for pointing: which part is where
        const c = document.createElement('canvas');
        const w = Math.round(m.width / 2), h = Math.round(m.height / 2);
        c.width = w; c.height = h;
        const g = c.getContext('2d', { willReadFrequently: true });
        if (g) {
          g.imageSmoothingEnabled = false;
          g.drawImage(idImg, 0, 0, w, h);
          this.picks = { data: g.getImageData(0, 0, w, h).data, w, h };
        }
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
      if (this.destroyed || gl.isContextLost()) {
        layers.forEach((t) => t && gl.deleteTexture(t));
        gl.deleteTexture(id);
        gl.deleteTexture(comp);
        gl.deleteFramebuffer(fb);
        return null;
      }
      const [cx, cy] = m.center;
      const rect: LayerSet['rect'] = name === 'base' ? [0, 0, 1, 1] : [cx / 1.6 + .5 - .5 / m.k, .5 - cy - .5 / m.k, 1 / m.k, 1 / m.k];
      const set: LayerSet = { m, layers, rects, id, comp, fb, rect, dirty: true };
      this.sets.set(name, set);
      this.schedule();
      return set;
    })().catch(() => {
      if (this.loading.get(name) === job) this.loading.delete(name);
      return null;
    });
    this.loading.set(name, job);
    return job;
  }

  /** Which part is at a point of the base picture (0 to 1, y down), as PART_INDEX, or 0. */
  partAt(x: number, y: number): number {
    const p = this.picks;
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

  /** One step of the light towards its target. True while it still moves. */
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
    // keep the last part lit while the rest comes back
    const hover = target.hover.length ? target.hover : dim > 0 ? from.hover : [];
    // the slow check's line moves with its own clock
    this.look = { room: go(from.room, target.room), fans: go(from.fans, target.fans), parts, hover, dim, reveal: target.reveal, low: go(from.low, target.low), unlit: go(from.unlit, target.unlit) };
    if (!moving) this.look = target;
    return moving;
  }

  setView(view: View): void {
    this.view = view;
    this.schedule();
  }

  /** The navy night under the page: only where the PC fills the window; in a box on a black page it would show its edge. */
  private floor = true;
  setFloor(on: boolean): void {
    if (on === this.floor) return;
    this.floor = on;
    this.schedule();
  }

  /** Darkens all but a box (css px), so words next to a close-up stay readable. */
  setShade(rect: [number, number, number, number], amount: number): void {
    this.shade = { rect, amount };
    this.schedule();
  }

  getView(): View {
    return this.view;
  }

  setNear(name: string | null, mix = 1): void {
    this.near = name ? { name, mix } : null;
    if (name) void this.load(name);
    this.schedule();
  }

  /** The canvas follows its size on the page. */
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
    if (this.frame || this.destroyed) return;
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
      // light that falls elsewhere grows with how much of the bar is lit; the graphics card's bar is small
      spill[g] = l.value;
      value[g] = l.value;
      tint.set([...l.tint, l.recolor], g * 4);
    }
    // pointing: the part's light grows, everything else (fans and room too) goes down to about a third
    if (look.dim > 0) {
      const lit = new Set(look.hover.map((n) => n + 1));
      for (let g = 0; g < 8; g++) w[g] *= lit.has(g) ? 1 + 1.2 * look.dim : 1 - .85 * look.dim;
    }
    gl.uniform1fv(u('uW'), w);
    gl.uniform1fv(u('uSpill'), spill);
    gl.uniform1fv(u('uValue'), value);
    gl.uniform4fv(u('uTint'), tint);
    const focus = new Float32Array(8);
    for (const n of look.hover) focus[n] = 1;
    gl.uniform1fv(u('uFocus'), focus);
    gl.uniform1f(u('uDim'), look.dim);
    gl.uniform1f(u('uReveal'), look.reveal);
    gl.uniform1f(u('uLow'), look.low);
    gl.uniform1f(u('uScale'), set.m.scale);
    gl.uniform2f(u('uSize'), set.m.width, set.m.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, set.comp);
    gl.generateMipmap(gl.TEXTURE_2D);
    set.dirty = false;
  }

  private draw(now = performance.now()): void {
    if (this.destroyed) return;
    const moving = this.stepLook(now);
    const { gl, look } = this;
    const base = this.sets.get('base');
    if (!base || !look || gl.isContextLost()) return;
    if (this.canvas.clientWidth <= 0 || this.canvas.clientHeight <= 0) return;
    const targetDpr = Math.min(window.devicePixelRatio || 1, 2);
    const needW = Math.round(this.canvas.clientWidth * targetDpr), needH = Math.round(this.canvas.clientHeight * targetDpr);
    if (needW > 0 && needH > 0 && (this.canvas.width !== needW || this.canvas.height !== needH)) {
      this.canvas.width = needW;
      this.canvas.height = needH;
    }
    if (moving) this.schedule(); else this.lastStep = 0;
    const near = this.near && this.sets.get(this.near.name);
    for (const set of [base, near]) if (set && (set.dirty || !set.used || !sameLook(set.used, look))) { this.composeSet(set, look); set.used = look; }
    const p = this.present;
    gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const u = (n: string) => this.uniform(p, this.presentU, n);
    const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
    const { s, tx, ty } = this.view;
    if (!(s > 0)) return;
    // picture units of a device pixel
    gl.uniform4f(u('uMap'), 1 / (dpr * s * 1600), 1 / (dpr * s * 1000), -tx / (s * 1600), -ty / (s * 1000));
    gl.uniform2f(u('uCanvas'), this.canvas.width, this.canvas.height);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, base.comp); gl.uniform1i(u('uBase'), 0);
    gl.uniform2f(u('uBaseSize'), base.m.width, base.m.height);
    gl.uniform1f(u('uNearMix'), near ? this.near!.mix : 0);
    if (near) {
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, near.comp); gl.uniform1i(u('uNear'), 1);
      gl.uniform2f(u('uNearSize'), near.m.width, near.m.height);
      gl.uniform1f(u('uNearK'), near.m.k);
      gl.uniform4f(u('uNearRect'), ...near.rect);
    } else gl.uniform1i(u('uNear'), 0);
    gl.uniform1f(u('uExposure'), 1.5);
    gl.uniform1f(u('uBloom'), .1);
    gl.uniform1f(u('uSaturation'), 1.08);
    const [x0, y0, x1, y1] = this.shade.rect;
    gl.uniform1f(u('uShade'), this.shade.amount);
    gl.uniform1f(u('uFloor'), this.floor ? 1 : 0);
    gl.uniform4f(u('uClear'), x0 * dpr, y0 * dpr, x1 * dpr, y1 * dpr);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.onDraw?.();
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.canvas.removeEventListener('webglcontextlost', this.handleLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleRestored);
    const { gl } = this;
    if (!gl.isContextLost()) {
      for (const set of this.sets.values()) {
        for (const t of set.layers) if (t) gl.deleteTexture(t);
        gl.deleteTexture(set.id);
        gl.deleteTexture(set.comp);
        gl.deleteFramebuffer(set.fb);
      }
      gl.deleteProgram(this.compose);
      gl.deleteProgram(this.present);
      gl.deleteProgram(this.roomBlur);
    }
    this.sets.clear();
    this.loading.clear();
    this.composeU.clear();
    this.presentU.clear();
    this.roomBlurU.clear();
    this.picks = null;
    this.look = null;
    this.target = null;
    this.onDraw = null;
    this.onLost = null;
    this.onRestored = null;
  }
}
