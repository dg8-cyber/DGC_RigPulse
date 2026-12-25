# Chart Paper

**The idea.** RigPulse has a heartbeat for a logo. Here the heartbeat is the interface. One strip of chart paper runs from edge to edge and five live lines are drawn on it. What RigPulse finds is marked on the paper the way a doctor marks a printout: yellow highlighter means worth a look, red pen means act now, plain ink means fine.

**The first second.** A wide sheet of pink-ruled paper with five black lines being drawn across it, and one large sentence: "Your PC is fine." with the three things worth a look marked in highlighter yellow.

## The paper is a real scale
The ruling is not decoration. Small squares, and a bold line every fifth. Everything sits on it: block heights, gaps and baselines are multiples of one small square (about 10px, growing with the window). Wherever there is data the ruling means something, and says so once in small print: in the strip one square across is 1.5 seconds and one square up is 10%; on a drive one square is 5 GB; in the junk list one large square is 250 MB. Where people read text, the ruling stops and the paper is plain.

## Home, wide
- Top margin, printed like the header of a chart: the RigPulse mark, the PC's name, Windows, processor, memory, graphics, motherboard, time since start. One or two quiet lines, not a grid of facts.
- The verdict, large, on the left. Next to it the findings: the title carries the highlighter stroke, the detail in plain ink below, the button at the end. What is fine follows as one line of small ticks.
- The strip, full width, the biggest thing on the screen. Five rows: Processor, Memory, Graphics, Drives, Network. The name is printed at the left, the pen point is at the right, and beside it the current value in large figures with its note. The highest value is marked on the line where it happened. If the history is shorter than the paper, the older part is blank and marked "RigPulse was opened here". On an ultrawide the strip shows more time.
- Clicking a row opens it to double height with its details printed on the paper (threads as twelve small bars, reading and writing, driver).
- Below the strip: apps by memory as ink bars drawn to scale on the ruling, and each drive as a block of squares, one square per 5 GB: used ones filled, the junk that can go in highlighter yellow, free ones empty.

## Getting around
The eight areas are words printed along the top margin. A word whose area has a finding is marked with the highlighter (a yellow stroke behind the word, never a line through it), so there are no number badges. The current one is underlined by the pulse line, which draws itself when you arrive. On every other screen the strip shrinks to one low band with five short lines and the short verdict ("Fine, 3 to look at"), and clicking it brings you home. Narrow: a "Contents" button opens the list as a full sheet; the strip rows stack with the value at the right.

## Moments to get right
- **Why is my PC slow?** is "Record 30 seconds". A bracket opens on the strip and 20 squares fill, one every 1.5 seconds, so the paper itself is the countdown. At the end the recorded piece lifts off the strip as a sheet: the answer in large type, the recorded lines below it, a bracket on the line that caused it, the app's name written next to it, and what to do. "Everything that was checked" is a short printed list.
- **Two steps** is a tear-off. The first click puts a perforated line above what will go, with the consequence in one sentence. The second click tears it off: the piece drops away and the paper closes up. Use it for cleaning, closing apps, exclusions and Undo All.
- **Undo.** The history is one long vertical roll with the days in the margin. Undoing an entry strikes it through in red pen. Right after a change, the changed line itself offers Undo.
- **Cleaning** removes the yellow squares from the drive, and the highlighter stroke in the verdict lifts off.

## The other areas
- Security: one printed line per check. The ones that need attention are open and highlighted; the fine ones are one line each.
- Optimizer: a form filled in with ink. Each setting is a line with two circles, On and Off, one inked in. Power plans and startup apps work the same way.
- Diagnostics: a strip of 1, 7, 14 or 30 days, one large square per day. A crashed app is a small tick, a blue screen a red-pen line through the whole strip. Connection tests are short blips with their milliseconds.
- Long lists (drivers, firewall, connections) are printed tables with hairlines, a sticky header, search and filters.

## Look
Light: paper `#FFF9F7`, plain areas `#FFFFFF`, fine ruling `#F6CFCA`, bold ruling `#E58F87`, ink `#17151A`, soft ink `#5A5058`, highlighter `#FFE84A` (ink text on it), red pen `#C2181F`.
Dark is the same sheet at night, not a green monitor: paper `#1D1316`, plain areas `#251A1D`, fine ruling `#35211F`, bold ruling `#5E363B`, ink `#FBEFEC`, soft ink `#C9A9A8`, highlighter `#FFE45C` with `#17151A` text, red pen `#FF8178`.
There is no green. Fine is plain ink; only what needs you gets colour.
Type: Bahnschrift (variable, weight 300-700, width 75-100). Verdict about 4rem, weight 600, width 88, line height 1. Live values 2.5rem, condensed. Paragraphs in Segoe UI Variable Text. Highlighter strokes have slightly uneven ends (clip-path) and multiply onto the ruling in light mode.
Primary buttons are solid ink with paper text and square corners; secondary ones are an ink outline. The lines are 2px ink, drawn once per reading; the strip then glides one square to the left over 1.5 seconds with a CSS transform.

## Avoid
Handwriting fonts, paper textures, stains, medical crosses, calling the PC a patient, beeps, a dark "hospital monitor" with glowing green lines.
