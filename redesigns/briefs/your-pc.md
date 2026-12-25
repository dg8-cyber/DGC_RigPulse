# Your PC in 3D: a working Overview

## Goal

The owner picked picture 4 out of five: `redesigns/home/pictures/4-your-pc-in-3d.png` (its page is `redesigns/home/rig.html`). Their reason: it "gives some interactivity to the overview". Turn that picture into a working Overview on the simulated PC, so what you can do with the PC on the screen matters most.

Only the Overview. The owner tries it before anything else gets built.

An earlier round of redesigns was rejected outright. Those were built around themes, and the owner first saw them half finished. So this is a plain, modern app: no theme, no props, no invented gauges. At rest it looks like the picture they chose.

`redesigns/README.md` has the data and the actions. `redesigns/RULES.md` counts for how to work, craft and accessibility. Where it disagrees with this brief or the picture, these two win. Its table of areas, its "Never" list and its "Done means" do not apply here.

## What it does

**At rest**, 1600x1000, `typical`: the picture, with live numbers. Same places, sizes, fonts, colours and words.

**The light is the data.** The memory sticks are lit up to the share in use, the ring on the cooler shows the processor, the bars on the drives show how full they are. A part with a finding glows orange and goes back to blue once it is fixed. While the checks run, the parts come on as the checks answer. Offline, the lights are out.

**Point at a part** (mouse or Tab), at its number on the right, or at a finding that belongs to it: the part gets brighter, the rest dims, its line turns white, and its number adds the highest and the average of the last four minutes. Nothing else moves.

**Click it**: the camera moves in on the part in about half a second and ends sharp. Its panel takes the place of the left column: Back, the name, the product name, the value now, the last four minutes on a scale you can read, and what you can do there.

| Part | Its panel |
| --- | --- |
| Processor | Load per thread, clock, temperature if known |
| Memory | Apps by memory. Close one in 2 steps, only where `canClose` |
| Drive C: | What can go, by kind and size. "Free up space" in 2 steps, then what was freed and what was skipped. The light on the drive, the finding and the headline change with it |
| Graphics | Load, temperature, video memory, driver |
| Drive D: | Free space, temperature, life left |
| Network | Up and down, adapter, link. It has no part in the picture, so the camera stays |

The numbers on the right stay, so you can go straight from part to part and the camera travels there. Esc and Back return to the whole PC.

**Findings without a part** open the same kind of panel. "Show me" lists the protections that are off, why each matters, and the button that opens the Windows setting. "Find a driver" shows the device and its next step.

**Why is my PC slow?** runs the 30 second check (`useSlow`) with a countdown and Cancel. The lights go down and come back from the bottom up as the time passes, so the PC itself shows how far it is. Then the parts to blame stay lit, and the left column gives the answer, the apps behind it, what to do and its buttons. Everything that was looked at is one click away.

**Every control you can see works.** "Find anything" opens with a click, `/` or Ctrl+K. The other seven areas are not built: their links open one sentence, "This area comes next. Only the Overview works so far.", and a way back.

**Laptops** (`hasBattery`, scenario `healthy`): a tower would be wrong there. Show the same page without the PC, still well composed. A laptop picture comes later.

**Windows.** The owner's screen is 3440x1440, so it has to be at its best there. Then 1920x1080, 1600x1000, 1000x900 and 420x900. The PC stays whole and sharp. On the ultrawide the text stays close to the PC, not at the far edges, and an open panel can stand next to the findings instead of replacing them.

**Dark only** for now. `?theme=light` looks the same.

## How (a suggestion that was thought through; a better way is fine if the result at rest matches the picture)

Light adds up, so render each group of lights into its own picture and add them up in the page.

- The scene is `home/art/pc.glsl`, the renderer `home/art/base.glsl` and `trace.mjs`. In your copy, let `trace()` collect the light per group instead of in one sum, into several targets of one pass (`layout(location = n) out`). Groups: room (sky, backdrop, the three rect lights), case fans, processor ring, memory, drive C, graphics card, drive D. All layers then cost about as much as one render: 4 minutes at 3200x2000 with 900 samples. The exact command for the chosen picture:
  `node trace.mjs pc --size 3200x2000 --spp 900 --per 2 --clean 1.25 --bloom .1 --exposure 1.5 --define "NIGHT 1;ZOOM 3.12;SHIFT .15, -.012;SHELL vec3(.03,.033,.04);FILL 1.35;EDGE 7." --out pc-night.webp`
- Save the layers in linear light, encoded with a square root and a known scale, with the bloom already in. The page adds them in a small WebGL2 shader, each with a weight and a tint, and then does what the end of `post.glsl` does. Test: with every weight at 1 you get the picture.
- One more pass stores which part each pixel belongs to and, on the light bars, how far along the bar it is. That gives pointing, dimming, and bars that light up to any value: render the bars fully lit and let this pass decide how much of them shows.
- Changing only `ZOOM` and `SHIFT` is a flat scale and move of the same picture. So close-ups rendered that way line up exactly: scale the big picture first, then fade in the sharp close-up.
- Draw only when something changes. No frame loop at rest.
- The build puts everything into one HTML file, and WebGL can't read pictures from `file://`, so import the pictures in the code. Keep them under 6 MB together.
- Without WebGL2: the finished picture as an image, and everything else still works.
- Renders keep the owner's graphics card busy. Try things at 800x500 with few samples. Do the big ones last, one at a time, in the background.

## Files you own

`redesigns/your-pc/` and nothing else. Copy what you need from `redesigns/home/` into it. `home/` stays as it is, because it holds the picture the owner chose. The design is already in the list, with port 5186.

## Off-limits

- `src/`, `server/`, `redesigns/shared/`, `redesigns/home/`, the root configs, the other designs and their worktrees. If `rig.ts` lacks something, solve it in your folder and mention it.
- No push, no pull request, no publishing: the repository is public.
- No installs, new dependencies, fonts or network requests.
- No real data: only `data=demo`, never port 4780. Never read `data/`, `.env` files, keys, tokens or `.enc` files.
- Start no other sessions or agents. Stop only programs you started.

## Done means shown working

1. At rest at 1600x1000 next to the chosen picture: no visible difference except the live numbers.
2. All six parts: point, click, camera, panel, Esc, by mouse and by keyboard.
3. Drive C: from finding to freed: the light, the finding and the headline change.
4. The slow check from start to answer, and cancelled halfway.
5. All five scenarios and all five window sizes. `prefers-reduced-motion`: the camera cuts instead of moving.
6. `node redesigns/check.mjs your-pc --routes overview --themes dark --scenarios typical,healthy,trouble,checking,offline --widths 3440x1440,1920x1080,1600x1000,1000x900,420x900` reports nothing you can't explain, and the idle cost is close to zero.
7. `npx tsc -p redesigns/tsconfig.json` is clean, `node redesigns/build.mjs` builds, and the built file works when opened with a double-click.

Look at your own pictures while you work (`node redesigns/look.mjs your-pc overview ...`), also at 3440x1440, and fix what you would not put your name to. Save the proof in `redesigns/your-pc/proof/` and leave it out of the commit: at rest at 1600x1000 and 3440x1440, pointing at Memory, each part opened, Drive C: after cleaning, the slow check halfway and answered, 1000x900, 420x900, and a `film:` of the camera moving.

Commit on your own branch when something works, and at the end. Messages start with `redesign(your-pc):`.

## Report

5 lines or fewer: status, what changed, proof (the paths of the pictures and what the checks said), what is still open.
