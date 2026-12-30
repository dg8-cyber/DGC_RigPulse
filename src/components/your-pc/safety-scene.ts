// The PC of the Safety page: the light layers of security-safety/img, added up the way hardware-scene.ts does it, from the
// camera of the Overview. New here: the mainboard has a light of its own (layer 8), two views of one camera, and the points of
// the PC the page can name. Draws only when something changed. No frame loop at rest.
import { type Part, PART_NUMBER } from './safety-data';
import { ORANGE, PARTS, PART_INDEX, led, sameLook as sameParts, type Look, type Manifest, type PartId, type PartLight, type View } from './scene';

const files = import.meta.glob('./safety-img/*.{webp,png}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const manifests = import.meta.glob('./safety-img/*.json', { eager: true, import: 'default' }) as Record<string, Manifest>;
const urlOf = (file: string) => files[`./safety-img/${file}`];

/** The light of the mainboard: one more layer over the same picture. */
interface BoardLayer { file: string; x: number; y: number; w: number; h: number }
const boardOf = (name: Shot) => manifests[`./safety-img/${name}-board.json`] as unknown as BoardLayer | undefined;

/** The two pictures: the chosen one (1600 x 1000 units) and its ultrawide twin (3440 x 1290 units), one camera for both. */
export type Shot = 'base' | 'base-wide';
export const FRAME: Record<Shot, [number, number]> = { base: [1600, 1000], 'base-wide': [3440, 1290] };

/** Mainboard included. */
export interface SafetyLook extends Look { board: PartLight }
const sameLight = (p: PartLight, q: PartLight) => p.on === q.on && p.value === q.value && p.recolor === q.recolor && p.tint.every((x, i) => x === q.tint[i]);
const sameLook = (a: SafetyLook, b: SafetyLook) => a === b || (sameLight(a.board, b.board) && sameParts(a, b));

// The camera of both renders (security-safety/art/layers.mjs), to put a point of the PC on a picture. ORIGIN is where the camera
// looks, in heights of the picture from its top left corner.
const SHIFT: Record<Shot, [number, number]> = { base: [.15, -.012], 'base-wide': [.0702, -.0531] };
const originOf = (shot: Shot) => { const [w, h] = FRAME[shot], [x, y] = SHIFT[shot]; return [w / h / 2 + x, .5 - y] as const; };
const ORIGIN = { base: originOf('base'), 'base-wide': originOf('base-wide') };
const ZOOM = 3.12, AT = [.05, 2.42, .1], az = 33 * Math.PI / 180, el = 13 * Math.PI / 180;
const dir = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: number[]) => a.map((x) => x / Math.hypot(...a));
const eye = AT.map((x, i) => x + dir[i] * 26), fwd = dir.map((x) => -x), right = unit(cross(fwd, [0, 1, 0])), up = cross(right, fwd);
/** A point of the scene on a picture, in that picture's units. */
export function onPicture(shot: Shot, p: number[]): [number, number] {
  const v = p.map((x, i) => x - eye[i]), z = dot(v, fwd), h = FRAME[shot][1], [x, y] = ORIGIN[shot];
  return [(x + dot(v, right) / z * ZOOM) * h, (y - dot(v, up) / z * ZOOM) * h];
}
/** Where each part can be named: a point of it that is in sight from this camera. The mainboard's is on its strip of light. */
export const SPOT: Record<Part, number[]> = {
  cpu: [-.9, 3.2, -.2], board: [.466, 2.86, -.57], memory: [-.12, 3.02, -.12], gpu: [-1.48, 1.5, .86], driveC: [-.06, 2.2, -.44], driveD: [1.15, 1.08, 1.03], network: [-1.64, 2.62, -.47],
};
/** The same view in the other picture's units: the pictures are one camera, only cut and scaled differently. */
export function viewIn(view: View, from: Shot, to: Shot): View {
  const h = FRAME[from][1], [x, y] = ORIGIN[from], [x2, y2] = ORIGIN[to];
  return from === to ? view : { s: view.s * h / FRAME[to][1], tx: view.tx + view.s * (x - x2) * h, ty: view.ty + view.s * (y - y2) * h };
}

// ------------------------------------------------------------ what the light says

const WHITE: [number, number, number] = [1, 1, 1], BLUE = led(1.6), TEAL = led(3.6);
/** The light of the page: the live numbers in the bars, orange where something is worth a look, and the parts pointed at. */
export function lightOf({ numbers, orange, hover, dim, offline }: {
  /** In percent; null while not measured, and then the part is dark. */
  numbers: Record<PartId, number | null>;
  orange: Part[]; hover: Part[]; dim: number; offline: boolean;
}): SafetyLook {
  const light = (id: PartId): PartLight => {
    const n = numbers[id], known = !offline && n !== null && Number.isFinite(n), look = orange.includes(id);
    // whole percents: a number that moves by less than one does not draw the PC again
    return { on: known ? 1 : 0, value: known ? Math.max(.02, Math.min(1, Math.round(n) / 100)) : 0, tint: look ? ORANGE : id === 'driveC' ? BLUE : WHITE, recolor: look || id === 'driveC' ? 1 : 0 };
  };
  return {
    room: 1, fans: offline ? 0 : 1, unlit: offline ? 0 : 1, reveal: -1, low: 1,
    parts: Object.fromEntries(PARTS.map((id) => [id, light(id)])) as Record<PartId, PartLight>,
    board: { on: offline ? 0 : hover.includes('board') ? .44 : .35, value: 1, tint: orange.includes('board') ? ORANGE : TEAL, recolor: 1 },
    hover: offline ? [] : hover.map((part) => PART_NUMBER[part]), dim: offline || !hover.length ? 0 : dim,
  };
}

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
// The same as COMPOSE in scene.ts: the map has parts 6 (mainboard), lit by layer 8, and 7 (network), without a light of its own
const COMPOSE = `#version 300 es
precision highp float;
uniform sampler2D uL0, uL1, uL2, uL3, uL4, uL5, uL6, uL7, uL8, uId;
uniform vec4 uRect[9]; uniform float uW[9], uSpill[9], uValue[9]; uniform vec4 uTint[9];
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
  light += paint(layer(uL8, 8, uv), uTint[8]) * uW[8];
  // the part pointed at keeps its own surface lit by the room, while the room around it goes down
  vec3 c = room * mix(1., 1. / max(1. - DIM * uDim, .05), uFocus[int(part)] * cov) + light;
  // the network port has no light of its own that could go up, only a small lamp in the light of the fans
  if (part > 6.5) c *= 1. + 4. * uFocus[7] * uDim * cov;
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
  // below the picture it runs into a wide blur of its last rows. Where the picture ends above the lower edge of the window, the
  // floor turns soft before that end, or its reflections would run on as stripes
  bool inside = uCanvas.y * uMap.y + uMap.w > 1.004; float low = inside ? smoothstep(.88, .995, uv.y) : smoothstep(.995, 1.06, uv.y);
  if (low > 0.) { vec3 s = vec3(0); for (int j = -4; j <= 4; j++) s += textureLod(uBase, vec2(clamp(uv.x, .03, .97) + float(j) * .03, 1. - clamp(uv.y + float(j) * .02, .03, .97)), 6.5).rgb; c = mix(c, s / 9., low); }
  // beside the picture its very last columns go on, soft from top to bottom: from further inside they would be brighter than the edge.
  // In the ultrawide picture the light on the floor runs out at the right end, so there it goes on running out
  float side = max(smoothstep(.005, -.04, uv.x), smoothstep(.995, 1.04, uv.x));
  if (side > 0.) { vec3 s = vec3(0); for (int j = -6; j <= 6; j++) s += textureLod(uBase, vec2(clamp(uv.x, .006, .994), 1. - clamp(uv.y + float(j) * .012, .03, .97)), 4.5).rgb; if (uBaseSize.x > 2. * uBaseSize.y) s *= 1. - .85 * smoothstep(.99, 1.07, uv.x); c = mix(c, s / 13., side); }
  c *= uExposure; c = neutral(c); float g = dot(c, LUM); c = clamp(mix(vec3(g), c, uSaturation), 0., 1.);
  c = max(c, vec3(.0006, .004, .013) * uFloor);
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c));
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))); o = vec4(c + (n - .5) / 255., 1);
}`;

interface LayerSet {
  shot: Shot;
  m: Manifest;
  /** The eight layers of the picture, then the mainboard's. */
  layers: (WebGLTexture | null)[];
  rects: Float32Array;
  id: WebGLTexture;
  comp: WebGLTexture;
  fb: WebGLFramebuffer;
  picks: { data: Uint8ClampedArray; w: number; h: number } | null;
  used?: SafetyLook;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  return img.decode().then(() => img);
}

export class SafetyScene {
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
  private shot: Shot = 'base';
  private look: SafetyLook | null = null;
  private target: SafetyLook | null = null;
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
    const m = manifests[`./safety-img/${name}.json`], board = boardOf(name);
    const job = (async () => {
      if (!m || !board) return null;
      const all = [...m.layers, board];
      const [idImg, ...imgs] = await Promise.all([loadImage(urlOf(m.id)), ...all.map((l) => (l.file ? loadImage(urlOf(l.file)) : Promise.resolve(null)))]);
      if (this.gone || this.gl.isContextLost()) return null;
      const { gl } = this;
      const rects = new Float32Array(36);
      all.forEach((l, i) => { if (l.file) rects.set([l.x! / m.width, l.y! / m.height, l.w! / m.width, l.h! / m.height], i * 4); });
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
      const set: LayerSet = { shot: name, m, layers, rects, id, comp, fb, picks };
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

  /** Shows one of the two pictures. Resolves false if it could not be loaded; a lost graphics context goes to onLost instead. */
  use(name: Shot): Promise<boolean> {
    this.shot = name;
    return this.load(name).then((set) => {
      if (this.gone || this.gl.isContextLost()) return true;
      if (set && this.shot === name) { this.set = set; this.schedule(); }
      return Boolean(set);
    });
  }

  /** Which part is at a point of the picture that `use` asked for (in its own units), as PART_NUMBER, or 0. The mainboard's strip of
   *  light, just off its right edge in the map, counts as the mainboard. */
  partAt(x: number, y: number): number {
    // while the other picture is still loading, the point is not one of this picture
    if (!this.set || this.set.shot !== this.shot) return 0;
    const [w, h] = FRAME[this.set.shot], strip = .01 * h;
    return this.pick(x / w, y / h) || (this.pick((x - strip) / w, y / h) === 6 ? 6 : 0);
  }
  private pick(x: number, y: number): number {
    const p = this.set?.picks;
    if (!p || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= 1 || y >= 1) return 0;
    const r = p.data[(Math.floor(y * p.h) * p.w + Math.floor(x * p.w)) * 4];
    return Math.floor(r / 32);
  }

  /** The light moves to this over about a fifth of a second (at once with reduced motion). */
  setLook(look: SafetyLook): void {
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
    const light = (a: PartLight, b: PartLight): PartLight => ({ on: go(a.on, b.on), value: go(a.value, b.value), recolor: go(a.recolor, b.recolor), tint: a.tint.map((x, i) => go(x, b.tint[i])) as PartLight['tint'] });
    const parts = { ...target.parts };
    for (const id of PARTS) parts[id] = light(from.parts[id], target.parts[id]);
    const board = light(from.board, target.board);
    const dim = go(from.dim, target.dim);
    const hover = target.hover.length ? target.hover : dim > 0 ? from.hover : [];
    this.look = { room: go(from.room, target.room), fans: go(from.fans, target.fans), parts, board, hover, dim, reveal: -1, low: 1, unlit: go(from.unlit, target.unlit) };
    if (!moving) this.look = target;
    return moving;
  }

  /** In the units of the picture that `use` asked for. */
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

  private composeSet(set: LayerSet, look: SafetyLook): void {
    const { gl } = this;
    const p = this.compose;
    gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, set.fb);
    gl.viewport(0, 0, set.m.width, set.m.height);
    const u = (n: string) => this.uniform(p, this.composeU, n);
    set.layers.forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(u(`uL${i}`), i); });
    gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, set.id); gl.uniform1i(u('uId'), 9);
    const rects = new Float32Array(set.rects);
    set.layers.forEach((t, i) => { if (!t) rects[i * 4 + 2] = 0; });
    gl.uniform4fv(u('uRect'), rects);
    const w = new Float32Array(9), spill = new Float32Array(9), value = new Float32Array(9), tint = new Float32Array(36);
    w[0] = look.room; w[1] = look.fans; w[7] = look.room > 0 ? look.unlit : 0;
    for (let g = 0; g < 9; g++) tint.set([1, 1, 1, 0], g * 4);
    const light = (g: number, l: PartLight) => { w[g] = l.on; spill[g] = l.value; value[g] = l.value; tint.set([...l.tint, l.recolor], g * 4); };
    for (const id of PARTS) light(PART_INDEX[id] + 1, look.parts[id]);
    light(8, look.board);
    // pointing: parts 1..5 have the light groups 2..6 and part 6 (mainboard) has 8; group 7 is the bars where they are not lit
    if (look.dim > 0) {
      const lit = new Set(look.hover.filter((n) => n >= 1 && n <= 6).map((n) => (n === 6 ? 8 : n + 1)));
      for (let g = 0; g < 9; g++) w[g] *= lit.has(g) ? 1 + .5 * look.dim : 1 - DIM * look.dim;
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
    // while the other picture is still loading, the one on the screen stays in its place
    const { s, tx, ty } = viewIn(this.view, this.shot, set.shot);
    if (!(s > 0)) return;
    const [fw, fh] = FRAME[set.shot];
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
