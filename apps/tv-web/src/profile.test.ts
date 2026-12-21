import { expect, test } from "bun:test";
import { deviceProfile, type Probe, platformOf } from "./profile.ts";

const C1_UA =
  "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Safari/537.36 WebAppManager";
const TIZEN_UA =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0) AppleWebKit/537.36 (KHTML, like Gecko) 76.0.3809.146/6.0 TV Safari/537.36";
const CHROME_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** A probe that says yes to types (or, with a codecs parameter, codecs) starting with one of `yes`. */
const probe = (ua: string, yes: string[], opts: { mse?: boolean; hdr?: boolean } = {}): Probe => {
  const has = (t: string) => {
    const m = /codecs="([^"]+)"/.exec(t);
    const what = m ? (m[1] as string) : t;
    return yes.some((y) => what.indexOf(y) === 0);
  };
  return {
    ua,
    canPlay: (t) => (has(t) ? "maybe" : ""),
    mse: opts.mse === false ? undefined : has,
    hdr: !!opts.hdr,
  };
};

test("platform and model year from the user agent", () => {
  expect(platformOf(C1_UA)).toEqual({ platform: "webos", modelYear: 2021, os: "webOS (Chromium 79)" });
  expect(platformOf(TIZEN_UA)).toEqual({ platform: "tizen", modelYear: 2021, os: "Tizen 6.0" });
  expect(platformOf(CHROME_UA)).toEqual({ platform: "web", os: "Chrome 131" });
});

test("a C1-like TV: native HLS, HEVC Main 10 with HDR and Dolby Vision 5 and 8, Dolby audio", () => {
  const p = deviceProfile(
    probe(C1_UA, [
      "application/vnd.apple.mpegurl",
      "video/mp4",
      "video/x-matroska",
      "video/mp2t",
      "avc1",
      "hvc1",
      "dvh1.05",
      "dvh1.08",
      "vp09",
      "mp4a",
      "ac-3",
      "ec-3",
      "dtsc",
    ]),
  );
  expect(p.platform).toBe("webos");
  expect(p.hls).toEqual({ native: true, mse: true, fmp4: true });
  expect(p.containers).toEqual(["mp4", "matroska", "mpegts"]);
  const hevc = p.video.filter((v) => v.codec === "hevc")[0];
  expect(hevc).toMatchObject({
    profiles: ["Main", "Main 10"],
    bitDepths: [8, 10],
    ranges: ["sdr", "hdr10", "hlg", "dv"],
    dvProfiles: [5, 8],
    interlaced: true,
  });
  expect(p.video.map((v) => v.codec)).toEqual(["h264", "hevc", "vp9"]);
  expect(p.audio.map((a) => a.codec)).toEqual(["aac", "ac3", "eac3", "dts"]);
});

test("a desktop browser without native HLS: SDR H.264 through MSE, not interlaced", () => {
  const p = deviceProfile(probe(CHROME_UA, ["video/mp4", "avc1", "mp4a", "opus", "audio/mpeg"]));
  expect(p.platform).toBe("web");
  expect(p.hls.native).toBe(false);
  expect(p.hls.mse).toBe(true);
  expect(p.video).toEqual([
    {
      codec: "h264",
      maxWidth: 3840,
      maxHeight: 2160,
      profiles: ["Constrained Baseline", "Baseline", "Main", "High"],
      maxLevel: 51,
      bitDepths: [8],
      ranges: ["sdr"],
      dvProfiles: undefined,
      interlaced: false,
    },
  ]);
  expect(p.audio.map((a) => a.codec)).toEqual(["aac", "opus", "mp3"]);
});

test("a browser shows HDR only when the media query says so", () => {
  const yes = ["video/mp4", "hvc1", "vp09"];
  const sdr = deviceProfile(probe(CHROME_UA, yes));
  const hdr = deviceProfile(probe(CHROME_UA, yes, { hdr: true }));
  expect(sdr.video.map((v) => v.ranges)).toEqual([["sdr"], ["sdr"]]);
  expect(hdr.video.map((v) => v.ranges)).toEqual([
    ["sdr", "hdr10", "hlg"],
    ["sdr", "hdr10", "hlg"],
  ]);
});

test("no MediaSource: mse false, canPlayType alone decides", () => {
  const p = deviceProfile(probe(TIZEN_UA, ["application/vnd.apple.mpegurl", "avc1"], { mse: false }));
  expect(p.hls).toEqual({ native: true, mse: false, fmp4: true });
  expect(p.video.map((v) => v.codec)).toEqual(["h264"]);
});
