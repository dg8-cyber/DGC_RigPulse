void rectLight(int i, out vec3 c, out vec3 u, out vec3 v, out vec3 e) {
  if (i == 0) { c = vec3(-6., 9., 7.); u = vec3(2.6, 0., 2.2); v = vec3(-1.2, 2., 1.4); e = vec3(15.) * KEY; }
  else { c = vec3(8., 5., -1.); u = vec3(.5, 0., 2.6); v = vec3(0., 3., 0.); e = vec3(7.) * RIM; }
}
void pointLight(int i, out vec3 c, out float R, out vec3 e) { c = vec3(0); R = .1; e = vec3(0); }
vec3 sky(vec3 d) { return mix(TINT * .55, vec3(1.), smoothstep(-.1, 1., d.y)) * DOME; }
vec3 backdrop(vec3 d) { return TINT; }
void camera(vec2 uv, out vec3 ro, out vec3 rd) {
  float az = radians(AZ), el = radians(EL); vec3 dir = vec3(sin(az) * cos(el), sin(el), cos(az) * cos(el)); ro = LOOK + dir * 24.; vec3 f = -dir, r = normalize(cross(f, vec3(0, 1, 0))), u = cross(r, f);
  uv -= vec2(SHIFT); rd = normalize(f * ZOOM + r * uv.x + u * uv.y);
}
