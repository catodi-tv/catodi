// The fixture library: one entry per file. Tests import it to know what the scanner and the prober should find.
// Every title is made up; the picture is ffmpeg's testsrc2 and the sound a sine tone per audio track.

export type VideoCodec = "h264" | "hevc-hdr10" | "av1";
export type AudioCodec = "aac" | "eac3" | "opus";
export type SubKind = "srt" | "ass" | "mov_text" | "pgs";

export type Audio = {
  /** ISO 639-2/B tag; undefined = written without a language tag (containers then report "und"). */
  lang?: string;
  codec: AudioCodec;
  channels: 2 | 6;
  /** Tone frequency, so tracks are told apart by ear. */
  hz: number;
};

export type Sub = { lang: string; kind: SubKind; forced?: boolean };

export type Fixture = {
  /** Path below the output dir. */
  path: string;
  video: VideoCodec;
  /** At least 2: every subtitle cue runs from 0.5 s to 1.5 s. */
  seconds: number;
  audio: Audio[];
  subs: Sub[];
  /** Subtitle files written next to the video: `<name>.<lang>.srt`. */
  sidecars?: string[];
};

export const library: Fixture[] = [
  {
    path: "movies/Paper Lanterns (2019)/Paper Lanterns (2019).mkv",
    video: "h264",
    seconds: 2,
    audio: [
      { lang: "eng", codec: "aac", channels: 2, hz: 440 },
      { lang: "ger", codec: "aac", channels: 2, hz: 550 },
      { codec: "aac", channels: 2, hz: 660 },
    ],
    subs: [
      { lang: "eng", kind: "srt" },
      { lang: "eng", kind: "srt", forced: true },
      { lang: "ger", kind: "ass" },
      { lang: "ita", kind: "pgs" },
    ],
    sidecars: ["fre"],
  },
  {
    path: "movies/Glass Harbour (2021)/Glass Harbour (2021).mkv",
    video: "hevc-hdr10",
    seconds: 2,
    audio: [{ lang: "eng", codec: "eac3", channels: 6, hz: 440 }],
    subs: [{ lang: "eng", kind: "srt" }],
  },
  {
    path: "movies/Quiet Orbit (2023)/Quiet Orbit (2023).mkv",
    video: "av1",
    seconds: 2,
    audio: [{ lang: "ita", codec: "opus", channels: 2, hz: 440 }],
    subs: [{ lang: "ita", kind: "srt" }],
  },
  {
    path: "movies/Small Hours (2020)/Small Hours (2020).mp4",
    video: "h264",
    seconds: 2,
    audio: [
      { lang: "eng", codec: "aac", channels: 2, hz: 440 },
      { lang: "ita", codec: "aac", channels: 2, hz: 550 },
    ],
    subs: [{ lang: "eng", kind: "mov_text" }],
  },
  // Two editions of one film: same title and year, different runtime.
  {
    path: "movies/Long Night (2018)/Long Night (2018) {edition-Theatrical}.mkv",
    video: "h264",
    seconds: 2,
    audio: [{ lang: "eng", codec: "aac", channels: 2, hz: 440 }],
    subs: [],
  },
  {
    path: "movies/Long Night (2018)/Long Night (2018) {edition-Director's Cut}.mkv",
    video: "h264",
    seconds: 3,
    audio: [{ lang: "eng", codec: "aac", channels: 2, hz: 440 }],
    subs: [],
  },
  ...[1, 2].map(
    (e): Fixture => ({
      path: `tv/Harbour Lights/Season 01/Harbour Lights - S01E0${e}.mkv`,
      video: "h264",
      seconds: 2,
      audio: [{ lang: "eng", codec: "aac", channels: 2, hz: 600 + 100 * e }],
      subs: [],
    }),
  ),
];
