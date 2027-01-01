// Chromecast from the web app (W6.12, D9), written from Google's public Cast docs ("Integrate Cast into your Web
// App", the cast.framework and chrome.cast.media references, "Supported Media"): the Web Sender framework with the
// Default Media Receiver, no app of our own on the receiver. The server opens a cast session with its own
// short-lived URLs (POST /api/v1/playback-sessions/cast); this file loads the SDK, tells the player whether a
// receiver is around, builds the load request and follows the remote player. AirPlay needs nothing here: it is the
// native element (Video.web.tsx, Video.tsx).
import { useEffect, useState } from "react";
import { absolute, type Session } from "./player";

const SDK = "https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1";

/** The player's view of the Cast state: no receiver on the network, one to pick, picking, casting. */
export type CastState = "none" | "available" | "connecting" | "connected";

const STATES: Record<string, CastState> = {
  NO_DEVICES_AVAILABLE: "none",
  NOT_CONNECTED: "available",
  CONNECTING: "connecting",
  CONNECTED: "connected",
};
export const castState = (sdk: string | undefined): CastState => STATES[sdk ?? ""] ?? "none";

/** What the receiver gets, as plain data (so bun test checks it); `toRequest` turns it into SDK objects. */
export type CastMedia = {
  url: string;
  contentType: "application/x-mpegurl" | "video/mp4";
  hls: boolean;
  durationS: number | null;
  startS: number;
  title: string;
  tracks: { id: number; url: string; language: string; name: string }[];
  activeTrackIds: number[];
};

/**
 * The load request for a cast session: absolute URLs (the receiver has no page origin of ours), HLS with fMP4 segments
 * or the MP4 itself, and the text subtitles already extracted as WebVTT side tracks, the chosen one on.
 */
export function castMedia(s: Session, base: string, title: string, lang: (code: string | null) => string): CastMedia {
  const hls = s.mode !== "direct-play";
  const subs = s.subtitles.filter((x) => x.url && !x.image);
  return {
    url: absolute(base, s.url),
    contentType: hls ? "application/x-mpegurl" : "video/mp4",
    hls,
    durationS: s.durationMs === null ? null : s.durationMs / 1000,
    startS: s.startMs / 1000,
    title,
    // Track IDs start at 1: the receiver treats them as opaque numbers, but 0 reads as "none" in some UIs.
    tracks: subs.map((x) => ({
      id: x.index + 1,
      url: absolute(base, x.url ?? ""),
      // RFC 5646, required for SUBTITLES; "und" for an untagged track.
      language: x.language ?? "und",
      name: x.language ? lang(x.language) : (x.title ?? lang(null)),
    })),
    activeTrackIds: subs.filter((x) => x.selected).map((x) => x.index + 1),
  };
}

// --- The SDK (only the parts used, typed from the reference) -------------------------------------------------------

type Listener = (e: { castState?: string; sessionState?: string; value?: unknown }) => void;
type CastSession = {
  loadMedia(r: unknown): Promise<unknown>;
  endSession(stopCasting: boolean): void;
  getCastDevice(): { friendlyName: string };
};
type Context = {
  setOptions(o: { receiverApplicationId: string; autoJoinPolicy: string }): void;
  getCastState(): string;
  requestSession(): Promise<unknown>;
  getCurrentSession(): CastSession | null;
  addEventListener(type: string, f: Listener): void;
  removeEventListener(type: string, f: Listener): void;
};
type Remote = {
  currentTime: number;
  duration: number;
  isPaused: boolean;
  isConnected: boolean;
  playerState: string | null;
};
type Controller = {
  playOrPause(): void;
  seek(): void;
  addEventListener(type: string, f: Listener): void;
  removeEventListener(type: string, f: Listener): void;
};
type Sdk = {
  cast: {
    framework: {
      CastContext: { getInstance(): Context };
      RemotePlayer: new () => Remote;
      RemotePlayerController: new (p: Remote) => Controller;
    };
  };
  chrome: {
    cast: {
      AutoJoinPolicy: { ORIGIN_SCOPED: string };
      media: {
        DEFAULT_MEDIA_RECEIVER_APP_ID: string;
        MediaInfo: new (contentId: string, contentType: string) => Record<string, unknown>;
        LoadRequest: new (m: unknown) => Record<string, unknown>;
        GenericMediaMetadata: new () => Record<string, unknown>;
        Track: new (id: number, type: string) => Record<string, unknown>;
        TrackType: { TEXT: string };
        TextTrackType: { SUBTITLES: string };
        StreamType: { BUFFERED: string };
        HlsSegmentFormat: { FMP4: string };
        HlsVideoSegmentFormat: { FMP4: string };
      };
    };
  };
};

let loading: Promise<Sdk | null> | null = null;

/**
 * The Cast SDK, loaded once and only where it can work: a browser with `window.chrome` (Chrome, Edge). Elsewhere, on
 * native and on TV builds, null without touching the network.
 */
export function loadCast(): Promise<Sdk | null> {
  loading ??= load();
  return loading;
}

function load(): Promise<Sdk | null> {
  const w = typeof window === "undefined" ? undefined : (window as unknown as Record<string, unknown>);
  if (!w || !("chrome" in w)) return Promise.resolve(null);
  const ready = () => {
    const sdk = w as unknown as Sdk;
    sdk.cast.framework.CastContext.getInstance().setOptions({
      receiverApplicationId: sdk.chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
      autoJoinPolicy: sdk.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
    });
    return sdk;
  };
  // Already on the page (another bundle loaded it): no second script.
  if ((w.cast as { framework?: unknown } | undefined)?.framework) return Promise.resolve(ready());
  if (typeof document === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    w.__onGCastApiAvailable = (ok: boolean) => resolve(ok ? ready() : null);
    const tag = document.createElement("script");
    tag.src = SDK;
    tag.async = true;
    tag.onerror = () => resolve(null);
    document.head.appendChild(tag);
  });
}

/** The Cast state for the player's button: it shows only once a receiver is found (`available` or later). */
export function useCastState(enabled: boolean): CastState {
  const [state, setState] = useState<CastState>("none");
  useEffect(() => {
    if (!enabled) return;
    let ctx: Context | null = null;
    const on: Listener = (e) => setState(castState(e.castState));
    let gone = false;
    loadCast().then((sdk) => {
      if (!sdk || gone) return;
      ctx = sdk.cast.framework.CastContext.getInstance();
      setState(castState(ctx.getCastState()));
      ctx.addEventListener("CAST_STATE_CHANGED", on);
    });
    return () => {
      gone = true;
      ctx?.removeEventListener("CAST_STATE_CHANGED", on);
    };
  }, [enabled]);
  return state;
}

/** Opens the browser's receiver picker; the receiver's name once connected, null when the person closed it. */
export async function pickReceiver(): Promise<string | null> {
  const sdk = await loadCast();
  if (!sdk) return null;
  const ctx = sdk.cast.framework.CastContext.getInstance();
  try {
    await ctx.requestSession();
  } catch {
    return null; // cancelled, or the receiver refused
  }
  return ctx.getCurrentSession()?.getCastDevice().friendlyName ?? null;
}

/** What the player sees of the receiver, about once a second while it plays. */
export type RemoteState = { positionMs: number; paused: boolean; connected: boolean; ended: boolean };

export type RemoteControl = {
  toggle(): void;
  seek(ms: number): void;
  /** Stops the receiver and leaves the Cast session. */
  stop(): void;
  /** Stops following the receiver (the player screen closed); the cast goes on. */
  detach(): void;
};

/** Loads `m` on the current Cast session and follows the remote player; rejects when the receiver refuses it. */
export async function castLoad(m: CastMedia, on: (s: RemoteState) => void): Promise<RemoteControl> {
  const sdk = await loadCast();
  const session = sdk?.cast.framework.CastContext.getInstance().getCurrentSession();
  if (!sdk || !session) throw new Error("cast.no-session");
  await session.loadMedia(toRequest(sdk, m));
  const remote = new sdk.cast.framework.RemotePlayer();
  const ctl = new sdk.cast.framework.RemotePlayerController(remote);
  let loaded = false;
  const report: Listener = () => {
    // IDLE after it played: the end, or the receiver dropped it.
    if (remote.playerState === "PLAYING" || remote.playerState === "PAUSED") loaded = true;
    on({
      positionMs: Math.round(remote.currentTime * 1000),
      paused: remote.isPaused,
      connected: remote.isConnected,
      ended: loaded && remote.playerState === "IDLE",
    });
  };
  ctl.addEventListener("ANY_CHANGE", report);
  const detach = () => ctl.removeEventListener("ANY_CHANGE", report);
  return {
    toggle: () => ctl.playOrPause(),
    seek: (ms) => {
      remote.currentTime = ms / 1000;
      ctl.seek();
    },
    stop: () => {
      detach();
      session.endSession(true);
    },
    detach,
  };
}

function toRequest(sdk: Sdk, m: CastMedia) {
  const media = sdk.chrome.cast.media;
  const info = new media.MediaInfo(m.url, m.contentType);
  info.streamType = media.StreamType.BUFFERED;
  if (m.hls) {
    info.hlsSegmentFormat = media.HlsSegmentFormat.FMP4;
    info.hlsVideoSegmentFormat = media.HlsVideoSegmentFormat.FMP4;
  }
  if (m.durationS !== null) info.duration = m.durationS;
  const meta = new media.GenericMediaMetadata();
  meta.title = m.title;
  info.metadata = meta;
  info.tracks = m.tracks.map((x) => {
    const t = new media.Track(x.id, media.TrackType.TEXT);
    t.trackContentId = x.url;
    t.trackContentType = "text/vtt";
    t.subtype = media.TextTrackType.SUBTITLES;
    t.language = x.language;
    t.name = x.name;
    return t;
  });
  const req = new media.LoadRequest(info);
  req.currentTime = m.startS;
  req.autoplay = true;
  req.activeTrackIds = m.activeTrackIds;
  return req;
}
