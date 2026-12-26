#version 300 es
// Takes the noise out of a render: averages neighbours that lie on the same surface and are as bright, give or take the noise that is left there.
precision highp float; precision highp int; uniform sampler2D uColor, uShape, uPaint; uniform int uStep; uniform float uGuide, uLoose; out vec4 o;
float lum(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), last = textureSize(uColor, 0) - 1; vec4 C = texelFetch(uColor, p, 0);
  if (uStep == 0) { // sparks: nothing may be far brighter than the brightest of its neighbours
    float a = 0., b = 0., v = 0.; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { if (x == 0 && y == 0) continue; vec4 q = texelFetch(uColor, clamp(p + ivec2(x, y), ivec2(0), last), 0); float l = lum(q.rgb); if (l > a) { b = a; a = l; } else if (l > b) b = l; v += q.a / 8.; }
    float l = lum(C.rgb), most = b * 1.15 + .002; if (l > most) { C.rgb *= most / l; C.a = min(C.a, v); } o = C; return;
  }
  vec4 N = texelFetch(uShape, p, 0) / uGuide; vec3 A = texelFetch(uPaint, p, 0).rgb / uGuide; float v = 0., vw = 0.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { float w = 1. / float(1 + abs(x) + abs(y)); v += w * texelFetch(uColor, clamp(p + ivec2(x, y), ivec2(0), last), 0).a; vw += w; }
  float L = lum(C.rgb), slack = uLoose * sqrt(max(v / vw, 0.)) * 2.4 + .0006; float k[3] = float[](.375, .25, .0625);
  vec3 sum = C.rgb * k[0] * k[0]; float total = k[0] * k[0], var = C.a * total * total;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    if (x == 0 && y == 0) continue; ivec2 q = p + ivec2(x, y) * uStep; if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, last))) continue;
    vec4 Q = texelFetch(uColor, q, 0), M = texelFetch(uShape, q, 0) / uGuide; vec3 d = texelFetch(uPaint, q, 0).rgb / uGuide - A; vec3 dn = N.xyz - M.xyz;
    float w = k[abs(x)] * k[abs(y)] * exp(-abs(lum(Q.rgb) - L) / slack - dot(dn, dn) * 24. - dot(d, d) * 160. - abs(N.w - M.w) / (.012 * N.w * (1. + float(uStep) * .25)));
    sum += Q.rgb * w; total += w; var += Q.a * w * w;
  }
  o = vec4(sum / total, var / (total * total));
}
