// Chromecast (W6.12): the state the cast button follows, the load request for HLS and direct play, and the remote
// player against a fake of the Cast SDK (the parts Google's reference names). A real receiver is checked later.
import { expect, test } from "bun:test";
import { type CastMedia, castLoad, castMedia, castState, type RemoteState } from "./cast.ts";
import type { Session } from "./player.ts";

const session = (o: Partial<Session> = {}): Session => ({
  id: "ps_01kav9ft00b9d5mpjtb9d5mpjt",
  itemId: "it_0123456789abcdef",
  copyId: "cp_0123456789abcdef",
  versionId: "mf_0123456789abcdef",
  mode: "transcode",
  reasons: [],
  url: "/s/tok/hls/jb_1/master.m3u8",
  startMs: 120_000,
  durationMs: 7_200_000,
  audio: [],
  subtitles: [
    {
      index: 3,
      language: "de",
      title: null,
      forced: false,
      hearingImpaired: false,
      image: false,
      url: "/s/t/sub/mf/sub_0.vtt",
      selected: true,
    },
    {
      index: 4,
      language: "de",
      title: null,
      forced: true,
      hearingImpaired: false,
      image: true,
      url: null,
      selected: false,
    },
    {
      index: 5,
      language: null,
      title: "Kommentar",
      forced: false,
      hearingImpaired: false,
      image: false,
      url: "/s/t/sub/mf/sub_2.vtt",
      selected: false,
    },
    {
      index: 6,
      language: "it",
      title: null,
      forced: false,
      hearingImpaired: false,
      image: false,
      url: null,
      selected: false,
    },
  ],
  markers: [],
  chapters: [],
  trickplay: null,
  audioOffsetMs: 0,
  quality: {
    width: 1920,
    height: 1080,
    bitrateKbps: 8000,
    cap: null,
    sourceWidth: 1920,
    sourceHeight: 1080,
    original: true,
    steps: [{ height: 720, bitrateKbps: 4000 }],
  },
  heartbeatS: 10,
  ...o,
});
const lang = (c: string | null) => (c ? ({ de: "Deutsch", it: "Italiano" }[c] ?? c) : "Unbekannte Sprache");

test("the button follows the SDK state: hidden without a receiver, shown once one is found", () => {
  expect(castState("NO_DEVICES_AVAILABLE")).toBe("none");
  expect(castState("NOT_CONNECTED")).toBe("available");
  expect(castState("CONNECTING")).toBe("connecting");
  expect(castState("CONNECTED")).toBe("connected");
  expect(castState(undefined)).toBe("none");
  expect(castState("SOMETHING_NEW")).toBe("none");
});

test("HLS: absolute URL, fMP4, position and the extracted text subtitles with the chosen one on", () => {
  const m = castMedia(session(), "http://catodi.local:7787", "Das Boot", lang);
  expect(m).toMatchObject({
    url: "http://catodi.local:7787/s/tok/hls/jb_1/master.m3u8",
    contentType: "application/x-mpegurl",
    hls: true,
    durationS: 7200,
    startS: 120,
  });
  // The image track and the not-yet-extracted one are left out; an untagged track is "und" with its title.
  expect(m.tracks).toEqual([
    { id: 4, url: "http://catodi.local:7787/s/t/sub/mf/sub_0.vtt", language: "de", name: "Deutsch" },
    { id: 6, url: "http://catodi.local:7787/s/t/sub/mf/sub_2.vtt", language: "und", name: "Kommentar" },
  ]);
  expect(m.activeTrackIds).toEqual([4]);
  // Without a title either, the TV names it in words: "und" is only the receiver's code.
  const bare = session();
  for (const x of bare.subtitles) x.title = null;
  expect(castMedia(bare, "http://h", "Das Boot", lang).tracks.map((x) => x.name)).toEqual([
    "Deutsch",
    "Unbekannte Sprache",
  ]);
});

test("direct play: the MP4 itself, no subtitles chosen, unknown length", () => {
  const m = castMedia(
    session({ mode: "direct-play", url: "/s/tok/v/ps_1", durationMs: null, startMs: 0, subtitles: [] }),
    "https://catodi.example",
    "Ein sehr langer deutscher Filmtitel, der nie abgeschnitten wird",
    lang,
  );
  expect(m).toMatchObject({ url: "https://catodi.example/s/tok/v/ps_1", contentType: "video/mp4", hls: false });
  expect(m.durationS).toBeNull();
  expect(m.tracks).toEqual([]);
  expect(m.activeTrackIds).toEqual([]);
});

// --- A fake Cast SDK on `window` ------------------------------------------------------------------------------------

class Obj {
  [k: string]: unknown;
}
const loaded: Record<string, unknown>[] = [];
let ended: boolean | null = null;
let options: unknown = null;
const listeners = new Map<string, (e: object) => void>();
const remote = {
  currentTime: 0,
  duration: 7200,
  isPaused: false,
  isConnected: true,
  playerState: "BUFFERING" as string | null,
};
let seeks = 0;
const fake = {
  chrome: {
    cast: {
      AutoJoinPolicy: { ORIGIN_SCOPED: "origin_scoped" },
      media: {
        DEFAULT_MEDIA_RECEIVER_APP_ID: "CC1AD845",
        MediaInfo: class extends Obj {
          constructor(contentId: string, contentType: string) {
            super();
            Object.assign(this, { contentId, contentType });
          }
        },
        LoadRequest: class extends Obj {
          constructor(media: unknown) {
            super();
            this.media = media;
          }
        },
        GenericMediaMetadata: Obj,
        Track: class extends Obj {
          constructor(trackId: number, type: string) {
            super();
            Object.assign(this, { trackId, type });
          }
        },
        TrackType: { TEXT: "TEXT" },
        TextTrackType: { SUBTITLES: "SUBTITLES" },
        StreamType: { BUFFERED: "BUFFERED" },
        HlsSegmentFormat: { FMP4: "fmp4" },
        HlsVideoSegmentFormat: { FMP4: "fmp4" },
      },
    },
  },
  cast: {
    framework: {
      CastContext: {
        getInstance: () => ({
          setOptions: (o: unknown) => {
            options = o;
          },
          getCastState: () => "CONNECTED",
          requestSession: async () => null,
          getCurrentSession: () => ({
            loadMedia: async (r: Record<string, unknown>) => {
              loaded.push(r);
            },
            endSession: (stop: boolean) => {
              ended = stop;
            },
            getCastDevice: () => ({ friendlyName: "Wohnzimmer" }),
          }),
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      },
      RemotePlayer: function RemotePlayer() {
        return remote;
      },
      RemotePlayerController: class {
        playOrPause() {
          remote.isPaused = !remote.isPaused;
        }
        seek() {
          seeks++;
        }
        addEventListener(t: string, f: (e: object) => void) {
          listeners.set(t, f);
        }
        removeEventListener(t: string) {
          listeners.delete(t);
        }
      },
    },
  },
};

test("castLoad: the Default Media Receiver gets the request; the remote player is followed and controlled", async () => {
  (globalThis as { window?: unknown }).window = fake;
  const m: CastMedia = castMedia(session(), "http://h", "Das Boot", lang);
  const seen: RemoteState[] = [];
  const ctl = await castLoad(m, (s) => seen.push(s));
  expect(options).toEqual({ receiverApplicationId: "CC1AD845", autoJoinPolicy: "origin_scoped" });
  const req = loaded[0] as Record<string, unknown> & { media: Record<string, unknown> };
  expect(req).toMatchObject({ currentTime: 120, autoplay: true, activeTrackIds: [4] });
  expect(req.media).toMatchObject({
    contentId: "http://h/s/tok/hls/jb_1/master.m3u8",
    contentType: "application/x-mpegurl",
    streamType: "BUFFERED",
    hlsSegmentFormat: "fmp4",
    hlsVideoSegmentFormat: "fmp4",
    duration: 7200,
  });
  expect((req.media.metadata as Record<string, unknown>).title).toBe("Das Boot");
  expect((req.media.tracks as Record<string, unknown>[])[0]).toMatchObject({
    trackId: 4,
    type: "TEXT",
    trackContentId: "http://h/s/t/sub/mf/sub_0.vtt",
    trackContentType: "text/vtt",
    subtype: "SUBTITLES",
    language: "de",
  });

  // IDLE before it ever played is the start, not the end.
  remote.playerState = "IDLE";
  listeners.get("ANY_CHANGE")?.({});
  expect(seen.at(-1)?.ended).toBe(false);
  remote.playerState = "PLAYING";
  remote.currentTime = 130.4;
  listeners.get("ANY_CHANGE")?.({});
  expect(seen.at(-1)).toEqual({ positionMs: 130_400, paused: false, connected: true, ended: false });
  remote.playerState = "IDLE";
  listeners.get("ANY_CHANGE")?.({});
  expect(seen.at(-1)?.ended).toBe(true);

  ctl.toggle();
  expect(remote.isPaused).toBe(true);
  ctl.seek(600_000);
  expect(remote.currentTime).toBe(600);
  expect(seeks).toBe(1);
  ctl.stop();
  expect(ended).toBe(true);
  expect(listeners.has("ANY_CHANGE")).toBe(false);
});

test("AirPlay is the native element's: the web <video> allows it and nothing turns remote playback off", async () => {
  const text = (f: string) => Bun.file(new URL(f, import.meta.url)).text();
  const src = (await text("./web-video.ts")) + (await text("./Video.web.tsx"));
  expect(src).toContain('"x-webkit-airplay", "allow"');
  expect(src).not.toContain("disableRemotePlayback");
  expect(src).toContain("webkitShowPlaybackTargetPicker");
  // iOS and the native builds: expo-video's external playback and the system AirPlay button.
  const native = await Bun.file(new URL("./Video.tsx", import.meta.url)).text();
  expect(native).toContain("allowsExternalPlayback = true");
  expect(native).toContain("VideoAirPlayButton");
});
