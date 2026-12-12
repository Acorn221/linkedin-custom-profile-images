#!/bin/sh
# Regenerate public/icon/*.png from the SVG masters. Needs rsvg-convert + ImageMagick.
set -e
cd "$(dirname "$0")/.."
rsvg-convert -w 16 -h 16 assets/icon-16.svg -o public/icon/16.png
for s in 32 48 96; do rsvg-convert -w $s -h $s assets/icon.svg -o public/icon/$s.png; done
rsvg-convert -w 96 -h 96 assets/icon.svg | magick - -background none -gravity center -extent 128x128 public/icon/128.png
