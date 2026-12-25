#version 300 es
precision highp float; precision highp int;
uniform vec2 uSize; uniform int uFirst; uniform int uPer; uniform int uMode;
uniform vec4 uBalls[200]; uniform float uKinds[200]; uniform int uCount;
layout(location = 0) out vec4 outColor[8];
// Light is kept apart by where it comes from: 0 room, 1 case fans, 2 processor ring, 3 memory, 4 drive C, 5 graphics, 6 drive D, 7 the unlit part of every bar
#define NG 8
vec3 G[NG]; int gGroup; vec3 gOff; int gDirect;
const float PI = 3.14159265359;
uint seed;
float rnd() { seed = seed * 747796405u + 2891336453u; uint w = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u; w = (w >> 22u) ^ w; return float(w) / 4294967296.0; }
float gTime;

struct Mat { vec3 c; float rough; float metal; float coat; vec3 e; };

float box(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }
float cyl(vec3 p, float r, float h, float k) { vec2 d = vec2(length(p.xy) - r + k, abs(p.z) - h + k); return min(max(d.x, d.y), 0.) + length(max(d, 0.)) - k; }
float torus(vec3 p, float R, float r) { return length(vec2(length(p.xy) - R, p.z)) - r; }
float capsule(vec3 p, vec3 a, vec3 b, float r) { vec3 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0., 1.)) - r; }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float smin(float a, float b, float k) { float h = clamp(.5 + .5 * (b - a) / k, 0., 1.); return mix(b, a, h) - k * h * (1. - h); }
vec2 U(vec2 a, vec2 b) { return a.x < b.x ? a : b; }
float hash1(float n) { return fract(sin(n * 127.1) * 43758.5453); }
vec3 lin(vec3 c) { return mix(c / 12.92, pow((c + .055) / 1.055, vec3(2.4)), step(.04045, c)); }
vec3 hex(int h) { return lin(vec3(float((h >> 16) & 255), float((h >> 8) & 255), float(h & 255)) / 255.); }

//SCENE

#ifndef EPS
#define EPS .0015
#endif
#ifndef STEPS
#define STEPS 170
#endif
#ifndef FAR
#define FAR 160.
#endif
#ifndef LOST
#define LOST vec3(0)
#endif

// kind: 0 nothing, 1 solid, 2 glass, 3 ball
int march(vec3 ro, vec3 rd, float tmax, bool withGlass, out float t, out float id) {
  int kind = 0; id = 0.; float best = tmax;
  for (int i = 0; i < uCount; i++) {
    vec3 oc = ro - uBalls[i].xyz; float b = dot(oc, rd), c = dot(oc, oc) - uBalls[i].w * uBalls[i].w, h = b * b - c;
    if (h > 0.) { float s = -b - sqrt(h); if (s > EPS && s < best) { best = s; id = float(i); kind = 3; } }
  }
  t = 0.;
  for (int i = 0; i < STEPS; i++) {
    vec3 p = ro + rd * t; vec2 h = map(p); float g = withGlass ? abs(glassMap(p)) : 1e5; float s = min(h.x, g);
    if (s < .00035 * (1. + t * .25)) { if (g < h.x) kind = 2; else { kind = 1; id = h.y; } return kind; }
    t += s * STEP; if (t > best) break;
  }
  t = best; return kind;
}
vec3 normalAt(vec3 p, bool glass) {
  vec3 n = vec3(0);
  for (int i = 0; i < 4; i++) { vec3 e = .5773 * (2. * vec3(float(((i + 3) >> 1) & 1), float((i >> 1) & 1), float(i & 1)) - 1.); vec3 q = p + e * .0007; n += e * (glass ? glassMap(q) : map(q).x); }
  return normalize(n);
}
vec3 around(vec3 n, float cosT, float phi) { float s = sqrt(max(0., 1. - cosT * cosT)); vec3 a = abs(n.z) < .99 ? vec3(0, 0, 1) : vec3(1, 0, 0); vec3 u = normalize(cross(a, n)), v = cross(n, u); return normalize(u * cos(phi) * s + v * sin(phi) * s + n * cosT); }
vec3 direct(vec3 p, vec3 n) {
  int total = NR + NP; if (total == 0) return vec3(0);
  int i = min(int(rnd() * float(total)), total - 1); vec3 c, u, v, e, q, L = vec3(0); float t, id;
  gDirect = 0;
  if (i < NR) {
    rectLight(i, c, u, v, e); q = c + u * (2. * rnd() - 1.) + v * (2. * rnd() - 1.); vec3 d = q - p; float r = length(d); d /= r;
    vec3 k = cross(u, v); float cs = dot(n, d), cl = abs(dot(normalize(k), d));
    if (cs > 0. && march(p + n * EPS * 2., d, r - .02, false, t, id) == 0) L = e * cs * cl * 4. * length(k) / (r * r * PI);
  } else {
    float R; pointLight(i - NR, c, R, e); gDirect = pointGroup(i - NR); float z = 2. * rnd() - 1., f = 2. * PI * rnd(); q = c + R * vec3(sqrt(1. - z * z) * cos(f), sqrt(1. - z * z) * sin(f), z);
    vec3 d = q - p; float r = length(d); d /= r; float cs = dot(n, d);
    if (cs > 0. && march(p + n * EPS * 2., d, r - .02, false, t, id) == 0) L = e * cs / (max(r * r, .02) * PI);
  }
  return L * float(total);
}
vec4 lightHit(vec3 ro, vec3 rd, float tmax) {
  vec4 found = vec4(0);
  for (int i = 0; i < NR; i++) { vec3 c, u, v, e; rectLight(i, c, u, v, e); vec3 n = normalize(cross(u, v)); float d = dot(n, rd); if (abs(d) < 1e-4) continue; float t = dot(c - ro, n) / d; if (t < .01 || t > tmax) continue;
    vec3 q = ro + rd * t - c; float a = dot(q, u) / dot(u, u), b = dot(q, v) / dot(v, v); if (abs(a) < 1. && abs(b) < 1.) { float soft = smoothstep(1., .8, abs(a)) * smoothstep(1., .8, abs(b)); found = vec4(e * soft, 1.); tmax = t; } }
  return found;
}
void trace(vec3 ro, vec3 rd) {
  for (int g = 0; g < NG; g++) G[g] = vec3(0); vec3 T = vec3(1); bool shiny = true, inside = false, first = true;
  for (int b = 0; b < BOUNCES; b++) {
    if (b == BOUNCES - 1) G[0] += T * LOST; // light still going round in thick glass
    float t, id; int kind = march(ro, rd, FAR, true, t, id);
    if (shiny && !first) { vec4 l = lightHit(ro, rd, t); if (l.w > 0.) { G[0] += T * l.rgb; break; } }
    if (kind == 0) { G[0] += T * (first ? backdrop(rd) : sky(rd)); break; }
    vec3 p = ro + rd * t;
    if (kind == 2) {
      vec3 n = normalAt(p, true); if (dot(n, rd) > 0.) n = -n; float eta = inside ? IOR : 1. / IOR; float c = dot(-rd, n);
      float k = 1. - eta * eta * (1. - c * c); float F = 1.;
      if (k > 0.) { float ct = sqrt(k); float n1 = inside ? IOR : 1., n2 = inside ? 1. : IOR; float rs = (n1 * c - n2 * ct) / (n1 * c + n2 * ct), rp = (n1 * ct - n2 * c) / (n1 * ct + n2 * c); F = .5 * (rs * rs + rp * rp); }
      if (inside) T *= exp(-GLASS * t);
      if (rnd() < F) { rd = reflect(rd, n); ro = p + n * EPS * 2.; } else { rd = normalize(eta * rd + (eta * c - sqrt(k)) * n); ro = p - n * EPS * 2.; inside = !inside; }
      if (!first) shiny = shiny; continue;
    }
    first = false; vec3 n; Mat m;
    if (kind == 3) { n = normalize(p - uBalls[int(id)].xyz); m = ballMaterial(int(id), uKinds[int(id)], p, n); } else { n = normalAt(p, false); m = material(id, p, n); }
    if (dot(n, rd) > 0.) n = -n;
    float k = shiny ? 1. : INDIRECT; G[gGroup] += T * m.e * k; G[7] += T * gOff * k;
    vec3 F0 = mix(vec3(.045) * m.coat, m.c, m.metal); float c = clamp(dot(n, -rd), 0., 1.);
    vec3 F = F0 + (max(vec3(1. - m.rough) * max(m.coat, m.metal), F0) - F0) * pow(1. - c, 5.);
    float ps = m.metal > .5 ? 1. : (m.coat > 0. ? clamp(max(F.x, max(F.y, F.z)), .06, .95) : 0.);
    if (rnd() < ps) {
      float a = m.rough * m.rough, x = rnd(); float ch = sqrt((1. - x) / (1. + (a * a - 1.) * x)); vec3 h = around(n, ch, 2. * PI * rnd()); vec3 r = reflect(rd, h);
      if (dot(r, n) <= 0.) r = reflect(rd, n); T *= F / ps; rd = r; ro = p + n * EPS * 2.; shiny = true;
    } else {
      T *= m.c * (1. - m.metal) / (1. - ps); vec3 dl = direct(p, n); G[gDirect] += T * dl;
      rd = around(n, sqrt(rnd()), 2. * PI * rnd()); ro = p + n * EPS * 2.; shiny = false;
    }
    if (b > 2) { float q = clamp(max(T.x, max(T.y, T.z)), .05, 1.); if (rnd() > q) break; T /= q; }
  }
  vec3 L = vec3(0); for (int g = 0; g < NG; g++) L += G[g]; vec3 f = min(L, vec3(CLAMP)) / max(L, vec3(1e-9)); for (int g = 0; g < NG; g++) G[g] *= f;
}
// What the noise filter goes by: 1 = the surface's direction and distance, 2 = its colour.
vec4 surface(vec3 ro, vec3 rd) {
  float t, id, g, gi; int kind = march(ro, rd, FAR, false, t, id); int front = march(ro, rd, FAR, true, g, gi); vec3 edge = vec3(0); if (front == 2) { vec3 k = normalAt(ro + rd * g, true); edge = vec3(.35 * pow(1. - abs(dot(k, rd)), 2.)) + .12 * k; }
  if (kind == 0) return uMode == 1 ? vec4(0, 0, 0, FAR) : vec4(backdrop(rd) + edge, 0);
  vec3 p = ro + rd * t, n; Mat m; if (kind == 3) { n = normalize(p - uBalls[int(id)].xyz); m = ballMaterial(int(id), uKinds[int(id)], p, n); } else { n = normalAt(p, false); m = material(id, p, n); }
  return uMode == 1 ? vec4(n, t) : vec4(m.c + min(m.e, vec3(2.)) + edge, 0);
}
// uMode 3: which part each pixel shows, and on a light bar how far along it is
vec4 parts(vec2 px) {
  float count[7]; for (int i = 0; i < 7; i++) count[i] = 0.; float bar = 0., along = 0.;
  for (int s = 0; s < 16; s++) {
    vec2 j = (vec2(s % 4, s / 4) + .5) / 4.; vec2 uv = (px - .5 + j - .5 * uSize) / uSize.y; vec3 ro, rd; gTime = .5; camera(uv, ro, rd);
    float t, id; int kind = march(ro, rd, FAR, false, t, id); vec2 q = kind == 1 ? partAt(id, ro + rd * t) : vec2(0, -1);
    count[int(q.x)] += 1.; if (q.y >= 0.) { bar += 1.; along += q.y; }
  }
  int best = 0; for (int i = 1; i < 7; i++) if (count[i] > count[best]) best = i;
  // the part, and how much of the pixel it covers; how much of it is a light bar; how far along the bar
  return vec4((float(best) * 32. + floor(count[best] / 16. * 31. + .5)) / 255., bar / 16., bar > 0. ? along / bar : 0., 1);
}
void main() {
  if (uMode == 3) { outColor[0] = parts(gl_FragCoord.xy); return; }
  vec3 sum[NG]; float sq[NG]; for (int g = 0; g < NG; g++) { sum[g] = vec3(0); sq[g] = 0.; } vec4 other = vec4(0);
  for (int i = 0; i < uPer; i++) {
    seed = (uint(gl_FragCoord.x) * 1973u + uint(gl_FragCoord.y) * 9277u + uint(uFirst + i) * 26699u) | 1u; seed = seed * 1664525u + 1013904223u; rnd(); rnd(); rnd();
    gTime = rnd(); vec2 j = vec2(rnd() + rnd(), rnd() + rnd()) - .5; vec2 uv = (gl_FragCoord.xy + j - .5 * uSize) / uSize.y; vec3 ro, rd; camera(uv, ro, rd);
    if (uMode > 0) { other += surface(ro, rd); continue; }
    trace(ro, rd); vec3 all = vec3(0); for (int g = 0; g < NG; g++) all += G[g];
    if (all == all) for (int g = 0; g < NG; g++) { sum[g] += G[g]; float l = dot(G[g], vec3(.2126, .7152, .0722)); sq[g] += l * l; }
  }
  if (uMode > 0) { outColor[0] = other; return; }
  outColor[0] = vec4(sum[0], sq[0]); outColor[1] = vec4(sum[1], sq[1]); outColor[2] = vec4(sum[2], sq[2]); outColor[3] = vec4(sum[3], sq[3]);
  outColor[4] = vec4(sum[4], sq[4]); outColor[5] = vec4(sum[5], sq[5]); outColor[6] = vec4(sum[6], sq[6]); outColor[7] = vec4(sum[7], sq[7]);
}
