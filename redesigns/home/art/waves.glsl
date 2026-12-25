//! bloom .06
//! saturation 1.08
#define BOUNCES 6
#define STEP .55
#define STEPS 260
#define IOR 1.4
#define GLASS vec3(0)
#define INDIRECT 1.
#define CLAMP 8.
#ifndef LAYERS
#define LAYERS 7
#endif
const int NR = 2, NP = 1;
#ifndef NIGHT
#define NIGHT 0
#endif
vec3 ramp(float t) { vec3 a = hex(0x0a2f8f), b = hex(0x1764e8), c = hex(0x4aa6ff), d = hex(0xb9c4ff), e = hex(0xffb6d4), f = hex(0xff8468); if (NIGHT == 1) { a = hex(0x050d22); b = hex(0x0b2350); c = hex(0x15498c); d = hex(0x2d7fbe); e = hex(0x6c7fd0); f = hex(0xb58ad6); } t *= 5.; return t < 1. ? mix(a, b, t) : t < 2. ? mix(b, c, t - 1.) : t < 3. ? mix(c, d, t - 2.) : t < 4. ? mix(d, e, t - 3.) : mix(e, f, t - 4.); }
float edge(float x, float i) { return -2.05 + i * .66 + .42 * sin(x * .62 + i * 1.35 + .4) + .16 * sin(x * 1.35 - i * 2.1) + x * .13; }
float bulge(vec2 q, float i) { return .30 * sin(q.x * .75 + q.y * .9 + i * 1.9) + .13 * sin(q.x * 1.5 - q.y * 1.2 + i * 2.7); }
vec2 map(vec3 p) {
  vec2 d = vec2(p.z + 6.2, 100.);
  for (int k = 0; k < LAYERS; k++) { float i = float(k), e = edge(p.x, i) - p.y; float z = -i * .78 + bulge(p.xy, i) + .42 * exp(-max(e, -.3) * 2.1); vec2 q = vec2(abs(p.z - z) - .012, -e); float s = min(max(q.x, q.y), 0.) + length(max(q, 0.)) - .03; d = U(d, vec2(s, i)); }
  return d;
}
float glassMap(vec3 p) { return 1e4; }
Mat material(float id, vec3 p, vec3 n) {
  if (id > 50.) { if (NIGHT == 1) return Mat(hex(0x1a2350), .5, 0., 0., hex(0x2a2f6e) * .25); return Mat(hex(0xffb08c), .5, 0., 0., hex(0xff9a78) * .5); }
  float e = edge(p.x, id) - p.y, t = clamp(id / float(LAYERS - 1) * .80 + .05 + .11 * smoothstep(1.6, 0., e) + p.x * .028, 0., 1.); vec3 c = ramp(t); return Mat(c, .42, 0., .55, c * .05);
}
Mat ballMaterial(int i, float k, vec3 p, vec3 n) { return Mat(vec3(.8), .2, 0., 1., vec3(0)); }
void rectLight(int i, out vec3 c, out vec3 u, out vec3 v, out vec3 e) {
  if (i == 0) { c = vec3(7., 9., 4.5); u = vec3(2.4, -1.9, 0.); v = vec3(.6, .8, -2.2); e = vec3(15., 12.6, 11.) * (NIGHT == 1 ? .42 : .95); }
  else { c = vec3(-9., 4., 6.); u = vec3(0., 2.6, 0.); v = vec3(1.6, 0., 2.); e = vec3(3.2, 5.4, 7.6) * .7; }
}
void pointLight(int i, out vec3 c, out float R, out vec3 e) { c = vec3(3.6, 3.4, -4.4); R = .5; e = NIGHT == 1 ? hex(0xb9a2ff) * 14. : hex(0xffb48c) * 20.; }
vec3 sky(vec3 d) { return mix(vec3(.10, .17, .24), vec3(.62, .62, .66), smoothstep(-.4, 1., d.y)) * (NIGHT == 1 ? .55 : 1.) + (NIGHT == 1 ? vec3(0) : vec3(.34, .26, .34)); }
vec3 backdrop(vec3 d) { if (NIGHT == 1) return hex(0x1a2350); return hex(0xffa27e); }
void camera(vec2 uv, out vec3 ro, out vec3 rd) { ro = vec3(0, .15, 16.); rd = normalize(vec3(uv.x, uv.y, -2.55)); }
