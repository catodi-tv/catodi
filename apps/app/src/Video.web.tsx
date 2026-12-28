// The picture on the web: a plain <video>. HLS goes through hls.js over MSE (loaded only then, so it stays out of the
// first bundle) everywhere but Safari, which plays it natively; `hlsEngine` says why. Safari offers its AirPlay picker
// (D9: AirPlay through the native player) through the handle's `airplay`, a row of the player's More menu. The native
// twin is Video.tsx.
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { hdrHang, hlsConfig, hlsEngine, recovery, refreshOnShow, sdrOnly, stallWatch, viewerIntent } from "./player.ts";
import type { VideoHandle, VideoProps } from "./Video.tsx";

export type { VideoHandle, VideoProps };
/** iOS only (Video.tsx); Safari's picker is the handle's `airplay`. */
export const AirPlayButton = (_: { label: string }) => null;
/** Native only: a browser keeps its own rotation. */
export const useLandscapeOnPhone = (_playing: boolean) => {};
/** Native only: the web player has its own fullscreen button. */
export const useFullscreen = () => {};

type Safari = HTMLVideoElement & {
  webkitShowPlaybackTargetPicker?: () => void;
  webkitEnterFullscreen?: () => void;
};
type Tracks = { length: number; [i: number]: { enabled: boolean } };

export const Video = forwardRef<VideoHandle, VideoProps>(function Video(p, ref) {
  const el = useRef<Safari | null>(null);
  const cb = useRef(p);
  cb.current = p;
  const [airplay, setAirplay] = useState(false);
  const [intent] = useState(viewerIntent);
  useImperativeHandle(ref, () => ({
    seek: (ms) => {
      if (el.current) el.current.currentTime = ms / 1000;
    },
    play: () => {
      intent.say(true);
      el.current?.play().catch(() => {});
    },
    pause: () => {
      intent.say(false);
      el.current?.pause();
    },
    rate: (x) => {
      if (el.current) el.current.defaultPlaybackRate = el.current.playbackRate = x;
    },
    pip:
      typeof document !== "undefined" && document.pictureInPictureEnabled
        ? () => {
            const done = document.pictureInPictureElement
              ? document.exitPictureInPicture()
              : el.current?.requestPictureInPicture();
            done?.catch(() => {});
          }
        : undefined,
    airplay: airplay ? () => el.current?.webkitShowPlaybackTargetPicker?.() : undefined,
    // Safari on an iPhone has no full screen for a page, only for a video, in its own player.
    fullscreen:
      typeof document !== "undefined" && !document.documentElement.requestFullscreen
        ? () => el.current?.webkitEnterFullscreen?.()
        : undefined,
  }));

  useEffect(() => {
    const v = el.current;
    if (!v) return;
    let hls: { destroy(): void } | null = null;
    let gone = false;
    let started: (() => void) | null = null;
    intent.load();
    const hlsUrl = /\.m3u8(\?|$)/.test(p.url);
    const engine = hlsUrl
      ? hlsEngine({
          mse: typeof MediaSource !== "undefined",
          airplay: typeof window !== "undefined" && "WebKitPlaybackTargetAvailabilityEvent" in window,
        })
      : "native";
    const rec = recovery(1); // one quick reload here; a second failure goes to the screen, which opens a new session (W10b.1)
    /** Loads the stream (again) and starts at `ms`. */
    const attach = (ms: number) => {
      hls?.destroy();
      hls = null;
      if (started) v.removeEventListener("loadedmetadata", started);
      started = () => {
        v.currentTime = ms / 1000;
        // Safari only: pick the sound track of a directly played file with several.
        const tracks = (v as unknown as { audioTracks?: Tracks }).audioTracks;
        if (tracks && tracks.length > 1)
          for (let i = 0; i < tracks.length; i++)
            (tracks[i] as { enabled: boolean }).enabled = i === cb.current.audioOrdinal;
        if (!intent.plays(!!cb.current.paused))
          cb.current.onState({ playing: false, buffering: false, picture: "held" });
        else
          v.play().catch((e) => {
            cb.current.onState({ playing: false, buffering: false, picture: null });
            if (e instanceof DOMException && e.name === "NotAllowedError") cb.current.onBlocked?.();
          });
      };
      v.addEventListener("loadedmetadata", started, { once: true });
      if (engine === "hls.js")
        import("hls.js").then(({ default: Hls }) => {
          if (gone) return;
          const h = new Hls(hlsConfig(ms));
          let recovered = false;
          h.on(Hls.Events.ERROR, (_e, d) => {
            if (!d.fatal) return;
            // A decode hiccup: hls.js rebuilds its buffers once in place before the whole stream is loaded again.
            if (d.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
              recovered = true;
              return h.recoverMediaError();
            }
            fatal(`hls.${d.details}`, d.reason ?? d.type);
          });
          h.loadSource(p.url);
          h.attachMedia(v);
          hls = h;
        });
      else v.src = p.url;
    };
    // A fatal error reloads at the same position a few times (spinner meanwhile) before the error screen (W8.3).
    const fatal = (code: string, message: string) => {
      const at = v.currentTime * 1000 || p.startMs;
      cb.current.onState({ playing: false, buffering: true, picture: null });
      if (!rec.fail(() => !gone && attach(at))) cb.current.onError(code, message);
    };
    const onError = () => fatal(`media.${v.error?.code ?? 0}`, v.error?.message ?? "");
    let played = false;
    const onPlaying = () => {
      played = true;
      rec.ok();
    };
    v.addEventListener("error", onError);
    v.addEventListener("playing", onPlaying);
    // A picture that stands still while it should play (a server that forgot the session answers nothing, and no
    // error comes): the screen opens a new session at the position (W10b.1).
    const watch = stallWatch();
    const hang = hdrHang();
    const watchdog = setInterval(() => {
      if (engine === "native" && hlsUrl && hang(Date.now(), v))
        fetch(p.url)
          .then((r) => r.text())
          .then((m) => {
            // Asked again: a slow server may have answered meanwhile. SDR streams keep waiting.
            if (gone || v.videoWidth > 0 || !/VIDEO-RANGE=(PQ|HLG)/.test(m)) return;
            sdrOnly.on = true;
            cb.current.onError("hdr.hang", "the browser loaded the HDR playlist and asked for no picture");
          })
          .catch(() => {});
      if (watch(Date.now(), v.currentTime * 1000, played && !v.paused && !v.ended)) {
        // A stalled seek: the screen reopens at the target, which no timeupdate has reported yet (W10b.4).
        cb.current.onTime(v.currentTime * 1000);
        cb.current.onError("stall", "the picture stood still");
      }
    }, 1000);
    const shown = refreshOnShow(document, v);
    attach(p.startMs);
    return () => {
      gone = true;
      clearInterval(watchdog);
      shown();
      v.removeEventListener("error", onError);
      v.removeEventListener("playing", onPlaying);
      if (started) v.removeEventListener("loadedmetadata", started);
      hls?.destroy();
      v.removeAttribute("src");
      v.load();
    };
  }, [p.url, p.startMs, intent]);

  useEffect(() => {
    const v = el.current;
    if (!v) return;
    const state = () => {
      const buffering = v.readyState < 3 && !v.paused;
      cb.current.onState({ playing: !v.paused, buffering, picture: v.paused || buffering ? null : "shown" });
    };
    const on: [string, () => void][] = [
      ["timeupdate", () => cb.current.onTime(v.currentTime * 1000)],
      ["play", state],
      ["pause", state],
      ["playing", state],
      ["waiting", () => cb.current.onState({ playing: !v.paused, buffering: true, picture: null })],
      ["ended", () => cb.current.onEnded()],
    ];
    const avail = (e: Event) => setAirplay((e as Event & { availability?: string }).availability === "available");
    for (const [k, f] of on) v.addEventListener(k, f);
    v.addEventListener("webkitplaybacktargetavailabilitychanged", avail);
    return () => {
      for (const [k, f] of on) v.removeEventListener(k, f);
      v.removeEventListener("webkitplaybacktargetavailabilitychanged", avail);
    };
  }, []);

  // In the iPhone's own full screen player the screen's subtitle line is covered: the same cues as a text track.
  const line = useRef<TextTrack | null>(null);
  const [own, setOwn] = useState(false);
  useEffect(() => {
    const v = el.current;
    const on = () => setOwn(true);
    const off = () => setOwn(false);
    v?.addEventListener("webkitbeginfullscreen", on);
    v?.addEventListener("webkitendfullscreen", off);
    return () => {
      v?.removeEventListener("webkitbeginfullscreen", on);
      v?.removeEventListener("webkitendfullscreen", off);
    };
  }, []);
  useEffect(() => {
    if (!own || !p.cues?.length || !el.current) return;
    line.current ??= el.current.addTextTrack("subtitles");
    const track = line.current;
    track.mode = "showing";
    const shown = p.cues.map((c) => new VTTCue(c.startMs / 1000, c.endMs / 1000, c.text));
    for (const c of shown) track.addCue(c);
    return () => {
      for (const c of shown) track.removeCue(c);
      track.mode = "disabled";
    };
  }, [own, p.cues]);

  return (
    <View style={StyleSheet.absoluteFill}>
      {/* biome-ignore lint/a11y/useMediaCaption: the player draws the WebVTT cues itself (src/vtt.ts) */}
      <video
        ref={el}
        playsInline
        // Safari offers AirPlay for this element (WebKit's attribute; allowed by default, said here so no later
        // switch-off of remote playback or wrapper drops it unnoticed). HLS plays natively there, so AirPlay hands
        // the URL to the Apple TV.
        x-webkit-airplay="allow"
        style={{ width: "100%", height: "100%", background: "#000", objectFit: p.fill ? "cover" : "contain" }}
        data-testid="video"
      />
    </View>
  );
});
