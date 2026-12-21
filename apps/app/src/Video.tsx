// The picture on Android, Android TV and iOS: expo-video (ExoPlayer, AVPlayer) without its native controls; the
// player screen draws its own. iOS gets the system AirPlay button (D9: AirPlay through the native player) as
// `AirPlayButton`, which the screen puts in its head: drawn here under the picture's tap catcher, it took no taps. Phones
// and tablets get picture in picture: the More menu's row, and on its own when the app is left mid-play (it wins over
// sound-only background playback, which still runs when PiP cannot). The web twin is Video.web.tsx.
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
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { AppState, Dimensions, Platform, StyleSheet, View } from "react-native";
import { landscapeLock, onePlayer } from "./player";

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
};
export type VideoProps = {
  url: string;
  startMs: number;
  /** A new stream of a paused playback (a Quality or sound switch while paused, ATV-10): it loads but stays paused. */
  paused?: boolean;
  /** Direct play of a file with several sound tracks: the player picks this one (by order) itself. */
  audioOrdinal: number;
  onTime: (ms: number) => void;
  onState: (s: { playing: boolean; buffering: boolean }) => void;
  onError: (code: string, message: string) => void;
  onEnded: () => void;
  /** The browser refused to start without a tap (autoplay after a reload): the screen offers Play (web only). */
  onBlocked?: () => void;
  /** The lock screen's and the system's now-playing card (phones and tablets): name, episode line, artwork URL. */
  meta?: { title: string; artist?: string; artwork?: string };
  /** Fill the screen, cropping the edges (pinch out), instead of fitting the whole picture in. */
  fill?: boolean;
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
  const [status, setStatus] = useState<{ status: string; error?: { message: string } | null }>({ status: "loading" });
  // The card's text is read once per URL (`cb`): meta changes must not restart the picture.
  useEffect(() => {
    const sub = player.addListener("statusChange", (e) => {
      if (owner !== me) return;
      if (e.status === "error") shared.url = "";
      setStatus(e);
    });
    if (shared.url === p.url) setStatus({ status: player.status });
    else {
      shared.url = p.url;
      setStatus({ status: "loading" });
      player.replaceAsync({ uri: p.url, metadata: cb.current.meta }).catch((e: unknown) => {
        shared.url = "";
        cb.current.onError("player.native", e instanceof Error ? e.message : String(e));
      });
    }
    return () => sub.remove();
  }, [player, me, p.url]);
  useImperativeHandle(ref, () => ({
    seek: (ms) => {
      player.currentTime = ms / 1000;
    },
    play: () => player.play(),
    pause: () => player.pause(),
    rate: (x) => {
      player.playbackRate = x;
    },
    volume: (x) => {
      player.volume = x;
    },
    pip: pipOk ? () => void view.current?.startPictureInPicture().catch(() => {}) : undefined,
  }));

  const playing = useEvent(player, "playingChange", { isPlaying: player.playing });
  useEffect(() => {
    if (owner !== me) return;
    if (status.status === "error") cb.current.onError("player.native", status.error?.message ?? "");
    // First ready of this URL: start where the screen asked.
    if (status.status === "readyToPlay" && started.current !== p.url) {
      started.current = p.url;
      // Already on AirPlay (the next episode on the same player): no change event comes, so the report hears it here.
      if (player.isExternalPlaybackActive) cb.current.onRoute?.(true);
      player.currentTime = p.startMs / 1000;
      if (!cb.current.paused) player.play();
    }
    cb.current.onState({ playing: playing.isPlaying, buffering: status.status === "loading" });
  }, [status, playing, player, me, p.url, p.startMs]);

  useEffect(() => {
    const subs = [
      player.addListener("timeUpdate", (e) => owner === me && cb.current.onTime(e.currentTime * 1000)),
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
 * While the player is open a phone turns to landscape, and back to free rotation on close (PG-8). expo-screen-orientation
 * is required lazily: it has no tvOS part.
 */
export function useLandscapeOnPhone() {
  useEffect(() => {
    const { width, height } = Dimensions.get("screen");
    if (!landscapeLock(width, height, !!Platform.isTV)) return;
    const O = require("expo-screen-orientation") as typeof import("expo-screen-orientation");
    O.lockAsync(O.OrientationLock.LANDSCAPE).catch(() => {});
    return () => void O.unlockAsync().catch(() => {});
  }, []);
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
