#!/bin/sh
# Renders every set of layers the page uses, one after another. ./all.sh <scale 1 = final, 2 = half> <spp>
cd "$(dirname "$0")"
d=${1:-1}; spp=${2:-900}
node layers.mjs base --size $((3200 / d))x$((2000 / d)) --spp $spp
for p in "cpu .0730,.0968 2.4" "memory .1622,.1001 2.2" "driveC .1015,-.0062 2" "gpu .0589,-.1226 1.4" "driveD .2284,-.2297 2.4"; do
  set -- $p
  node layers.mjs $1 --center $2 --k $3 --size $((2304 / d))x$((1440 / d)) --spp $spp
done
