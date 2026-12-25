//! bloom .03
//! saturation 1.06
#define BOUNCES 8
#define STEP .85
#define IOR 1.4
#define GLASS vec3(0)
#define INDIRECT 1.
#define CLAMP 12.
#define TINT hex(0x00936f)
#define LOOK vec3(0, .95, 0)
#define KEY vec3(1.1)
#define RIM vec3(.8, 1.1, 1.)
#define DOME .95
#ifndef AZ
#define AZ 32.
#endif
#ifndef EL
#define EL 30.
#endif
#ifndef SHIFT
#define SHIFT .3, .0
#endif
#ifndef ZOOM
#define ZOOM 5.1
#endif
const int NR = 2, NP = 0;
vec2 map(vec3 p) {
  vec2 d = vec2(p.y, 1.); d = U(d, vec2(max(box(p - vec3(0, .14, 0), vec3(1.55, .16, 1.55), .1), -box(p - vec3(0, .3, 0), vec3(1.12, .12, 1.12), .04)), 2.));
  vec3 s = p - vec3(0, .2, 0); vec3 a = abs(s.x) > abs(s.z) ? s : s.zyx; float k = clamp(round(a.z / .27), -3., 3.); d = U(d, vec2(box(vec3(abs(a.x) - 1.0, a.y, a.z - .27 * k), vec3(.09, .035, .075), .015), 4.));
  vec3 c = p - vec3(0, 1.32, 0); c.xy = rot(.13) * c.xy; c.yz = rot(-.1) * c.yz; d = U(d, vec2(box(c, vec3(1.0, .19, 1.0), .09), 3.)); d = U(d, vec2(cyl((c - vec3(-.7, .19, .7)).xzy, .085, .012, .005), 5.)); d = U(d, vec2(box(c - vec3(.08, .186, -.1), vec3(.5, .012, .34), .06), 6.));
  a = abs(c.x) > abs(c.z) ? c : c.zyx; k = clamp(round(a.z / .27), -3., 3.); vec3 q = vec3(abs(a.x), a.y, a.z - .27 * k); float leg = min(box(q - vec3(1.08, -.02, 0), vec3(.14, .035, .07), .02), min(box(q - vec3(1.2, -.2, 0), vec3(.035, .2, .07), .02), box(q - vec3(1.28, -.38, 0), vec3(.11, .032, .07), .02))); return U(d, vec2(leg * .95, 4.));
}
float glassMap(vec3 p) { return 1e4; }
Mat material(float id, vec3 p, vec3 n) { if (id == 1.) return Mat(TINT, .5, 0., 0., vec3(0)); if (id == 2.) return Mat(hex(0xeafff8), .22, 0., 1., vec3(0)); if (id == 3.) return Mat(hex(0x14201f), .22, 0., 1., vec3(0)); if (id == 5.) return Mat(hex(0xeafff8), .3, 0., 1., vec3(0)); if (id == 6.) return Mat(hex(0x7ff0cf), .25, 0., 1., vec3(0)); return Mat(hex(0xffcf6b), .18, 1., 1., vec3(0)); }
Mat ballMaterial(int i, float k, vec3 p, vec3 n) { return Mat(vec3(.8), .2, 0., 1., vec3(0)); }
//STUDIO
