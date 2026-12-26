// Where everything goes. The chosen picture is laid out on 1600 x 1000 "picture units"; the page scales that.
import type { PartId, View } from './scene';

// The camera of the render (art/pc.glsl), to put a point of the PC on the picture
const S = [.15, -.012], Z = 3.12, LOOK = [.05, 2.42, .1], az = 33 * Math.PI / 180, el = 13 * Math.PI / 180;
const dir = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: number[]) => a.map((x) => x / Math.hypot(...a));
const eye = LOOK.map((x, i) => x + dir[i] * 26), fwd = dir.map((x) => -x), right = unit(cross(fwd, [0, 1, 0])), up = cross(right, fwd);
/** A point of the scene on the picture, in picture units. */
export function onPicture(p: number[]): [number, number] {
  const v = p.map((x, i) => x - eye[i]), z = dot(v, fwd);
  return [800 + (dot(v, right) / z * Z + S[0]) * 1000, 500 - (dot(v, up) / z * Z + S[1]) * 1000];
}

export interface PartPlace {
  /** Where its line ends. */
  pin: [number, number];
  /** What the camera looks at, and how close. Must match art/all.sh. */
  focus: [number, number];
  zoom: number;
}
export const PLACES: Record<PartId, PartPlace> = {
  cpu: { pin: onPicture([-.6, 3.36, -.17]), focus: onPicture([-.9, 3.2, -.16]), zoom: 2.4 },
  memory: { pin: onPicture([.13, 2.86, -.06]), focus: onPicture([-.12, 3.28, -.35]), zoom: 2.2 },
  driveC: { pin: onPicture([-.12, 2.2, -.42]), focus: onPicture([-.8, 2.26, -.44]), zoom: 2 },
  gpu: { pin: onPicture([.98, 1.72, .7]), focus: onPicture([-.52, 1.5, .62]), zoom: 1.4 },
  driveD: { pin: onPicture([1.56, 1.15, 1.04]), focus: onPicture([1.38, .98, 1.0]), zoom: 2.4 },
};

/** The rows on the right, top to bottom, at these heights of the picture. */
export const ROW_TOPS = [196, 312, 428, 544, 660, 782];

export interface Layout {
  wide: boolean;
  /** Pixels per picture unit. */
  s: number;
  vw: number;
  vh: number;
  /** Where the picture's left top corner is, in px. */
  ox: number;
  oy: number;
  /** In picture units from the left of the window: the column of words, an open panel, the numbers. */
  left: number;
  panel: number;
  numbers: number;
  /** A panel can stand next to the findings. */
  roomy: boolean;
  /** Where a part sits when the camera is on it, in px. */
  anchor: [number, number];
  /** Only for the narrow layout: the box of the PC on the page, in px. */
  box?: { x: number; y: number; w: number; h: number };
}

export function measure(vw: number, vh: number, open: boolean): Layout {
  const s = Math.min(vw / 1600, vh / 1000);
  if (s < .85) {
    return { wide: false, s: 1, vw, vh, ox: 0, oy: 0, left: 0, panel: 0, numbers: 0, roomy: false, anchor: [0, 0] };
  }
  const ox = (vw - 1600 * s) / 2, oy = (vh - 1000 * s) / 2;
  const W = vw / s, edge = ox / s;
  // An ultrawide window has room for the findings, an open panel, the PC and the numbers side by side
  const roomy = W - 1600 >= 520;
  let left = edge + 72, panel = edge + 72, numbers = edge + 1352, middle = edge + 965;
  if (roomy && open) {
    left = 72;
    panel = 72 + 500 + 64;
    numbers = W - 72 - 228;
    middle = (panel + 520 + numbers - 40) / 2;
  }
  return { wide: true, s, vw, vh, ox, oy, left, panel, numbers, roomy, anchor: [middle * s, oy + 520 * s] };
}

/** The whole PC, as in the picture. */
export function restView(l: Layout): View {
  if (l.wide || !l.box) return { s: l.s, tx: l.ox, ty: l.oy };
  // narrow: the PC fills its box
  const { x, y, w, h } = l.box;
  const s = Math.min(w / 760, h / 770);
  return { s, tx: x + w / 2 - 955 * s, ty: y + h / 2 - 545 * s };
}

/** Close in on a part, with it at the anchor. */
export function partView(l: Layout, id: PartId): View {
  const { focus, zoom } = PLACES[id];
  const rest = restView(l);
  const s = rest.s * zoom;
  const [ax, ay] = l.wide || !l.box ? l.anchor : [l.box.x + l.box.w / 2, l.box.y + l.box.h / 2];
  return { s, tx: ax - focus[0] * s, ty: ay - focus[1] * s };
}

/** A view between two, keeping `focus` on a straight path while the scale changes evenly. */
export function between(a: View, b: View, focus: [number, number], t: number): View {
  if (!(a.s > 0) || !(b.s > 0)) return b;
  const s = Math.exp(Math.log(a.s) + (Math.log(b.s) - Math.log(a.s)) * t);
  const p0 = [a.s * focus[0] + a.tx, a.s * focus[1] + a.ty], p1 = [b.s * focus[0] + b.tx, b.s * focus[1] + b.ty];
  const px = p0[0] + (p1[0] - p0[0]) * t, py = p0[1] + (p1[1] - p0[1]) * t;
  return { s, tx: px - s * focus[0], ty: py - s * focus[1] };
}

export const ease = (t: number) => (t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
