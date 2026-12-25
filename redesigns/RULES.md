# Rules for every redesign

You are building one complete, working redesign of RigPulse in `redesigns/<your design>/`. It runs in the browser on a simulated PC, so every button does what it says to that simulated PC. This is not a mockup.

Your design brief is `redesigns/briefs/<your design>.md`. The data and action API is `redesigns/shared/rig.ts`, documented in `redesigns/README.md`. Start by copying `redesigns/starter/`.

## How it is judged
1. **Answer first.** Within 3 seconds you know whether the PC is fine and what to do next. The verdict stays in reach on every screen.
2. **One idea, all the way down.** The idea shapes navigation, detail, confirm and undo, not only the look. Nobody could mistake it for a template.
3. **Nothing lost.** Every area in the table below works. Anything that deletes, closes or can't be undone needs a second, deliberate step. Undo appears right where a change was made, and in the history.
4. **Readable.** Contrast of at least 4.5:1 for text in light and dark. Body text 15px or more, nothing below 12px. Colour is never the only sign. Everything works by keyboard with a visible focus.
5. **Any window.** Narrow (420px), half (1000px), 1600x1000, 1920x1080 and the owner's 3440x1440 ultrawide. No sideways page scroll. On the ultrawide use the width with purpose; don't stretch lines of text and don't leave it empty.
6. **Light on the PC.** This is a performance tool. No new dependencies, fonts, network requests or external files.

## What every design contains
Hash routes are fixed, because the gallery opens the same screen in all designs. If your design groups things differently, each route still lands on the right spot. A finding's button goes to `finding.section` / `finding.tab`.

| Route | Shows | Does |
|---|---|---|
| `overview` | Verdict, findings, what is fine, what Windows gave no answer about. Five live signals: value, note, highest, average, history. Load per thread. Apps by memory (maker, unsigned warning, programs inside, filter). Space per drive. Windows, processor, memory, graphics, motherboard, time since start | Check again. Reset highest. Close an app (2 steps), change priority. **Why is my PC slow?**: start, 30 s countdown, cancel, result with causes, apps behind them, what to do, actions, everything that was checked |
| `hardware` | Processor, board, BIOS, Secure Boot, TPM, graphics cards, memory sticks per slot, drives with temperature, life left, hours, errors, battery (laptop), network adapters (MAC hidden until asked) | Copy specs, scan again |
| `cleaner/caches` | What can go: size, files, description, category, "review first", locked ones and why, total | Select, clean (2 steps), result with what was freed and skipped |
| `cleaner/storage` | Drives, shortcuts, folders by size with drill-down and path, largest files, big system files | Open a folder, show in Explorer |
| `optimizer/tweaks` | Power plans. Profiles and exactly what each would change. Tweaks: what you will notice, on or off, restart needed, administrator needed, not available on this Windows | Flip, switch plan, apply a profile (shows its changes first) |
| `optimizer/startup` | Startup apps: maker, likely impact and why, unsigned, missing file | On, off |
| `optimizer/tasks`, `optimizer/services` | Tasks and services from other companies, state, warnings for security and anti-cheat | On, off, start mode |
| `security/checkup` | Score. Each check: headline, explanation, why it matters, details | Open the Windows setting |
| `security/threats` | Age of definitions, last scans, threats found | Quick scan, update definitions |
| `security/firewall` | Apps allowed in, public Wi-Fi, missing apps, locked Windows rules | Allow, block |
| `security/exclusions` | Folders the virus scanner skips and why that is risky | Remove (2 steps) |
| `security/privacy` | Camera, microphone, location: in use now, last used by what | Open the Windows setting |
| `diagnostics/integrity` | Restart pending, file checks with time needed and last result | Run, stop |
| `diagnostics/network` | Adapters, router, internet and website lookup times | Test, clear lookup cache, reset Winsock (2 steps) |
| `diagnostics/sockets` | Connections by app, port and who can reach them | Filter, copy |
| `diagnostics/reliability` | Blue screens, app crashes, hardware errors, crash files, 1/7/14/30 days | Filter, details |
| `drivers/inventory` | Totals, devices with a problem and the next step, all drivers with class filter and search | Back up drivers, maker's website |
| `drivers/wua`, `drivers/winget` | Driver updates from Windows, app updates | Check, update, uninstall (2 steps) |
| `safety` | Administrator or standard, restore point, RigPulse version and updates, health report (hide personal details), full history | Create, check, export, undo, undo all (2 steps) |

Also in every design: **find anything** (`/` or Ctrl+K, with `useFinder`), light and dark, running jobs with Stop, and the states for `healthy` (laptop, standard user: locked things say why), `trouble`, `checking` and `offline`.

Give most of your care to these, in this order: the home screen, "Why is my PC slow?" from start to answer, and one full path from finding to fixed to undone (`Drive C: is getting full` -> clean -> verdict changes -> history). Then make the dense screens complete, calm and quick to scan.

## Craft
- RigPulse always runs in Edge, Chrome or Brave, so use current Chromium features freely: view transitions, container queries, `:has()`, popover, anchor positioning, `@starting-style`, `interpolate-size`, `text-wrap: balance`.
- Fonts: only what Windows ships (Bahnschrift, Sitka, Segoe UI Variable, Cascadia Mono, Franklin Gothic Medium and so on) plus the bundled Inter, JetBrains Mono and Plus Jakarta Sans. Use the ones in your brief, with a fallback for Windows 10.
- Let the root font size grow with the window, for example `html { font-size: clamp(16px, 8px + 0.55vw, 22px) }`, and size in rem.
- Write plain CSS in your folder, with custom properties for every colour. No Tailwind classes, no component library. Draw your own marks; use a Lucide icon only where a word can't do the job.
- Live charts: a real scale you can read, one axis, 2px lines, the current value and the highest labelled directly, values readable on hover and by keyboard. Text never takes the colour of its chart line.
- Motion explains something (what changed, where it went), lasts 150-450ms, and only uses transform and opacity. Honour `prefers-reduced-motion`. Nothing runs a frame loop while nothing visibly changes, and everything pauses while the page is hidden.
- Use the app's own sentences. New words are plain English in sentence case, no jargon, no jokes. Never invent data: show what `rig.ts` gives you.
- Real buttons, links, inputs and headings. Label every control. Hit areas of 36px or more, 44px in the narrow layout.

## Never
A sidebar of icons next to a grid of rounded cards. Cards inside cards. Icons in rounded squares. Pill badges on everything. Gradient blobs, glass blur, neon glow, purple gradients. Small capitals with wide letter spacing. Coloured bars on the left edge of boxes. Decorative dots or numbers. Emoji. Fake screws, scanlines, scratches or paper-texture images. Skeleton shimmer. Text over a busy background.

## How to work
1. Build the frame and the home screen first. Look at it at 1600x1000. Ask yourself: is this idea obvious in one second, and would a good studio put its name to it? Push it further before going on.
2. Build the other areas from the parts you now have.

   To look at something, `node redesigns/look.mjs <your design> cleaner/caches click:Clean wait:400 shot` opens that screen in a hidden browser, clicks through it and saves pictures that you open with Read. `film:8x60` shows a motion as eight pictures. All steps and options are at the top of the file. Look often: after every part, not only at the end.
3. Look at every area in light and dark, at 420, 1000, 1600x1000 and 3440x1440, in all five scenarios. `node redesigns/check.mjs <your design>` does the rounds for you (add `--full` for every scenario and size, `--routes overview,safety` or `--widths 420x900` for a part): it opens each screen in a hidden browser, lists errors, sideways scroll, cut-off and overlapping text, low contrast, small text and small hit areas, measures what the idle home screen costs, and saves contact sheets you can open with Read. The numbers catch faults, not taste: open the sheets and judge them with your own eyes. Fix what you find.
4. Finish with the checks below, commit to your own branch, and stop. Commit earlier too, whenever something works.

You are the worker, not the manager: build it yourself, start no other sessions. Don't ask the owner questions; the brief decides, and where it is silent, you do.

Work only in your folder. `shared/`, `src/`, `server/`, the root configs and the other designs are read-only. If `rig.ts` lacks something, solve it in your folder and mention it. No installs, no push, no real data: use `data=demo`, and never send anything to port 4780. Never read `data/`, `.env` files or keys. Stop only the dev server you started. Keep test output to failures and the summary.

## Done means
- `npx tsc -p redesigns/tsconfig.json` is clean, and there are no console errors in any scenario.
- Every route in the table opens the right place and is complete; every listed action works.
- The path finding -> fix -> verdict changes -> undo works, and "Why is my PC slow?" runs to its answer.
- `node redesigns/check.mjs <your design> --full` reports no problems, or you can say why each one left is right.
- You went through it once with the keyboard only, and once with reduced motion.
- `node redesigns/build.mjs` builds your design.
- Committed on your branch, message starting with `redesign(<your design>):`.

Report in 5 lines or fewer: status, what you built, proof (what you checked and saw), what is still open.
