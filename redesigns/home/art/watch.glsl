//! bloom .03
//! saturation 1.06
#define BOUNCES 8
#define STEP .85
#define IOR 1.4
#define GLASS vec3(0)
#define INDIRECT 1.
#define CLAMP 12.
#define TINT hex(0x2a1a66)
#define LOOK vec3(0, 1.3, 0)
#define KEY vec3(1.1)
#define RIM vec3(.8, .8, 1.3)
#define DOME .95
#ifndef AZ
#define AZ 20.
#endif
#ifndef EL
#define EL 9.
#endif
#ifndef SHIFT
#define SHIFT .3, .0
#endif
#ifndef ZOOM
#define ZOOM 5.1
#endif
const int NR = 2, NP = 0;
// A stopwatch. Half of its face is orange: 30 seconds of a minute.
vec3 turned(vec3 p) { p -= vec3(0, 1.2, 0); p.xz = rot(-.06) * p.xz; p.xy = rot(-.16) * p.xy; return p; }
vec2 map(vec3 p) {
  vec2 d = vec2(p.y, 1.); vec3 q = turned(p); float body = cyl(q, 1.12, .34, .16); body = max(body, -cyl(q - vec3(0, 0, .36), .9, .1, .02)); d = U(d, vec2(body, 2.));
  d = U(d, vec2(cyl(q - vec3(0, 0, .2), .92, .07, .01), 3.)); d = U(d, vec2(min(box(q - vec3(0, 1.2, 0), vec3(.13, .16, .13), .05), box(q - vec3(0, 1.4, 0), vec3(.27, .12, .2), .08)), 4.));
  vec3 s = q; s.xy = rot(-.72) * s.xy; d = U(d, vec2(box(s - vec3(0, 1.2, 0), vec3(.13, .13, .13), .05), 4.));
  d = U(d, vec2(min(cyl(q - vec3(0, 0, .3), .085, .05, .02), box(q - vec3(0, -.3, .3), vec3(.032, .36, .02), .015)), 5.)); return d;
}
float glassMap(vec3 p) { return 1e4; }
Mat material(float id, vec3 p, vec3 n) {
  if (id == 1.) return Mat(TINT, .5, 0., 0., vec3(0)); if (id == 2.) return Mat(hex(0xf3efff), .2, 0., 1., vec3(0)); if (id == 4.) return Mat(hex(0xa184ff), .2, 0., 1., vec3(0)); if (id == 5.) return Mat(hex(0x1a0f45), .3, 0., 1., vec3(0));
  vec3 q = turned(p); float r = length(q.xy), a = atan(q.x, q.y); vec3 c = hex(0xffffff); if (r < .64 && a > 0.) c = hex(0xff7a12); float k = a / PI * 6.; if (r > .7 && r < .82 && abs(k - floor(k + .5)) * .5236 * r < .024) c = hex(0x1a0f45); return Mat(c, .4, 0., .6, c * .3);
}
Mat ballMaterial(int i, float k, vec3 p, vec3 n) { return Mat(vec3(.8), .2, 0., 1., vec3(0)); }
//STUDIO
