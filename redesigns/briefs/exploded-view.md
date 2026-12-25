# Exploded View

**The idea.** The interface is your PC. A drawing of the machine hangs in space, taken apart like in an assembly manual, and every part carries its own state and its own jobs. You don't look for "Deep Cleaner". You click the drive that is full.

**The first second.** A large, precise isometric drawing of a real rig floating apart: board, cooler, processor, memory sticks, graphics card, drives, power supply. All in cobalt line on a cool light ground, except one part in solid orange with a line leading to "Drive C: is getting full".

## The drawing
- Hand-built SVG, isometric (`x' = (x - y) * cos30`, `y' = (x + y) * sin30 - z`), made of flat-shaded faces: top lightest, left middle, right darkest, 1.25px outlines, no gradients. Put real detail in it: board with traces, slots and heatsinks, ports on the back edge, cooler with fins and a fan, sticks with chips, a graphics card with fans and an edge connector, an NVMe stick with chips and a label, a hard disk with its platter lid, a power supply with a grille, a light case frame. The drawing is what people will remember, so spend real effort here.
- It is drawn from the data in `useHardware()` and `useDrives()`: the right number of memory sticks in the right slots, one block per drive (NVMe, SATA SSD and hard disk look different), a graphics card only if there is one. The `healthy` scenario is a laptop and gets its own drawing: keyboard deck, board, fan and heat pipe, two memory modules, SSD, battery, screen as an outline.
- Each part is one group that moves along the vertical axis, so taking apart and putting together is a CSS transform. A slider labelled "Together" and "Apart" does it by hand.
- The parts show live data by themselves: memory sticks are filled to the share in use, drives to the share that is full, the processor and graphics card are hatched more densely the busier they are, the fan turns with the load, small dashes move along the network cable with the traffic. These are readings, so each has its number next to it.
- Every part is a real button with a name: hover, focus and select it in the drawing or in the list, and both respond.

## Home, wide
The drawing takes about 60% of the window. Left: the verdict and the findings in large type; from each finding a thin leader line runs to its part. Right: the parts list, as in a manual: number, part, what it is ("Ryzen 5 5600X"), its live value. The numbers match the numbered balloons in the drawing, so here numbers carry meaning. What is fine is one quiet line. On the ultrawide the drawing grows and the parts list gets a second column with details.

While RigPulse is still checking, the machine is closed; a part lifts out when its check is done. That is the loading state.

## Parts, and what lives in them
| Part | Contains |
|---|---|
| Processor | live load and threads, power plans |
| Memory | sticks, live use, apps by memory, closing apps, priority |
| Graphics | card, live use, its memory, temperature, driver |
| Each drive | space, health, `cleaner/caches`, `cleaner/storage` |
| Network | live traffic, `diagnostics/network`, `diagnostics/sockets`, adapters |
| Board and devices | BIOS, Secure Boot, TPM, `drivers/inventory`, `drivers/wua`, backup |
| Windows (the case) | version, `optimizer/*`, `diagnostics/integrity`, `diagnostics/reliability`, `drivers/winget` |
| Lock (on the case front) | everything in `security/*` |
| Battery (laptop) | charge, health, cycles |
| Service record (a tag on the case) | `safety`: history, undo, restore point, updates, report |

`#/hardware` opens the complete parts list as a spec sheet. All other routes open the part that holds them, on the right sub-page.

## Selecting a part
The drawing glides to the left third. The chosen part comes forward, solid and larger; the rest fades to thin outlines but stays clickable, so the drawing is always the navigation. The part's page sits on the right on plain ground: its name, large; its live figure; its sub-pages as a row of words; then the content. The short verdict stays top left. Escape puts the part back. Use a view transition so that one drawing moves, and doesn't get replaced.

## Moments to get right
- **Why is my PC slow?** The parts are examined one after the other for 30 seconds: a thin ring passes over them while the seconds count down. At the end the part that is the cause is pushed out of the machine with the app's name pinned to it, and the answer beside it.
- **Two steps** is detaching. Step one separates what will go from the part: a slice to scale lifts off the drive ("6.4 GB of junk"), or an app's block lifts out of the memory stick, with the consequence next to it. Step two lets it fly off, and the fill level drops.
- **Undo.** Right after a change the part shows a small tag with "Undo". The service record lists all of them.

## Narrow
The drawing on top, about 42% of the height, with numbers only. The parts list below as rows. A chosen part becomes a full page with the small drawing as its header.

## Look
Light: ground `#E8ECF1`, sheets `#FFFFFF`, ink `#0E1A3A`, soft ink `#4A5674`, cobalt `#1F3FD6` (lines, selection, primary buttons with white text), faces from `#FFFFFF`, `#D5DCEA` and `#B4C0DA`, attention `#C43700` (solid fill, white text) and `#B83300` for text.
Dark is the blueprint: ground `#0F1E5C`, sheets `#152872`, ink `#F2F5FF`, soft ink `#B7C3F0`, lines `#8FA8FF`, faces from `#2A3F94`, `#1D307F` and `#15256A`, attention `#FF9A5C` with `#0E1A3A` text.
Type: Segoe UI Variable Display, weight 600, tight, for the verdict (about 3.5rem) and part names; Segoe UI Variable Text for reading; Cascadia Mono for part numbers and exact specs only.
Shapes are square-cornered and drawn in line. Sheets have no shadow and no rounded corners.

## Avoid
RGB glow, gradients, a gamer look, photos or renderings, tiny labels, a drawing that ignores the data, a drawing that is only a picture above a normal dashboard.
