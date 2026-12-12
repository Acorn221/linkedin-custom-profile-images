#!/bin/sh
# Render the Chrome Web Store listing images into store/images/.
# Builds the extension, serves it with fake extension APIs, and screenshots the
# mock-ups in store/shots/ with headless Chrome. Needs Google Chrome, ImageMagick and ffmpeg.
set -e
cd "$(dirname "$0")/.."
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PORT=8766
OUT=store/images
TMP=$(mktemp -d)
trap 'kill $SERVER 2>/dev/null; rm -rf "$TMP"' EXIT

pnpm -s build >/dev/null
cp -R .output/chrome-mv3/. "$TMP/"
cp store/shots/* "$TMP/"
cp assets/ui.css "$TMP/ui.css"   # mock-ups use the extension's design system
cp store/shots/me-waving.gif "$TMP/examples/"
sed -i.bak 's|<head>|<head><script src="/stub-panel.js"></script>|' "$TMP/sidepanel.html"
(cd "$TMP" && exec python3 -m http.server $PORT >/dev/null 2>&1) & SERVER=$!
sleep 1

shoot() { # page width height output-path
  # headless windows can't go below ~500px wide and lose ~90px of height to
  # browser UI, so render into a bigger window and crop to the exact size
  W=$2; [ "$W" -lt 500 ] && W=500
  H=$(($3 + 200))
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-prefers-reduced-motion \
    --blink-settings=preferredColorScheme=1 --virtual-time-budget=6000 \
    --window-size=$W,$H --screenshot="$TMP/raw.png" "http://127.0.0.1:$PORT/$1" 2>/dev/null
  # CWS wants 24-bit PNGs without alpha
  magick "$TMP/raw.png" -crop "$2x$3+0+0" +repage -background white -alpha remove -alpha off "$4"
}

mkdir -p "$OUT"
shoot 1-hero.html   1280 800 "$OUT/screenshot-1.png"
shoot 2-checks.html 1280 800 "$OUT/screenshot-2.png"
shoot 3-steps.html  1280 800 "$OUT/screenshot-3.png"
shoot 4-compare.html 1280 800 "$OUT/screenshot-4.png"
shoot marquee.html  1400 560 "$OUT/marquee-1400x560.png"

# Small promo tile: animated (APNG), plus frame 0 as a static fallback.
N=24
mkdir -p "$TMP/frames"
i=0; while [ $i -lt $N ]; do
  shoot "promo-small.html?f=$i&n=$N" 440 280 "$TMP/frames/$(printf %02d $i).png"
  i=$((i + 1))
done
cp "$TMP/frames/00.png" "$OUT/promo-small-440x280.png"
ffmpeg -loglevel error -y -framerate 16 -i "$TMP/frames/%02d.png" -plays 0 -pix_fmt rgb24 -f apng "$OUT/promo-small-440x280-animated.png"

ls -1 "$OUT"
