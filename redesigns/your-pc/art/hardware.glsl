// The PC of the Hardware screen: the Overview's scene (pc.glsl) seen straight on, with the network chip, and a map
// of seven parts: the five of the Overview, the mainboard and the network. Rendered by hardware-layers.mjs.
//! exposure 1.0
//! bloom .05
//! saturation 1.08
#define BOUNCES 10
#define STEP .85
#define IOR 1.3
#define GLASS vec3(.5, .16, .2)
#define INDIRECT .2
#define CLAMP 9.
#ifndef SHIFT
#define SHIFT .205, .0
#endif
#ifndef ZOOM
#define ZOOM 3.4
#endif
#ifndef SHELL
#define SHELL vec3(.83, .845, .865)
#endif
#ifndef FILL
#define FILL 1.
#endif
#ifndef EDGE
#define EDGE 1.
#endif
const int NR = 3, NP = 9;
const float WHITE = 1., DARK = 2., BOARD = 3., SINK = 4., GLOW = 5., BLADE = 6., SCREEN = 7., FLOOR = 8., STICK = 9., CARD = 10., DISK = 11., STEEL = 12., TUBE = 13., SLOT = 14., FRAME = 15., NET = 16.;
#ifndef NIGHT
#define NIGHT 0
#endif
#ifndef AZ
#define AZ 11.
#endif
#ifndef EL
#define EL 15.
#endif
#ifndef LOOKAT
#define LOOKAT .05, 2.5, .1
#endif
const vec3 LOOK = vec3(LOOKAT);

vec3 led(float y) { return mix(mix(hex(0x2f55ff), hex(0x10a8ff), smoothstep(.4, 2.4, y)), hex(0x2ff0cf), smoothstep(2.2, 4.6, y)); }
vec2 fan(vec3 p, float R, float ph) {
  float r = length(p.xy); vec2 d = vec2(max(box(p, vec3(R + .055, R + .055, .125), .06), R - r), WHITE);
  if (d.x > .4 && r > R + .4) return d;
  d = U(d, vec2(length(vec2(r - R + .012, abs(p.z) - .075)) - .034, GLOW));
  d = U(d, vec2(cyl(p, R * .3, .1, .03), WHITE));
  float n = 9., s = 2. * PI / n, a = atan(p.y, p.x) + ph + r * 1.1; a = mod(a + .5 * s, s) - .5 * s; vec3 q = vec3(r * cos(a), r * sin(a), p.z); q.yz = rot(.72) * q.yz;
  return U(d, vec2(box(q - vec3(R * .62, 0, 0), vec3(R * .33, .15, .007), .006) * .75, BLADE));
}
vec2 map(vec3 p) {
  vec2 d = vec2(p.y, FLOOR); vec3 c = p - vec3(0, 2.5, 0); float bound = box(c, vec3(2.4, 2.62, 1.62), 0.); if (bound > .25) return U(d, vec2(bound, WHITE));
  // the case: floor and lid, the closed half behind the board, the back
  d = U(d, vec2(box(c - vec3(0, -2.2, 0), vec3(2.2, .13, 1.5), .07), FRAME));
  float lid = box(c - vec3(0, 2.2, 0), vec3(2.2, .13, 1.5), .07); vec3 v = c - vec3(0, 2.36, .05); vec2 g = abs(v.xz) - vec2(1.95, 1.22); if (max(g.x, g.y) < 0.) { vec2 k = mod(v.xz + .055, .11) - .055; lid = max(lid, -(max(length(k) - .034, abs(v.y) - .12))); } d = U(d, vec2(lid, FRAME));
  float back = box(c - vec3(0, 0, -1.08), vec3(2.2, 2.15, .42), .05); vec3 s = c - vec3(2.2, 0, -1.08); if (abs(s.y) < 1.6) { float k = mod(s.y + .06, .12) - .06; back = max(back, -box(vec3(s.x, k, s.z), vec3(.05, .03, .27), .02)); } d = U(d, vec2(back, FRAME));
  d = U(d, vec2(box(c - vec3(-2.14, 0, .4), vec3(.06, 2.15, 1.08), .03), FRAME)); d = U(d, vec2(box(c - vec3(-2.12, 0, 1.42), vec3(.08, 2.15, .08), .03), FRAME));
  vec3 f = vec3(abs(p.x) - 1.75, p.y - .13, abs(p.z) - 1.15); d = U(d, vec2(box(f, vec3(.26, .13, .16), .06), DARK));
  float inner = box(c, vec3(2.15, 2.1, 1.45), 0.); if (inner > .06) return U(d, vec2(inner, WHITE));
  // side fans, back fan, floor fans, radiator
  float k = clamp(round((p.y - 2.52) / 1.27), -1., 1.); d = U(d, fan(vec3(p.x - 1.42, p.y - 2.52 - 1.27 * k, p.z + .47), .56, gTime * .22 + k * 1.3));
  vec3 q = vec3(p.z - .42, p.y - 3.72, -(p.x + 1.9)); d = U(d, fan(q, .5, gTime * .22 + 2.));
  float m = clamp(round((p.x - .02) / 1.24), -1., 1.); d = U(d, fan(vec3(p.x - .02 - 1.24 * m, p.z - .5, p.y - .57), .54, gTime * .22 + m));
  d = U(d, vec2(box(p - vec3(-.1, 4.48, .45), vec3(1.9, .1, .6), .03), DARK)); { vec3 w = p - vec3(-.1, 4.3, .45); float j = clamp(round(w.x / 1.24), -1., 1.); d = U(d, vec2(max(box(vec3(w.x - 1.24 * j, w.z, w.y), vec3(.6, .6, .075), .04), .54 - length(vec2(w.x - 1.24 * j, w.z))), WHITE)); d = U(d, vec2(length(vec2(length(vec2(w.x - 1.24 * j, w.z)) - .53, w.y)) - .024, GLOW)); }
  // the board
  vec3 b = p - vec3(-.78, 2.78, -.6); float near = box(b, vec3(1.35, 1.5, .6), 0.); if (near >= .3) d = U(d, vec2(near, WHITE)); else {
    d = U(d, vec2(box(b, vec3(1.22, 1.42, .035), .01), BOARD));
    // the network chip, with its link light
    { vec3 n = b - vec3(-.86, -.08, .06); d = U(d, vec2(box(n, vec3(.11, .11, .025), .008), SINK)); d = U(d, vec2(box(n - vec3(.0, -.17, -.01), vec3(.035, .022, .02), .008), NET)); }
    vec2 cell = floor(b.xy / .085); float h = hash1(dot(cell, vec2(1., 37.))); if (h > .74 && abs(b.x) < 1.1 && abs(b.y) < 1.3) d = U(d, vec2(box(vec3((fract(b.xy / .085) - .5) * .085, b.z - .045), vec3(.014 + .012 * hash1(h * 91.), .018, .02 + .02 * h), .003), h > .9 ? SINK : DARK));
    vec3 e = b - vec3(-.92, .66, .18); float fin = box(e, vec3(.22, .66, .17), .03); if (e.x > -.05) { float z = mod(e.y + .04, .08) - .04; fin = max(fin, -box(vec3(e.x - .2, z, e.z), vec3(.16, .013, .2), .0)); } d = U(d, vec2(fin, WHITE));
    e = b - vec3(-.1, 1.22, .13); float top = box(e, vec3(.5, .13, .12), .03); { float z = mod(e.x + .04, .08) - .04; top = max(top, -box(vec3(z, e.y, e.z - .1), vec3(.013, .2, .1), 0.)); } d = U(d, vec2(top, WHITE));
    // the drive: the light bar along its lower edge is the one that asks for attention
    e = b - vec3(-.02, -.52, .1); d = U(d, vec2(box(e, vec3(.82, .16, .06), .03), WHITE)); d = U(d, vec2(box(e - vec3(0, -.075, .062), vec3(.74, .024, .012), .01), DISK));
    // memory: four slots, two sticks
    e = b - vec3(.66, .5, .06); d = U(d, vec2(box(e, vec3(.27, .74, .045), .02), SLOT));
    for (int i = 0; i < 2; i++) { vec3 t = e - vec3(i == 0 ? -.0625 - .06 : .1875 - .03, 0., .22); d = U(d, vec2(box(t, vec3(.042, .68, .2), .016), WHITE)); d = U(d, vec2(box(t - vec3(0, 0, .205), vec3(.038, .665, .035), .02), STICK)); }
    // processor cooler with its round screen, two hoses
    e = b - vec3(-.12, .42, .22); d = U(d, vec2(box(e - vec3(0, 0, -.12), vec3(.4, .4, .06), .06), SINK)); d = U(d, vec2(cyl(e, .37, .2, .05), WHITE)); d = U(d, vec2(cyl(e - vec3(0, 0, .185), .315, .03, .01), SCREEN));
  }
  { float x = clamp((p.y - 3.45) / .95, 0., 1.); for (int i = 0; i < 2; i++) { float o = float(i); vec2 cc = mix(vec2(-1.03 + .17 * o, -.28), vec2(-1.3 + .24 * o, .3), smoothstep(0., 1., x)); d = U(d, vec2(max(length(p.xz - cc) - .062, abs(p.y - 3.95) - .5) * .62, TUBE)); } }
  // the graphics card stands upright, its fans face the glass
  vec3 e = p - vec3(-.52, 1.5, .62); near = box(e, vec3(1.7, .8, .5), 0.); if (near >= .3) d = U(d, vec2(near, WHITE)); else {
    float body = box(e, vec3(1.5, .6, .24), .11); float n = clamp(round(e.x / .96), -1., 1.); vec3 w = vec3(e.x - .96 * n, e.y, e.z - .16); body = max(body, -cyl(w, .43, .14, .01)); body = max(body, -(abs(abs(e.x) - .48) + abs(e.y) * .0 > 0. ? box(vec3(abs(e.x) - .48, abs(e.y) - .56, e.z - .22), vec3(.16, .07, .06), .02) : 1.)); d = U(d, vec2(body, CARD));
    float r = length(w.xy); d = U(d, vec2(length(vec2(r - .435, w.z - .085)) - .02, GLOW)); d = U(d, vec2(cyl(w, .13, .08, .03), WHITE));
    float s = 2. * PI / 11., a = atan(w.y, w.x) - gTime * .2 - r * 1.4; a = mod(a + .5 * s, s) - .5 * s; vec3 z = vec3(r * cos(a), r * sin(a), w.z); z.yz = rot(-.8) * z.yz; d = U(d, vec2(box(z - vec3(.275, 0, 0), vec3(.15, .1, .006), .005) * .75, BLADE));
    d = U(d, vec2(box(e - vec3(0, .6, .1), vec3(1.38, .014, .035), .01), SCREEN + .5));
  }
  // the second drive, standing at the front
  e = p - vec3(1.38, .98, .98); e.xz = rot(-.0) * e.xz; d = U(d, vec2(box(e, vec3(.5, .34, .05), .035), DARK)); d = U(d, vec2(box(e - vec3(0, -.2, .052), vec3(.4, .024, .01), .01), DISK + .5)); d = U(d, vec2(box(e - vec3(-.27, .1, .05), vec3(.13, .13, .006), .02), SINK));
  return d;
}
float glassMap(vec3 p) { vec3 c = p - vec3(0, 2.5, 0); return min(box(c - vec3(.06, 0, 1.47), vec3(2.12, 2.06, .022), .012), box(c - vec3(2.17, 0, .42), vec3(.022, 2.06, 1.03), .012)); }
bool inCard(vec3 p) { return all(lessThan(abs(p - vec3(-.52, 1.5, .62)), vec3(1.65, .75, .4))); }
// The light bars are drawn fully lit; the page decides how much of each shows. Their unlit look goes to its own group.
const float ORANGE = .3525; // how bright the orange of drive C is: that light is drawn white and coloured in the page
Mat material(float id, vec3 p, vec3 n) {
  gGroup = 0; gOff = vec3(0);
  if (id == FLOOR) { if (NIGHT == 1) return Mat(vec3(.03, .034, .044), .34, 0., .9, vec3(0)); return Mat(hex(0xe9edf3), .5, 0., .0, vec3(0)); }
  if (id == FRAME) { vec3 c = p - vec3(0, 2.5, 0); bool within = abs(c.x) < 2.12 && abs(c.y) < 2.12 && c.z > -.69 && c.z < 1.4; return Mat(within ? vec3(.05, .055, .066) : SHELL, within ? .5 : .34, 0., .9, vec3(0)); }
  if (id == WHITE) return Mat(vec3(.84, .855, .87), .38, 0., .8, vec3(0));
  if (id == CARD) { vec3 e = p - vec3(-.52, 1.5, .62); return Mat(vec3(.86, .87, .885), .32, 0., .9, vec3(0)); }
  if (id == DARK) return Mat(vec3(.028, .03, .036), .45, 0., .8, vec3(0));
  if (id == SLOT) return Mat(vec3(.05, .055, .065), .4, 0., .8, vec3(0));
  if (id == TUBE) { float w = sin(p.y * 160.) * .5 + .5; return Mat(vec3(.8, .81, .83) * mix(.8, 1., w), .6, 0., .4, vec3(0)); }
  if (id == BOARD) { vec2 q = p.xy; float l = step(.93, fract((q.x + q.y) * 9.)) * step(.5, hash1(floor((q.x - q.y) * 3.))); return Mat(mix(vec3(.035, .042, .06), vec3(.11, .13, .17), l), .4, 0., .8, vec3(0)); }
  if (id == NET) { gGroup = 1; return Mat(vec3(.6), .4, 0., 0., hex(0x38e8d2) * 4.); }
  if (id == SINK) return Mat(vec3(.7, .72, .75), .3, 1., 1., vec3(0));
  if (id == GLOW || id == BLADE) gGroup = 1; // the fans of the graphics card too: only its bar shows how busy it is
  if (id == GLOW) return Mat(vec3(.8), .4, 0., 0., led(p.y) * (NIGHT == 1 ? 1.9 : 3.4));
  if (id == BLADE) { return Mat(vec3(.8, .84, .88), .35, 0., .7, led(p.y) * .36); }
  if (id == STICK) { gGroup = 3; gOff = vec3(.10, .13, .15); return Mat(vec3(.75), .4, 0., 0., led(p.y + .6) * (NIGHT == 1 ? 2.2 : 4.2)); }
  if (id == SCREEN) { vec2 q = p.xy - vec2(-.9, 3.2); float r = length(q), a = atan(q.x, q.y) / (2. * PI); a = a < 0. ? a + 1. : a; float ring = smoothstep(.012, .0, abs(r - .235) - .026); gGroup = 2; gOff = ring * vec3(.05, .07, .08); vec3 e = ring * led(4.4) * 5.; return Mat(vec3(.012), .12, 0., 1., e); }
  if (id == SCREEN + .5) { float x = (p.x + .52 + 1.38) / 2.76; gGroup = 5; gOff = led(2.6) * .5; return Mat(vec3(.6), .4, 0., 0., led(2.6) * 5.); }
  if (id == DISK) { float x = (p.x + .8 + .74) / 1.48; gGroup = 4; gOff = vec3(ORANGE * .35); return Mat(vec3(.6), .4, 0., 0., vec3(ORANGE) * (NIGHT == 1 ? 3. : 6.)); }
  if (id == DISK + .5) { float x = (p.x - 1.38 + .4) / .8; gGroup = 6; gOff = led(1.6) * .5; return Mat(vec3(.6), .4, 0., 0., led(1.6) * 5.); }
  return Mat(vec3(.5), .5, 0., 0., vec3(0));
}
Mat ballMaterial(int i, float k, vec3 p, vec3 n) { return Mat(vec3(.8), .2, 0., 1., vec3(0)); }
void rectLight(int i, out vec3 c, out vec3 u, out vec3 v, out vec3 e) {
  if (i == 0) { c = vec3(-6., 11., 9.); u = vec3(3.2, 0., 2.13); v = vec3(-1.3, 2.4, 1.6) * .9; e = NIGHT == 1 ? vec3(3.4, 3.6, 4.2) * FILL : vec3(11.5, 11.2, 10.8); }
  else if (i == 1) { c = vec3(11., 7., -3.); u = vec3(.8, 0., 2.9); v = vec3(0., 3.4, 0.); e = NIGHT == 1 ? vec3(1.6, 2.1, 3.2) * EDGE : vec3(5.5, 6., 6.8); }
  else { c = vec3(-.1, 4.5, 1.32); u = vec3(1.9, 0., 0.); v = vec3(0., .02, .1); e = NIGHT == 1 ? vec3(2.6, 3., 3.6) : vec3(5., 5.4, 5.8); }
}
void pointLight(int i, out vec3 c, out float R, out vec3 e) {
  R = .2; if (i < 3) { c = vec3(1.42, 1.25 + 1.27 * float(i), -.08); e = led(c.y) * .85; }
  else if (i == 3) { c = vec3(-1.5, 3.72, .42); e = led(4.) * .6; }
  else if (i == 4) { c = vec3(-.8, 2.12, -.12); R = .12; e = vec3(ORANGE * .8); }
  else if (i < 8) { c = vec3(-1.22 + 1.24 * float(i - 5), .84, .5); e = led(.5) * .32; }
  else { c = vec3(-.1, 3.95, .45); e = led(4.6) * .5; }
}
vec3 sky(vec3 d) { if (NIGHT == 1) return mix(vec3(.012, .015, .022), vec3(.05, .06, .085), smoothstep(.0, .9, d.y)); float h = clamp(d.y * .5 + .5, 0., 1.); return mix(vec3(.5, .54, .6), vec3(.8, .815, .84), smoothstep(.35, .95, h)); }
vec3 backdrop(vec3 d) { if (NIGHT == 1) return vec3(.012, .015, .022); return vec3(.8, .83, .87); }
void camera(vec2 uv, out vec3 ro, out vec3 rd) {
  float az = radians(AZ), el = radians(EL); vec3 dir = vec3(sin(az) * cos(el), sin(el), cos(az) * cos(el)); ro = LOOK + dir * 26.; vec3 f = -dir, r = normalize(cross(f, vec3(0, 1, 0))), u = cross(r, f);
  uv -= vec2(SHIFT); rd = normalize(f * ZOOM + r * uv.x + u * uv.y);
}
int pointGroup(int i) { return i == 4 ? 4 : 1; }
// Which part a point belongs to (1 processor, 2 memory, 3 drive C, 4 graphics, 5 drive D, 6 mainboard, 7 network, 0 none), and on a light bar how far along it is
vec2 partAt(float id, vec3 p) {
  if (id == FLOOR || id == FRAME) return vec2(0, -1);
  if (id == NET) return vec2(7, -1);
  if (id == STICK) return vec2(2, clamp((p.y - 2.62) / 1.32, 0., 1.));
  if (id == SCREEN) { vec2 q = p.xy - vec2(-.9, 3.2); float r = length(q), a = atan(q.x, q.y) / (2. * PI); a = a < 0. ? a + 1. : a; return vec2(1, abs(r - .235) < .034 ? a : -1.); }
  if (id == SCREEN + .5) return vec2(4, clamp((p.x + 1.9) / 2.76, 0., 1.));
  if (id == DISK) return vec2(3, clamp((p.x + 1.54) / 1.48, 0., 1.));
  if (id == DISK + .5) return vec2(5, clamp((p.x - .98) / .8, 0., 1.));
  if (length(p.xy - vec2(-.9, 3.2)) < .44 && p.z > -.6 && p.z < -.1) return vec2(1, -1);
  if (all(lessThan(abs(p - vec3(-.12, 3.28, -.33)), vec3(.28, .78, .28)))) return vec2(2, -1);
  if (all(lessThan(abs(p - vec3(-.8, 2.26, -.49)), vec3(.87, .21, .1)))) return vec2(3, -1);
  if (inCard(p)) return vec2(4, -1);
  if (all(lessThan(abs(p - vec3(1.38, .98, .98)), vec3(.55, .39, .1)))) return vec2(5, -1);
  if (all(lessThan(abs(p - vec3(-1.64, 2.64, -.5)), vec3(.15, .25, .12)))) return vec2(7, -1);
  // the board and what sits on it: chips, the heat sinks round the processor
  vec3 b = p - vec3(-.78, 2.78, -.6); if (abs(b.x) < 1.24 && abs(b.y) < 1.44 && b.z > -.06 && b.z < .42) return vec2(6, -1);
  return vec2(0, -1);
}
