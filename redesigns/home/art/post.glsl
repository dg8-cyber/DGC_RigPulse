#version 300 es
precision highp float; uniform sampler2D uTex; uniform vec2 uSize; uniform float uExposure, uBloom, uSaturation; out vec4 o;
vec3 neutral(vec3 c) { const float s = .76, d = .15; float x = min(c.r, min(c.g, c.b)); float k = x < .08 ? x - 6.25 * x * x : .04; c -= k; float p = max(c.r, max(c.g, c.b)); if (p < s) return c; float dd = 1. - s, np = 1. - dd * dd / (p + dd - s); c *= np / p; float g = 1. - 1. / (d * (p - np) + 1.); return mix(c, vec3(np), g); }
void main() {
  vec2 uv = gl_FragCoord.xy / uSize; vec3 c = textureLod(uTex, uv, 0.).rgb, b = vec3(0);
  float base = log2(uSize.y / 1000.);
  for (int i = 1; i < 8; i++) { float l = float(i) + base; vec2 px = exp2(l) / uSize; vec3 s = vec3(0); for (int k = 0; k < 8; k++) { float a = float(k) * .7854 + float(i); s += textureLod(uTex, uv + vec2(cos(a), sin(a)) * px * .9, l).rgb; } b += s / 8. * (i < 3 ? .6 : 1.); }
  c = mix(c, b / 6.2, uBloom); c *= uExposure; c = neutral(c); float g = dot(c, vec3(.2126, .7152, .0722)); c = clamp(mix(vec3(g), c, uSaturation), 0., 1.);
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c));
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))); o = vec4(c + (n - .5) / 255., 1);
}
