// The parts of the simulated PC taken out and laid on the dark floor, true to scale (1 unit = 100 mm).
// Same light, materials and light bars as pc.glsl. Drive C: can be lifted forward (LIFT 1), one part can be shown alone (SOLO n).
//! exposure 1.5
//! bloom .1
//! saturation 1.08
#define BOUNCES 8
#define STEP .85
#define IOR 1.3
#define GLASS vec3(.5, .16, .2)
#define INDIRECT .2
#define CLAMP 9.
#ifndef SHIFT
#define SHIFT 0., 0.
#endif
#ifndef ZOOM
#define ZOOM 3.
#endif
#ifndef AZ
#define AZ 0.
#endif
#ifndef EL
#define EL 42.
#endif
#ifndef LOOKAT
#define LOOKAT 0., 0., 0.
#endif
#ifndef DIST
#define DIST 26.
#endif
#ifndef SOLO
#define SOLO 0
#endif
#ifndef LIFT
#define LIFT 1
#endif
#ifndef FILL
#define FILL 1.35
#endif
#ifndef EDGE
#define EDGE 7.
#endif
const int NR = 2, NP = 7;
const float WHITE = 1., DARK = 2., BOARD = 3., SINK = 4., GLOW = 5., BLADE = 6., FLOOR = 8., STICK = 9., CARD = 10., CBAR = 11., IHS = 12., SLOT = 14., NET = 16., GBAR = 17., DBAR = 18., LABEL = 19., PCB = 20., GOLD = 21.;
const vec3 LOOK = vec3(LOOKAT);
// where each part lies
const vec3 P_BOARD = vec3(-1.78, .03, -1.2), P_CPU = vec3(-2.72, .02, .72), P_RAM = vec3(-1.36, .16, .62), P_DRV = vec3(1.62, .035, .74);
#if LIFT == 1
const vec3 P_GPU = vec3(1.66, .82, -1.0); const float GTILT = .5;
#else
const vec3 P_GPU = vec3(1.66, .22, -1.12); const float GTILT = 0.;
#endif
#if SOLO == 5
const vec3 P_NVME = vec3(0, .052, 0); const float TILT = .42;
#else
const vec3 P_NVME = vec3(.12, .012, .7); const float TILT = 0.;
#endif
bool show(int i) { return SOLO == 0 || SOLO == i; }

vec3 led(float y) { return mix(mix(hex(0x2f55ff), hex(0x10a8ff), smoothstep(.4, 2.4, y)), hex(0x2ff0cf), smoothstep(2.2, 4.6, y)); }

vec2 board(vec3 p) {
  vec3 q = p - P_BOARD; if (box(q, vec3(1.6, .5, 1.3), 0.) > .2) return vec2(box(q, vec3(1.6, .5, 1.3), 0.), WHITE);
  vec2 d = vec2(box(q, vec3(1.525, .016, 1.22), .006), BOARD); float top = .016;
  vec2 cell = floor(q.xz / .085); float h = hash1(dot(cell, vec2(1., 37.))); if (h > .76 && abs(q.x) < 1.45 && abs(q.z) < 1.15) d = U(d, vec2(box(vec3((fract(q.x / .085) - .5) * .085, q.y - top - .015, (fract(q.z / .085) - .5) * .085), vec3(.014 + .012 * hash1(h * 91.), .015 + .02 * h, .018), .003), h > .9 ? SINK : DARK));
  // socket, with nothing in it: the processor lies next to the board
  vec3 s = q - vec3(-.35, top + .03, -.3); d = U(d, vec2(max(box(s, vec3(.26, .03, .26), .015), -box(s - vec3(0, .02, 0), vec3(.21, .03, .21), .0)), WHITE));
  d = U(d, vec2(box(s - vec3(.3, -.005, 0), vec3(.012, .012, .24), .006), SINK));
  // heatsinks around it, with fins
  vec3 e = q - vec3(-1.0, top + .14, -.42); float fin = box(e, vec3(.12, .14, .5), .025); { float z = mod(e.z + .04, .08) - .04; fin = max(fin, -box(vec3(e.x, e.y - .14, z), vec3(.2, .09, .013), 0.)); } d = U(d, vec2(fin, WHITE));
  e = q - vec3(-.4, top + .12, -.98); fin = box(e, vec3(.46, .12, .12), .025); { float x = mod(e.x + .04, .08) - .04; fin = max(fin, -box(vec3(x, e.y - .12, e.z), vec3(.013, .08, .2), 0.)); } d = U(d, vec2(fin, WHITE));
  // the back panel cover
  e = q - vec3(-1.36, top + .17, -.42); d = U(d, vec2(box(e, vec3(.12, .17, .62), .03), CARD));
  // four memory slots, empty: the sticks lie in front
  for (int i = 0; i < 4; i++) { float x = .38 + .11 * float(i) + (i > 1 ? .05 : 0.); e = q - vec3(x, top + .035, -.4); d = U(d, vec2(box(e, vec3(.032, .035, .66), .01), SLOT)); d = U(d, vec2(box(vec3(e.x, e.y - .01, abs(e.z) - .66), vec3(.034, .04, .04), .01), WHITE)); }
  // graphics slot, steel, and a second one
  e = q - vec3(-.6, top + .03, .36); d = U(d, vec2(box(e, vec3(.45, .03, .04), .01), SINK));
  e = q - vec3(-.6, top + .025, .86); d = U(d, vec2(box(e, vec3(.45, .025, .035), .01), SLOT));
  // the drive slot's cover, the chipset
  e = q - vec3(-.45, top + .02, .6); d = U(d, vec2(box(e, vec3(.42, .02, .12), .015), CARD));
  e = q - vec3(.72, top + .06, .72); d = U(d, vec2(box(e, vec3(.26, .06, .26), .03), CARD));
  // the network chip and its link light: the network adapter is part of the board
  e = q - vec3(-1.08, top + .015, .3); d = U(d, vec2(box(e, vec3(.1, .015, .1), .008), SINK)); d = U(d, vec2(box(e - vec3(.0, .01, .17), vec3(.035, .012, .02), .008), NET));
  return d;
}
vec2 gpu(vec3 p) {
  vec3 q = p - P_GPU; q.yz = rot(GTILT) * q.yz; if (box(q, vec3(1.6, .4, .8), 0.) > .2) return vec2(box(q, vec3(1.6, .4, .8), 0.), WHITE);
  vec3 e = vec3(q.x, q.z, q.y); // the card's own frame: x along it, y across it, z up through the fans
  float body = box(e, vec3(1.42, .58, .2), .1); float n = clamp(round(e.x / .92), -1., 1.); vec3 w = vec3(e.x - .92 * n, e.y, e.z - .13); body = max(body, -cyl(w, .41, .13, .01));
  vec2 d = vec2(body, CARD); d = U(d, vec2(box(e - vec3(0, 0, -.17), vec3(1.4, .56, .05), .03), DARK));
  float r = length(w.xy); d = U(d, vec2(length(vec2(r - .415, w.z - .08)) - .02, GLOW)); d = U(d, vec2(cyl(w, .12, .08, .03), WHITE));
  float s = 2. * PI / 11., a = atan(w.y, w.x) - r * 1.4; a = mod(a + .5 * s, s) - .5 * s; vec3 z = vec3(r * cos(a), r * sin(a), w.z); z.yz = rot(-.8) * z.yz; d = U(d, vec2(box(z - vec3(.26, 0, 0), vec3(.14, .095, .006), .005) * .75, BLADE));
  d = U(d, vec2(box(e - vec3(0, -.58, .06), vec3(1.3, .014, .035), .01), GBAR));
  d = U(d, vec2(box(e - vec3(-1.36, .1, -.05), vec3(.08, .4, .13), .02), SINK)); // the bracket
  return d;
}
vec2 cpu(vec3 p) { vec3 q = p - P_CPU; vec2 d = vec2(box(q, vec3(.2, .008, .2), .006), PCB); return U(d, vec2(box(q - vec3(0, .026, 0), vec3(.17, .018, .17), .02), IHS)); }
vec2 ram(vec3 p) {
  vec2 d = vec2(1e5, WHITE);
  for (int i = 0; i < 2; i++) { vec3 q = p - P_RAM - vec3(0, 0, .3 * float(i)); d = U(d, vec2(box(q, vec3(.665, .15, .035), .01), WHITE)); d = U(d, vec2(box(q - vec3(0, -.04, 0), vec3(.62, .07, .042), .01), DARK)); d = U(d, vec2(box(q - vec3(0, .155, 0), vec3(.63, .012, .03), .012), STICK)); }
  return d;
}
vec2 nvme(vec3 p) {
  vec3 q = p - P_NVME; q.yz = rot(TILT) * q.yz; if (box(q, vec3(.45, .1, .2), 0.) > .1) return vec2(box(q, vec3(.45, .1, .2), 0.), WHITE);
  float pcb = box(q, vec3(.4, .006, .11), .004); pcb = max(pcb, -box(q - vec3(.4, 0, .035), vec3(.03, .02, .006), .0)); pcb = max(pcb, -cyl(vec3(q.x + .4, q.z, q.y), .022, .02, .0));
  vec2 d = vec2(pcb, PCB);
  for (int i = 0; i < 3; i++) d = U(d, vec2(box(q - vec3(-.26 + .2 * float(i), .01, -.005), vec3(.07, .006, .075), .004), DARK));
  d = U(d, vec2(box(q - vec3(-.05, .018, -.005), vec3(.31, .0025, .094), .002), LABEL));
  { vec3 g = q - vec3(.37, 0, 0); float z = mod(g.z + .0075, .015) - .0075; d = U(d, vec2(max(box(g, vec3(.026, .0075, .1), .0), abs(z) - .005), GOLD)); }
  return U(d, vec2(box(q - vec3(-.05, .0, .118), vec3(.31, .01, .008), .006), CBAR));
}
vec2 drive(vec3 p) {
  vec3 q = p - P_DRV; vec2 d = vec2(box(q, vec3(.5, .035, .35), .012), DARK); d = U(d, vec2(box(q - vec3(0, .036, -.04), vec3(.4, .002, .24), .002), LABEL));
  return U(d, vec2(box(q - vec3(0, .0, .356), vec3(.42, .012, .006), .005), DBAR));
}
vec2 map(vec3 p) {
  vec2 d = vec2(p.y, FLOOR);
  if (show(1)) d = U(d, board(p));
  if (show(2)) d = U(d, gpu(p));
  if (show(3)) d = U(d, cpu(p));
  if (show(4)) d = U(d, ram(p));
  if (show(5)) d = U(d, nvme(p));
  if (show(6)) d = U(d, drive(p));
  return d;
}
float glassMap(vec3 p) { return 1e5; }
Mat material(float id, vec3 p, vec3 n) {
  if (id == FLOOR) return Mat(vec3(.03, .034, .044), .34, 0., .9, vec3(0));
  if (id == WHITE) return Mat(vec3(.84, .855, .87), .38, 0., .8, vec3(0));
  if (id == CARD) return Mat(vec3(.86, .87, .885), .32, 0., .9, vec3(0));
  if (id == DARK) return Mat(vec3(.028, .03, .036), .45, 0., .8, vec3(0));
  if (id == SLOT) return Mat(vec3(.05, .055, .065), .4, 0., .8, vec3(0));
  if (id == BOARD) { vec2 q = p.xz; float l = step(.93, fract((q.x + q.y) * 9.)) * step(.5, hash1(floor((q.x - q.y) * 3.))); return Mat(mix(vec3(.035, .042, .06), vec3(.11, .13, .17), l), .4, 0., .8, vec3(0)); }
  if (id == PCB) return Mat(vec3(.03, .045, .05), .4, 0., .8, vec3(0));
  if (id == SINK) return Mat(vec3(.7, .72, .75), .3, 1., 1., vec3(0));
  if (id == IHS) { float b = .5 + .5 * sin((p.x + p.z) * 900.); return Mat(vec3(.78, .79, .8), mix(.2, .28, b), 1., 1., vec3(0)); }
  if (id == GOLD) return Mat(hex(0xd8b26a), .28, 1., 1., vec3(0));
  if (id == LABEL) { vec3 q = p - P_NVME; q.yz = rot(TILT) * q.yz; float t = step(abs(q.x + .2) , .07) * step(abs(q.z + .03), .035); return Mat(mix(vec3(.06, .065, .075), vec3(.2, .21, .23), t), .3, 0., 1., vec3(0)); }
  if (id == -1.) return Mat(vec3(.06, .065, .075), .3, 0., 1., vec3(0));
  if (id == GLOW) return Mat(vec3(.8), .4, 0., 0., led(1.4) * 1.9);
  if (id == BLADE) return Mat(vec3(.8, .84, .88), .35, 0., .7, led(1.4) * .36);
  if (id == NET) return Mat(vec3(.6), .4, 0., 0., hex(0x38e8d2) * 4.);
  // light bars, lit as far as their number: memory 62 %, graphics 12 %, drive C: 81 % full, drive D: 60 % full
  if (id == STICK) { float x = (p.x - P_RAM.x + .63) / 1.26; return Mat(vec3(.75), .4, 0., 0., x < .62 ? led(3.2) * 2.4 : vec3(.10, .13, .15)); }
  if (id == GBAR) { float x = (p.x - P_GPU.x + 1.3) / 2.6; return Mat(vec3(.6), .4, 0., 0., x < .12 ? led(2.6) * 5. : led(2.6) * .5); }
  if (id == CBAR) { vec3 q = p - P_NVME; q.yz = rot(TILT) * q.yz; float x = (q.x + .05 + .31) / .62; return Mat(vec3(.6), .4, 0., 0., x < .81 ? hex(0xff7a10) * 3. : hex(0xff8a1f) * .35); }
  if (id == DBAR) { float x = (p.x - P_DRV.x + .42) / .84; return Mat(vec3(.6), .4, 0., 0., x < .6 ? led(1.6) * 5. : led(1.6) * .5); }
  return Mat(vec3(.5), .5, 0., 0., vec3(0));
}
Mat ballMaterial(int i, float k, vec3 p, vec3 n) { return Mat(vec3(.8), .2, 0., 1., vec3(0)); }
void rectLight(int i, out vec3 c, out vec3 u, out vec3 v, out vec3 e) {
  if (i == 0) { c = vec3(-6., 11., 9.); u = vec3(3.2, 0., 2.13); v = vec3(-1.3, 2.4, 1.6) * .9; e = vec3(3.4, 3.6, 4.2) * FILL; }
  else { c = vec3(11., 7., -3.); u = vec3(.8, 0., 2.9); v = vec3(0., 3.4, 0.); e = vec3(1.6, 2.1, 3.2) * EDGE; }
}
void pointLight(int i, out vec3 c, out float R, out vec3 e) {
  R = .15; e = vec3(0); c = vec3(0, -9, 0);
  if (i < 3) { if (show(2)) { c = P_GPU + vec3(-.92 + .92 * float(i), .3, 0); e = led(1.4) * .35; } }
  else if (i == 3) { if (show(5)) { c = P_NVME + vec3(0, -.05, .2); R = .1; e = hex(0xff7a10) * .5; } }
  else if (i == 4) { if (show(4)) { c = P_RAM + vec3(-.2, .3, .15); R = .1; e = led(3.2) * .25; } }
  else if (i == 6) { if (LIFT == 1 && show(2)) { c = vec3(P_GPU.x, .12, P_GPU.z + .1); R = .3; e = led(1.4) * .55; } }
  else { if (show(6)) { c = P_DRV + vec3(-.1, .05, .45); R = .08; e = led(1.6) * .25; } }
}
vec3 sky(vec3 d) { return mix(vec3(.012, .015, .022), vec3(.05, .06, .085), smoothstep(.0, .9, d.y)); }
vec3 backdrop(vec3 d) { return vec3(.012, .015, .022); }
void camera(vec2 uv, out vec3 ro, out vec3 rd) {
  float az = radians(AZ), el = radians(EL); vec3 dir = vec3(sin(az) * cos(el), sin(el), cos(az) * cos(el)); ro = LOOK + dir * DIST; vec3 f = -dir, r = normalize(cross(f, vec3(0, 1, 0))), u = cross(r, f);
  uv -= vec2(SHIFT); rd = normalize(f * ZOOM + r * uv.x + u * uv.y);
}
