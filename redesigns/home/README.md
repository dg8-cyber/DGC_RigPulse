# Five home screens, second try

Pictures only. Nothing here is wired to a real PC; the numbers come from the simulated one in `../shared/demo`.

| Picture | Page | Art |
|---|---|---|
| `pictures/1-glass.png`, `1-glass-at-night.png` | `glass.html`, `glass.html?night` | `waves.glsl` |
| `pictures/2-colour-tiles.png` | `blocks.html` | none |
| `pictures/3-dark.png` | `dark.html` | drawn in the page |
| `pictures/4-your-pc-in-3d.png` | `rig.html` | `pc.glsl` |
| `pictures/5-one-thing-at-a-time.png` | `focus.html` | `jar.glsl`, `lock.glsl`, `chip.glsl`, `watch.glsl` |

- Take a picture: `node redesigns/home/shot.mjs glass --scale 2`
- Measure the contrast of all text: `node redesigns/home/contrast.mjs glass dark`
- Render a 3D scene: `node redesigns/home/art/trace.mjs jar --size 3200x2000 --spp 280 --out picture.webp`
- Icons and numbers (`kit.js`): `node redesigns/home/art/make-data.mjs`
