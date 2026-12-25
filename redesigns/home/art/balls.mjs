// Drops balls into a box and lets them settle. node balls.mjs <fill 0..1> <out.json>
import { writeFileSync } from 'node:fs';
const [fill, out] = [Number(process.argv[2]), process.argv[3]]; let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const W = 1.02, D = .72, H = 2.7, balls = []; const volume = 4 * W * D * H * fill; let used = 0;
while (used < volume * .605 && balls.length < 200) { const r = .165 + rnd() * .05; used += 4 / 3 * Math.PI * r ** 3; balls.push({ p: [(rnd() * 2 - 1) * (W - r), .3 + balls.length * .045, (rnd() * 2 - 1) * (D - r)], v: [0, 0, 0], r }); }
const dt = 1 / 120; for (let s = 0; s < 2600; s++) {
  for (const b of balls) { b.o = [...b.p]; b.v[1] -= 6 * dt; for (let k = 0; k < 3; k++) { b.v[k] *= .992; b.p[k] += b.v[k] * dt; } }
  for (let it = 0; it < 6; it++) { for (let i = 0; i < balls.length; i++) { const a = balls[i]; for (let j = i + 1; j < balls.length; j++) { const b = balls[j]; const d = [0, 1, 2].map((k) => b.p[k] - a.p[k]); const l = Math.hypot(...d), m = a.r + b.r; if (l < m && l > 1e-6) for (let k = 0; k < 3; k++) { const c = d[k] / l * (m - l) * .5; a.p[k] -= c; b.p[k] += c; } }
    a.p[0] = Math.max(-W + a.r, Math.min(W - a.r, a.p[0])); a.p[2] = Math.max(-D + a.r, Math.min(D - a.r, a.p[2])); a.p[1] = Math.max(a.r, a.p[1]); } }
  for (const b of balls) b.v = b.p.map((x, k) => (x - b.o[k]) / dt);
}
const top = Math.max(...balls.map((b) => b.p[1] + b.r)); const front = balls.map((b, i) => [b.p[2] * 1.6 + b.p[1] * .55 + rnd() * .5, i]).sort((a, b) => b[0] - a[0]); const junk = new Set([front[2][1], front[9][1], front[17][1], front[26][1]]);
writeFileSync(out, JSON.stringify(balls.map((b, i) => [...b.p.map((x) => +x.toFixed(4)), +(b.r * .985).toFixed(4), junk.has(i) ? 9 : Math.floor(rnd() * 4)]))); console.log(balls.length, 'balls, top at', top.toFixed(2));
