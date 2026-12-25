//! bloom .03
//! saturation 1.06
#define BOUNCES 8
#define STEP .85
#define IOR 1.4
#define GLASS vec3(0)
#define INDIRECT 1.
#define CLAMP 12.
#define TINT hex(0x0a6cf0)
#define LOOK vec3(.1, 1.35, 0)
#define KEY vec3(1.1)
#define RIM vec3(.8, .9, 1.2)
#define DOME .95
#ifndef AZ
#define AZ 24.
#endif
#ifndef EL
#define EL 10.
#endif
#ifndef SHIFT
#define SHIFT .3, .0
#endif
#ifndef ZOOM
#define ZOOM 5.1
#endif
const int NR = 2, NP = 0;
vec2 lock(vec3 p, float turn, float id) {
  float body = box(p - vec3(0, .82, 0), vec3(.98, .8, .4), .3); vec3 k = p - vec3(0, .9, .4); float hole = min(cyl(k, .17, .14, .03), box(k - vec3(0, -.22, 0), vec3(.07, .24, .14), .03)); body = max(body, -hole);
  vec3 q = p - vec3(-.55, 2.42, 0); q.xz = rot(turn) * q.xz; q.x -= .55; float up = q.y > 0. ? length(vec2(length(q.xy) - .55, q.z)) - .135 : 1e3; vec3 l = vec3(abs(q.x) - .55, q.y, q.z); float right = capsule(q - vec3(.55, 0, 0), vec3(0), vec3(0, -.22, 0), .135), left = capsule(q + vec3(.55, 0, 0), vec3(0), vec3(0, -1.1, 0), .135);
  return U(vec2(body, id), vec2(min(up, min(left, right)), 4.));
}
vec2 map(vec3 p) {
  vec2 d = vec2(p.y, 1.); vec3 a = p - vec3(-.62, 0, .55); a.xz = rot(-.18) * a.xz; d = U(d, lock(a, -.42, 2.)); vec3 b = (p - vec3(1.3, 0, -1.)); b.xz = rot(.3) * b.xz; return U(d, lock(b, -.72, 3.));
}
float glassMap(vec3 p) { return 1e4; }
Mat material(float id, vec3 p, vec3 n) { if (id == 1.) return Mat(TINT, .5, 0., 0., vec3(0)); if (id == 2.) return Mat(hex(0xf4f7ff), .2, 0., 1., vec3(0)); if (id == 3.) return Mat(hex(0x9db8ff), .2, 0., 1., vec3(0)); return Mat(hex(0xff7a12), .16, 0., 1., vec3(0)); }
Mat ballMaterial(int i, float k, vec3 p, vec3 n) { return Mat(vec3(.8), .2, 0., 1., vec3(0)); }
//STUDIO
