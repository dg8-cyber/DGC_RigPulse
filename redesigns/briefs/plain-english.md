# Plain English

**The idea.** There is no dashboard. RigPulse tells you how your PC is in one paragraph, the way a friend who knows computers would, and every underlined phrase in it is a control. RigPulse's best quality is that it speaks plainly; this design is made of nothing else.

**The first second.** The whole window is one flat green. On it, very large, in a fine serif: "Your PC is fine. Drive C: is getting full, two protections are off, and one device has no driver." The three phrases sit on yellow.

## The page is the status
The colour of the window is the verdict, edge to edge: green when the PC is fine, orange-red when something needs action, grey-blue when RigPulse can't tell or isn't connected. While it is checking, the window is neutral and fills with green from the left, one step per finished check. The words always say the same as the colour.

## The paragraph
- Built from live data by small grammar functions ("one device has", "two devices have", "a, b, and c"), with correct sentences in every scenario. First the verdict with the findings, worst first. Then what the PC is doing right now: "The processor is 13% busy. Of 16 GB of memory, 9.9 GB is in use, most of it by Google Chrome. The graphics card has little to do and is 47 °C warm." Then how long it has been on. Then: "Does it feel slow? Watch it for 30 seconds."
- Numbers in the sentences are live and change in place without moving the text (reserve their width, tabular figures).
- Kinds of phrases, each with its own look and always a real button: a **fact** you can open (thin underline), something **worth a look** (yellow block), something **urgent** (dark block, light text), and a **word you can switch** (sits in a slightly darker slot; clicking rolls the other word in).
- Opening a phrase splits the paragraph at that point. The answer unfolds between the lines in normal reading size, with its facts, a small chart where it helps, and its button. The rest of the paragraph fades back. One is open at a time; Escape closes it. This is where the live history, threads, apps by memory (with closing and priority) and drive space live.

## Getting around
One line, always there, at the bottom of the window (top when narrow): "I want to" followed by eight plain answers: see how it's doing (`overview`), see what's inside (`hardware`), free up space (`cleaner`), make it faster (`optimizer`), stay safe (`security`), find out what went wrong (`diagnostics`), update drivers and apps (`drivers`), undo something (`safety`). Ones with a finding have the yellow block. Typing anywhere finds anything ("chrome", "start menu", "wifi"): the line becomes a field and the matches appear as sentences. Sub-pages are named inside the first sentence of an area as words you can switch between.

On every area the window keeps the status colour and the short verdict stays in the top corner.

## The areas, as sentences
- **Optimizer.** Settings are words in sentences. "While you play, Windows [favors your game]. It [doesn't record] in the background. The taskbar and windows are [solid]." Click a word and it rolls to its opposite, and "Undo" stands next to it for a while. Write a short, natural pair of phrases for each of the tweaks, based on its `effect`, `recommendedLabel` and `defaultLabel`; the exact technical name is one click away. "Your PC runs on the [Balanced] plan." Profiles are sentences that spell out what they would change.
- **Cleaner.** "6.4 GB can go." Below it the things that can go, set as words whose size follows their size on disk, so the biggest junk is the biggest word. Click a word to keep it. Then "Throw it all away". The folders in `cleaner/storage` work the same way: a page of words by weight that you click into.
- **Security.** What is fine is one calm paragraph. Each problem gets its own sentence, says what could happen, and has its button.
- **Diagnostics.** "Windows hasn't crashed this week. Two apps did." Then what happened and when, as sentences. The internet test answers in a sentence with its milliseconds.
- **Hardware.** One paragraph describes the PC, then "The exact details" as a clean typographic table with copy.
- **Drivers, firewall, connections.** One sentence sums it up; the full list is an index like at the back of a book: alphabetical, in columns, hairlines, a filter field. Selecting an entry unfolds it in place.
- **Undo.** "Yesterday you turned off background recording. Put it back." One sentence per change.

## Moments to get right
- **Fixing something changes the text.** After cleaning, a line is drawn through "Drive C: is getting full", the phrase leaves, and the paragraph closes up: "Your PC is fine. Two protections are off, and one device has no driver." When nothing is left: "Your PC is in good shape."
- **Why is my PC slow?** The paragraph is replaced by "RigPulse is watching. 22 seconds left. Keep using your PC, and if an app feels slow, use it now." with the number very large. The window darkens slightly from left to right as time passes. Then the answer, as a paragraph with the causes as phrases you can open.
- **Two steps** is a question in the text: "Throw away 6.4 GB? It can't be undone. Yes, throw it away. No, keep it."

## Narrow and ultrawide
Narrow: the same paragraph at about 1.9rem, nothing lost. Ultrawide: the paragraph stays at a readable measure (about 22-26em) but its type grows, and an opened answer uses the free side instead of pushing the text apart.

## Look
Flat colours only, no boxes, no shadows, no lines except underlines and hairlines in lists.
Light: fine `#BFE3C8` with ink `#0C2A1C` and soft ink `#2A5540`; act `#EE6F52` with `#2A0700` and `#4A1002`; can't tell and offline `#B7C7D3` with `#10202B` and `#334B5B`; checking `#DAD9D2` with `#22211C` and `#55534A`. Yellow block `#FFD84D` with the darkest ink.
Dark: fine `#0D3B2A` with `#E6F5EA` and `#A9CFB7`; act `#6B1408` with `#FFE7E0` and `#F3B7A8`; can't tell `#1C2E3A` with `#E3EDF4` and a soft tone of at least 4.5:1; checking `#2A2925` with `#EDEBE2`. The yellow block stays yellow with dark text.
Type: Sitka Banner for the large text, about 3.4rem to 5.5rem, weight 400, line height 1.18, tight tracking; Sitka Text for reading; Segoe UI Variable Text for buttons, tables and fields. Lining, tabular figures. Fallback Georgia.

## Avoid
Anything that looks like a chat or an assistant: bubbles, avatars, typing effects, "Hi there", first person. Jokes. Hiding functions behind prose: whatever can be done has a visible, underlined word. Cream backgrounds with rust accents.
