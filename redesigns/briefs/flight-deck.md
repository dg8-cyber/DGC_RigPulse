# Flight Deck

**The idea.** In a modern airliner the cockpit is dark when all is well. When something isn't, the screen says what, most urgent first, lists exactly what to do line by line, and brings up the diagram of the system concerned by itself. Each finished step goes out. RigPulse works like that: quiet until it needs you, then a short checklist.

**The first second.** Two large dark displays set in a slate blue-grey panel. On the left: three round gauges and, in amber, "Drive C: is getting full" with two steps under it, each ending in a blue word you can press. On the right, without having asked: a clear diagram of your drives as tanks, C: nearly full. Below, a row of keys, three of them lit.

This is the method of a cockpit in the words of RigPulse. No abbreviations, no aviation terms: "Drive C: is getting full", never "DRV C LO SPC".

## Left display: what needs you
- Top: arcs for Processor, Graphics and Memory with the value in large figures, a mark at the highest value so far, and amber and red zones; Drives and Network as figures with a short line. Pressing one shows its history and details on the right display.
- Below: the verdict, then the checklist. A finding is a heading in its colour; under it its steps as lines: what, a dotted leader, and the action in blue at the end ("Junk files, 6.4 GB ........ Clean"). Steps come from the finding, its area's data and what `rig.ts` can do; think about what actually helps (junk files, then the largest folders; encryption, then Memory Integrity). A finished step turns green and says "Done"; when all are done the item leaves and the next one takes its place.
- Right column: what is fine, as short green lines. It is quiet but it is there, so silence can be trusted.
- **Set aside.** Each item can be set aside ("Not now"). It then leaves the list and its key goes dark, but it is kept under Status, and "Bring back" restores it. Store this in localStorage. RigPulse has no such thing today, and it matters: a home PC without drive encryption should not nag forever.

## Right display: the system
It follows the top item by itself; a small line says so ("Shown because drive C: is getting full"), and your own choice wins until you clear it. Each area gets a real diagram with live values, not a list with a picture:
- **Drives** (`cleaner`): tanks to scale with free space, the part that is junk marked in the tank, and flow lines to memory that move with the reading and writing speed. Below: what can go, and the folders.
- **Protection** (`security`): the outline of the PC with its doors: virus protection, firewall, encryption, startup security, admin prompts, remote access, updates. A closed door is a green line; an open one stands open in amber with its name and the action. Camera, microphone and location are three small windows that show who is looking through.
- **Network** (`diagnostics/network`): your PC, the router and the internet as three points joined by lines, with the milliseconds on each stretch. Connections by app hang off the PC.
- **Speed** (`optimizer`): the power plan as a lever with its positions, then the settings as rows of two-position switches.
- **Devices** (`drivers`): the board in the middle, groups of devices around it, the one without a driver as a broken line.
- **Memory and apps**: the memory as one bar to scale, divided by app; press one to close it.
- **Parts** (`hardware`): a clean plan of the machine with exact figures.
- **Events** (`diagnostics/reliability`, `integrity`): a time line of the last days with crashes on it.
- **History** (`safety`): every change with "Undo".
Long lists take the full display with search and filters. On the ultrawide a third display holds history and running jobs permanently.

## The key row
Eight system keys plus "Why is my PC slow?", "Status", "Clear" (back to following the top item) and "Find". A key is dark when its system is fine. When it isn't, its lower half lights up with the word "Look" in amber or "Act" in red. **Status** is one honest page: what is off, what was set aside, what waits for a restart, what Windows gave no answer about, what needs Administrator.

## Moments to get right
- **All dark.** In the `healthy` scenario almost nothing is lit: gauges, "Your PC is in good shape. Nothing needs your attention.", a calm overview on the right. This is the best screen of the design, so make it beautiful.
- **Two steps is arming.** The first press turns the line into "Delete 6.4 GB? Can't be undone" with "Confirm" and "Cancel"; confirm is a different spot from the first press.
- **Why is my PC slow?** Each area checked is a line that goes from grey to a result as the 30 seconds pass; the gauges leave a trace of their range. The answer then appears as a new item on top with its own steps, and the right display shows the cause.
- **Clean, and watch the tank empty**, the line turn green, the key go dark, and the next item move up.

## Narrow
One display. A switch at the top swaps "What needs you" and "System"; the keys are a grid at the bottom that can fold away.

## Look
Night: panel `#506474`, panel edge `#435564`, print `#FFFFFF` and `#E6EDF2`, keys `#1B2228`, display `#07090B`, lines and labels `#F2F6F8`, quiet `#9AA7B0`, normal `#46E07A`, can be pressed `#5BD7F5`, look `#FFB02E`, act `#FF6257`.
Day: panel `#A9B8C3`, print `#0D151B`, display `#EEF2F4`, lines and labels `#0D151B`, quiet `#4A5964`, normal `#0B6B32`, can be pressed `#00607C`, look `#8A4B00`, act `#B3151B`.
The colours are a strict code with one meaning each: white says what something is, green is normal, blue can be pressed, amber wants a look, red wants action. Nothing else is coloured.
Type: Cascadia Mono (fallback JetBrains Mono) on the displays, 16px or larger, regular weight; Segoe UI Variable Display, weight 600, on the panel and keys. Large values 2.5rem and up.
Lines are 2px and crisp. The panel gives the design its character: a calm mid-tone, not black with neon.

## Avoid
Glow, scanlines, screws, fake glass, an artificial horizon, aviation words, capital-letter warnings, blinking (a new item may pulse once), gauges for things that aren't on a scale.
