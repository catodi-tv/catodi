// The native audio engine (MUSIC-12): the part of HTMLAudioElement that player.tsx uses, on one expo-audio player, so
// the provider's logic is the same on the web and in the apps. Web semantics: `paused` is what was asked for (play()
// flips it at once, like a browser), and the player's status only changes it when the system paused or played by
// itself (the lock screen, a call, headphones pulled) or the track ended. Status → events: `play` / `pause` on those
// flips, `ended` once per finished track, `loadedmetadata` once a source knows its length, `timeupdate` on every
// status with a new position (expo-audio sends one every UPDATE_MS while playing). The lock screen and the media
// notification show the track (`nowPlaying`) with play/pause, seek, next and previous. expo-audio's single player has
// no next/previous of its own (only its playlist, a second queue): patches/expo-audio@58.0.12.patch makes it send them
// as `remoteTrack`, here `nexttrack` / `previoustrack` (the Media Session action names), and the provider's own queue
// answers. The patch also lets the session hear a seek while paused (MUSIC-34). Gapless and crossfade run two of these
// (gapless.ts): `readyState` and `error` tell whether the spare can take over, `currentTime` runs on between the
// status ticks so the handover is timed to the millisecond, and the lock screen moves to the player that plays
// (`nowPlaying` on the new one, `yieldLockScreen` on the old; the patch keeps one notification for both). It only counts because package.json
// builds expo-audio from source (it ships prebuilt). Stream URLs are signed (`/s/`), so the source needs no session
// header.
import type { AudioMetadata, AudioPlayer, AudioStatus } from "expo-audio";

type Kind = "timeupdate" | "ended" | "play" | "pause" | "loadedmetadata" | "nexttrack" | "previoustrack" | "error";
/** The expo-audio player calls the engine needs; a fake in the test. */
export type ExpoPlayer = Pick<
  AudioPlayer,
  | "play"
  | "pause"
  | "replace"
  | "seekTo"
  | "volume"
  | "setPlaybackRate"
  | "setActiveForLockScreen"
  | "updateLockScreenMetadata"
  | "release"
> & {
  addListener(event: "playbackStatusUpdate", fn: (s: AudioStatus) => void): { remove(): void };
  /** The patch's event: next or previous on the lock screen, the notification or a media key. */
  addListener(event: "remoteTrack", fn: (e: { next: boolean }) => void): { remove(): void };
};

const UPDATE_MS = 250;

// Native only: lazy, so neither the web bundle nor the tests load the module.
const expoPlayer = (): ExpoPlayer => {
  const audio = require("expo-audio") as typeof import("expo-audio");
  // Music goes on with the screen off, and it is the one sound: another app's sound pauses it, and the other way round.
  // Android: "doNotMix" holds AUDIOFOCUS_GAIN_TRANSIENT (a short sound to the system and BT stacks); "doNotMixPersistent"
  // holds AUDIOFOCUS_GAIN like any music player. On iOS it would only stop notifying others on deactivation: kept as is.
  const interruptionMode = platform() === "android" ? "doNotMixPersistent" : "doNotMix";
  void audio
    .setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode })
    .catch(() => {});
  // keepAudioSessionActive: without it iOS expo-audio deactivates the session 100 ms after any pause() or track end
  // unless a player is `.playing` right then; the spare's pause() at each preload and the old player's end at each
  // handover hit a new track still buffering. In the background a non-mixable session then never comes back: the
  // music stopped one or two songs after locking the phone and iOS suspended the app (Android: audio focus alike).
  return audio.createAudioPlayer(null, {
    updateInterval: UPDATE_MS,
    keepAudioSessionActive: true,
  }) as unknown as ExpoPlayer;
};

/** Where expo-audio runs: its status sequences differ (see `stale`). */
type Os = "ios" | "android";
const platform = (): Os => (require("react-native") as typeof import("react-native")).Platform.OS as Os;

export class NativeAudio {
  paused = true;
  ended = false;
  /** Seconds; NaN until the source knows it (a transcode may never). */
  duration = Number.NaN;
  preload = "auto";
  private uri = "";
  private time = 0;
  /** When `time` was read, and whether the player was playing then (`currentTime` runs on from it). */
  private at = 0;
  private moving = false;
  /** A status about this source said it is loaded: the spare has data to start with. */
  private loaded = false;
  private gain = 1;
  private meta = false;
  /** This source's failure was told (`error`, once): the player moves on, a repeated status must not skip twice. */
  private failed = false;
  /** play() was asked and the player has not said it plays yet: a "not playing" status from before is stale. */
  private starting = false;
  private lockScreen = false;
  /**
   * After a source change, statuses still about the source before arrive (a tick already sent, the pause before the
   * replace); no status names its source. Android always sends a not-loaded BUFFERING after a new source: every loaded
   * status before it is skipped. iOS sends no "not loaded" for a new source, only "loaded" once its item is ready, at
   * 0 or where it was seeked: there loaded statuses away from the new source's position (`time`) are skipped.
   */
  private stale = false;
  private released = false;
  private readonly fns = new Map<Kind, Set<() => void>>();
  private readonly p: ExpoPlayer;
  private readonly subs: { remove(): void }[];

  private readonly os: Os;
  private readonly now: () => number;

  constructor(create: () => ExpoPlayer = expoPlayer, os: Os = platform(), now: () => number = Date.now) {
    this.os = os;
    this.now = now;
    this.p = create();
    this.subs = [
      this.p.addListener("playbackStatusUpdate", (s) => this.status(s)),
      this.p.addListener("remoteTrack", (e) => this.emit(e.next ? "nexttrack" : "previoustrack")),
    ];
  }

  get src() {
    return this.uri;
  }
  set src(uri: string) {
    this.uri = uri;
    this.time = 0;
    this.moving = false;
    this.loaded = false;
    this.ended = false;
    this.meta = false;
    this.failed = false;
    this.duration = Number.NaN;
    // A new source waits for play(), as an element does (an ExoPlayer would carry on playing).
    this.paused = true;
    this.starting = false;
    this.stale = true;
    this.p.pause();
    this.p.replace({ uri });
  }
  removeAttribute(_name: "src") {
    this.uri = "";
    this.moving = false;
    this.loaded = false;
    this.paused = true;
    this.starting = false;
    this.p.pause();
    this.p.replace(null);
  }

  /** An element's reload; `src` and `removeAttribute` already tell the player (gapless.ts empties a spare with both). */
  load() {}

  /** Seconds: the last status's position, run on by the clock while it plays (statuses come every UPDATE_MS). */
  get currentTime() {
    if (!this.moving || this.paused || this.ended) return this.time;
    const t = this.time + ((this.now() - this.at) / 1000) * this.rate;
    return Number.isFinite(this.duration) ? Math.min(t, this.duration) : t;
  }
  set currentTime(s: number) {
    this.time = s;
    this.moving = false;
    this.ended = false;
    void this.p.seekTo(s).catch(() => {});
  }

  /** A podcast's speed; an element's `defaultPlaybackRate` is only kept for the same code path. */
  defaultPlaybackRate = 1;
  private rate = 1;
  get playbackRate() {
    return this.rate;
  }
  set playbackRate(r: number) {
    this.rate = r;
    this.p.setPlaybackRate(r);
  }

  /** As an element's: 4 (HAVE_ENOUGH_DATA) once the source is loaded, else 0. */
  get readyState() {
    return this.loaded ? 4 : 0;
  }
  /** As an element's: set once the source failed (`error` was told). */
  get error() {
    return this.failed ? { code: undefined } : null;
  }

  get volume() {
    return this.gain;
  }
  set volume(v: number) {
    this.gain = v;
    this.p.volume = v;
  }

  play(): Promise<void> {
    if (!this.uri) return Promise.reject(new Error("no source"));
    if (this.ended) {
      this.ended = false;
      this.time = 0;
      void this.p.seekTo(0).catch(() => {});
    }
    this.p.play();
    if (this.paused) {
      this.paused = false;
      this.starting = true;
      this.emit("play");
    }
    return Promise.resolve();
  }
  pause() {
    this.p.pause();
    this.time = this.currentTime;
    this.moving = false;
    this.starting = false;
    if (this.paused) return;
    this.paused = true;
    this.emit("pause");
  }

  /** Frees the native player (an element needs nothing); the engine is not used again. */
  release() {
    if (this.released) return;
    this.released = true;
    this.removeAttribute("src");
    for (const s of this.subs) s.remove();
    // The shared object's release frees the native player (ExoPlayer and its media session) and drops it from the
    // module's registry, as useAudioPlayer does; remove() would only do the latter.
    this.p.release();
  }

  /** The track on the lock screen and in the media notification; the first call puts this player there. */
  nowPlaying(m: AudioMetadata) {
    if (this.lockScreen) return this.p.updateLockScreenMetadata(m);
    this.lockScreen = true;
    this.p.setActiveForLockScreen(true, m, {
      showSeekForward: false,
      showSeekBackward: false,
      showNextTrack: true,
      showPreviousTrack: true,
    });
  }

  /**
   * Another player took the lock screen (`nowPlaying` on it): this one only forgets it had it. Telling the native side
   * would clear the new one's (iOS clears whichever is active).
   */
  yieldLockScreen() {
    this.lockScreen = false;
  }

  /** Casting: the cast service's session takes the lock screen; the next `nowPlaying` brings this player back. */
  leaveLockScreen() {
    if (!this.lockScreen) return;
    this.lockScreen = false;
    this.p.setActiveForLockScreen(false);
  }

  addEventListener(kind: Kind, fn: () => void) {
    const set = this.fns.get(kind) ?? new Set();
    this.fns.set(kind, set);
    set.add(fn);
  }
  removeEventListener(kind: Kind, fn: () => void) {
    this.fns.get(kind)?.delete(fn);
  }

  private emit(kind: Kind) {
    for (const fn of [...(this.fns.get(kind) ?? [])]) fn();
  }

  private status(s: AudioStatus) {
    if (!this.uri) return;
    // `isLoaded`, not `playbackState`: that string is "ready" on Android but "readyToPlay" on iOS (and there the
    // player's, not the current item's).
    if (this.stale) {
      // ponytail: iOS tells them apart by position; an old track left within 1 s of the new one's start can leak its
      // length there. Android waits for its BUFFERING.
      const old = this.os === "android" || Math.abs(s.currentTime - this.time) > 1;
      if (s.isLoaded && !s.error && old) return;
      this.stale = false;
    }
    if (s.isLoaded && !s.error) this.loaded = true;
    if (!this.meta && s.duration > 0) {
      this.meta = true;
      this.duration = s.duration;
      this.emit("loadedmetadata");
    }
    this.moving = s.playing && !s.didJustFinish;
    if (s.currentTime !== this.time && !this.ended) {
      this.time = s.currentTime;
      this.at = this.now();
      this.emit("timeupdate");
    } else this.at = this.now();
    if (s.didJustFinish) {
      if (this.ended) return;
      this.ended = true;
      this.starting = false;
      if (!this.paused) {
        this.paused = true;
        this.emit("pause");
      }
      return this.emit("ended");
    }
    if (s.playing) {
      this.starting = false;
      // Played from the lock screen or the headset.
      if (this.paused && !this.ended) {
        this.paused = false;
        this.emit("play");
      }
      return;
    }
    // Paused by the system (lock screen, a call, headphones pulled) or the stream failed. Not a stall or a seek: iOS
    // keeps those loaded and not playing, but waiting to play. Not `isBuffering`: iOS also sets it while paused with
    // an empty buffer, which would hide a pause during a stall. Android sends "playing" or "paused" here.
    const waiting = s.timeControlStatus === "waitingToPlayAtSpecifiedRate";
    if (!this.paused && (s.error || (!this.starting && s.isLoaded && !waiting))) {
      this.paused = true;
      this.starting = false;
      this.emit("pause");
    }
    // As an element's `error`: the stream could not be loaded or played.
    if (s.error && !this.failed) {
      this.failed = true;
      this.emit("error");
    }
  }
}
