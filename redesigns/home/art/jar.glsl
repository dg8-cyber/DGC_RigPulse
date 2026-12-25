//! balls balls.json
//! bloom .03
//! saturation 1.06
#define LOST TINT * .72
#define BOUNCES 28
#define STEPS 420
#define STEP .8
#define IOR 1.42
#define GLASS vec3(.05)
#define INDIRECT 1.
#define CLAMP 12.
#define TINT hex(0x6a4df0)
#define LOOK vec3(0, 1.5, 0)
#define KEY vec3(1.12, 1.08, 1.05)
#define RIM vec3(.85, .8, 1.15)
#define DOME 1.05
#ifndef AZ
#define AZ -28.
#endif
#ifndef EL
#define EL 14.
#endif
#ifndef SHIFT
#define SHIFT .3, .0
#endif
#ifndef ZOOM
#define ZOOM 5.1
#endif
#ifndef WALL
#define WALL .055
#define CORNER .07
#define INNER .015
#endif
const int NR = 2, NP = 0;
vec2 map(vec3 p) { return vec2(p.y + .16, 1.); }
float glassMap(vec3 p) { vec3 c = p - vec3(0, 1.4, 0); float o = box(c, vec3(1.05 + WALL, 1.42 + WALL, .75 + WALL), CORNER), i = box(c - vec3(0, .1, 0), vec3(1.05, 1.52, .75), INNER); return max(max(o, -i), c.y - 1.4); }
Mat material(float id, vec3 p, vec3 n) { return Mat(TINT, .5, 0., 0., vec3(0)); }
Mat ballMaterial(int i, float k, vec3 p, vec3 n) {
  if (k > 8.) return Mat(hex(0xff7a12), .16, 0., 1., vec3(0));
  vec3 c = k < 1. ? hex(0xf3efff) : k < 2. ? hex(0xd6c8ff) : k < 3. ? hex(0xa184ff) : hex(0xffffff); return Mat(c, .18, 0., 1., vec3(0));
}
//STUDIO
