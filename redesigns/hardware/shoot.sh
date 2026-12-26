#!/bin/sh
# Takes the six pictures in pictures/. sh shoot.sh
cd "$(dirname "$0")"
for p in "a inside-your-pc" "b your-parts" "c one-part"; do
  set -- $p
  node shot.mjs $1 --size 1600x1000 --scale 2 --out pictures/$1-$2.png
  node shot.mjs $1 --size 3440x1290 --scale 1 --out pictures/$1-$2-wide.png
done
