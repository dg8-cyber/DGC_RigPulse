#!/bin/sh
# The small pictures of each part for c.html. ./thumbs.sh <spp>
cd "$(dirname "$0")"; spp=${1:-256}; o="--size 240x160 --clean 1.25 --spp $spp"; a="AZ -25.;EL 32."
node trace.mjs parts $o --define "SOLO 3;$a;ZOOM 64.;LOOKAT -2.72,.02,.72" --out ../img/t-cpu.webp
node trace.mjs parts $o --define "SOLO 1;$a;ZOOM 10.;LOOKAT -1.78,.1,-1.2" --out ../img/t-board.webp
node trace.mjs parts $o --define "SOLO 4;$a;ZOOM 21.;LOOKAT -1.36,.12,.77" --out ../img/t-memory.webp
node trace.mjs parts $o --define "SOLO 2;LIFT 0;$a;ZOOM 10.;LOOKAT 1.66,.2,-1.12" --out ../img/t-gpu.webp
node trace.mjs parts $o --define "SOLO 5;LIFT 0;$a;ZOOM 34.;LOOKAT 0.,.05,0." --out ../img/t-driveC.webp
node trace.mjs parts $o --define "SOLO 6;$a;ZOOM 26.;LOOKAT 1.62,.03,.74" --out ../img/t-driveD.webp
node trace.mjs parts $o --define "SOLO 1;$a;ZOOM 60.;LOOKAT -2.86,.04,-.86" --out ../img/t-net.webp
