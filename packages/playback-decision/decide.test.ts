import { describe, expect, test } from "bun:test";
import { strings } from "@catodi/i18n";
import { CLASSES, type Fixture, type S } from "./classes.fixture.ts";
import { dvBase } from "./decide.ts";
import {
  type Decision,
  type DeviceProfile,
  decide,
  type Limits,
  qualitySteps,
  ReasonCode,
  type VersionInput,
} from "./index.ts";
import { applyQuirks } from "./quirks.ts";
import { REFERENCE, type ReferenceName, reference } from "./reference.ts";

const stream = (s: S): VersionInput["streams"][number] => ({
  index: s.i,
  kind: s.k === "v" ? "video" : s.k === "a" ? "audio" : "subtitle",
  codec: s.c,
  profile: s.p ?? null,
  level: s.l ?? null,
  width: s.w ?? null,
  height: s.h ?? null,
  bitDepth: s.b ?? null,
  hdr: s.r ?? null,
  dvProfile: s.dv ?? null,
  channels: s.ch ?? null,
  interlaced: s.il === 1,
  external: s.x === 1,
});
const versions = (f: Fixture): VersionInput[] =>
  f.versions.map((v, n) => ({ id: `mf_${n}`, container: v.container, bitrateKbps: v.kbps, streams: v.s.map(stream) }));

/** A household with an NVENC worker that passed every self-test case. */
const FULL: Limits = {
  encode: ["h264", "hevc", "av1"],
  tonemap: ["hdr10", "hlg", "dv"],
  dv5: true,
  subtitle: null,
  audioTrack: 0,
};
const limitsFor = (f: Fixture, base = FULL): Limits => ({ ...base, subtitle: f.subtitle ?? null });
const short = (d: Decision) =>
  `${d.mode}${d.reasons.length ? ` (${d.reasons.map((r) => r.code).join(", ")})` : ""}${
    d.target && "codec" in d.target.video
      ? ` → ${d.target.video.codec} ${d.target.video.height}p${d.target.video.tonemap ? " tonemap" : ""}${
          d.target.video.deinterlace ? " deinterlace" : ""
        }${d.target.burnIn ? " burn-in" : ""}`
      : ""
  }`;
const NAMES = Object.keys(REFERENCE) as ReferenceName[];

describe("every test-media class on every reference device", () => {
  // The whole table, read and checked by hand once; any change in a decision shows up in the snapshot diff.
  for (const [cls, f] of Object.entries(CLASSES))
    test(cls, () => {
      const row = Object.fromEntries(NAMES.map((n) => [n, short(decide(versions(f), reference(n), limitsFor(f)))]));
      expect(row).toMatchSnapshot();
    });

  test("every decision is schema-valid and every class plays somewhere except the ISO", () => {
    for (const [cls, f] of Object.entries(CLASSES)) {
      const modes = NAMES.map((n) => decide(versions(f), reference(n), limitsFor(f)).mode);
      if (cls === "container-ts") continue;
      expect(modes.some((m) => m !== "unsupported")).toBe(true);
    }
  });
});

const one = (cls: string, device: ReferenceName | DeviceProfile, limits?: Partial<Limits>) => {
  const f = CLASSES[cls];
  if (!f) throw new Error(cls);
  return decide(versions(f), typeof device === "string" ? reference(device) : device, { ...limitsFor(f), ...limits });
};
const codes = (d: Decision) => d.reasons.map((r) => r.code);

describe("rules", () => {
  test("an H.264 MP4 plays directly everywhere", () => {
    for (const n of NAMES) expect(one("movie-en-h264", n).mode).toBe("direct-play");
  });

  test("PLAY-6: a profile without containers streams what would play directly (the TV's retry after a media error)", () => {
    for (const n of NAMES) {
      const d = one("movie-en-h264", { ...reference(n), containers: [] });
      expect(d.mode).toBe("direct-stream");
      expect(d.target?.video).toEqual({ copy: true });
    }
  });

  test("loadFailed: a file or copied stream the player refused on load is converted, with the reason", () => {
    for (const n of NAMES) {
      const d = one("movie-en-h264", { ...reference(n), loadFailed: true });
      expect(d.mode).toBe("transcode");
      expect(codes(d)).toContain("load-failed");
    }
  });

  test("TrueHD on the C1 is a quirk: the video is copied and the sound becomes E-AC-3 5.1", () => {
    const d = one("audio-truehd", "c1");
    expect(d.mode).toBe("direct-stream");
    expect(d.reasons).toEqual([
      { code: "quirk", params: { quirk: "webos6-no-truehd" } },
      { code: "audio-codec", params: { codec: "truehd" } },
    ]);
    expect(d.target).toEqual({
      video: { copy: true },
      audio: { track: 0, codec: "eac3", channels: 6, bitrateKbps: 640 },
      segmentType: "fmp4",
    });
  });

  test("C1-4: DTS 5.1 in MKV never plays directly on the C1 (measured silent there)", () => {
    const d = one("codec-mpeg2video", "c1"); // MPEG-2 video with a DTS 5.1 track
    expect(d.mode).not.toBe("direct-play");
    expect(d.reasons[0]).toEqual({ code: "quirk", params: { quirk: "webos6-no-dts" } });
  });

  test("Matroska on Safari is repackaged with the AAC sound copied", () => {
    const d = one("tv-en-season", "safari");
    expect(d.mode).toBe("direct-stream");
    expect(codes(d)).toEqual(["container"]);
    expect(d.target?.audio).toEqual({ track: 0, copy: true });
  });

  test("Dolby Vision 5 tone-maps where the device lacks it, and is unsupported without a DV 5 worker", () => {
    expect(one("range-DOVI", "c1").mode).toBe("direct-play");
    const d = one("range-DOVI", "tizen");
    expect(d.mode).toBe("transcode");
    expect(codes(d)).toContain("dv-profile");
    expect(d.target?.video).toMatchObject({ tonemap: true });
    const none = one("range-DOVI", "tizen", { dv5: false });
    expect(none.mode).toBe("unsupported");
    // Nothing is converted then, so the reason that says so is left out.
    expect(codes(none)).not.toContain("dv-profile");
    expect(none.reasons.at(-1)).toEqual({ code: "dv5-no-worker", params: {} });
  });

  test("Dolby Vision 8 plays its HDR10 base on an HDR10 screen without DV", () => {
    expect(one("range-DOVIWithHDR10", "tizen").mode).toBe("direct-play");
  });

  test("HDR10 on an SDR-only device is tone-mapped", () => {
    const d = one("range-HDR10Plus", "firefox");
    expect(d.mode).toBe("transcode");
    expect(codes(d)).toEqual(["container", "video-codec", "video-range", "audio-codec"]);
    expect(d.target?.video).toMatchObject({ codec: "h264", tonemap: true });
  });

  test("a Quality cap (W12.0) re-encodes a taller picture at the cap and leaves a smaller one alone", () => {
    const f = structuredClone(CLASSES["anime-absolute"] as Fixture);
    const v = f.versions[0]?.s[0];
    if (v) Object.assign(v, { w: 1920, h: 1080 });
    const at = (maxHeight?: number) => decide(versions(f), { ...reference("c1"), maxHeight }, limitsFor(f));
    expect(at().mode).toBe("direct-play");
    const d = at(720);
    expect(d.mode).toBe("transcode");
    expect(d.reasons[0]).toEqual({ code: "quality-cap", params: { width: 1920, height: 1080, max: 720 } });
    expect(d.target?.video).toMatchObject({ height: 720, bitrateKbps: 4000 });
    // Original: a cap at the file's own class changes nothing.
    expect(at(1080).mode).toBe("direct-play");
    // A cap is a class box: a scope 1920 × 800 is 1080p (Original plays it as is), 720p fits 1280 × 720 (APP-63).
    if (v) Object.assign(v, { w: 1920, h: 800 });
    expect(at(1080).mode).toBe("direct-play");
    expect(at(720).target?.video).toMatchObject({ width: 1278, height: 532 });
    // Steps below the source, with their H.264 rates; Original plays the own class, so it is no step.
    const c1 = reference("c1");
    expect(qualitySteps(3840, 2160, true, c1)).toEqual([
      { height: 1080, bitrateKbps: 8000 },
      { height: 720, bitrateKbps: 4000 },
      { height: 480, bitrateKbps: 2000 },
    ]);
    expect(qualitySteps(1280, 720, true, c1).map((x) => x.height)).toEqual([480]);
    // A scope film's steps are the classes below its own: 1920 × 800 is 1080p, so 720 and 480 (APP-63).
    expect(qualitySteps(1920, 800, true, c1).map((x) => x.height)).toEqual([720, 480]);
    expect(qualitySteps(3840, 1604, true, c1).map((x) => x.height)).toEqual([1080, 720, 480]);
  });

  test("an image subtitle is burned in", () => {
    const d = one("codec-vc1", "c1");
    expect(d.mode).toBe("transcode");
    expect(codes(d)).toEqual(["audio-codec", "subtitle-burn-in"]); // TrueHD too; without the quirk it still burns in
    expect(d.target?.burnIn).toEqual({ track: 0, image: true });
  });

  test("ASS on a player that cannot draw it becomes WebVTT: no new stream", () => {
    expect(one("subs-ass", "c1").mode).toBe("direct-play");
  });

  test("a text subtitle on a player without WebVTT is burned in", () => {
    const d = one("subs-movtext", { ...reference("c1"), webvtt: false });
    expect(d.target?.burnIn).toEqual({ track: 0, image: false });
  });

  test("interlaced video is deinterlaced on a browser and plays on a TV", () => {
    expect(one("x-interlaced-dvd", "c1").mode).toBe("direct-play");
    const d = one("x-interlaced-dvd", "chrome");
    expect(d.target?.video).toMatchObject({ codec: "h264", deinterlace: true, width: 720, height: 576 });
  });

  test("4K goes out as HEVC when the device and a worker take it, else H.264", () => {
    const hevc = one("4k-sdr", {
      ...reference("chrome"),
      video: reference("chrome")
        .video.filter((v) => v.codec === "hevc" || v.codec === "h264")
        .map((v) => ({ ...v, maxLevel: 150 })),
    });
    expect(hevc.target?.video).toMatchObject({ codec: "hevc", width: 3840, height: 2160 });
    const h264 = one("4k-sdr", "firefox", { encode: ["h264"] });
    expect(h264.target?.video).toMatchObject({ codec: "h264", height: 2160 });
  });

  test("no encoder means unsupported with need encoder", () => {
    const d = one("codec-msmpeg4v3", "chrome", { encode: [] });
    expect(d.mode).toBe("unsupported");
    expect(d.reasons.at(-1)).toEqual({ code: "no-worker", params: { need: "encoder" } });
  });

  test("a device without HLS gets direct play or nothing", () => {
    const noHls = { ...reference("chrome"), hls: { native: false, mse: false, fmp4: true } };
    expect(one("movie-en-h264", noHls).mode).toBe("direct-play");
    const d = one("tv-en-season", noHls);
    expect(d.mode).toBe("unsupported");
    expect(codes(d)[0]).toBe("hls-unavailable");
  });

  test("TS segments when fMP4 fails: H.264 only, HEVC is transcoded", () => {
    const ts = { ...reference("safari"), hls: { native: true, mse: false, fmp4: false } };
    const h264 = one("movie-de-h264", ts);
    expect(h264.target).toMatchObject({ video: { copy: true }, segmentType: "ts" });
    expect(one("tv-en-season", ts).target?.video).toMatchObject({ codec: "h264" });
  });

  test("VP9 and AV1 are copied into HLS only for an MSE-only player; a native player gets them transcoded", () => {
    for (const cls of ["codec-vp9", "codec-av1"]) {
      expect(one(cls, reference("c1")).mode).toBe("transcode");
      const mse = { ...reference("chrome"), containers: ["mp4"] };
      expect(one(cls, mse).target).toMatchObject({ video: { copy: true }, segmentType: "fmp4" });
    }
  });

  describe("bandwidth", () => {
    test("a file over 80 % of the bandwidth is fitted to it", () => {
      const d = one("movie-de-h264", "iphone"); // 13.3 Mb/s Matroska on 12 Mb/s cellular
      expect(d.mode).toBe("transcode");
      expect(codes(d)).toContain("bitrate");
      const v = d.target?.video;
      expect(v && "codec" in v && v.bitrateKbps + 640).toBeLessThanOrEqual(9600);
    });

    test("when the sound is what pushes it over, only the sound is swapped", () => {
      const slow = { ...reference("androidTv"), bandwidthKbps: 8000 }; // budget 6400
      const d = one("audio-truehd", slow); // 8.1 Mb/s with ~4 Mb/s of TrueHD
      expect(d.mode).toBe("direct-stream");
      expect(d.target?.audio).toEqual({ track: 0, codec: "aac", channels: 2, bitrateKbps: 192 });
    });

    test("a thin line steps down the ladder", () => {
      const d = one("movie-en-hevc-sdr", { ...reference("firefox"), bandwidthKbps: 2000 }); // 1600 less 384 for the copied 5.1 AAC
      expect(d.target?.video).toMatchObject({ codec: "h264", height: 360 });
    });
  });

  test("two equal versions: the one that plays more directly wins", () => {
    const [a, b] = versions(CLASSES["versions-same-movie"] as Fixture);
    if (!a || !b) throw new Error("fixture");
    const mp4 = { ...b, id: "mf_mp4", container: "mov,mp4,m4a,3gp,3g2,mj2" };
    const d = decide([a, mp4], reference("safari"), FULL);
    expect(d).toMatchObject({ mode: "direct-play", versionId: "mf_mp4" });
  });

  test("the better version wins even when a worse one plays more directly", () => {
    const [uhd] = versions(CLASSES["4k-sdr"] as Fixture);
    const [hd] = versions(CLASSES["movie-en-h264"] as Fixture);
    if (!uhd || !hd) throw new Error("fixture");
    expect(decide([uhd, hd], reference("firefox"), FULL).versionId).toBe(uhd.id);
  });

  test("no versions is unsupported with no version", () => {
    expect(decide([], reference("c1"), FULL)).toEqual({ mode: "unsupported", versionId: null, reasons: [] });
  });
});

describe("audio track", () => {
  // The Road to El Dorado on the C1 (27 Nov): Greek E-AC-3 first and default, English second. Played directly, the
  // TV's <video> played the Greek track while the menu showed English.
  const film = (defaultIndex: number): VersionInput[] => [
    {
      id: "mf_0",
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      bitrateKbps: 8000,
      streams: [
        { ...stream({ i: 0, k: "v", c: "h264", p: "High", l: 41, w: 1920, h: 1080, b: 8 }) },
        { ...stream({ i: 1, k: "a", c: "eac3", ch: 6 }), language: "el", default: defaultIndex === 1 },
        { ...stream({ i: 2, k: "a", c: "eac3", ch: 6 }), language: "en", default: defaultIndex === 2 },
      ],
    },
  ];

  test("the track the file plays on its own plays directly", () => {
    expect(decide(film(1), reference("c1"), FULL).mode).toBe("direct-play");
    expect(decide(film(2), reference("c1"), { ...FULL, audioTrack: 1 }).mode).toBe("direct-play");
  });

  test("another track is streamed alone, copied when the device decodes it", () => {
    const d = decide(film(1), reference("c1"), { ...FULL, audioTrack: 1 });
    expect(d.mode).toBe("direct-stream");
    expect(d.reasons).toEqual([{ code: "audio-track", params: { language: "en" } }]);
    expect(d.target?.audio).toEqual({ track: 1, copy: true });
    // No default flag anywhere: players take the first track.
    expect(decide(film(0), reference("c1"), { ...FULL, audioTrack: 1 }).mode).toBe("direct-stream");
    expect(decide(film(0), reference("c1"), FULL).mode).toBe("direct-play");
  });
});

describe("quirks", () => {
  test("the C1 loses TrueHD, Opus and FLAC and has its HEVC capped at level 5.1", () => {
    const { profile, quirks } = applyQuirks(reference("c1"));
    expect(quirks).toContain("webos6-no-truehd");
    expect(profile.audio.map((a) => a.codec)).not.toContain("truehd");
    expect(profile.video.find((v) => v.codec === "hevc")?.maxLevel).toBe(153);
  });

  test("a quirk is named only when it changed the answer", () => {
    expect(codes(one("subs-ass", "c1"))).toEqual([]); // direct play: nothing named
    expect(codes(one("codec-vc1", "c1"))).not.toContain("quirk"); // burn-in, the quirks did not matter
    // DTS alone (a second track never plays directly, see "audio track"): the Tizen quirk loses the direct play.
    const dts = versions(CLASSES["audio-dts"] as Fixture).map((v) => ({
      ...v,
      streams: v.streams.filter((s) => s.index !== 1),
    }));
    expect(codes(decide(dts, reference("tizen"), FULL))[0]).toBe("quirk");
  });

  test("other platforms and years are untouched", () => {
    expect(applyQuirks(reference("chrome")).quirks).toEqual([]);
    expect(applyQuirks({ ...reference("c1"), modelYear: 2023 }).quirks).toEqual([]);
  });
});

describe("W4.0", () => {
  test("only CPU workers: a 4K source is encoded at 1080p H.264, not 4K HEVC", () => {
    const full = one("4k-sdr", "chrome");
    expect(full.target?.video).toMatchObject({ codec: "hevc", height: 2160 });
    const cpu = one("4k-sdr", "chrome", { maxHeight: 1080 });
    expect(cpu.mode).toBe("transcode");
    expect(cpu.target?.video).toMatchObject({ codec: "h264", width: 1920, height: 1080 });
  });

  test("a copied video needs the keyframe index; without it the video is encoded", () => {
    const f = CLASSES["movie-en-hevc-sdr"] as Fixture;
    expect(decide(versions(f), reference("chrome"), limitsFor(f)).mode).toBe("direct-stream");
    const none = versions(f).map((v) => ({ ...v, keyframes: false }));
    expect(decide(none, reference("chrome"), limitsFor(f)).mode).toBe("transcode");
  });

  test("the sound of an AVI is always encoded, also when only the container changes", () => {
    const d = one("codec-msmpeg4v3", "c1");
    expect(d.mode).not.toBe("direct-play");
    expect(d.target?.audio).toMatchObject({ codec: "aac" });
  });
});

describe("reason texts", () => {
  test("every reason code has a text in de, it and en whose placeholders it fills", () => {
    const seen = new Map<string, Set<string>>();
    for (const f of Object.values(CLASSES))
      for (const n of NAMES)
        for (const r of decide(versions(f), reference(n), limitsFor(f)).reasons)
          seen.set(r.code, new Set([...(seen.get(r.code) ?? []), ...Object.keys(r.params)]));
    for (const code of ReasonCode.options)
      for (const lang of ["en", "de", "it"] as const) {
        const text = (strings[lang] as Record<string, string>)[`playback.reason.${code}`];
        expect(text, `${lang} ${code}`).toBeTruthy();
        for (const [, p] of text?.matchAll(/{{(\w+)}}/g) ?? [])
          if (seen.has(code)) expect(seen.get(code)?.has(p ?? ""), `${code} fills ${p}`).toBe(true);
      }
  });
});

describe("a common anime file on the C1 with a CPU worker (W9b.1)", () => {
  // HEVC Main 10 1080p, Opus ja (default) + en, a default PGS track, Matroska ([Judas] release, 1248 kbps).
  const anime: VersionInput[] = [
    {
      id: "mf_anime",
      container: "matroska,webm",
      bitrateKbps: 1248,
      keyframes: true,
      streams: [
        stream({ i: 0, k: "v", c: "hevc", p: "Main 10", l: 120, w: 1920, h: 1080, b: 10 }),
        stream({ i: 1, k: "a", c: "opus", ch: 2 }),
        stream({ i: 2, k: "a", c: "opus", ch: 2 }),
        stream({ i: 3, k: "s", c: "hdmv_pgs_subtitle" }),
      ],
    },
  ];
  const cpu: Limits = { encode: ["h264"], tonemap: [], dv5: false, maxHeight: 1080, subtitle: null, audioTrack: 1 };

  test("English sound, no subtitle: the video is copied, the Opus track becomes AAC", () => {
    const d = decide(anime, reference("c1"), cpu);
    expect(d.mode).toBe("direct-stream");
    expect(d.target).toEqual({
      video: { copy: true },
      audio: { track: 1, codec: "aac", channels: 2, bitrateKbps: 192 },
      segmentType: "fmp4",
    });
  });

  test("with the PGS track: an 8-bit H.264 encode at 1080p with the track burned in", () => {
    const d = decide(anime, reference("c1"), { ...cpu, subtitle: { track: 0, image: true, ass: false } });
    expect(d.mode).toBe("transcode");
    expect(d.target).toMatchObject({
      video: { codec: "h264", width: 1920, height: 1080, tonemap: false, deinterlace: false },
      audio: { track: 1, codec: "aac", channels: 2 },
      burnIn: { track: 0, image: true },
    });
  });
});

/** One file: an HEVC video and an AAC stereo sound, plus whatever `video` overrides. */
const file = (video: Partial<VersionInput["streams"][number]>, more: Partial<VersionInput> = {}): VersionInput[] => [
  {
    id: "mf_x",
    container: "matroska,webm",
    bitrateKbps: 30000,
    streams: [
      {
        index: 0,
        kind: "video",
        codec: "hevc",
        profile: "Main 10",
        level: 153,
        width: 3840,
        height: 2160,
        bitDepth: 10,
        hdr: "hdr10",
        dvProfile: null,
        channels: null,
        external: false,
        ...video,
      },
      { ...STEREO },
    ],
    ...more,
  },
];
const STEREO: VersionInput["streams"][number] = {
  index: 1,
  kind: "audio",
  codec: "aac",
  width: null,
  height: null,
  bitDepth: null,
  hdr: null,
  dvProfile: null,
  channels: 2,
  external: false,
};
const HDR: Limits = { ...FULL, hdr: true };

describe("the source's class as a Quality step (owner, 7 Dec)", () => {
  // A letterboxed 4K picture no device plays as it is: converted whatever the cap.
  const scope = () =>
    file({ codec: "mpeg2video", profile: null, level: null, width: 3840, height: 1606, hdr: null, bitDepth: 8 });
  const capped = (d: DeviceProfile): DeviceProfile => ({
    ...d,
    video: d.video.map((x) => ({ ...x, maxWidth: Math.min(x.maxWidth, 1920), maxHeight: Math.min(x.maxHeight, 1080) })),
  });

  test("a converted file offers its own class when the device decodes it, an A10-like 1080 device not", () => {
    expect(qualitySteps(3840, 1606, false, reference("c1")).map((x) => x.height)).toEqual([2160, 1080, 720, 480]);
    expect(qualitySteps(3840, 1606, false, reference("c1"))[0]).toEqual({ height: 2160, bitrateKbps: 20000 });
    expect(qualitySteps(3840, 1606, false, capped(reference("iphone"))).map((x) => x.height)).toEqual([1080, 720, 480]);
    // CPU workers only (1080 in real time): no 4K step even on a 4K device; Original still plays as it is.
    expect(qualitySteps(3840, 1606, false, reference("c1"), 1080).map((x) => x.height)).toEqual([1080, 720, 480]);
    expect(qualitySteps(3840, 2160, true, reference("c1"), 1080).map((x) => x.height)).toEqual([1080, 720, 480]);
  });

  test("picking that step converts at the source's class: no quality-cap reason, the picture's own size", () => {
    const d = decide(scope(), { ...reference("c1"), maxHeight: 2160 }, FULL);
    expect(d.mode).toBe("transcode");
    expect(codes(d)).not.toContain("quality-cap");
    expect(d.target?.video).toMatchObject({ width: 3840, height: 1606 });
  });
});
const slow = (d: DeviceProfile) => ({ ...d, bandwidthKbps: 10000 });

describe("PLAY-9: HDR stays HDR when the device shows it and a worker encodes 10-bit HEVC", () => {
  test("an HDR10 film over the bandwidth on the C1: 10-bit HEVC HDR10, no tone map", () => {
    const d = decide(file({}), slow(reference("c1")), HDR);
    expect(d.mode).toBe("transcode");
    expect(d.target?.video).toMatchObject({ codec: "hevc", tonemap: false, hdr: "hdr10" });
  });

  test("HLG stays HLG; HDR10+ keeps its HDR10 base; DV 8.1 its HDR10 base", () => {
    expect(decide(file({ hdr: "hlg" }), slow(reference("c1")), HDR).target?.video).toMatchObject({ hdr: "hlg" });
    expect(decide(file({ hdr: "hdr10plus" }), slow(reference("tizen")), HDR).target?.video).toMatchObject({
      hdr: "hdr10",
      tonemap: false,
    });
    const dv81 = file({ hdr: "dv", dvProfile: 8, dvCompat: 1 });
    expect(decide(dv81, slow(reference("c1")), HDR).target?.video).toMatchObject({ hdr: "hdr10", tonemap: false });
  });

  test("without a worker that keeps HDR, or on an SDR device, it is tone-mapped as before", () => {
    expect(decide(file({}), slow(reference("c1")), FULL).target?.video).toMatchObject({ tonemap: true });
    expect(decide(file({}), slow(reference("c1")), FULL).target?.video).not.toHaveProperty("hdr");
    expect(decide(file({}), reference("firefox"), HDR).target?.video).toMatchObject({ tonemap: true });
    // Chrome shows HDR10 but not HLG.
    expect(decide(file({}), slow(reference("chrome")), HDR).target?.video).toMatchObject({ hdr: "hdr10" });
    expect(decide(file({ hdr: "hlg" }), slow(reference("chrome")), HDR).target?.video).toMatchObject({ tonemap: true });
  });

  test("no HEVC Main 10 on the device, no HEVC encoder, or TS segments: tone-mapped", () => {
    const c1 = reference("c1");
    const no10 = { ...c1, video: c1.video.map((v) => (v.codec === "hevc" ? { ...v, bitDepths: [8] } : v)) };
    expect(decide(file({}), slow(no10), HDR).target?.video).toMatchObject({ tonemap: true });
    const h264only = { ...HDR, encode: ["h264"] as Limits["encode"] };
    expect(decide(file({}), slow(c1), h264only).target?.video).toMatchObject({ codec: "h264", tonemap: true });
    const ts = { ...c1, hls: { ...c1.hls, fmp4: false } };
    expect(decide(file({}), slow(ts), HDR).target?.video).toMatchObject({ codec: "h264", tonemap: true });
  });

  test("a burned-in subtitle (SDR white would be the screen's peak) tone-maps instead of keeping HDR", () => {
    const [f] = file({});
    const pgs = { ...STEREO, index: 2, kind: "subtitle" as const, codec: "hdmv_pgs_subtitle", channels: null };
    const withSub = [{ ...(f as VersionInput), streams: [...(f as VersionInput).streams, pgs] }];
    const burn = { ...HDR, subtitle: { track: 0, image: true, ass: false } };
    const d = decide(withSub, slow(reference("c1")), burn);
    expect(d.target?.video).toMatchObject({ tonemap: true });
    expect(d.target?.video).not.toHaveProperty("hdr");
    expect(d.target?.burnIn).toMatchObject({ track: 0, image: true });
  });

  test("DV 5 has no base to keep: tone-mapped with its RPU", () => {
    const dv5 = file({ hdr: "dv", dvProfile: 5 });
    expect(decide(dv5, slow(reference("chrome")), HDR).target?.video).toMatchObject({ tonemap: true });
    // Never above 1080p: an integrated GPU converts it to 4K at 0.6x. HLG neither, unless it stays HLG.
    const uhd = { width: 3840, height: 2160 };
    const made = (d: DeviceProfile, hdr: Parameters<typeof file>[0]) =>
      decide(file({ ...uhd, ...hdr }, { bitrateKbps: 60000 }), { ...d, bandwidthKbps: 40000 }, HDR).target?.video;
    expect(made(reference("tizen"), { hdr: "dv", dvProfile: 5 })).toMatchObject({ tonemap: true, height: 1080 });
    expect(made(reference("chrome"), { hdr: "hlg" })).toMatchObject({ tonemap: true, height: 1080 });
    expect(made(reference("c1"), { hdr: "hlg" })).toMatchObject({ hdr: "hlg", height: 2160 });
  });
});

describe("PLAY-10: Dolby Vision 8.4 is an HLG base, 8.1 an HDR10 one", () => {
  const dv = (dvCompat: number) => file({ hdr: "dv", dvProfile: 8, dvCompat });
  test("on a device without DV the base decides the range and the tone map", () => {
    const hdr10Only = { ...reference("chrome") };
    const d84 = decide(dv(4), hdr10Only, FULL);
    // The reason names the file's own range (APP-63: a DV title read "cannot show hdr10").
    expect(d84.reasons).toContainEqual({ code: "video-range", params: { range: "dv" } });
    expect(decide(dv(4), hdr10Only, { ...FULL, tonemap: ["hdr10"] })).toMatchObject({
      mode: "unsupported",
      reasons: expect.arrayContaining([{ code: "no-worker", params: { need: "tonemap-hlg" } }]),
    });
    // Chrome shows HDR10, so the 8.1 base needs nothing but the remux.
    const d81 = decide(dv(1), hdr10Only, { ...FULL, tonemap: ["hdr10"] });
    expect(d81).toMatchObject({ mode: "direct-stream", target: { video: { copy: true } } });
    expect(codes(d81)).not.toContain("video-range");
  });

  test("an 8.4 file the device plays as DV is tone-mapped as HLG when it is transcoded anyway", () => {
    expect(decide(dv(4), slow(reference("c1")), { ...FULL, tonemap: ["hdr10"] })).toMatchObject({
      mode: "unsupported",
      reasons: expect.arrayContaining([{ code: "no-worker", params: { need: "tonemap-hlg" } }]),
    });
  });

  test("8.2 has an SDR base: no tone map at all; an unknown id stays HDR10", () => {
    expect(decide(dv(2), slow(reference("firefox")), FULL).target?.video).toMatchObject({ tonemap: false });
    const unknown = file({ hdr: "dv", dvProfile: 8 });
    expect(decide(unknown, reference("firefox"), FULL).reasons).toContainEqual({
      code: "video-range",
      params: { range: "dv" },
    });
  });

  test("AV1's profile 10 has an HDR10 base too (10.1), only 10.0 has none", () => {
    const base = (dvCompat?: number) => dvBase({ dvProfile: 10, ...(dvCompat === undefined ? {} : { dvCompat }) });
    expect([base(1), base(4), base(), base(0)]).toEqual(["hdr10", "hlg", "hdr10", undefined]);
  });
});

describe("PLAY-11: per-container vendor limits", () => {
  const sdr = { hdr: "sdr" as const, profile: "Main", bitDepth: 8, width: 1920, height: 1080, level: 120 };
  test("webOS 6: VP9 only in Matroska", () => {
    const vp9 = (container: string) =>
      file({ ...sdr, codec: "vp9", profile: "Profile 0", level: null }, { container, bitrateKbps: 8000 });
    expect(decide(vp9("matroska,webm"), reference("c1"), FULL).mode).toBe("direct-play");
    expect(decide(vp9("mov,mp4,m4a,3gp,3g2,mj2"), reference("c1"), FULL).reasons[0]?.params).toEqual({
      quirk: "webos6-vp9-mkv-only",
    });
  });

  test("Samsung 2021: HEVC only in MKV, MP4 and TS, so an HEVC AVI is remuxed", () => {
    const avi = file(sdr, { container: "avi", bitrateKbps: 8000 });
    const d = decide(avi, reference("tizen"), FULL);
    expect(d.mode).toBe("direct-stream");
    expect(d.reasons[0]?.params).toEqual({ quirk: "tizen2021-hevc-containers" });
    expect(decide(file(sdr, { bitrateKbps: 8000 }), reference("tizen"), FULL).mode).toBe("direct-play");
  });

  test("Apple: an hev1 MP4 is remuxed (the HLS writes hvc1), an hvc1 one plays directly; level 5.1 at most", () => {
    const mp4 = (codecTag: string) =>
      file({ ...sdr, codecTag }, { container: "mov,mp4,m4a,3gp,3g2,mj2", bitrateKbps: 8000 });
    expect(decide(mp4("hvc1"), reference("safari"), FULL).mode).toBe("direct-play");
    const d = decide(mp4("hev1"), reference("iphone"), { ...FULL, audioTrack: 0 });
    expect(d.mode).toBe("direct-stream");
    expect(d.reasons[0]?.params).toEqual({ quirk: "apple-hevc-hvc1" });
    expect(decide(mp4("hev1"), reference("chrome"), FULL).reasons.map((r) => r.code)).not.toContain("quirk");
    const hi = file({ ...sdr, codecTag: "hvc1", level: 156 }, { container: "mov,mp4,m4a,3gp,3g2,mj2" });
    expect(applyQuirks(reference("safari")).quirks).toContain("apple-hevc-level-5.1");
    expect(codes(decide(hi, reference("safari"), FULL))).toContain("video-level");
  });
});
