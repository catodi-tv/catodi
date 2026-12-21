#!/bin/sh
# A 60 s lavfi test stream as CMAF/fMP4 HLS: muxed H.264 + AAC, 6 s segments, keyframe every 2 s, into ./out.
# Needs ffmpeg on PATH (the static 7.0.2 build at .local/tools works). Output is not committed.
set -eu
cd "$(dirname "$0")"
rm -rf out && mkdir out
ffmpeg -hide_banner -loglevel error \
  -f lavfi -i "testsrc2=size=1920x1080:rate=25" \
  -f lavfi -i "sine=frequency=440:sample_rate=48000" \
  -t 60 -map 0:v -map 1:a \
  -c:v libx264 -profile:v high -level 4.1 -pix_fmt yuv420p -preset veryfast -g 50 -keyint_min 50 -sc_threshold 0 \
  -c:a aac -b:a 128k -ac 2 \
  -f hls -hls_time 6 -hls_playlist_type vod -hls_segment_type fmp4 \
  -hls_fmp4_init_filename init.mp4 -hls_segment_filename 'out/seg%03d.m4s' \
  out/index.m3u8
echo "wrote $(ls out | wc -l) files to $(pwd)/out"
