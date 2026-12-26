# Hardware, three designs

Pictures only, in the look of the chosen Overview (`../your-pc/`, from `../home/pictures/4-your-pc-in-3d.png`): the same navy night, Inter, header and path-traced PC. The numbers are the simulated "typical" PC: `hw.js` takes them from `../shared/demo/fixtures.json` (`pcs.typical.hardware`, `disks`) and the live ones from `kit.js`, which is the same moment the Overview picture shows.

| Picture | Page | Art |
|---|---|---|
| `pictures/a-inside-your-pc.png`, `-wide.png` | `a.html` | `art/pc.glsl` from a new angle, with the network chip added |
| `pictures/b-your-parts.png`, `-wide.png` | `b.html` | `art/parts.glsl`, every part on the floor, true to scale |
| `pictures/c-one-part.png`, `-wide.png` | `c.html` | `art/parts.glsl`, one part alone (`SOLO 5`), and small renders of each part (`art/thumbs.sh`) |

- All the art: `sh redesigns/hardware/art/final.sh 256` (about 15 minutes on the graphics card; `32` for a quick look). Each camera there must match the `cam` in its page, or the labels miss their parts.
- Pictures: `sh redesigns/hardware/shoot.sh` (1600x1000 at double size, and 3440x1290).
- Contrast of every text against the pixels behind it: `node redesigns/hardware/contrast.mjs a b c`.
- `base.css` loads Inter from `node_modules` two folders up, or, in a git worktree without its own, from the main checkout.

When one gets built: Drive C: is matched to the Samsung 980 PRO by size (465 GB of 500 GB). RigPulse reads drive letters and physical drives apart, so the build has to make that match, or say "Drive C:" only where it knows.
