# Renders every app icon from docs/design/catodi/system/logos with librsvg in a throwaway Alpine container.
# Run from the repo root: sh tools/app-icons.sh   (needs docker, and `bun install` for the banner font). The PNGs are committed.
#   apps/tv-web/webos/icon.png 80, largeIcon.png 130 and docs/store/assets/lg-icon-catodi.png 512 (flat, LG's rules), splash.png 1920x1080 (appinfo splashBackground)
#   apps/tv-web/tizen/icon.png 512x423 (Samsung's size), copied into the .wgt by tizen/package.ts
#   apps/app/assets: icon.png 1024 (full bleed, opaque), adaptive-foreground.png, splash.png, tv-banner.png 320x180
#   apps/app/assets/appletv: Apple TV icon layers and top shelf images (app.config.ts appleTVImages)
#   docs/store/assets: Google Play's 512 icons (full bleed, 32-bit PNG), 1024x500 feature graphics (opaque) and the
#   1280x720 Android TV banner (the tv-banner.png drawing, larger)
#   apps/music/assets: icon.png, adaptive-foreground.png, splash.png (Catodi Music: the cat behind a vinyl record;
#   the logos folder has no Music icon file, so the tile is the Catodi tile with the Music glyph of apps/music/public/favicon.svg)
set -eu
cd "$(dirname "$0")/.."
root="$PWD"
font="$root/$(ls -d node_modules/.bun/@expo-google-fonts+atkinson-hyperlegible-next@*/node_modules/@expo-google-fonts/atkinson-hyperlegible-next/800ExtraBold | head -1)"
mkdir -p apps/app/assets apps/music/assets docs/store/assets
docker run --rm --name "catodi-app-icons-$$" -v "$root:/r" -v "$font:/usr/share/fonts/atkinson:ro" alpine:3.22 sh -euc '
  apk add -q rsvg-convert fontconfig imagemagick >/dev/null
  L=/r/docs/design/catodi/system/logos
  inner() { sed -e "s#<svg[^>]*>##" -e "s#</svg>##" "$1"; }
  cat_glyph=$(inner $L/catodi-glyph.svg)
  music_glyph=$(inner /r/apps/music/public/favicon.svg)
  # The icon tile (the two background rects of catodi-icon.svg) with a glyph nested at the size the Catodi icon uses.
  tile=$(sed -e "s#<svg[^>]*>##" -e "s#</svg>##" -e "s#<path.*##" $L/catodi-icon.svg)
  full() { printf "%s" "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"-12 -9 124 124\">$(printf "%s" "$tile" | sed "s/ rx=\"27\"//g")<svg x=\"18\" y=\"9\" width=\"64\" height=\"80\" viewBox=\"14 7 72 90\">$1</svg></svg>"; }
  rounded() { printf "%s" "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"-12 -9 124 124\">$tile<svg x=\"18\" y=\"9\" width=\"64\" height=\"80\" viewBox=\"14 7 72 90\">$1</svg></svg>"; }
  fg() { printf "%s" "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 108 108\"><svg x=\"30.8\" y=\"25\" width=\"46.4\" height=\"58\" viewBox=\"14 7 72 90\">$1</svg></svg>"; }
  splash() { printf "%s" "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1024 1024\"><rect width=\"1024\" height=\"1024\" fill=\"#0B0908\"/><svg x=\"352\" y=\"322\" width=\"320\" height=\"400\" viewBox=\"14 7 72 90\">$1</svg></svg>"; }
  png() { rsvg-convert -w "$2" -h "${3:-$2}" "$1" -o "$4"; }
  # webOS and Tizen
  W=/r/apps/tv-web/webos
  rounded "$cat_glyph" > /tmp/r.svg
  # LG rejects gradients, transparency and rounded corners: one flat colour, the same as the store tile (#0B0908).
  printf "%s" "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"-12 -9 124 124\"><rect x=\"-12\" y=\"-9\" width=\"124\" height=\"124\" fill=\"#0B0908\"/><svg x=\"18\" y=\"13\" width=\"64\" height=\"80\" viewBox=\"14 7 72 90\">$cat_glyph</svg></svg>" > /tmp/lg.svg
  rsvg-convert -w 80 -h 80 /tmp/lg.svg -o $W/icon.png
  rsvg-convert -w 130 -h 130 /tmp/lg.svg -o $W/largeIcon.png
  rsvg-convert -w 512 -h 512 /tmp/lg.svg -o /r/docs/store/assets/lg-icon-catodi.png
  sed "s#viewBox=\"-12 -9 124 124\"#viewBox=\"-25.05 -9 150.1 124\"#" /tmp/r.svg > /tmp/t.svg
  rsvg-convert -w 512 -h 423 /tmp/t.svg -o /r/apps/tv-web/tizen/icon.png
  printf "%s" "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1920 1080\"><defs><radialGradient id=\"a\" cx=\"50%\" cy=\"50%\" r=\"60%\"><stop offset=\"0\" stop-color=\"#241A12\"/><stop offset=\"1\" stop-color=\"#0B0908\"/></radialGradient></defs><rect width=\"1920\" height=\"1080\" fill=\"url(#a)\"/><svg x=\"816\" y=\"380\" width=\"288\" height=\"360\" viewBox=\"14 7 72 90\">$cat_glyph</svg></svg>" > /tmp/bg.svg
  rsvg-convert -w 1920 -h 1080 /tmp/bg.svg -o $W/splash.png
  # Expo apps
  for a in "app:$cat_glyph" "music:$music_glyph"; do
    d=/r/apps/${a%%:*}/assets; g=${a#*:}
    if [ "${a%%:*}" = app ]; then sed "s/ rx=\"27\"//g" $L/catodi-icon.svg > /tmp/f.svg; else full "$g" > /tmp/f.svg; fi;   rsvg-convert -w 1024 -h 1024 /tmp/f.svg -o $d/icon.png
    fg "$g" > /tmp/g.svg;     rsvg-convert -w 1024 -h 1024 /tmp/g.svg -o $d/adaptive-foreground.png
    splash "$g" > /tmp/s.svg; rsvg-convert -w 1024 -h 1024 /tmp/s.svg -o $d/splash.png
  done
  printf "%s" "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 320 180\"><defs><radialGradient id=\"a\" cx=\"30%\" cy=\"55%\" r=\"80%\"><stop offset=\"0\" stop-color=\"#241A12\"/><stop offset=\"1\" stop-color=\"#0B0908\"/></radialGradient></defs><rect width=\"320\" height=\"180\" fill=\"url(#a)\"/><svg x=\"28\" y=\"36\" width=\"86\" height=\"108\" viewBox=\"14 7 72 90\">$cat_glyph</svg><text x=\"128\" y=\"110\" font-family=\"Atkinson Hyperlegible Next\" font-weight=\"800\" font-size=\"50\" fill=\"#F6ECDD\">Catodi</text></svg>" > /tmp/banner.svg
  rsvg-convert -w 320 -h 180 /tmp/banner.svg -o /r/apps/app/assets/tv-banner.png
  # Google Play (docs/store/checklist.md L-4): Play masks the icon itself, so the full-bleed one, forced to RGBA.
  S=/r/docs/store/assets
  for a in catodi music; do d=app; [ $a = music ] && d=music; magick /r/apps/$d/assets/icon.png -resize 512x512 PNG32:$S/play-icon-$a.png; done
  rsvg-convert -w 1280 -h 720 /tmp/banner.svg -o $S/play-tv-banner.png
  feature() { printf "%s" "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1024 500\"><defs><radialGradient id=\"a\" cx=\"30%\" cy=\"55%\" r=\"80%\"><stop offset=\"0\" stop-color=\"#241A12\"/><stop offset=\"1\" stop-color=\"#0B0908\"/></radialGradient></defs><rect width=\"1024\" height=\"500\" fill=\"url(#a)\"/><svg x=\"170\" y=\"110\" width=\"224\" height=\"280\" viewBox=\"14 7 72 90\">$1</svg>$2</svg>"; }
  text() { printf "%s" "<text x=\"430\" y=\"$1\" font-family=\"Atkinson Hyperlegible Next\" font-weight=\"800\" font-size=\"$2\" fill=\"$3\">$4</text>"; }
  feature "$cat_glyph" "$(text 300 140 "#F6ECDD" Catodi)" > /tmp/fa.svg
  feature "$music_glyph" "$(text 260 140 "#F6ECDD" Catodi)$(text 360 96 "#F6B648" Music)" > /tmp/fm.svg
  rsvg-convert -w 1024 -h 500 /tmp/fa.svg -o $S/play-feature-catodi.png
  rsvg-convert -w 1024 -h 500 /tmp/fm.svg -o $S/play-feature-music.png
  # Apple TV (config-tv appleTVImages): two icon layers (back: the tile, front: the glyph, so tvOS parallax moves the
  # cat over the tile) at 400x240, 800x480 and 1280x768, and the top shelf images (the tile with the cat).
  T=/r/apps/app/assets/appletv; mkdir -p $T
  flat=$(printf "%s" "$tile" | sed "s/ rx=\"27\"//g")
  back() { printf "%s" "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 $1 $2\"><svg width=\"$1\" height=\"$2\" viewBox=\"-12 -9 124 124\" preserveAspectRatio=\"none\">$flat</svg>$3</svg>"; }
  glyph() { printf "%s" "<svg x=\"$(( ($1 - $3 * 4 / 5) / 2 ))\" y=\"$(( ($2 - $3) / 2 ))\" width=\"$(( $3 * 4 / 5 ))\" height=\"$3\" viewBox=\"14 7 72 90\">$cat_glyph</svg>"; }
  back 400 240 "" > /tmp/b.svg
  printf "%s" "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 400 240\">$(glyph 400 240 160)</svg>" > /tmp/f.svg
  for s in 400x240 800x480 1280x768; do
    rsvg-convert -w ${s%x*} -h ${s#*x} /tmp/b.svg -o $T/icon-back-$s.png
    rsvg-convert -w ${s%x*} -h ${s#*x} /tmp/f.svg -o $T/icon-front-$s.png
  done
  back 1920 720 "$(glyph 1920 720 400)" > /tmp/ts.svg; back 2320 720 "$(glyph 2320 720 400)" > /tmp/tw.svg
  rsvg-convert -w 1920 -h 720 /tmp/ts.svg -o $T/top-shelf.png; rsvg-convert -w 3840 -h 1440 /tmp/ts.svg -o $T/top-shelf@2x.png
  rsvg-convert -w 2320 -h 720 /tmp/tw.svg -o $T/top-shelf-wide.png; rsvg-convert -w 4640 -h 1440 /tmp/tw.svg -o $T/top-shelf-wide@2x.png
  chown -R "$(stat -c %u:%g /r/package.json)" /r/apps/tv-web/webos /r/apps/tv-web/tizen /r/apps/app/assets /r/apps/music/assets /r/docs/store/assets
'
