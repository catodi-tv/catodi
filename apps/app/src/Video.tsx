// The picture on Android, Android TV and iOS: expo-video (ExoPlayer, AVPlayer) without its native controls; the
// player screen draws its own. iOS gets the system AirPlay button (D9: AirPlay through the native player) as
// `AirPlayButton`, which the screen puts in its head: drawn here under the picture's tap catcher, it took no taps. Phones
// and tablets get picture in picture: the More menu's row, and on its own when the app is left mid-play (it wins over
// sound-only background playback, which still runs when PiP cannot). The web twin is Video.web.tsx.

import { Landed } from "@catodi/account-ui";
import { color, radius, size } from "@catodi/ui-core";
import { requireOptionalNativeModule, useEvent } from "expo";
import { useNavigation } from "expo-router";
import {
  createVideoPlayer,
  isPictureInPictureSupported,
  VideoAirPlayButton,
  type VideoPlayer,
  VideoView,
} from "expo-video";
import { forwardRef, useContext, useEffect, useImperativeHandle, useRef, useState } from "react";
import { AppState, Dimensions, Platform, StyleSheet, View } from "react-native";
import { landscapeLock, nativeState, onePlayer, type PlayState, stallWatch, viewerIntent } from "./player";
import type { Cue } from "./vtt";

export type VideoHandle = {
  seek(ms: number): void;
  play(): void;
  pause(): void;
  /** Playback speed (1 = normal). */
  rate(x: number): void;
  /** The player's own volume 0–1 (phones and tablets: the touch swipe; the web sets its element from the screen). */
  volume?(x: number): void;
  /** Picture in picture (absent on TV and where the browser or device cannot). */
  pip?(): void;
  /** Safari's AirPlay picker (web only; absent until the browser finds a receiver). iOS: `AirPlayButton`. */
  airplay?(): void;
  /** The device's own full screen player, only where a page cannot go full screen itself (web: Safari on an iPhone). */
  fullscreen?(): void;
};
export type VideoProps = {
  url: string;
  startMs: number;
  /** A new stream of a paused playback (a Quality or sound switch while paused, ATV-10): it loads but stays paused. */
  paused?: boolean;
  /** Direct play of a file with several sound tracks: the player picks this one (by order) itself. */
  audioOrdinal: number;
  onTime: (ms: number) => void;
  onState: (s: PlayState) => void;
  onError: (code: string, message: string) => void;
  onEnded: () => void;
  /** The browser refused to start without a tap (autoplay after a reload): the screen offers Play (web only). */
  onBlocked?: () => void;
  /** The lock screen's and the system's now-playing card (phones and tablets): name, episode line, artwork URL. */
  meta?: { title: string; artist?: string; artwork?: string };
  /** Fill the screen, cropping the edges (pinch out), instead of fitting the whole picture in. */
  fill?: boolean;
  /** The subtitles the screen draws: handed to the device's own full screen player, which covers them (web only). */
  cues?: readonly Cue[];
  /** Picture in picture began or ended (native): Android shrinks the whole screen into it, so the controls hide. */
  onPip?: (on: boolean) => void;
  /** The picture went to AirPlay (true) or came back to this device (iOS): the report notes the route. */
  onRoute?: (external: boolean) => void;
};

/** Phones and tablets only: a TV is the big screen itself. */
const pipOk = !Platform.isTV && isPictureInPictureSupported();

/**
 * The one player of every play screen (player.ts `onePlayer`): the next episode swaps its item, so AirPlay stays on.
 * Left alone it pauses, and goes after 30 s unless a play screen opened again.
 */
const shared = onePlayer<VideoPlayer>(
  () => {
    const pl = createVideoPlayer(null);
    pl.timeUpdateEventInterval = 0.5;
    pl.allowsExternalPlayback = true;
    // A phone keeps playing (as sound, or on the AirPlay TV) with the screen locked or the app in the background, with
    // the system's now-playing controls; the heartbeats go on, so the position is saved. A TV stops on Home as before.
    // Needs expo-video's supportsBackgroundPlayback (app.config: UIBackgroundModes audio, Android's media service).
    pl.staysActiveInBackground = !Platform.isTV;
    pl.showNowPlayingNotification = !Platform.isTV;
    return pl;
  },
  (pl) => {
    pl.pause();
    pl.replaceAsync(null).catch(() => {});
  },
  (pl) => pl.release(),
);
/** The patched expo-video: whether the player should be playing, also while it buffers. */
const wantsToPlay = (pl: VideoPlayer) => (pl as VideoPlayer & { wantsToPlay: boolean }).wantsToPlay;
/** ExoPlayer's changes only when somebody plays or pauses; AVPlayer may pause itself between two items. */
const hears = Platform.OS === "android";
/** The newest screen's mark: while a leaving screen is still drawn, only the new one hears the player. */
let owner: object | null = null;

export const Video = forwardRef<VideoHandle, VideoProps>(function Video(p, ref) {
  const cb = useRef(p);
  cb.current = p;
  const started = useRef<string | null>(null);
  const view = useRef<VideoView>(null);
  const [player] = useState(() => shared.get());
  const [me] = useState(() => ({}));
  useEffect(() => {
    owner = me;
    shared.take();
    return () => {
      if (owner === me) owner = null;
      shared.give();
    };
  }, [me]);
  // A new URL (this screen's first, or a fallback stream) goes into the same player: its status starts over here, so
  // the previous item's "ready" does not start this one.
  const [intent] = useState(viewerIntent);
  const [status, setStatus] = useState<{ status: string; error?: { message: string } | null }>({ status: "loading" });
  // The card's text is read once per URL (`cb`): meta changes must not restart the picture.
  useEffect(() => {
    const sub = player.addListener("statusChange", (e) => {
      if (owner !== me) return;
      if (e.status === "error") shared.url = "";
      setStatus(e);
    });
    intent.load();
    if (shared.url === p.url) setStatus({ status: player.status });
    else {
      shared.url = p.url;
      setStatus({ status: "loading" });
      const url = p.url;
      player.replaceAsync({ uri: url, metadata: cb.current.meta }).then(
        // From here on: a pause sent to the player before (letting go of the last stream) has arrived by now.
        () => hears && owner === me && cb.current.url === url && intent.hear(wantsToPlay(player)),
        (e: unknown) => {
          shared.url = "";
          cb.current.onError("player.native", e instanceof Error ? e.message : String(e));
        },
      );
    }
    return () => sub.remove();
  }, [player, me, p.url, intent]);
  /** Where the picture stands: the last time update, or a later seek's target. */
  const at = useRef(p.startMs);
  /** The URL that has played: before that a slow start is the server's to answer, no stall. */
  const played = useRef<string | null>(null);
  const said = useRef(false);
  const playing = useEvent(player, "playingChange", { isPlaying: player.playing });
  const tell = (wants = wantsToPlay(player)) => {
    const st = nativeState(status.status, wants, playing.isPlaying);
    said.current = st.playing;
    if (st.picture === "shown") played.current = p.url;
    cb.current.onState(st);
  };
  const telling = useRef(tell);
  telling.current = tell;
  useImperativeHandle(ref, () => ({
    seek: (ms) => {
      at.current = ms;
      player.currentTime = ms / 1000;
    },
    // Said at once: while it buffers, no event of the player follows a play or pause.
    play: () => {
      intent.say(true);
      player.play();
      tell(true);
    },
    pause: () => {
      intent.say(false);
      player.pause();
      tell(false);
    },
    rate: (x) => {
      player.playbackRate = x;
    },
    volume: (x) => {
      player.volume = x;
    },
    pip: pipOk ? () => void view.current?.startPictureInPicture().catch(() => {}) : undefined,
  }));

  // biome-ignore lint/correctness/useExhaustiveDependencies: `playing` is what `telling` says, told on each change
  useEffect(() => {
    if (owner !== me) return;
    if (status.status === "error") cb.current.onError("player.native", status.error?.message ?? "");
    // First ready of this URL: start where the screen asked.
    if (status.status === "readyToPlay" && started.current !== p.url) {
      started.current = p.url;
      // Already on AirPlay (the next episode on the same player): no change event comes, so the report hears it here.
      if (player.isExternalPlaybackActive) cb.current.onRoute?.(true);
      player.currentTime = p.startMs / 1000;
      if (hears) intent.hear(wantsToPlay(player));
      const plays = intent.plays(!!cb.current.paused);
      if (plays) player.play();
      return telling.current(plays); // the player takes it a moment later
    }
    telling.current();
  }, [status, playing, player, me, p.url, p.startMs, intent]);

  // A picture that stands still while it should play, and no error comes: the screen opens a new session at the
  // position, as on the web (Video.web.tsx). The tick also hears a pause from outside (a headset, the now-playing
  // card, a call) while it buffers, which sends no event.
  useEffect(() => {
    const watch = stallWatch();
    const timer = setInterval(() => {
      if (owner !== me) return;
      if (hears && started.current !== p.url) intent.hear(wantsToPlay(player));
      const should = nativeState(player.status, wantsToPlay(player), false).playing;
      if (should !== said.current) telling.current();
      if (watch(Date.now(), at.current, should && played.current === p.url)) {
        cb.current.onTime(at.current);
        cb.current.onError("stall", "the picture stood still");
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [player, me, p.url, intent]);

  useEffect(() => {
    const subs = [
      player.addListener("timeUpdate", (e) => {
        if (owner !== me) return;
        at.current = e.currentTime * 1000;
        cb.current.onTime(at.current);
      }),
      player.addListener("playToEnd", () => owner === me && cb.current.onEnded()),
      player.addListener(
        "isExternalPlaybackActiveChange",
        (e) => owner === me && cb.current.onRoute?.(e.isExternalPlaybackActive),
      ),
      player.addListener("availableAudioTracksChange", (e) => {
        if (owner !== me) return;
        const want = e.availableAudioTracks[cb.current.audioOrdinal];
        if (want) player.audioTrack = want;
      }),
    ];
    return () => {
      for (const s of subs) s.remove();
    };
  }, [player, me]);

  return (
    <VideoView
      ref={view}
      player={player}
      nativeControls={false}
      contentFit={p.fill ? "cover" : "contain"}
      // Leaving the app mid-play goes on as a picture in picture (iOS, Android 12+); paused, the app just goes (Android
      // would enter it paused too, so the flag follows playing).
      allowsPictureInPicture={pipOk}
      startsPictureInPictureAutomatically={pipOk && playing.isPlaying}
      onPictureInPictureStart={() => cb.current.onPip?.(true)}
      onPictureInPictureStop={() => cb.current.onPip?.(false)}
      style={StyleSheet.absoluteFill}
    />
  );
});

/**
 * Once the picture plays (`playing`) a phone turns to landscape, and back to free rotation on close (PG-8). expo-screen-orientation
 * is required lazily: it has no tvOS part. It turns once the page has slid in: iOS gives up a push the turn interrupts,
 * and the stack then took the player away again, half a second after Play. A window that is wide already (the next
 * episode) is held at once, or it would turn back to portrait in between.
 */
export function useLandscapeOnPhone(playing: boolean) {
  const landed = useContext(Landed);
  const [wide] = useState(() => {
    const { width, height } = Dimensions.get("window");
    return width > height;
  });
  const turn = wide || (landed && playing);
  useEffect(() => {
    if (!turn) return;
    const { width, height } = Dimensions.get("screen");
    if (!landscapeLock(width, height, !!Platform.isTV)) return;
    const O = require("expo-screen-orientation") as typeof import("expo-screen-orientation");
    O.lockAsync(O.OrientationLock.LANDSCAPE).catch(() => {});
    return () => void O.unlockAsync().catch(() => {});
  }, [turn]);
}

/** modules/catodi-keys: the window's system bars (Android). A build from before the function has none. */
const bars =
  Platform.OS === "android" && !Platform.isTV
    ? requireOptionalNativeModule<{ immersive(on: boolean): Promise<void> }>("CatodiKeys")
    : null;

/**
 * The player fills the whole screen while it is open, on phones and tablets. Android: both system bars hidden (a swipe
 * from the edge shows them for a moment) and the picture under the camera cutout, applied again after a rotation,
 * picture in picture (both change the window's size) and a return from the background. iOS: no status bar, the home
 * indicator fades after a moment (the screen's `statusBarHidden`, `autoHideHomeIndicator`). Everything comes back when the player closes.
 */
export function useFullscreen() {
  const navigation = useNavigation();
  useEffect(() => {
    if (Platform.isTV) return;
    if (Platform.OS === "ios") {
      // The app's status bar is per view controller (Info.plist), so the screen's own options, not StatusBar.
      navigation.setOptions({ statusBarHidden: true, autoHideHomeIndicator: true });
      return () => navigation.setOptions({ statusBarHidden: false, autoHideHomeIndicator: false });
    }
    if (!bars?.immersive) return;
    const on = () => void bars.immersive(true).catch(() => {});
    on();
    const size = Dimensions.addEventListener("change", on);
    const app = AppState.addEventListener("change", (s) => s === "active" && on());
    return () => {
      size.remove();
      app.remove();
      void bars.immersive(false).catch(() => {});
    };
  }, [navigation]);
}

/**
 * The system AirPlay button (AVRoutePickerView: it routes the app's AVPlayer, so it needs no player) in the glass
 * circle of the player's head buttons. iPhone and iPad only: the Apple TV is the screen itself.
 */
export function AirPlayButton({ label }: { label: string }) {
  if (Platform.OS !== "ios" || Platform.isTV) return null;
  return (
    <View style={styles.airplay}>
      <VideoAirPlayButton accessibilityLabel={label} tint="white" style={StyleSheet.absoluteFill} />
    </View>
  );
}

const styles = StyleSheet.create({
  airplay: {
    width: size.touch,
    height: size.touch,
    borderRadius: radius.pill,
    backgroundColor: color.glass,
    overflow: "hidden",
  },
});
