// Test-media classes (test-media/library/manifest.json) as their stored probes read: one file per class, written
// from an ffprobe run over the read-only test library (codecs, sizes, levels, ranges; at most three subtitle
// streams). `container-ts` (an ISO in the library that ffprobe cannot open) and `x-interlaced-dvd` are made up.
// Keys: i index, k kind (v/a/s), c codec, p profile, l level, w/h size, b bit depth, r HDR, dv DV profile, ch
// channels, il interlaced, x external. `subtitle` is the choice the table tests make for the class.
export type S = {
  i: number;
  k: "v" | "a" | "s";
  c: string;
  p?: string;
  l?: number;
  w?: number;
  h?: number;
  b?: number;
  r?: "hdr10" | "hlg" | "dv";
  dv?: number;
  ch?: number;
  il?: 1;
  x?: 1;
};
export type Fixture = {
  versions: { container: string; kbps: number; s: S[] }[];
  subtitle?: { track: number; image: boolean; ass: boolean };
};

export const CLASSES: Record<string, Fixture> = {
  "4k-sdr": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 6246,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main 10", l: 180, w: 3840, h: 2160, b: 10 },
          { i: 1, k: "a", c: "opus", ch: 2 },
          { i: 2, k: "a", c: "aac", ch: 2 },
          { i: 3, k: "s", c: "ass" },
          { i: 4, k: "s", c: "ass" },
          { i: 5, k: "s", c: "ass" },
        ],
      },
    ],
  },
  "anime-absolute": {
    versions: [
      {
        container: "mov,mp4,m4a,3gp,3g2,mj2",
        kbps: 740,
        s: [
          { i: 0, k: "v", c: "h264", p: "High", l: 30, w: 854, h: 480, b: 8 },
          { i: 1, k: "a", c: "aac", ch: 2 },
        ],
      },
    ],
  },
  "audio-dts": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 5269,
        s: [
          { i: 0, k: "v", c: "h264", p: "High", l: 41, w: 1920, h: 804, b: 8 },
          { i: 1, k: "a", c: "ac3", ch: 6 },
          { i: 2, k: "a", c: "dts", ch: 6 },
          { i: 3, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "audio-eac3": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 1081,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main", l: 120, w: 1920, h: 1080, b: 8 },
          { i: 1, k: "a", c: "eac3", ch: 2 },
          { i: 2, k: "a", c: "eac3", ch: 2 },
          { i: 3, k: "s", c: "ass" },
          { i: 4, k: "s", c: "ass" },
          { i: 5, k: "s", c: "ass" },
        ],
      },
    ],
  },
  "audio-flac": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 4659,
        s: [
          { i: 0, k: "v", c: "h264", p: "High 10", l: 51, w: 1920, h: 1080, b: 10 },
          { i: 1, k: "a", c: "aac", ch: 2 },
          { i: 2, k: "a", c: "flac", ch: 2 },
          { i: 7, k: "v", c: "mjpeg", p: "Baseline", w: 1920, h: 1080, b: 8 },
          { i: 3, k: "s", c: "ass" },
          { i: 4, k: "s", c: "ass" },
          { i: 5, k: "s", c: "ass" },
        ],
      },
    ],
  },
  "audio-mp3": {
    versions: [
      {
        container: "avi",
        kbps: 1340,
        s: [
          { i: 0, k: "v", c: "mpeg4", p: "Advanced Simple Profile", l: 5, w: 624, h: 352, b: 8 },
          { i: 1, k: "a", c: "mp3", ch: 2 },
        ],
      },
    ],
  },
  "audio-opus": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 643,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main 10", l: 120, w: 1440, h: 1080, b: 10 },
          { i: 1, k: "a", c: "opus", ch: 2 },
          { i: 2, k: "a", c: "opus", ch: 2 },
          { i: 3, k: "s", c: "hdmv_pgs_subtitle" },
          { i: 4, k: "s", c: "hdmv_pgs_subtitle" },
        ],
      },
    ],
  },
  "audio-truehd": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 8094,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main 10", l: 150, w: 1920, h: 1080, b: 10 },
          { i: 1, k: "a", c: "truehd", ch: 6 },
          { i: 2, k: "a", c: "truehd", ch: 2 },
          { i: 3, k: "s", c: "hdmv_pgs_subtitle" },
          { i: 4, k: "s", c: "hdmv_pgs_subtitle" },
        ],
      },
    ],
  },
  "audio-untagged": {
    versions: [
      {
        container: "mov,mp4,m4a,3gp,3g2,mj2",
        kbps: 1884,
        s: [
          { i: 0, k: "a", c: "aac", ch: 2 },
          { i: 1, k: "v", c: "h264", p: "High", l: 41, w: 1280, h: 720, b: 8 },
        ],
      },
    ],
  },
  "codec-av1": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 233,
        s: [
          { i: 0, k: "v", c: "av1", p: "Main", l: 4, w: 636, h: 480, b: 8 },
          { i: 1, k: "a", c: "opus", ch: 2 },
        ],
      },
    ],
  },
  "codec-mpeg2video": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 22319,
        s: [
          { i: 0, k: "v", c: "mpeg2video", p: "Main", l: 4, w: 1920, h: 1080, b: 8 },
          { i: 1, k: "a", c: "dts", ch: 6 },
          { i: 2, k: "a", c: "ac3", ch: 6 },
        ],
      },
    ],
  },
  "codec-mpeg4": {
    versions: [
      {
        container: "avi",
        kbps: 1340,
        s: [
          { i: 0, k: "v", c: "mpeg4", p: "Advanced Simple Profile", l: 5, w: 624, h: 352, b: 8 },
          { i: 1, k: "a", c: "mp3", ch: 2 },
        ],
      },
    ],
  },
  "codec-msmpeg4v3": {
    versions: [
      {
        container: "avi",
        kbps: 947,
        s: [
          { i: 0, k: "v", c: "msmpeg4v3", w: 640, h: 360, b: 8 },
          { i: 1, k: "a", c: "mp3", ch: 2 },
        ],
      },
    ],
  },
  "codec-vc1": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 18745,
        s: [
          { i: 0, k: "v", c: "vc1", p: "Advanced", l: 3, w: 1920, h: 1080, b: 8 },
          { i: 1, k: "a", c: "truehd", ch: 6 },
          { i: 2, k: "a", c: "ac3", ch: 2 },
          { i: 3, k: "s", c: "hdmv_pgs_subtitle" },
          { i: 4, k: "s", c: "hdmv_pgs_subtitle" },
        ],
      },
    ],
    subtitle: { track: 0, image: true, ass: false },
  },
  "codec-vp9": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 339,
        s: [
          { i: 0, k: "v", c: "vp9", p: "Profile 0", w: 490, h: 360, b: 8 },
          { i: 1, k: "a", c: "opus", ch: 2 },
        ],
      },
    ],
  },
  "container-mov": {
    versions: [
      {
        container: "mov,mp4,m4a,3gp,3g2,mj2",
        kbps: 2358,
        s: [
          { i: 0, k: "v", c: "h264", p: "High", l: 40, w: 1280, h: 720, b: 8 },
          { i: 1, k: "a", c: "aac", ch: 2 },
          { i: 2, k: "a", c: "aac", ch: 2 },
        ],
      },
    ],
  },
  "container-ts": {
    versions: [
      {
        container: "mpegts",
        kbps: 9800,
        s: [
          { i: 0, k: "v", c: "h264", p: "High", l: 41, w: 1920, h: 1080, b: 8 },
          { i: 1, k: "a", c: "ac3", ch: 6 },
        ],
      },
    ],
  },
  "copies-two-langs": {
    versions: [
      {
        container: "avi",
        kbps: 1046,
        s: [
          { i: 0, k: "v", c: "mpeg4", w: 592, h: 256, b: 8 },
          { i: 1, k: "a", c: "mp3", ch: 2 },
        ],
      },
    ],
  },
  "movie-de-h264": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 13278,
        s: [
          { i: 0, k: "v", c: "h264", p: "High", l: 41, w: 1920, h: 804, b: 8 },
          { i: 1, k: "a", c: "ac3", ch: 6 },
          { i: 2, k: "a", c: "ac3", ch: 6 },
          { i: 3, k: "s", c: "subrip" },
          { i: 4, k: "s", c: "subrip" },
          { i: 5, k: "s", c: "hdmv_pgs_subtitle" },
        ],
      },
    ],
  },
  "movie-de-hevc-sdr": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 1752,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main", l: 120, w: 1920, h: 800, b: 8 },
          { i: 1, k: "a", c: "ac3", ch: 6 },
          { i: 2, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "movie-en-h264": {
    versions: [
      {
        container: "mov,mp4,m4a,3gp,3g2,mj2",
        kbps: 1099,
        s: [
          { i: 0, k: "v", c: "h264", p: "High", l: 40, w: 1920, h: 1040, b: 8 },
          { i: 1, k: "a", c: "aac", ch: 2 },
        ],
      },
    ],
  },
  "movie-en-hevc-sdr": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 3183,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main", l: 150, w: 1920, h: 1080, b: 8 },
          { i: 1, k: "a", c: "aac", ch: 6 },
          { i: 2, k: "s", c: "ass" },
          { i: 3, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "movie-it-h264": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 11815,
        s: [
          { i: 0, k: "v", c: "h264", p: "High", l: 41, w: 1920, h: 1036, b: 8 },
          { i: 1, k: "a", c: "ac3", ch: 6 },
          { i: 2, k: "a", c: "ac3", ch: 6 },
          { i: 3, k: "a", c: "ac3", ch: 6 },
          { i: 4, k: "a", c: "ac3", ch: 6 },
          { i: 5, k: "a", c: "ac3", ch: 2 },
          { i: 6, k: "s", c: "subrip" },
          { i: 7, k: "s", c: "subrip" },
          { i: 8, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "movie-it-hevc-sdr": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 3154,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main", l: 120, w: 1920, h: 1080, b: 8 },
          { i: 1, k: "a", c: "eac3", ch: 6 },
          { i: 2, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "multi-audio-3plus": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 1048,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main 10", l: 120, w: 1920, h: 1080, b: 10 },
          { i: 1, k: "a", c: "aac", ch: 2 },
          { i: 2, k: "a", c: "aac", ch: 2 },
          { i: 3, k: "a", c: "aac", ch: 2 },
          { i: 4, k: "s", c: "subrip" },
          { i: 5, k: "s", c: "subrip" },
          { i: 6, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "range-DOVI": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 8698,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main 10", l: 150, w: 3840, h: 2160, b: 10, r: "dv", dv: 5 },
          { i: 1, k: "a", c: "eac3", ch: 6 },
          { i: 2, k: "a", c: "eac3", ch: 6 },
          { i: 3, k: "s", c: "subrip" },
          { i: 4, k: "s", c: "subrip" },
          { i: 5, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "range-DOVIInvalid": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 29610,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main 10", l: 153, w: 3840, h: 2076, b: 10, r: "dv", dv: 8 },
          { i: 1, k: "a", c: "truehd", ch: 8 },
          { i: 2, k: "a", c: "ac3", ch: 6 },
          { i: 3, k: "s", c: "subrip" },
          { i: 4, k: "s", c: "hdmv_pgs_subtitle" },
          { i: 5, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "range-DOVIWithEL": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 5455,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main 10", l: 153, w: 3840, h: 2160, b: 10, r: "dv", dv: 7 },
          { i: 1, k: "a", c: "truehd", ch: 8 },
          { i: 2, k: "a", c: "ac3", ch: 6 },
          { i: 3, k: "s", c: "hdmv_pgs_subtitle" },
          { i: 4, k: "s", c: "hdmv_pgs_subtitle" },
          { i: 5, k: "s", c: "hdmv_pgs_subtitle" },
        ],
      },
    ],
    subtitle: { track: 0, image: true, ass: false },
  },
  "range-DOVIWithHDR10": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 5366,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main 10", l: 120, w: 1920, h: 960, b: 10, r: "dv", dv: 8 },
          { i: 1, k: "a", c: "eac3", ch: 6 },
          { i: 2, k: "a", c: "eac3", ch: 6 },
          { i: 3, k: "s", c: "subrip" },
          { i: 4, k: "s", c: "subrip" },
          { i: 5, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "range-DOVIWithHDR10Plus": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 1385,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main 10", l: 120, w: 1920, h: 1080, b: 10, r: "dv", dv: 8 },
          { i: 1, k: "a", c: "eac3", ch: 6 },
          { i: 2, k: "a", c: "eac3", ch: 6 },
          { i: 3, k: "s", c: "subrip" },
          { i: 4, k: "s", c: "subrip" },
          { i: 5, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "range-HDR10": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 2185,
        s: [
          { i: 0, k: "v", c: "vvc", w: 3840, h: 1608, b: 10, r: "hdr10" },
          { i: 1, k: "a", c: "eac3", ch: 6 },
          { i: 2, k: "a", c: "eac3", ch: 6 },
        ],
      },
    ],
  },
  "range-HDR10Plus": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 4946,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main 10", l: 150, w: 3840, h: 2160, b: 10, r: "hdr10" },
          { i: 1, k: "a", c: "eac3", ch: 6 },
          { i: 2, k: "a", c: "eac3", ch: 6 },
          { i: 3, k: "s", c: "subrip" },
          { i: 4, k: "s", c: "subrip" },
          { i: 5, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "subs-ass": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 498,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main", l: 120, w: 1280, h: 720, b: 8 },
          { i: 1, k: "a", c: "aac", ch: 2 },
          { i: 2, k: "s", c: "ass" },
          { i: 3, k: "s", c: "subrip" },
          { i: 4, k: "s", c: "subrip" },
        ],
      },
    ],
    subtitle: { track: 0, image: false, ass: true },
  },
  "subs-external": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 1086,
        s: [
          { i: 0, k: "v", c: "h264", p: "High", l: 31, w: 1280, h: 720, b: 8 },
          { i: 1, k: "a", c: "aac", ch: 2 },
          { i: 2, k: "a", c: "aac", ch: 2 },
          { i: 99, k: "s", c: "subrip", x: 1 },
        ],
      },
    ],
    subtitle: { track: 0, image: false, ass: false },
  },
  "subs-movtext": {
    versions: [
      {
        container: "mov,mp4,m4a,3gp,3g2,mj2",
        kbps: 998,
        s: [
          { i: 0, k: "v", c: "h264", p: "High", l: 40, w: 1280, h: 688, b: 8 },
          { i: 1, k: "a", c: "aac", ch: 2 },
          { i: 2, k: "s", c: "mov_text" },
        ],
      },
    ],
    subtitle: { track: 0, image: false, ass: false },
  },
  "tv-de-season": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 2944,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main", l: 120, w: 1920, h: 1080, b: 8 },
          { i: 1, k: "a", c: "ac3", ch: 6 },
          { i: 2, k: "a", c: "ac3", ch: 6 },
          { i: 3, k: "s", c: "ass" },
          { i: 4, k: "s", c: "ass" },
          { i: 5, k: "s", c: "ass" },
        ],
      },
    ],
  },
  "tv-en-season": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 600,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main", l: 120, w: 1280, h: 720, b: 8 },
          { i: 1, k: "a", c: "aac", ch: 2 },
          { i: 2, k: "a", c: "aac", ch: 2 },
          { i: 3, k: "s", c: "ass" },
          { i: 4, k: "s", c: "subrip" },
          { i: 5, k: "s", c: "subrip" },
        ],
      },
    ],
  },
  "tv-it-season": {
    versions: [
      {
        container: "avi",
        kbps: 1292,
        s: [
          { i: 0, k: "v", c: "mpeg4", p: "Advanced Simple Profile", l: 5, w: 576, h: 432, b: 8 },
          { i: 1, k: "a", c: "mp3", ch: 2 },
        ],
      },
    ],
  },
  "tv-specials": {
    versions: [
      {
        container: "avi",
        kbps: 1279,
        s: [
          { i: 0, k: "v", c: "mpeg4", p: "Advanced Simple Profile", l: 5, w: 576, h: 432, b: 8 },
          { i: 1, k: "a", c: "mp3", ch: 2 },
        ],
      },
    ],
  },
  "versions-same-movie": {
    versions: [
      {
        container: "matroska,webm",
        kbps: 2395,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main", l: 120, w: 1920, h: 1040, b: 8 },
          { i: 1, k: "a", c: "ac3", ch: 6 },
        ],
      },
      {
        container: "matroska,webm",
        kbps: 2395,
        s: [
          { i: 0, k: "v", c: "hevc", p: "Main", l: 120, w: 1920, h: 1040, b: 8 },
          { i: 1, k: "a", c: "ac3", ch: 6 },
        ],
      },
    ],
  },
  "x-interlaced-dvd": {
    versions: [
      {
        container: "mpeg",
        kbps: 6500,
        s: [
          { i: 0, k: "v", c: "mpeg2video", p: "Main", l: 8, w: 720, h: 576, b: 8, il: 1 },
          { i: 1, k: "a", c: "ac3", ch: 2 },
        ],
      },
    ],
  },
};
