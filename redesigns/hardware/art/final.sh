#!/bin/sh
# Renders every picture the three pages use, one after another. ./final.sh <spp, 256 = final, 32 = quick look>
# The camera of each line must match the `cam` in its page, so the labels land on the parts.
cd "$(dirname "$0")"; spp=${1:-256}; o="--clean 1.25 --spp $spp"; i=../img
pc="NIGHT 1;AZ 11.;EL 15.;LOOKAT .05,2.5,.1;SHELL vec3(.03,.033,.04);FILL 1.35;EDGE 7."
node trace.mjs pc --size 3200x2000 $o --bloom .1 --exposure 1.5 --define "$pc;ZOOM 3.15;SHIFT .02,-.085" --out $i/a.webp
node trace.mjs pc --size 3440x1290 $o --bloom .1 --exposure 1.5 --define "$pc;ZOOM 3.6;SHIFT 0.,-.06" --out $i/a-wide.webp
node trace.mjs parts --size 3200x2000 $o --define "ZOOM 3.9;SHIFT -.215,-.175;EL 48.;LOOKAT -.1,0.,-.3" --out $i/b.webp
node trace.mjs parts --size 3440x1290 $o --define "ZOOM 4.6;SHIFT -.14,-.12;EL 48.;LOOKAT -.1,0.,-.3" --out $i/b-wide.webp
node trace.mjs parts --size 3200x2000 $o --define "SOLO 5;LIFT 0;ZOOM 25.;SHIFT .3,.03;AZ -28.;EL 24.;LOOKAT 0.,.05,0." --out $i/c.webp
node trace.mjs parts --size 3440x1290 $o --define "SOLO 5;LIFT 0;ZOOM 30.;SHIFT .37,.03;AZ -28.;EL 24.;LOOKAT 0.,.05,0." --out $i/c-wide.webp
sh thumbs.sh $spp
