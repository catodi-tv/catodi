// The player (restyled to DeskPlayer, PhonePlayer, PhoneResume and TvPlayer in W6.3, README "Build
// defaults" 3–7 and 11 in W8.4; products/video/playback/spec.md): the player screen, the resume dialog, a playback
// session for this device's profile, the picture (src/Video), our own controls with the ui-core Scrubber (time and
// trickplay on hover), sound and subtitle Menus grouped by the profile's languages with the audio offset Stepper,
// why it plays like this, the skip button while a marker runs, the next-episode card, a heartbeat that feeds play
// state and the report, and the error screen over the dimmed last frame. No cat here (principle 8).
import { copyText } from "@catodi/account-ui";
import type { Schemas } from "@catodi/client";
import {
  createRun,
  DEFAULT_PLAYBACK,
  errorNote,
  markerAction,
  nextUp,
  type OtherSubtitle,
  otherFileSubtitles,
  parseQueue,
  playbackQuality,
  playTarget,
  queueParam,
  queueParams,
  reportKeptBy,
  resumeRewind,
  seekRow,
  startTurns,
  upNextItem,
} from "@catodi/client/playback";
import { steered } from "@catodi/client/remote";
import type { Key } from "@catodi/i18n";
import {
  channelsName,
  codecName,
  decodeCeiling,
  plainParams,
  qualityBadge,
  qualityChoices,
  trackNotes,
} from "@catodi/lang/streams";
import {
  BackButton,
  BarButton,
  Button,
  backPlace,
  chapterStep,
  color,
  Dialog,
  decorative,
  Field,
  Focusable,
  finePointer,
  Icon,
  type IconName,
  isTV,
  KEY_PEEK_MS,
  Menu,
  type MenuSection,
  mono,
  Notice,
  opacity,
  Picture,
  PlaybackError,
  type PressState,
  radius,
  Scrubber,
  SeekGlyph,
  Stepper,
  shadow,
  sheetFoot,
  signedMs,
  size,
  space,
  stateFill,
  type TrickTile,
  tvLit,
  tvSafe,
  type,
  useTvFocus,
  Veil,
} from "@catodi/ui-core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { requireOptionalNativeModule } from "expo";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BackHandler,
  Image,
  Platform,
  Settings,
  StyleSheet,
  Text,
  TVFocusGuideView,
  useTVEventHandler,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ApiError, api, call, errorKey, isWeb, serverBase } from "../../src/api";
import { brightness } from "../../src/brightness";
import { castLoad, castMedia, pickReceiver, type RemoteControl, type RemoteState, useCastState } from "../../src/cast";
import { device } from "../../src/device";
import { playStart, useRecords, useWho } from "../../src/downloads";
import { CHAIN_MS, levelAt, nextTap, pinched, pinchFill, TAP2_MS, type Taps } from "../../src/gestures";
import { lang, t } from "../../src/i18n";
import { HardwareKeys } from "../../src/keys";
import { artUrl, langName } from "../../src/library";
import { savedItem } from "../../src/offline";
import {
  absolute,
  activeMarker,
  appBuild,
  audioOffsets,
  audioOrdinal,
  type CopyPick,
  castGone,
  clock,
  clockTime,
  DOUBLE_MS,
  endedEarly,
  endsAt,
  errorBody,
  eventLog,
  type Fallback,
  fallbackAfter,
  firstStart,
  forcedIn,
  frameMs,
  giveUpKey,
  goneAction,
  HOLD_TICK_MS,
  hudHideIn,
  keptPick,
  modeKey,
  type NativeBuild,
  nativeKey,
  noteKey,
  PLAYER_KEYS,
  type PlayerKey,
  pickCopy,
  pickedCopy,
  pickedScreen,
  playButtonState,
  playerKey,
  playerLayout,
  type QualityRow,
  qualityPref,
  qualityRows,
  refusedCodec,
  retryBudget,
  type Session,
  seekStep,
  skipKey,
  speedLabel,
  startGuard,
  startProfile,
  stateEvents,
  stepVolume,
  subtitleToggle,
  type TrackGroup,
  type TvEvent,
  titleBack,
  titleLinkShown,
  touchTap,
  trackGroups,
  trickFrame,
  tvAwake,
  tvKey,
  unplayable,
  unreachable,
  upNextAt,
  upNextShown,
  volumePref,
  withSubtitles,
  withTrickplay,
} from "../../src/player";
import { EpisodesSheet } from "../../src/player-episodes";
import { MoreMenu, useNow, VolumeBar } from "../../src/player-more";
import { type AndroidCaps, APPLE_PROBES, type DeviceProfile, nativeProfile, webProfile } from "../../src/probe";
import { parseQuality, qualityName, qualityParam } from "../../src/quality-pick";
import { queryClient, useScope } from "../../src/query";
import { PlayOnTvSheet, type TvCommand, tvCommands, useTvs } from "../../src/remote";
import { useSession } from "../../src/session";
import { timeLeft } from "../../src/title";
import { type Level, TouchPicture } from "../../src/touch-picture";
import { Failed } from "../../src/ui";
import { AirPlayButton, useFullscreen, useLandscapeOnPhone, Video, type VideoHandle } from "../../src/Video";
import { type Cue, cueAt, cueLook, DEFAULT_LOOK, parseVtt, type SubLook, subSizeKey, subSizes } from "../../src/vtt";

type Item = Schemas["Item"];
type PlayerScreen = Schemas["PlayerScreen"];
/** `from=title`: the title page opened the player, so the resume dialog has no "Zur Titelseite" link. */
/** `pick`: how the person got to the copy (`rowParams` sends `chosen`, the error screen `once`), the start's `copyPick`. */
/** `queue`: the titles that play after this one (APP-4: a collection in order, a person's titles), comma-separated. */
type Params = {
  it: string;
  copy?: string;
  lang?: string;
  pick?: string;
  /** The title page's Version pick, a file of `copy`: sent as `versionId` (owner, 13 Dec 2026). */
  version?: string;
  start?: string;
  from?: string;
  queue?: string;
  /** The title page's Quality pick for this playback only: a height or "auto" (`qualityParam`). */
  quality?: string;
};
/** The profile's languages, in its order: sound, and subtitles (its subtitle languages, then its sound ones). */
type Mine = { audio: readonly string[]; subtitles: readonly string[] };

export function deviceProfile(): DeviceProfile {
  if (isWeb) {
    const v = document.createElement("video");
    return {
      ...webProfile({
        canPlay: (x) => v.canPlayType(x),
        mse: typeof MediaSource !== "undefined" ? (x) => MediaSource.isTypeSupported(x) : undefined,
        hdr: typeof matchMedia !== "undefined" && matchMedia("(dynamic-range: high)").matches,
        ua: navigator.userAgent,
      }),
      ...appBuild(null),
    };
  }
  const model = (Platform.constants as { Model?: string } | undefined)?.Model;
  // modules/catodi-keys: what an Apple or Android device decodes and the build; a build without it says nothing.
  const keys = requireOptionalNativeModule<{
    hdr?(): boolean;
    decodes?(types: string[]): { types: boolean[]; hevc: boolean; screen: [number, number] };
    codecs?(): AndroidCaps;
    build?(): NativeBuild;
  }>("CatodiKeys");
  const d = Platform.OS === "ios" ? keys?.decodes?.(APPLE_PROBES) : undefined;
  const yes = new Set(APPLE_PROBES.filter((_, i) => d?.types[i]));
  return {
    ...nativeProfile(
      Platform.OS === "ios" ? "ios" : "android",
      !!Platform.isTV,
      model,
      String(Platform.Version),
      d ? { plays: (x) => yes.has(x), hevc: d.hevc, screen: d.screen, hdr: keys?.hdr?.() ?? false } : undefined,
      Platform.OS === "android" ? androidCaps(keys?.codecs) : undefined,
    ),
    ...appBuild(keys?.build?.() ?? null),
  };
}

/** Android's decoders, asked once per app run (they do not change while it runs); a build without the module: none. */
let androidMemo: AndroidCaps | undefined;
const androidCaps = (codecs?: () => AndroidCaps) => {
  try {
    if (!androidMemo && codecs) androidMemo = codecs();
  } catch {} // a decoder list that throws leaves the vendor pages' profile
  return androidMemo;
};

/**
 * Back to where the player was opened from, once per player: AVPlayer reports the end again after a seek past it, and
 * a second back left the title for the screen before it (Home on the Apple TV).
 */
function useLeave() {
  const left = useRef(false);
  return useCallback(() => {
    if (left.current) return;
    left.current = true;
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, []);
}

/** The account's "Schaust du noch?" number, read when an episode ends (kept here: the player remounts per episode). */
const stillAfter = { n: DEFAULT_PLAYBACK.stillWatchingAfter };
/** Episodes in a row that ended without a tap, click or key (the TV's twin in apps/tv-web/src/player.tsx). */
const run = createRun(() => stillAfter.n);
/** What plays after this item, and the queue left after it. */
type UpNext = { item: Item; queue: string[] };
const reasonText = (r: { code: string; params?: Record<string, string | number> }) =>
  t(`playback.reason.${r.code}` as Key, plainParams(r.params));

/**
 * A plain Play of an item that is downloaded on this device plays the file, online or not (AND-17: offline, the stream
 * failed while the download sat there). A picked copy or language still streams.
 */
export default function PlayRoute() {
  const { it, copy, lang, start } = useLocalSearchParams<Params>();
  const local = savedItem(useRecords().saved, serverBase(), useWho(), it);
  const id = !copy && !lang ? local?.id : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `local` is the record of `id`
  useEffect(() => {
    if (!id || !local) return;
    let gone = false;
    const go = (at: number | string) => {
      if (!gone) router.replace({ pathname: "/downloads/play", params: { dl: id, start: String(at) } });
    };
    // "resume" (autoplay, Next) as a plain Play: the newer of the server's place and this device's.
    if (start && start !== "resume") go(start);
    else void playStart(local).then(go);
    return () => {
      gone = true;
    };
  }, [id, start]);
  return id ? null : <Player />;
}

function Player() {
  useLandscapeOnPhone();
  useFullscreen();
  const leave = useLeave();
  const {
    it,
    copy,
    lang,
    pick,
    version,
    start: asked,
    from: opener,
    queue: queued,
    quality,
  } = useLocalSearchParams<Params>();
  const scope = useScope();
  const { me } = useSession();
  const base = useQuery({
    queryKey: [...scope, "player", it],
    queryFn: () => call(api().GET("/api/v1/screens/player/{it}", { params: { path: { it } } })),
    staleTime: 0,
    gcTime: 0,
  });
  // A picked copy plays its own file in its own language: the screen for that start, so resume and markers fit it.
  const query = base.data ? pickedScreen(base.data, copy, lang, pick) : undefined;
  const forPick = useQuery({
    queryKey: [...scope, "player", it, query?.copyId, query?.copyPick],
    queryFn: () => call(api().GET("/api/v1/screens/player/{it}", { params: { path: { it }, query } })),
    enabled: !!query,
    staleTime: 0,
    gcTime: 0,
  });
  const screen = query ? forPick : base;
  const [start, setStart] = useState<number | null>(null);
  const s = screen.data;
  // The title, for the resume dialog's backdrop and the sound menu's "Originalsprache".
  const ti = s?.item.titleId ?? "";
  const title = useQuery({
    queryKey: [...scope, "title", ti],
    queryFn: () => call(api().GET("/api/v1/titles/{ti}", { params: { path: { ti } } })),
    enabled: !!ti,
  });
  // The profile's languages order the track menus.
  const profiles = useQuery({
    queryKey: [...scope, "profiles"],
    queryFn: () => call(api().GET("/api/v1/profiles")),
    enabled: !!me,
    staleTime: 60_000,
  });
  // No chosen profile yet is the first one, as on the server (core/profiles `active`; tv-web does the same).
  const items = profiles.data?.items ?? [];
  const profile = items.find((x) => x.id === me?.profile?.id) ?? items[0];
  const mine: Mine = {
    audio: profile?.audioLanguages ?? [],
    subtitles: [...(profile?.subtitleLanguages ?? []), ...(profile?.audioLanguages ?? [])],
  };
  // The prompt's answer, else the title page's choice, else from the start when not started or watched; null asks.
  const from = start ?? (s ? firstStart(asked, s.resume) : null);
  // Kept once known: a refetched screen (a resume point written meanwhile) must not bring the prompt back.
  useEffect(() => {
    if (start === null && from !== null) setStart(from);
  }, [start, from]);

  // What plays after this one: the next episode, else the queue's next title (ready before the end).
  const queue = parseQueue(queued);
  const up = useQuery({
    queryKey: [...scope, "up-next", it, s?.next?.id ?? "", queueParam(queue)],
    queryFn: async (): Promise<UpNext | null> => {
      const next = s?.next ?? null;
      const n = await nextUp(next, queue, async (ti) =>
        playTarget(await call(api().GET("/api/v1/screens/title/{ti}", { params: { path: { ti } } }))),
      );
      if (!n) return null;
      if (next && n.itemId === next.id) return { item: next, queue: n.queue };
      const ps = await call(api().GET("/api/v1/screens/player/{it}", { params: { path: { it: n.itemId } } }));
      return { item: upNextItem(ps), queue: n.queue };
    },
    enabled: !!s,
    staleTime: 0,
  });

  if (!s || from === null)
    return s?.resume ? (
      <Resume
        screen={s}
        copyId={pickCopy(s, copy, lang)}
        backdrop={title.data?.backdrop?.url ?? null}
        runtimeMs={title.data?.runtimeMs ?? null}
        titleLink={titleLinkShown(opener, false)}
        onStart={setStart}
      />
    ) : (
      <View role="main" style={styles.black}>
        <View style={styles.center}>
          {screen.error ? (
            <Failed of={screen} />
          ) : (
            <Text role="status" style={[type.label, { color: color.cream }]}>
              {t("playerStarting")}
            </Text>
          )}
          <Button label={t("back")} onPress={leave} variant="glass" icon="back" />
        </View>
      </View>
    );
  const chosen = pickCopy(s, copy, lang);
  return (
    <Playing
      key={`${it}:${from}`}
      itemId={it}
      titleId={s.item.titleId}
      copyId={chosen}
      copyPick={pickedCopy(s, copy, lang, pick)}
      versionId={version && chosen === copy ? version : undefined}
      copies={s.copies}
      quality={parseQuality(quality)}
      startMs={from}
      title={s.titleName || s.item.name}
      subtitle={
        s.item.kind === "episode" && s.item.season !== null && s.item.number !== null
          ? `${t("playerEpisode", { season: s.item.season, n: s.item.number })} · ${s.item.name}`
          : undefined
      }
      next={up.data?.item ?? null}
      nextQueue={up.data?.queue}
      from={opener}
      queue={queue}
      episodeNumber={s.item.kind === "episode" ? s.item.number : null}
      season={s.item.kind === "episode" ? s.item.season : null}
      mine={mine}
      look={profile && { id: profile.id, size: profile.subtitleSize, box: profile.subtitleBox, keep: !me?.locked }}
      originalLanguage={title.data?.originalLanguage ?? null}
      art={title.data?.backdrop?.url ?? s.item.still?.url ?? null}
    />
  );
}

/** "Deutsch · Director's Cut": the copy's language and edition. */
const copyLine = (c?: { audioLanguage: string | null; edition: string | null }) =>
  c ? [c.audioLanguage ? langName(c.audioLanguage) : null, c.edition].filter(Boolean).join(" · ") : "";

/**
 * The resume dialog (README build default 6; PhoneResume): a `glass-layer` Dialog over the title's backdrop dimmed
 * with the veil; on it the backdrop (16:9, a bottom veil), the name with the episode line, a 4px progress bar with the
 * time left, the note when the spot is estimated (another edition, D5), then "Fortsetzen ab …" (Enter), "Von vorne"
 * and "Zurück" (Esc, a click outside). Cover and name are no links; a quiet "Zur Titelseite" comes last when the
 * dialog was not opened from the title page. Below 768px the Dialog is a bottom sheet with a small still.
 */
function Resume(p: {
  screen: Pick<PlayerScreen, "item" | "titleName" | "copies" | "resume">;
  copyId: string;
  backdrop: string | null;
  /** The title's runtime, when the item has none of its own (the progress bar and "x min left"). */
  runtimeMs?: number | null;
  titleLink: boolean;
  onStart: (ms: number) => void;
}) {
  const leave = useLeave();
  const { width } = useWindowDimensions();
  const sheet = !isTV && width < 768;
  const s = p.screen;
  const r = s.resume as NonNullable<PlayerScreen["resume"]>;
  const art = p.backdrop ?? s.item.still?.url ?? null;
  const pic = art ? artUrl(art, serverBase()) : null;
  const episode =
    s.item.kind === "episode" && s.item.season !== null && s.item.number !== null
      ? `${t("playerEpisodeShort", { season: s.item.season, n: s.item.number })} · ${s.item.name}`
      : null;
  const name = s.titleName || s.item.name;
  // The version's duration, as Continue watching's time left uses it (TV-N3); the runtime only when unknown.
  const run = r.durationMs ?? s.item.runtimeMs ?? p.runtimeMs ?? 0;
  const resume = () => p.onStart(r.positionMs);
  // The web's Modal traps the focus on its first element (the scrim); Resume takes it, so Enter and Tab start there.
  useEffect(() => {
    if (!isWeb) return;
    const timer = setTimeout(() =>
      document
        .querySelector<HTMLElement>(`[aria-modal="true"][aria-label="${t("playerResumeTitle")}"] [role="button"]`)
        ?.focus(),
    );
    return () => clearTimeout(timer);
  }, []);
  const progress = run ? (
    <View style={styles.resumeProgress}>
      <View style={styles.resumeTrack}>
        <View style={[styles.resumeFill, { width: `${Math.min(100, (100 * r.positionMs) / run)}%` }]} />
      </View>
      <Text style={type.meta}>{timeLeft(r.positionMs, run, t)}</Text>
    </View>
  ) : null;
  return (
    <View role="main" style={styles.black}>
      {pic ? <Image source={{ uri: pic }} style={StyleSheet.absoluteFill} {...decorative} aria-hidden /> : null}
      <View aria-hidden style={styles.resumeDim} />
      <Dialog label={t("playerResumeTitle")} onClose={leave} onEnter={resume} width={isTV ? 760 : 480}>
        {sheet ? (
          <View style={[styles.resumeHead, styles.resumePad]}>
            <View style={styles.resumeThumb}>
              <Picture uri={pic} ratio={16 / 9} small />
            </View>
            <View style={styles.grow}>
              <Text role="heading" aria-level={1} style={type.t3}>
                {name}
              </Text>
              <Text style={type.meta}>
                {[episode, copyLine(s.copies.find((c) => c.id === p.copyId))].filter(Boolean).join(" · ")}
              </Text>
            </View>
          </View>
        ) : pic ? (
          <View style={styles.resumeArt} aria-hidden>
            <Image source={{ uri: pic }} style={StyleSheet.absoluteFill} {...decorative} />
            <Veil kind="bottom" />
          </View>
        ) : null}
        <View style={[styles.resumeBody, styles.resumePad]}>
          {sheet ? null : (
            <View style={styles.resumeName}>
              <Text role="heading" aria-level={1} style={isTV ? type.tvTitle : type.t2}>
                {name}
              </Text>
              {episode ? <Text style={[type.label, { color: color.sand }]}>{episode}</Text> : null}
              <Text style={type.meta}>{copyLine(s.copies.find((c) => c.id === p.copyId))}</Text>
            </View>
          )}
          {progress}
          {r.startOver ? <Text style={[type.meta, styles.estimate]}>{t("playStartOverNote")}</Text> : null}
          <Button
            label={t(r.startOver ? "playFromAbout" : "playFrom", { time: clock(r.positionMs) })}
            onPress={resume}
            icon="play"
            primary
            large
            autoFocus
          />
          <Button label={t("playStartOver")} onPress={() => p.onStart(0)} large />
          <Button label={t("back")} onPress={leave} variant="ghost" />
          {p.titleLink ? (
            <Focusable
              accessibilityRole="link"
              onPress={() => router.replace({ pathname: "/title/[ti]", params: { ti: s.item.titleId } })}
              style={(st: PressState) => [styles.quiet, { backgroundColor: stateFill("transparent", color.sand, st) }]}
            >
              <Text style={[type.label, { color: color.sand }]}>{t("homeToTitle")}</Text>
            </Focusable>
          ) : null}
        </View>
      </Dialog>
    </View>
  );
}

type Phase = "starting" | "playing" | "error" | "stopped";
/** How long a playback start may take before the player says the server is too slow (and offers Retry). */
const START_LIMIT_MS = 30_000;
/** A stall this long shows "Loading…" (a shorter one passes unseen). */
const STALL_SHOWN_MS = 1500;
type Panel = "audio" | "subtitles" | "quality" | "more" | "info" | "report" | "keys" | "tv" | "episodes" | null;
type Beat = {
  positionMs: number;
  paused: boolean;
  buffering: boolean;
  events: ReturnType<ReturnType<typeof eventLog>["drain"]>;
  error?: { code: string; message: string };
};
/**
 * What went wrong: the error code, the lines the screen and its Details show, and whether a report of it reached the
 * server (`kept`: then "Your admin already sees the error.", else a neutral line).
 */
/** `away`: the server could not be reached (`unreachable`): no other copy is offered, and `online` tries again. */
type Failure = { code: string; lines: string[]; kept: boolean; away?: boolean };
/** Marks `kept` when the server's refusal means it kept a report (`reportKeptBy`). */
const keptIf = (kept: { current: boolean }, e: unknown) => {
  if (e instanceof ApiError && reportKeptBy(e.code, e.status)) kept.current = true;
};

type CopyChoice = { id: string; audioLanguage: string | null; edition: string | null };

/** The session calls the player makes: a signed-in person's, or a guest's over a share link (app/g/[token]). */
export type PlayerIo = {
  /**
   * `fallback`: the player failed on this playback's stream, so the server streams or converts (`startProfile`).
   * `maxHeight`: this playback's Quality (`playbackQuality`), null for Auto. `refused`: codecs the device's decoder
   * failed on in this playback (`refusedCodec`), left out of the profile.
   * `recovers`: the session this start replaces after it broke (its report says the player went on).
   * `file`: the copy's file picked for a subtitle it has (PLAY-11), and that subtitle on its first start.
   */
  start(
    startMs: number,
    fallback: Fallback,
    maxHeight: number | null,
    refused: ReadonlySet<string>,
    recovers?: string,
    file?: { versionId: string; subtitle?: Schemas["SubtitleChoice"] },
  ): Promise<Session>;
  beat(
    ps: string,
    body: Beat,
  ): Promise<{
    stop: string | null;
    trickplay?: Session["trickplay"];
    subtitles?: Schemas["PlaybackHeartbeatAnswer"]["subtitles"];
  }>;
  tracks(
    ps: string,
    body: {
      audio?: number;
      subtitle?: number | null;
      audioOffsetMs?: number;
      maxHeight?: number | null;
      positionMs: number;
    },
  ): Promise<Session>;
  /** `positionMs`: where the player stood, so the end keeps it (the last heartbeat may be seconds older). */
  end(ps: string, positionMs?: number): Promise<unknown>;
  /** How the next session's copy was picked (`keptPick`), for a cast of the same playback; none for a guest. */
  pick?: () => CopyPick | undefined;
  /** A guest (no account): no "Report a problem", no way back into the app, stays on the page at the end. */
  guest: boolean;
};

const signedInIo = (
  itemId: string,
  copyId: string,
  titleId?: string,
  picked?: CopyPick,
  versionId?: string,
): PlayerIo => {
  // The pick goes with the first start; later ones of this playback keep the copy's language without remembering it
  // again, and an in-session sound switch hands over to the memory (`keptPick`).
  let pick = picked;
  // A picked version goes with every start until the server says it cannot play here (`versionDropped`).
  let version = versionId;
  return {
    // The audio offset this device keeps for the title goes with every start (W8.3); the Sound menu sets it (W8.4).
    start: async (startMs, fallback, maxHeight, refused, recovers, file) => {
      const audioOffsetMs = titleId ? await audioOffsets(device.kv).get(titleId) : 0;
      const s = await call(
        api().POST("/api/v1/playback-sessions", {
          body: {
            itemId,
            copyId,
            ...(pick ? { copyPick: pick } : {}),
            ...(version ? { versionId: version } : {}),
            startMs,
            deviceProfile: startProfile({ ...deviceProfile(), ...(maxHeight ? { maxHeight } : {}) }, fallback, refused),
            ...(audioOffsetMs ? { audioOffsetMs } : {}),
            ...(recovers ? { recovers } : {}),
            ...file,
          },
        }),
      );
      pick = keptPick(pick);
      if (s.versionDropped) version = undefined;
      return s;
    },
    beat: (ps, body) => call(api().PATCH("/api/v1/playback-sessions/{ps}", { params: { path: { ps } }, body })),
    tracks: async (ps, body) => {
      const s = await call(api().POST("/api/v1/playback-sessions/{ps}/tracks", { params: { path: { ps } }, body }));
      if (body.audio !== undefined) pick = undefined;
      return s;
    },
    // keepalive: the end of a closing tab still arrives.
    end: (ps, positionMs) =>
      call(
        api().DELETE("/api/v1/playback-sessions/{ps}", {
          params: { path: { ps }, query: positionMs === undefined ? {} : { positionMs: Math.round(positionMs) } },
          keepalive: true,
        }),
      ),
    pick: () => pick,
    guest: false,
  };
};

/** An audio offset change waits this long for the next step before the stream restarts with it. */
const OFFSET_SETTLE_MS = 700;
/** A row of the TV remote's Left or Right presses settles into one seek after this pause (`seekRow`, tv-web's too). */
const SEEK_SETTLE_MS = 700;
/**
 * Test only: launched with `-catodiTestHudSticky 1` (the iOS simulator tour; iOS hands launch arguments to
 * NSUserDefaults, which Settings reads), the controls never hide on their own, so UI automation slower than the 4 s
 * hide (Maestro takes about 4 s per tap while the picture moves) taps them like a person. Off in every normal launch.
 */
const HUD_STICKY = Platform.OS === "ios" && String(Settings.get("catodiTestHudSticky")) === "1";

/** The group heads of a track menu: the profile's languages under the menu's own name, then the rest. */
const groupTitle = (g: TrackGroup<unknown>, menu: string, alone: boolean) =>
  g.kind === "commentary" ? t("playerTracksCommentary") : g.kind === "own" || alone ? menu : t("playerTracksOther");

// Android TV: the player keeps the D-pad's focus inside it, never on the screen it covers. react-native-web has no
// focus guide; a View there drops the trap props.
const PlayerRoot = (isTV ? TVFocusGuideView : View) as typeof TVFocusGuideView;

export function Playing(p: {
  itemId: string;
  /** For what this device keeps per title (the audio offset); none for a guest. */
  titleId?: string;
  copyId: string;
  /** How the person got to `copyId` (video.state "Copy picks"): `chosen` on the title page, `once` on the error screen. */
  copyPick?: CopyPick;
  /** The title page's Version pick (a file of `copyId`); dropped once the server could not play it. */
  versionId?: string;
  /** The item's other copies, offered on the error screen (none for a guest). */
  copies?: CopyChoice[];
  /** The title page's Quality pick: this playback only (undefined: the device's kept choice). */
  quality?: number | null;
  startMs: number;
  title: string;
  /** Under the title: season and episode (the player adds the language heard and the copy's edition). */
  subtitle?: string;
  /** The next episode (or the queue's next title), for the countdown card and the Next button. */
  next: Item | null;
  /** The queue that goes on with `next` (APP-4). */
  nextQueue?: string[];
  /** This item's own queue: kept when the error screen opens another copy of it. */
  queue?: string[];
  /** `from=title`: the title page opened the player (or lies under it); else Back goes to it first (`titleBack`). */
  from?: string;
  /** This episode's number: "auto except episode 1" skips from episode 2 on. */
  episodeNumber?: number | null;
  /** An episode's season: the Episodes button opens it (PG-9); none for a film or a guest. */
  season?: number | null;
  /** The profile's languages, first in the track menus. */
  mine?: Mine;
  /** The profile's subtitle look, changed from the subtitle menu (none for a guest: the default, no menu rows). */
  /** `keep`: the profile saves the pick; a locked (shared demo) account keeps it for this playback only. */
  look?: SubLook & { id: string; keep: boolean };
  /** The title's original language: "Originalsprache" on its sound tracks. */
  originalLanguage?: string | null;
  /** The backdrop or still shown from the tap until the first frame plays (a relative art URL). */
  art?: string | null;
  io?: PlayerIo;
}) {
  const leave = useLeave();
  // Fixed for the player's life: the screen remounts it (its key) for another item or start. The copy too: a refetched
  // screen names another default copy once a sound switch is remembered, and following it re-ran the start effect at
  // the first start's position (IOS-7: 0:00 instead of 2:50).
  const [copyId] = useState(p.copyId);
  const [io] = useState(() => p.io ?? signedInIo(p.itemId, copyId, p.titleId, p.copyPick, p.versionId));
  const [stopKey, setStopKey] = useState<"playerStopped" | "guestStopped">("playerStopped");
  const [session, setSession] = useState<Session | null>(null);
  const [phase, setPhase] = useState<Phase>("starting");
  const [failure, setFailure] = useState<Failure>({ code: "", lines: [], kept: false });
  const [reporting, setReporting] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const [from, setFrom] = useState(p.startMs);
  const [pos, setPos] = useState(p.startMs);
  const [playing, setPlaying] = useState(false);
  // A stall after the first frame says "Loading…" after a moment (the stall watch reopens only after 25 s).
  const [buffering, setBuffering] = useState(false);
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (!buffering) return setStalled(false);
    const t = setTimeout(() => setStalled(true), STALL_SHOWN_MS);
    return () => clearTimeout(t);
  }, [buffering]);
  // Until the first frame plays: the art and "Starting…" (or "Preparing the stream…" while the server converts).
  const [began, setBegan] = useState(false);
  /** The stream that has shown a picture: what a failure means is about the stream that failed, not the playback. */
  const shownUrl = useRef<string | null>(null);
  /** The stream switched while paused: the new one loads without playing until play is pressed (ATV-10). */
  const [hold, setHold] = useState(false);
  // The full screen button says what it does now (web): enter or leave.
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!isWeb || isTV) return;
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  /** The browser blocked the start without a tap: Play instead of "Starting…" (PLAY-3). */
  const [blocked, setBlocked] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [shown, setShown] = useState(true);
  // Touch: a tap hid the controls over a paused picture (they stay away until a tap or play brings them back).
  const [clearStill, setClearStill] = useState(false);
  useEffect(() => {
    if (playing) setClearStill(false);
  }, [playing]);
  // Picture in picture on Android shrinks this whole screen into the small window: the controls stay away meanwhile.
  const [pipOn, setPipOn] = useState(false);
  const [nextCancelled, setNextCancelled] = useState(false);
  // The speed of this title (DeskPlayerMore): not kept, a new title starts at 1. Keys: where a key seek will land.
  const [rate, setRate] = useState(1);
  const [peek, setPeek] = useState<number | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const now = useNow();
  const scope = useScope();
  // The account's playback settings (W14.2): skip modes, the autoplay countdown, "Schaust du noch?". The defaults
  // stand until they arrive, when the server cannot be reached, and for a guest.
  const settings = useQuery({
    queryKey: [...scope, "playback-settings"],
    queryFn: () => call(api().GET("/api/v1/me/playback-settings")),
    enabled: !p.io?.guest,
    retry: false,
    staleTime: 60_000,
  });
  const prefs = settings.data ?? DEFAULT_PLAYBACK;
  stillAfter.n = prefs.stillWatchingAfter;
  /** Seconds before the next one starts by itself; null: autoplay off, the card waits for a press. */
  const delayS = prefs.autoplayNextSeconds || null;
  /** "Schaust du noch?" is up (how many ended in a row); the next one waits for an answer. */
  const [still, setStill] = useState<number | null>(null);
  // Where the open menu hangs: the right edge of the button that opened it (web).
  const [anchor, setAnchor] = useState<number | null>(null);
  const anchors = useRef<Record<string, View | null>>({});
  const [cues, setCues] = useState<Cue[]>([]);
  const [offset, setOffset] = useState(0);
  const offsetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const video = useRef<VideoHandle>(null);
  const live = useRef({ pos: p.startMs, paused: true, buffering: false, stalled: false });
  const log = useRef(eventLog()).current;
  // The resume point until the picture really got there: a 0 before the first seek lands is never reported (W8b.1).
  const guard = useRef(startGuard(p.startMs));
  const ps = session?.id;
  const insets = useSafeAreaInsets();
  // Chromecast (W6.12): the button shows once a receiver is found; casting hands the item over at this position.
  const castable = useCastState(isWeb && !isTV && !io.guest) !== "none";
  // Play on TV (products/video/remote): hands this item to one of the account's TVs; this device stops.
  const tvs = useTvs(30_000, !io.guest);
  const tvOn = !io.guest && !!session && (tvs.data?.items.length ?? 0) > 0;
  const toTv = () => {
    video.current?.pause();
    setPanel("tv");
  };
  const [receiver, setReceiver] = useState<string | null>(null);
  const castHere = () =>
    void pickReceiver().then((name) => {
      if (!name) return;
      video.current?.pause();
      setFrom(Math.round(live.current.pos));
      setSession(null); // ends this device's session (the effect below)
      setReceiver(name);
    });
  // Whether this failure's report reached the server: an accepted error heartbeat, or a refusal the server keeps a
  // report of (`reportKeptBy`). Reset when the person tries again.
  const kept = useRef(false);
  const fail = (code: string, lines: string[], away = false) => {
    setFailure({ code, lines: lines.filter(Boolean), kept: kept.current, away });
    setReporting(false);
    setPhase("error");
  };

  // The player opens a new session by itself when the stream breaks or stands still (W10b.1): a few tries with
  // growing waits (retryBudget), the spinner meanwhile, then the error screen. `recover` and `begin` call each other.
  const budget = useRef(retryBudget()).current;
  const recovering = useRef(false);
  /** The player failed on this playback's stream: every later start streams or converts instead (`fallbackAfter`). */
  const fallback = useRef<Fallback>(null);
  /** Codecs the device's decoder failed on (`refusedCodec`): later starts leave them out, so the server converts them. */
  const refused = useRef(new Set<string>()).current;
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoverRef = useRef<(why: string, away?: boolean) => void>(() => {});
  /** The session the recovery replaces: the new one's start names it, so its report says the player went on. */
  const broke = useRef<string | undefined>(undefined);
  /** The copy's file this playback plays since a subtitle of it was picked (PLAY-11); none: the server's pick. */
  const file = useRef<{ versionId: string; subtitle?: Schemas["SubtitleChoice"] } | undefined>(undefined);
  /** A new session on another file is on its way: "Loading…", not "Reconnecting…". */
  const [switching, setSwitching] = useState(false);
  const recover = useCallback((why: string, away?: boolean) => recoverRef.current(why, away), []);
  /** The waiting try itself: the network coming back (`online`, web) runs it at once (TV-N14). */
  const retryNow = useRef<(() => void) | null>(null);

  // Each start is a turn: an answer that arrives after its time limit, a newer start or a Quality pick while loading
  // is ignored, and its session is ended at once (`startTurns`).
  const [turns] = useState(() => startTurns((id) => void io.end(id).catch(() => {})));
  // This playback's Quality (`playbackQuality`): the title page's pick, else the kept choice; what the last start asked.
  const [quality] = useState(() => playbackQuality(qualityPref(device.kv), p.quality));
  const [asked, setAsked] = useState<number | null>(null);
  // The loading Quality menu: no class above what this device decodes (an A10 iPad: 1080).
  const ceiling = useMemo(() => decodeCeiling(deviceProfile().video), []);
  const begin = useCallback(
    (startMs: number) => {
      setPhase("starting");
      setHold(false);
      const n = turns.next();
      // A server that never answers the start leaves "Starting…" for good: after START_LIMIT_MS it counts as failed
      // (`timeout`), so the error screen (or the recovery's next try) takes over.
      const late = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new ApiError("timeout", 0)), START_LIMIT_MS),
      );
      // This playback's Quality goes with every start of it (owner, 7 Dec); the badge says it while loading.
      const started = Promise.resolve(quality.get()).then((cap) => {
        if (turns.current(n)) setAsked(cap);
        const f = file.current;
        return io.start(startMs, fallback.current, cap, refused, recovering.current ? broke.current : undefined, f);
      });
      // A session answered too late (after the time limit, a newer start or closing) still runs on the server, maybe
      // a transcode: it is ended at once.
      turns.watch(n, started);
      Promise.race([started, late]).then(
        (s) => {
          if (!turns.current(n)) return;
          guard.current = startGuard(startMs);
          setFrom(startMs);
          // The server keeps the file's subtitle for the title now; later starts keep only the file.
          if (file.current) file.current = { versionId: file.current.versionId };
          setSwitching(false);
          setSession(s);
          setOffset(s.audioOffsetMs);
          recovering.current = false;
          setPhase("playing");
        },
        (e) => {
          if (!turns.current(n)) return;
          turns.cancel(); // a late answer of this start is not taken any more
          setSwitching(false);
          keptIf(kept, e);
          // Opening again after a stream broke, with the server still away or restarting: wait and try again.
          if (recovering.current && (!(e instanceof ApiError) || e.status === 0 || e.status >= 500))
            return recover("start failed", unreachable(e));
          recovering.current = false;
          const reasons = e instanceof ApiError ? (e.params.reasons as Parameters<typeof reasonText>[0][]) : undefined;
          if (e instanceof ApiError && e.code === "playback.unsupported") unplayable.add(copyId);
          setFailure({
            code: e instanceof ApiError ? e.code : "network",
            lines: [t(errorKey(e)), ...(reasons ?? []).map(reasonText)],
            kept: kept.current,
            away: unreachable(e),
          });
          setPhase("error");
        },
      );
    },
    [io, copyId, recover, turns, quality, refused],
  );
  useEffect(() => begin(p.startMs), [begin, p.startMs]);
  // Closing the player supersedes a start still under way, so its late session is ended too.
  useEffect(() => () => turns.cancel(), [turns]);

  // A Quality pick before the first frame: for this playback only; the start under way is dropped (its late session
  // ended), a session without a frame yet ends, and a new start at the same position carries the new cap.
  const restartAt = (cap: number | null) => {
    quality.pick(cap);
    restart();
  };
  // A subtitle of another file of the copy (PLAY-11): a new session on that file at the position, which every later
  // start of this playback keeps.
  const toFile = (x: OtherSubtitle) => {
    setPanel(null);
    file.current = { versionId: x.versionId, subtitle: x.choice };
    setSwitching(true);
    restart();
  };
  const restart = () => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = null;
    retryNow.current = null;
    setSession(null);
    begin(Math.round(live.current.pos));
  };
  // An expired session (idle too long, a throttled background tab) is no error: a new one at the same position.
  const expired = useRef(false);
  const reopen = useCallback(() => {
    expired.current = false;
    setSession(null); // ends the old one (the effect below)
    begin(Math.round(live.current.pos));
  }, [begin]);
  recoverRef.current = (why: string, away = false) => {
    if (retryTimer.current) return; // one try is already waiting
    const wait = budget.next(live.current.pos, away);
    if (wait === null) {
      recovering.current = false;
      retryTimer.current = null;
      return fail(why, [t(giveUpKey(why))], away);
    }
    recovering.current = true;
    expired.current = false;
    // No "error" event here: it would land in the new session's report as a failure of its own (PLAY-10).
    if (ps) broke.current = ps;
    // The new stream's report starts afresh: letting go of the broken one is no pause of the viewer's.
    live.current = { pos: live.current.pos, paused: true, buffering: false, stalled: false };
    setSession(null); // ends the old one and takes the stuck picture away
    setPhase("starting");
    const go = () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
      retryTimer.current = null;
      retryNow.current = null;
      begin(Math.round(live.current.pos));
    };
    retryNow.current = go;
    retryTimer.current = setTimeout(go, wait);
  };
  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );
  // The network is back (TV-N14, web only: native has no such event and the waits are short): the waiting try runs
  // now, and a playback that gave up on the server goes on.
  const awayFailed = phase === "error" && !!failure.away;
  useEffect(() => {
    if (!isWeb) return;
    const onOnline = () => {
      if (retryNow.current) retryNow.current();
      else if (awayFailed) begin(Math.round(live.current.pos));
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [awayFailed, begin]);

  /**
   * The player gave up (an error, or an end long before the item's: `endedEarly`): the fallback steps down when the
   * device refused the format, a codec its decoder failed on is left out of later starts (`refusedCodec`), the error
   * heartbeat keeps a report, and a new session follows (or the error screen once the tries are spent).
   */
  const failed = (code: string, message: string) => {
    log.add("error", live.current.pos, code);
    const body = errorBody(code, message);
    const codec = refusedCodec(message);
    if (codec) refused.add(codec);
    // Offline (TV-N14): the network broke the stream, not the format; the wait for it spends no tries.
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (session && !offline)
      fallback.current = fallbackAfter(fallback.current, session.mode, body, shownUrl.current === session.url);
    // The player gave up: the server says whether the session expired (play on) or its conversion failed.
    const gone = ps
      ? io.beat(ps, {
          positionMs: Math.round(live.current.pos),
          paused: false,
          buffering: false,
          events: log.drain(),
          error: body,
        })
      : Promise.resolve();
    gone.then(
      (r) => {
        if (r) kept.current = true; // the error heartbeat reached the server: its report is kept
        // An admin stop ends the session and its segments answer 410: that is a stop, not a failed conversion.
        if (r?.stop) {
          setStopKey(r.stop === "admin" ? "playerStopped" : "guestStopped");
          setPhase("stopped");
        } else recover(code, offline); // the server knows the session and the stream still broke: a new one
      },
      (e) => {
        keptIf(kept, e);
        const what = goneAction(e instanceof ApiError ? e.code : undefined, false);
        if (what === "failed") fail(code, [t("playback.failed"), message]);
        else recover(what === "reopen" ? "session gone" : code, offline); // gone, or the server is away
      },
    );
  };

  // Heartbeat: position, pause, buffering and the events since the last one; an admin stop closes the player.
  const beat = useCallback(
    async (error?: { code: string; message: string }) => {
      if (!ps) return;
      const r = await io
        .beat(ps, {
          positionMs: Math.round(live.current.pos),
          paused: live.current.paused,
          buffering: live.current.buffering,
          events: log.drain(),
          ...(error ? { error: errorBody(error.code, error.message) } : {}),
        })
        .catch((e) => {
          const what = goneAction(e instanceof ApiError ? e.code : undefined, live.current.paused);
          // The server ended the session because its conversion failed (the report is kept): say so at once.
          keptIf(kept, e);
          if (what === "failed") {
            setFailure({ code: "playback.failed", lines: [t("playback.failed")], kept: true });
            setPhase("error");
          } else if (what === "reopen") recover("session gone");
          else if (what === "wait") expired.current = true; // a pause that outlasted the session: the next play reopens
          return null;
        });
      // The address follows the position, so a reload (or the tab back from history) goes on from here (PLAY-2).
      if (r && isWeb && !io.guest) router.setParams({ start: String(Math.round(live.current.pos)) });
      if (r?.stop) {
        setStopKey(r.stop === "admin" ? "playerStopped" : "guestStopped");
        setPhase("stopped");
      } else if (r)
        // Sprites made after the start pop into the scrubber; a subtitle picked while its file was made shows (TV-N2).
        setSession((s) => withSubtitles(withTrickplay(s, ps, r.trickplay), ps, r.subtitles));
    },
    [ps, log, io, recover],
  );
  useEffect(() => {
    if (!ps || !session) return;
    const timer = setInterval(() => beat(), session.heartbeatS * 1000);
    return () => clearInterval(timer);
  }, [ps, session, beat]);
  // Closing the player ends the session with its position (the server also ends one without heartbeats after 60 s);
  // so does closing the tab or leaving by URL (pagehide), which unmounts nothing, so a transcode stops at once.
  useEffect(() => {
    if (!ps) return;
    const gone = () => void io.end(ps, live.current.pos).catch(() => {});
    if (isWeb) window.addEventListener("pagehide", gone);
    return () => {
      if (isWeb) window.removeEventListener("pagehide", gone);
      // Home's Continue watching and the title page read the position the end saves (APP-9): refresh them after it.
      io.end(ps, live.current.pos)
        .catch(() => {})
        .then(() => queryClient.invalidateQueries({ predicate: (q) => q.queryKey[3] === "screen" }));
    };
  }, [ps, io]);
  useEffect(
    () => () => {
      if (offsetTimer.current) clearTimeout(offsetTimer.current);
      if (peekTimer.current) clearTimeout(peekTimer.current);
    },
    [],
  );

  // The chosen text subtitle, drawn by us.
  const sub = session?.subtitles.find((x) => x.selected && x.url);
  useEffect(() => {
    setCues([]);
    if (!sub?.url) return;
    let gone = false;
    fetch(absolute(serverBase(), sub.url))
      .then((r) => (r.ok ? r.text() : ""))
      .then((text) => !gone && setCues(parseVtt(text)))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [sub?.url]);

  // Controls hide after 4 s of playing untouched (hudHideIn); every touch (a new `touched`) starts the 4 s again, and a
  // finger on the scrubber holds them until it lets go.
  const [touched, setTouched] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);
  const poke = useCallback(() => {
    run.key(); // someone is there: "Schaust du noch?" counts from here
    setShown(true);
    setClearStill(false);
    setTouched((n) => n + 1);
  }, []);
  const hideIn = HUD_STICKY ? null : hudHideIn({ shown, playing, panel: !!panel, scrubbing });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `touched` restarts the timer
  useEffect(() => {
    if (hideIn === null) return;
    const timer = setTimeout(() => setShown(false), hideIn);
    return () => clearTimeout(timer);
  }, [hideIn, touched]);
  const onScrub = (on: boolean) => {
    setScrubbing(on);
    poke(); // the release (or a cancelled drag) counts as a touch: 4 s from there
  };

  // Up next (DeskPlayerEnd): the card shows when the credits begin (the marker), else 25 s before the end. A
  // countdown on its button (the account's autoplay seconds, none when it is off) starts the next episode; only
  // "Abspann ansehen" or Esc stop it. Seeking back out of the window brings the card back after a stop.
  const markers = session?.markers ?? [];
  const cardOn = upNextShown(pos, session?.durationMs ?? 0, markers, !!p.next, nextCancelled);
  const [count, setCount] = useState<number | null>(null);
  const toNext = useCallback(() => {
    // At its resume point without asking (owner, 13 Dec, ATV-21), with this playback's Quality pick (owner, 13 Dec).
    if (p.next)
      router.replace({
        pathname: "/play/[it]",
        params: {
          it: p.next.id,
          start: "resume",
          // The title page under this one is the next episode's too.
          ...(p.from === "title" && p.next.titleId === p.titleId ? { from: "title" } : {}),
          ...qualityParam(quality.carried()),
          ...queueParams(p.nextQueue),
        },
      });
  }, [p.next, p.nextQueue, p.from, p.titleId, quality]);
  /** A press on Next: someone is there. */
  const goNext = useCallback(() => {
    run.key();
    toNext();
  }, [toNext]);
  // The countdown ran out or the item ended on its own: after the setting's number in a row, ask first (once).
  const advanced = useRef(false);
  const autoNext = useCallback(() => {
    if (advanced.current || !p.next) return;
    advanced.current = true;
    if (!run.ended()) return toNext();
    video.current?.pause();
    setStill(run.count);
  }, [p.next, toNext]);
  useEffect(() => setCount(cardOn ? delayS : null), [cardOn, delayS]);
  useEffect(() => {
    if (!cardOn || !playing || delayS === null) return;
    const timer = setInterval(() => setCount((c) => (c === null ? null : Math.max(0, c - 1))), 1000);
    return () => clearInterval(timer);
  }, [cardOn, playing, delayS]);
  useEffect(() => {
    if (count === 0) autoNext();
  }, [count, autoNext]);
  useEffect(() => {
    if (nextCancelled && pos < upNextAt(markers, session?.durationMs ?? 0)) setNextCancelled(false);
  }, [nextCancelled, pos, markers, session?.durationMs]);
  useEffect(() => {
    if (!isWeb || !cardOn) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setNextCancelled(true);
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [cardOn]);

  // The subtitle look: the menu's pick shows at once; the profile keeps it for every device.
  const [lookPick, setLookPick] = useState<Partial<SubLook>>({});
  const look: SubLook = { ...DEFAULT_LOOK, ...p.look, ...lookPick };
  const setLook = (change: Partial<SubLook>) => {
    const pr = p.look?.id;
    if (!pr) return;
    setLookPick((x) => ({ ...x, ...change }));
    if (!p.look?.keep) return;
    const body = {
      ...(change.size ? { subtitleSize: change.size } : {}),
      ...(change.box !== undefined ? { subtitleBox: change.box } : {}),
    };
    call(api().PATCH("/api/v1/profiles/{pr}", { params: { path: { pr } }, body }))
      .then(() => queryClient.invalidateQueries({ queryKey: [...scope, "profiles"] }))
      .catch(() => setLookPick({}));
  };

  const switchTracks = useMutation({
    mutationFn: (body: {
      audio?: number;
      subtitle?: number | null;
      audioOffsetMs?: number;
      maxHeight?: number | null;
    }) => io.tracks(ps ?? "", { ...body, positionMs: Math.round(live.current.pos) }),
    onSuccess: (s, body) => {
      const what = body.audioOffsetMs !== undefined ? "offset" : s.url === session?.url ? "subtitle" : "stream";
      if (body.maxHeight !== undefined)
        log.add("quality", live.current.pos, body.maxHeight ? `${body.maxHeight}p` : "auto");
      else log.add("track", live.current.pos, what);
      if (s.url !== session?.url) {
        setHold(live.current.paused); // a switch while paused stays paused (ATV-10)
        guard.current = startGuard(Math.round(live.current.pos));
        setFrom(Math.round(live.current.pos));
      }
      setSession(s);
      // The offset's stepper stays open for the next step; a track pick closes the menu.
      if (body.audioOffsetMs === undefined) setPanel(null);
    },
  });

  // The audio offset (README build default 4): kept for this title on this device at once, sent once the steps settle.
  const changeOffset = (ms: number) => {
    setOffset(ms);
    if (p.titleId) void audioOffsets(device.kv).set(p.titleId, ms);
    if (offsetTimer.current) clearTimeout(offsetTimer.current);
    offsetTimer.current = setTimeout(() => switchTracks.mutate({ audioOffsetMs: ms }), OFFSET_SETTLE_MS);
  };

  /** `quiet`: the player's own jump (an automatic skip), no press: the controls stay as they are. */
  /** When the picture was paused (0: playing): a resume after a long pause steps back (TV-3, `resumeRewind`). */
  const pausedAt = useRef(0);
  /** Where a resume goes on: the position, a few seconds earlier after a long pause; the pause is then over. */
  const caughtUp = () => {
    const to = pausedAt.current ? resumeRewind(Date.now() - pausedAt.current, live.current.pos) : live.current.pos;
    pausedAt.current = 0;
    return to;
  };
  // The TV remote's Left and Right presses (C1-1, as tv-web): one seek once a row of them settles, counted from where
  // the last seek went until the picture is there.
  const [row] = useState(() => seekRow());
  const rowTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(rowTimer.current), []);
  const flushRow = () => {
    clearTimeout(rowTimer.current);
    const to = row.take();
    if (to !== null) seek(to);
  };
  const seek = (ms: number, quiet = false) => {
    const to = Math.max(0, Math.min(ms, session?.durationMs ?? ms));
    row.sought(to);
    if (!quiet) pausedAt.current = 0; // a jump while paused is where it goes on
    log.add("seek", to);
    guard.current.moved();
    video.current?.seek(to);
    setPos(to);
    live.current.pos = to;
    if (!quiet) poke();
  };
  const toggle = () => {
    // On the web the element knows at once; `live` follows its events a moment later (a fast second key press).
    const el = isWeb ? document.querySelector<HTMLVideoElement>('video[data-testid="video"]') : null;
    if (expired.current) {
      live.current.pos = caughtUp();
      return reopen();
    }
    if (el ? el.paused : live.current.paused) video.current?.play();
    else video.current?.pause();
    poke();
  };
  // A click on the picture plays or pauses; a second click within DOUBLE_MS makes it full screen (desktop web) and the
  // two presses' toggles cancel out, so the play state stays. Touch has its own gestures (below).
  const lastPress = useRef(0);
  const pressPicture = () => {
    if (panel) return setPanel(null);
    const at = Date.now();
    const double = at - lastPress.current < DOUBLE_MS;
    lastPress.current = double ? 0 : at;
    toggle();
    if (double && isWeb && !isTV) fullscreen();
  };
  // Touch (phone, tablet, web on touch; src/gestures.ts): a tap closes an open menu, else hides showing controls (paused
  // too) or brings them (touchTap); a double tap on the left or right half jumps 10 s, more taps there chain (+20, +30
  // …) with a ripple; a hold plays at 2× while held; a vertical drag on the left third is brightness, on the right
  // third volume; a swipe down in the middle closes; a pinch fills or fits (kept for the app's session); the lock
  // makes the screen ignore touches until "Unlock?".
  const taps = useRef<Taps | null>(null);
  const [ripple, setRipple] = useState<Taps | null>(null);
  useEffect(() => {
    if (!ripple) return;
    const timer = setTimeout(() => setRipple(null), CHAIN_MS);
    return () => clearTimeout(timer);
  }, [ripple]);
  // A lone tap waits TAP2_MS for a second one (YouTube, Netflix), so a double tap leaves the controls as they were.
  const lone = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(lone.current), []);
  const single = useRef(() => {});
  single.current = () => {
    const act = touchTap({ panel: !!panel, shown: up });
    if (act === "close") return setPanel(null);
    if (act === "show") return poke();
    setShown(false);
    setClearStill(!playing);
  };
  const tapPicture = (x: number) => {
    const tap = nextTap(taps.current, Date.now(), x < width / 2 ? -1 : 1);
    taps.current = tap;
    clearTimeout(lone.current);
    if (tap.n === 0) {
      lone.current = setTimeout(() => single.current(), TAP2_MS);
      return;
    }
    run.key();
    setRipple(tap);
    pausedAt.current = 0; // a jump while paused is where it goes on, no resume rewind undoes it
    seek(live.current.pos + tap.side * 10_000, true);
  };
  const [held, setHeld] = useState(false);
  const holdPicture = (on: boolean) => {
    if (on && !live.current.paused) {
      video.current?.rate(2);
      setHeld(true);
    } else if (!on && held) {
      video.current?.rate(rate);
      setHeld(false);
    }
  };
  const [fill, setFill] = useState(pinched.fill);
  const pinchPicture = (scale: number) => {
    const to = pinchFill(scale, fill);
    if (to === fill) return;
    pinched.fill = to;
    setFill(to);
    setFlash(t(to ? "playerFill" : "playerFit"));
  };
  const levelFrom = useRef(0);
  // On AirPlay the receiver plays the stream itself: the player's own volume does nothing there and the system volume
  // is the receiver's to offer (the Mac's receiver offers none during video), so the swipe leaves volume alone.
  const airplay = useRef(false);
  const shine = useRef(0.5);
  useEffect(() => {
    void brightness?.get().then((v) => {
      shine.current = v;
    });
    return () => brightness?.restore();
  }, []);
  const [volumeSettable] = useState(() => {
    if (!isWeb) return true;
    // iOS Safari keeps a <video>'s volume at 1 (the hardware buttons own it): no volume swipe there.
    const el = document.createElement("video");
    el.volume = 0.5;
    return el.volume === 0.5;
  });
  const levelPicture = (kind: Level, dy: number, h: number, phase: "start" | "move" | "end") => {
    if (kind === "brightness" ? !brightness : !volumeSettable || airplay.current) return;
    if (phase === "start") {
      levelFrom.current = kind === "volume" ? (vol.muted ? 0 : vol.volume) : shine.current;
      return;
    }
    const v = levelAt(levelFrom.current, dy, h);
    if (kind === "volume") setVol({ volume: v, muted: false });
    else {
      shine.current = v;
      brightness?.set(v);
    }
    setFlash(t(kind === "volume" ? "playerVolume" : "playerBrightness", { n: Math.round(v * 100) }));
  };
  const [locked, setLocked] = useState(false);
  const [unlockShown, setUnlockShown] = useState(false);
  useEffect(() => {
    if (!unlockShown) return;
    const timer = setTimeout(() => setUnlockShown(false), 3000);
    return () => clearTimeout(timer);
  }, [unlockShown]);
  const lock = () => {
    setPanel(null);
    setShown(false);
    setLocked(true);
  };

  // Android TV: a phone's pause, resume, seek and stop (src/remote.tsx); re-bound each render for the latest closures.
  useEffect(() => {
    if (!isTV) return;
    const onRemote = (c: TvCommand) => {
      if (c.action === "stop") return leave();
      if (c.action === "pause") video.current?.pause();
      else if (c.action === "resume") video.current?.play();
      else if (c.action === "seek") seek(live.current.pos + c.byMs);
      poke();
    };
    tvCommands.add(onRemote);
    return () => void tvCommands.delete(onRemote);
  });
  // ... and what plays, for the phone's remote screen, every 2 s while a phone steers this TV.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per session, not per track switch
  useEffect(() => {
    if (!isTV || !session) return;
    const send = () =>
      steered.on &&
      call(
        api().PUT("/api/v1/remote/state", {
          body: {
            itemId: p.itemId,
            positionMs: Math.max(0, Math.round(live.current.pos)),
            durationMs: session.durationMs === null ? null : Math.round(session.durationMs),
            paused: live.current.paused,
          },
        }),
      ).catch(() => {});
    send();
    const timer = setInterval(send, 2000);
    return () => {
      clearInterval(timer);
      if (steered.on)
        call(
          api().PUT("/api/v1/remote/state", { body: { itemId: null, positionMs: 0, durationMs: null, paused: true } }),
        ).catch(() => {});
    };
  }, [session?.id, p.itemId]);
  // A short line for what a key changed that the picture does not show (volume, mute).
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    if (!flash) return;
    // Long enough to read: a sentence stays longer than "Sound off".
    const timer = setTimeout(() => setFlash(null), Math.max(1200, flash.length * 60));
    return () => clearTimeout(timer);
  }, [flash]);
  // TV-N5: the server dropped a burned-in subtitle that never showed a picture.
  useEffect(() => {
    if (session?.subtitleDropped) setFlash(t("playerSubtitleDropped"));
    else if (session?.versionDropped) setFlash(t("playerVersionDropped"));
  }, [session]);
  // Volume and mute (web, W12.0): kept on this device; the <video> follows `vol` whenever a picture opens.
  const [vol, setVol] = useState({ volume: 1, muted: false });
  const volLoaded = useRef(false);
  useEffect(() => {
    if (!isWeb) return;
    void volumePref(device.kv)
      .get()
      .then((x) => {
        volLoaded.current = true;
        setVol(x);
      });
  }, []);
  // Phones and tablets: the player's own volume follows `vol` (the touch swipe), not kept.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stream URL is a new player that needs the volume again
  useEffect(() => {
    if (!isWeb) video.current?.volume?.(vol.muted ? 0 : vol.volume);
  }, [vol, session?.url]);
  // The speed follows `rate` whenever a picture opens (a new stream is a new element).
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stream URL needs the speed again
  useEffect(() => video.current?.rate(rate), [rate, session?.url]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stream URL is a new <video> that needs the volume again
  useEffect(() => {
    if (!isWeb) return;
    const el = document.querySelector<HTMLVideoElement>('video[data-testid="video"]');
    if (el) {
      el.volume = vol.volume;
      el.muted = vol.muted;
    }
    if (volLoaded.current) void volumePref(device.kv).set(vol.volume, vol.muted);
  }, [vol, session?.url]);
  // The preview and target ring stay 2 s after the last key (DeskPlayerScrub), like the pointer's hover.
  const showPeek = (ms: number) => {
    setPeek(ms);
    if (peekTimer.current) clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => setPeek(null), KEY_PEEK_MS);
  };
  const lastSub = useRef<number | null>(null);
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  // Read on every press (the handler below is bound once): the position, the session and the open menu of now.
  keyRef.current = (e) => {
    const el = e.target as HTMLElement | null;
    const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
    const k = playerKey(e, { typing, slider: el?.getAttribute?.("role") === "slider" });
    if (!k || !keyApplies(k)) return;
    e.preventDefault();
    // The focused button never sees it (APP-64): react-native-web's Pressable takes Space on keydown, stops it there
    // and presses itself on keyup, so the first Space after a click on "Forward 10 seconds" never reached the player.
    e.stopPropagation();
    keyAct(k);
  };
  // An open menu keeps its arrows, Tab and Esc; only `?` (closing the sheet) passes.
  const keyApplies = (k: PlayerKey) => phase === "playing" && !!session && (!panel || ("act" in k && k.act === "keys"));
  // A phone's or tablet's hardware keyboard (src/keys.tsx): the same keys, but those of the web's <video> only.
  const nativeKeyPress = (key: string) => {
    const k = playerKey({ key, metaKey: false, ctrlKey: false, altKey: false }, { typing: false, slider: false });
    if (k && nativeKey(k) && keyApplies(k)) {
      keyAct(k);
      poke();
    }
  };
  const keyAct = (k: PlayerKey) => {
    if (!session) return;
    // Volume lives in `vol` (web only), which the effect above applies to the <video>.
    if ("seek" in k) {
      seek(pos + k.seek);
      showPeek(Math.max(0, Math.min(pos + k.seek, session.durationMs ?? pos + k.seek)));
    } else if ("chapter" in k) {
      const to = chapterStep(session.chapters, pos, k.chapter);
      if (to !== null) seek(to);
    } else if ("frame" in k) {
      // As on YouTube: pause, then one frame (no frame rate from the probe yet: 1/24 s).
      video.current?.pause();
      seek(pos + k.frame * frameMs());
    } else if ("volume" in k) {
      const volume = stepVolume(vol.volume, k.volume);
      setVol({ volume, muted: false });
      setFlash(t("playerVolume", { n: Math.round(volume * 100) }));
    } else if (k.act === "pip") video.current?.pip?.();
    else if (k.act === "toggle") toggle();
    else if (k.act === "fullscreen") fullscreen();
    else if (k.act === "mute") {
      setVol({ ...vol, muted: !vol.muted });
      setFlash(!vol.muted ? t("playerMuted") : t("playerVolume", { n: Math.round(vol.volume * 100) }));
    } else if (k.act === "subtitles") {
      const on = session.subtitles.find((x) => x.selected);
      if (on) lastSub.current = on.index;
      const next = subtitleToggle(session.subtitles, lastSub.current, p.mine?.subtitles ?? [], langName);
      if (on || next !== null) switchTracks.mutate({ subtitle: next });
    } else if (k.act === "keys") setPanel(panel === "keys" ? null : "keys");
  };
  // Keyboard (web, desktop; owner 26 Nov): Space/K, ←/→ 10 s, ↑/↓ volume, M, F, C, `,`/`.` a frame, `?`.
  useEffect(() => {
    if (!isWeb || isTV) return;
    // In the capture phase, before the focused control: the player's keys are the player's whichever control has focus.
    const down = (e: KeyboardEvent) => keyRef.current(e);
    // Space on a focused button would press it on keyup as well: the player's Space is the only one.
    const up = (e: KeyboardEvent) => {
      if (e.key === " " && playerKey(e, { typing: false, slider: false })) e.preventDefault();
    };
    document.addEventListener("keydown", down, true);
    document.addEventListener("keyup", up);
    return () => {
      document.removeEventListener("keydown", down, true);
      document.removeEventListener("keyup", up);
    };
  }, []);

  // Android TV's remote (W14.9): with the controls hidden OK pauses at once; src/player.ts `tvKey`. react-native-web has
  // no such hook, so the web build calls a no-op (the platform never changes, so the hook order holds).
  // A seek with the controls hidden brings them up with the scrubber focused, where the arrows keep seeking (ATV-7).
  const upRef = useRef(false);
  const scrubFocused = useRef(false);
  // The button over the bare picture that has the focus (tvKey `offer`), and when OK took it: the same press reaches
  // the remote's events too, after the button is gone, and would pause.
  const offer = useRef<"skip" | "next" | null>(null);
  const offerTaken = useRef(0);
  const [scrubFirst, setScrubFirst] = useState(false);
  useEffect(() => {
    if (!shown) setScrubFirst(false);
  }, [shown]);
  // A held arrow: the target moves on every HOLD_TICK_MS (the scrubber's preview shows it) and is sought on release.
  const arrowHold = useRef<{ timer: ReturnType<typeof setInterval>; to: number } | null>(null);
  useEffect(() => () => clearInterval(arrowHold.current?.timer), []);
  const tvEvents: (h: (e: TvEvent) => void) => void = isTV ? useTVEventHandler : () => {};
  tvEvents((e) => {
    const act = tvKey(
      e,
      upRef.current,
      Platform.OS === "ios",
      scrubFocused.current,
      Date.now() - offerTaken.current < 500 ? "skip" : offer.current,
    );
    if (act && !upRef.current) setScrubFirst(act !== "toggle" && act !== "show");
    if (act && act !== "back" && act !== "fwd" && row.pending !== null) flushRow(); // another key: the row's seek first
    if (act === "toggle") toggle();
    else if (act === "back" || act === "fwd") {
      const to = row.add(live.current.pos, act === "back" ? -10_000 : 10_000, session?.durationMs || Infinity);
      showPeek(to);
      clearTimeout(rowTimer.current);
      rowTimer.current = setTimeout(flushRow, SEEK_SETTLE_MS);
    } else if ((act === "hold-back" || act === "hold-fwd") && !arrowHold.current) {
      const dir = act === "hold-back" ? -1 : 1;
      let n = 0;
      let to = row.shown(live.current.pos);
      const step = () => {
        to = Math.max(0, Math.min(to + dir * seekStep(n++), session?.durationMs ?? to));
        if (arrowHold.current) arrowHold.current.to = to;
        showPeek(to);
        poke();
      };
      arrowHold.current = { to, timer: setInterval(step, HOLD_TICK_MS) };
      step();
    } else if (act === "let-go" && arrowHold.current) {
      clearInterval(arrowHold.current.timer);
      seek(arrowHold.current.to);
      arrowHold.current = null;
    }
    if (act || tvAwake(e, upRef.current)) poke();
  });

  const { width, height } = useWindowDimensions();
  const compact = playerLayout(width, height, isTV) === "compact";
  // An upright phone (PhonePlayerTall): the picture is a 16:9 window under the title, the controls sit on and under it.
  const tall = compact && height > width && !isTV;
  // Back's place is the app's (README build default 7): desktop 48px, phone 16px inside the safe area, TV safe area.
  // A phone in landscape (PhonePlayer) is wider than 768px but keeps the phone's place and the icon-only Back.
  const placeWidth = compact ? 0 : width;
  const at = backPlace(placeWidth, isTV);
  const side = {
    paddingLeft: insets.left + at.left,
    paddingRight: insets.right + at.left,
  };
  const windowTop = insets.top + 148;
  const windowH = Math.round(width * (9 / 16));
  const windowBox = { position: "absolute", left: 0, right: 0, top: windowTop, height: windowH } as const;

  // Keyboard (web): Escape closes a menu; an opened menu takes the focus on its chosen row, so arrows and Tab start
  // there. D-pad builds move into it by spatial focus.
  useEffect(() => {
    if (!isWeb || !panel) return;
    const el = document.querySelector<HTMLElement>(
      '#player-panel [aria-checked="true"], #player-panel [role^="menuitem"], #player-panel input',
    );
    el?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPanel(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [panel]);
  // TV: a closed menu hands the focus back to the bar button that opened it (More, also for Quality, Info and Report
  // opened from there); its focused row is gone, and Android would put the focus on Back. `refocus` is true for one
  // render, as the prop asks for the focus only when it turns true.
  const opener = useRef<Panel>(null);
  const [refocus, setRefocus] = useState<Panel>(null);
  useEffect(() => {
    if (!isTV || panel || !opener.current) return;
    setRefocus(opener.current);
    opener.current = null;
  }, [panel]);
  useEffect(() => {
    if (refocus) setRefocus(null);
  }, [refocus]);
  // Back (Android, the TV remote) closes an open menu and stays in the player (APP-12); with none open it goes to the
  // playing title's page unless that page opened the player (C1-18, `titleBack`), else the router's back. The newest
  // listener runs first, so these are ahead of the router's.
  const back = () => {
    const to = titleBack(p.from, io.guest, p.titleId, p.season);
    if (to) router.replace({ pathname: "/title/[ti]", params: to });
    else leave();
  };
  const backRef = useRef(back);
  backRef.current = back;
  useEffect(() => {
    if (isWeb) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (panel) setPanel(null);
      else backRef.current();
      return true;
    });
    return () => sub.remove();
  }, [panel]);

  // What the account's settings make of the marker: off shows nothing, auto jumps past it once, else the button.
  const found = activeMarker(session?.markers ?? [], pos);
  const act = found ? markerAction(prefs, found.kind, p.episodeNumber ?? null) : "none";
  const marker = act === "button" ? found : null;
  const autoSkip = act === "skip" && phase !== "error" && phase !== "stopped" ? found : null;
  const autoSkipped = useRef(-1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per marker
  useEffect(() => {
    if (!autoSkip || autoSkipped.current === autoSkip.startMs) return;
    autoSkipped.current = autoSkip.startMs; // once: a seek back into it is the person's own
    seek(autoSkip.endMs, true);
  }, [autoSkip?.startMs]);

  if (receiver)
    return (
      <Casting
        itemId={p.itemId}
        copyId={copyId}
        copyPick={io.pick?.()}
        startMs={from}
        title={p.title}
        receiver={receiver}
        onHere={(at) => {
          setReceiver(null);
          live.current.pos = at;
          setPos(at);
          begin(at);
        }}
      />
    );

  const broken = phase === "error" || phase === "stopped";
  const dur = session?.durationMs ?? 0;
  const cue = broken ? null : cueAt(cues, pos);
  const up =
    !broken &&
    still === null &&
    !locked &&
    !(pipOn && Platform.OS === "android") &&
    (shown || (!playing && !clearStill) || !!panel);
  upRef.current = up;
  offer.current = broken || panel || still !== null ? null : cardOn ? "next" : marker ? "skip" : null;
  // "Starting…", "Preparing the stream…", a stall's "Loading…": one big button's height below the centre Play/Pause
  // (AND-5). With a phone's controls up that button sits in their middle row, not the screen's centre, so the line
  // goes there with it; otherwise it sits under the picture's centre.
  const status =
    broken || blocked
      ? null
      : !began
        ? t(session?.mode === "transcode" ? "playerPreparing" : "playerStarting")
        : session && stalled
          ? t("loading")
          : null;
  const statusLine = status ? (
    <Text
      role="status"
      style={[
        isTV ? type.tvLabel : type.label,
        { color: color.cream, transform: [{ translateY: styles.playBig.height }] },
      ]}
    >
      {status}
    </Text>
  ) : null;
  const statusMid = compact && up;
  const toggleOf = (x: Exclude<Panel, null>) => () => setPanel(panel === x ? null : x);
  const remembered = io.guest ? undefined : t("playerRemembered", { title: p.title });
  const mine = p.mine ?? { audio: [], subtitles: [] };

  const audioGroups = session ? trackGroups(session.audio, mine.audio, langName) : [];
  // The line under the title names the language heard now: a Sound switch changes it at once (AND-3).
  const copy = p.copies?.find((c) => c.id === p.copyId);
  const heard = session?.audio.find((a) => a.selected)?.language ?? copy?.audioLanguage ?? null;
  const subtitleLine = [p.subtitle, copy ? copyLine({ ...copy, audioLanguage: heard }) : null]
    .filter(Boolean)
    .join(" · ");
  const audioMenu = session && (
    <Menu
      fill={compact}
      label={t("playerAudio")}
      note={remembered}
      filter={t("playerTrackFilter")}
      sections={audioGroups.map(
        (g): MenuSection => ({
          title: groupTitle(g, t("playerAudio"), audioGroups.length === 1),
          items: g.tracks.map((a) => ({
            label: a.language ? langName(a.language) : t("playerTrackUnknown"),
            detail: [
              a.language && a.language === p.originalLanguage ? t("playerOriginal") : null,
              codecName(a.codec),
              a.channels ? channelsName(a.channels) : null,
            ]
              .filter(Boolean)
              .join(" · "),
            selected: a.selected,
            onPress: () => (a.selected ? setPanel(null) : switchTracks.mutate({ audio: a.index })),
          })),
        }),
      )}
    />
  );
  const subGroups = session ? trackGroups(session.subtitles, mine.subtitles, langName) : [];
  const signs = session ? forcedIn(session.subtitles, session.audio) : null;
  // Two tracks never read the same (APP-62): flags, title, picture or text, then "English 2".
  const subNotes = session ? trackNotes(session.subtitles) : [];
  const subWords = (x: Session["subtitles"][number]) => {
    const { notes, n } = subNotes[session?.subtitles.indexOf(x) ?? -1] ?? { notes: [], n: 0 };
    const lang = x.language ? langName(x.language) : t("playerTrackUnknown");
    return {
      label: n > 1 ? t("playerTrackNth", { lang, n: String(n) }) : lang,
      sub: notes.map((k) => t(noteKey[k])).join(" · ") || undefined,
    };
  };
  // The copy's other files' subtitles (PLAY-11); a guest's start cannot name a file.
  const fileSubs = session && !io.guest ? otherFileSubtitles(session) : [];
  const fileNotes = trackNotes(fileSubs);
  const subtitleMenu = session && (
    <Menu
      fill={compact}
      label={t("playerSubtitles")}
      note={remembered}
      filter={t("playerTrackFilter")}
      sections={[
        {
          items: [
            {
              label: t("playerSubtitlesOff"),
              sub: signs ? t("playerForcedAlways", { lang: langName(signs) }) : undefined,
              selected: !session.subtitles.some((x) => x.selected),
              onPress: () => switchTracks.mutate({ subtitle: null }),
            },
          ],
        },
        ...subGroups.map(
          (g): MenuSection => ({
            title: groupTitle(g, t("playerSubtitles"), subGroups.length === 1),
            items: g.tracks.map((x) => ({
              label: subWords(x).label,
              sub: subWords(x).sub,
              selected: x.selected,
              onPress: () => (x.selected ? setPanel(null) : switchTracks.mutate({ subtitle: x.index })),
            })),
          }),
        ),
        ...(fileSubs.length
          ? [
              {
                title: t("playerSubtitlesOtherFile"),
                items: fileSubs.map((x, i) => ({
                  label: x.language ? langName(x.language) : t("playerTrackUnknown"),
                  sub: (fileNotes[i]?.notes ?? []).map((k) => t(noteKey[k])).join(" · ") || undefined,
                  selected: false,
                  onPress: () => toFile(x),
                })),
              },
            ]
          : []),
        ...(p.look
          ? [
              {
                title: t("subLook"),
                items: [
                  ...subSizes.map((size) => ({
                    label: t(subSizeKey[size]),
                    selected: look.size === size,
                    onPress: () => setLook({ size }),
                  })),
                  { label: t("subBox"), selected: look.box, onPress: () => setLook({ box: !look.box }) },
                ],
              },
            ]
          : []),
      ]}
    />
  );
  // Quality (W12.0): Auto, Original when the file plays as it is, the lower steps; a pick reopens the stream here.
  const bitrate = (kbps: number | null) =>
    kbps ? t("playerQualityRate", { mbps: String(Math.round(kbps / 100) / 10) }) : undefined;
  const qualityLabel = (r: QualityRow) =>
    r.kind === "auto"
      ? r.badge
        ? t("playerQualityAutoNow", { quality: t(`playerRes${r.badge}`) })
        : t("playerQualityAuto")
      : t(r.kind === "original" ? "playerQualityOriginal" : "playerQualityStep", {
          quality: r.badge ? t(`playerRes${r.badge}`) : "",
        });
  // Before the first frame (owner, 7 Dec): the pickers' rows (Auto, Original, the classes) for this playback only.
  const loadingChoices = qualityChoices(session?.quality.sourceWidth ?? null, session?.quality.sourceHeight ?? null, {
    original: session?.quality.original,
    ceiling,
  });
  const qualityMenu = (
    <Menu
      fill={compact}
      label={t("playerQuality")}
      sections={[
        {
          title: t("playerQuality"),
          items:
            began && session
              ? qualityRows(session.quality).map((r) => ({
                  label: qualityLabel(r),
                  detail: bitrate(r.bitrateKbps),
                  selected: r.selected,
                  onPress: () => {
                    if (r.selected) return setPanel(null);
                    quality.keep(r.cap);
                    switchTracks.mutate({ maxHeight: r.cap });
                  },
                }))
              : [null, ...loadingChoices.map((c) => c.cap)].map((c) => ({
                  label: qualityName(loadingChoices, c),
                  selected: c === asked,
                  onPress: () => {
                    setPanel(null);
                    if (c !== asked) restartAt(c);
                  },
                })),
        },
      ]}
    />
  );
  // The speaker and its slider, always there beside the buttons (V10: nothing moves, nothing opens on hover).
  const volumeBox =
    isWeb && !isTV && !compact ? (
      <View style={styles.volume}>
        <BarButton
          label={vol.muted ? t("playerUnmute") : t("playerMute")}
          icon="sound"
          onPress={() => setVol({ ...vol, muted: !vol.muted })}
        />
        <VolumeBar
          label={t("playerVolumeLabel")}
          volume={vol.muted ? 0 : vol.volume}
          onChange={(v) => setVol({ volume: v, muted: false })}
        />
      </View>
    ) : null;
  const endsLine = t("playerEndsAt", { time: clockTime(endsAt(now, pos, dur, rate), lang()) });
  // The Quality badge (owner, 7 Dec): the picture that plays now, as tv-web's; while loading the quality asked for;
  // else the cap in force or "Auto", never a gear.
  const res = began && session ? qualityBadge(session.quality, session.quality.cap) : qualityBadge(null, asked);
  const resText = res ? t(`playerRes${res}`) : t("playerQualityAuto");
  const qualityButton =
    session || !began ? (
      <BarButton
        label={t("playerQualityIs", { quality: res ? t(`playerResName${res}`) : resText })}
        icon="gear"
        text={resText}
        end
        focus={refocus === "quality"}
        onPress={(right) => {
          if (right !== undefined) setAnchor(right);
          opener.current = "quality";
          setPanel(panel === "quality" ? null : "quality");
        }}
      />
    ) : null;
  const moreButton = (
    <BarButton
      label={t("playerMoreMenu")}
      icon="more"
      end
      focus={refocus === "more"}
      onPress={(right) => {
        if (right !== undefined) setAnchor(right);
        opener.current = "more";
        setPanel(panel === "more" ? null : "more");
      }}
    />
  );
  const offsetBox =
    session && p.titleId && !io.guest ? (
      <View style={styles.offset}>
        <Text style={[type.overline, { color: color.sand }]}>{t("playerOffset")}</Text>
        <Stepper
          label={t("playerOffset")}
          value={offset}
          onChange={changeOffset}
          format={signedMs}
          hint={t("playerOffsetSync")}
          less={t("playerOffsetEarlier")}
          more={t("playerOffsetLater")}
          reset={t("playerOffsetReset")}
          focus={isTV && session.audio.length <= 1}
        />
        <Text style={type.meta}>{t("playerOffsetNote", { title: p.title })}</Text>
      </View>
    ) : null;
  const tp = session?.trickplay ?? null;
  const tile = tp
    ? (ms: number): TrickTile | null => {
        const f = trickFrame(tp, ms);
        return f
          ? {
              uri: absolute(serverBase(), f.url),
              x: f.x,
              y: f.y,
              w: tp.width,
              h: tp.height,
              sheetW: tp.width * tp.cols,
              sheetH: tp.height * tp.rows,
            }
          : null;
      }
    : undefined;
  const playButton = (big: boolean) => (
    <Focusable
      accessibilityRole="button"
      aria-label={playing ? t("playerPause") : t("playerPlay")}
      onPress={playButtonState(phase).pressable ? toggle : undefined}
      disabled={!playButtonState(phase).focusable}
      aria-disabled={!playButtonState(phase).pressable || undefined}
      hasTVPreferredFocus={!scrubFirst}
      style={(s: PressState) => [
        styles.play,
        big ? styles.playBig : null,
        phase === "starting" && { opacity: opacity.disabled },
        isTV && { backgroundColor: tvLit(s) ? color.amber : color.glass },
      ]}
    >
      {(s: PressState) => (
        <Icon
          name={playing ? "pause" : "play"}
          size={big ? 34 : isTV ? 36 : 24}
          tint={isTV && !tvLit(s) ? color.cream : color.ink0}
        />
      )}
    </Focusable>
  );
  // ±10 s with the number on the arrow (V11); the arrow keys move the same 10 s.
  const seekButton = (dir: 1 | -1) =>
    compact ? (
      <Button
        label={dir < 0 ? t("playerBack10") : t("playerForward10")}
        iconOnly
        variant="glass"
        glyph={<SeekGlyph icon={dir < 0 ? "rew" : "fwd"} badge="10" size={28} />}
        onPress={() => seek(pos + dir * 10_000)}
      />
    ) : (
      glass(
        dir < 0 ? t("playerBack10") : t("playerForward10"),
        dir < 0 ? "rew" : "fwd",
        () => seek(pos + dir * 10_000),
        true,
        { badge: "10" },
      )
    );
  // Icon buttons are the player's own (tooltip above, none on touch); labelled ones are plain glass Buttons.
  const glass = (
    label: string,
    icon: IconName,
    onPress: () => void,
    iconOnly = true,
    more: { badge?: string; end?: boolean; below?: boolean } = {},
  ) =>
    iconOnly ? (
      <BarButton label={label} icon={icon} onPress={() => onPress()} {...more} />
    ) : (
      <Button label={label} icon={icon} variant="glass" onPress={onPress} />
    );
  // PG-9: a series' episodes, without leaving the player.
  const episodesButton =
    p.season != null && p.titleId && !io.guest
      ? glass(t("playerEpisodes"), "list", () => setPanel(panel === "episodes" ? null : "episodes"))
      : null;
  // A menu button that remembers where it sits, so its menu opens above it (V32).
  const menuButton = (x: "audio" | "subtitles" | "quality", label: string, icon: IconName) => (
    <View
      ref={(el: unknown) => {
        anchors.current[x] = el as View | null;
      }}
    >
      <Button
        label={label}
        icon={icon}
        variant="glass"
        autoFocus={refocus === x}
        onPress={() => {
          opener.current = x;
          if (panel === x) return setPanel(null);
          const el = anchors.current[x] as unknown as {
            measureInWindow?: (f: (x: number, y: number, w: number) => void) => void;
          };
          if (el?.measureInWindow) el.measureInWindow((left, _y, w) => setAnchor(left + w));
          setPanel(x);
        }}
      />
    </View>
  );
  // Other copies to try on the error screen: every one not refused on this device yet.
  // None when the server cannot be reached (TV-N14): another language cannot help then.
  const others =
    phase === "error" && !failure.away ? (p.copies ?? []).filter((c) => c.id !== copyId && !unplayable.has(c.id)) : [];
  const details = [
    failure.code,
    ...failure.lines,
    session ? [t(modeKey[session.mode]), ...session.reasons.map((r) => r.code)].join(" · ") : null,
    ps ? `session ${ps}` : null,
  ].filter((x): x is string => !!x);
  const copyDetails = isWeb ? () => void copyText(details.join("\n")).then(setCopied) : undefined;

  return (
    <PlayerRoot
      role="main"
      style={styles.black}
      // The mouse shows the controls by moving; a finger's move (web on touch) would undo a tap that hid them.
      onPointerMove={
        isWeb && !broken
          ? (e: { nativeEvent: { pointerType?: string } }) => e.nativeEvent.pointerType !== "touch" && poke()
          : undefined
      }
      trapFocusUp
      trapFocusDown
      trapFocusLeft
      trapFocusRight
    >
      {isWeb || !session ? null : <HardwareKeys active={!panel || panel === "keys"} onKey={nativeKeyPress} />}
      {session ? (
        <View style={tall ? windowBox : StyleSheet.absoluteFill}>
          <Video
            ref={video}
            url={absolute(serverBase(), session.url)}
            meta={{
              title: p.title,
              artist: p.subtitle || undefined,
              artwork: p.art ? artUrl(p.art, serverBase()) : undefined,
            }}
            startMs={from}
            paused={hold}
            audioOrdinal={audioOrdinal(session)}
            fill={fill}
            onPip={setPipOn}
            onRoute={(external) => {
              airplay.current = external;
              log.add("route", live.current.pos, external ? "external" : "local");
            }}
            onTime={(raw) => {
              const ms = guard.current.at(raw);
              live.current.pos = ms;
              budget.played(ms);
              row.played(ms, !live.current.buffering && !live.current.paused);
              setPos(ms);
            }}
            onState={(st) => {
              const was = live.current;
              const { kinds, stalled } = stateEvents(was, st);
              for (const k of kinds) log.add(k, was.pos);
              if (!st.playing && !st.buffering && !was.paused) pausedAt.current = Date.now();
              live.current = { pos: was.pos, paused: !st.playing, buffering: st.buffering, stalled };
              if (st.playing && pausedAt.current) {
                const to = caughtUp();
                if (to < was.pos) seek(to, true);
              }
              setPlaying(st.playing);
              setBuffering(st.buffering);
              if (st.picture) setBegan(true);
              if (st.picture === "shown") shownUrl.current = session.url;
              if (st.playing) setHold(false);
            }}
            onError={failed}
            onBlocked={() => setBlocked(true)}
            onEnded={() => {
              log.add("ended", live.current.pos);
              // An end long before the item's (ATV-12: a converted stream "ended" right after it opened) is a failure.
              const at = Math.round(live.current.pos);
              if (endedEarly(at, session.durationMs ?? 0, shownUrl.current === session.url))
                return failed("player.ended", `ended at ${at} of ${session.durationMs ?? "?"} ms`);
              beat();
              if (p.next && !nextCancelled && delayS !== null) autoNext();
              else if (!p.next && !io.guest) leave();
            }}
          />
        </View>
      ) : null}
      {began || broken ? null : (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {p.art ? (
            <Image
              source={{ uri: artUrl(p.art, serverBase()) }}
              style={StyleSheet.absoluteFill}
              {...decorative}
              aria-hidden
            />
          ) : null}
          <View aria-hidden style={styles.resumeDim} />
          {statusMid ? null : <View style={styles.center}>{statusLine}</View>}
        </View>
      )}
      {/* A tap on the picture plays or pauses (and shows the controls), or closes an open menu. */}
      {broken || still !== null ? null : locked ? (
        // Locked (Netflix): every touch only offers "Unlock?".
        <View style={StyleSheet.absoluteFill} onTouchStart={() => setUnlockShown(true)}>
          {unlockShown ? (
            <View style={[styles.unlock, { paddingTop: insets.top + space[4] }]}>
              <Button label={t("playerUnlock")} icon="lock" variant="glass" onPress={() => setLocked(false)} />
            </View>
          ) : null}
        </View>
      ) : isTV || finePointer() ? (
        <Focusable accessible={false} focusable={false} onPress={pressPicture} style={StyleSheet.absoluteFill} />
      ) : (
        <TouchPicture
          onTap={tapPicture}
          onHold={holdPicture}
          onLevel={levelPicture}
          onClose={back}
          onPinch={pinchPicture}
        />
      )}
      {began && !session && phase === "starting" ? (
        // A broken stream or a lost network after the first frame: a new session is on its way.
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
          <Text role="status" style={[isTV ? type.tvLabel : type.label, { color: color.cream }]}>
            {t(switching ? "loading" : "playerReconnecting")}
          </Text>
        </View>
      ) : null}
      {began && session && stalled && !broken && !statusMid ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
          {statusLine}
        </View>
      ) : null}
      {/* In the picture's middle; on a phone only while the controls hide: then their centre Play is this one. */}
      {blocked && !began && !broken && !(compact && up) ? (
        <View pointerEvents="box-none" style={[tall ? windowBox : StyleSheet.absoluteFill, styles.center]}>
          <Button label={t("playerPlay")} icon="play" primary autoFocus onPress={() => video.current?.play()} />
        </View>
      ) : null}
      {ripple ? (
        <View
          key={ripple.at}
          pointerEvents="none"
          style={[styles.ripple, ripple.side < 0 ? styles.rippleLeft : styles.rippleRight]}
        >
          <Text style={[type.label, { color: color.cream }]} role="status">
            {t(ripple.side < 0 ? "playerJumpBack" : "playerJumpAhead", { n: ripple.n * 10 })}
          </Text>
        </View>
      ) : null}
      {held ? (
        <View pointerEvents="none" style={[styles.flash, { top: insets.top + space[4] }]}>
          <Text style={[type.label, styles.flashText]}>{speedLabel(2, lang())}</Text>
        </View>
      ) : null}
      {/* Android TV: the picture holds the focus while the controls hide, or the remote's keys reach nothing (no TV
          events without a focused view) and the D-pad wakes a screen under the player. OK and the arrows: tvKey. */}
      {isTV && !up && !broken && still === null ? (
        <View focusable hasTVPreferredFocus={!offer.current} accessible={false} style={StyleSheet.absoluteFill} />
      ) : null}

      {up ? (
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
          {compact ? (
            <View pointerEvents="none" style={tall ? [windowBox, styles.dim] : [StyleSheet.absoluteFill, styles.dim]} />
          ) : (
            <>
              {/* The top veil three times over: the title line holds 4.5:1 even over a white frame (7b's finding). */}
              <View pointerEvents="none" style={[styles.veil, styles.veilTop]}>
                <Veil kind="top" />
                <Veil kind="top" />
                <Veil kind="top" />
              </View>
              {/* The same turned over at the foot, under the Scrubber and the buttons. */}
              <View pointerEvents="none" style={[styles.veil, styles.veilBottom]}>
                <Veil kind="top" />
                <Veil kind="top" />
                <Veil kind="top" />
              </View>
            </>
          )}
          <View style={[styles.head, side, { paddingTop: insets.top + at.top }]}>
            {!io.guest ? <BackButton label={t("back")} onPress={back} width={placeWidth} /> : null}
            <View style={[styles.grow, styles.headText]}>
              <Text numberOfLines={compact ? 2 : undefined} style={isTV ? type.tvLabel : type.label}>
                {p.title}
              </Text>
              {subtitleLine ? <Text style={[type.meta, { color: color.sand }]}>{subtitleLine}</Text> : null}
              {compact && dur ? <Text style={[type.meta, { color: color.sand }]}>{endsLine}</Text> : null}
            </View>
            {compact && castable && session ? glass(t("playerOtherDevice"), "cast", castHere) : null}
            {compact && tvOn ? glass(t("remotePlayOn"), "tv", toTv) : null}
            {session ? <AirPlayButton label={t("playerAirPlay")} /> : null}
            {session && !isTV && !finePointer() ? glass(t("playerLock"), "lock", lock) : null}
            {!compact && dur ? (
              <View style={styles.headClock}>
                <Text style={[type.mono, styles.headTime]}>{clockTime(now, lang())}</Text>
                <Text style={[type.meta, { color: color.sand }]}>{endsLine}</Text>
              </View>
            ) : null}
          </View>

          {compact ? (
            <View style={tall ? [windowBox, styles.middleRow] : styles.middle} pointerEvents="box-none">
              {statusMid && statusLine ? (
                <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
                  {statusLine}
                </View>
              ) : null}
              {seekButton(-1)}
              {playButton(true)}
              {seekButton(1)}
            </View>
          ) : (
            <View pointerEvents="none" style={styles.grow} />
          )}

          <View
            style={[
              styles.foot,
              compact && styles.footCompact,
              // Above the navigation bar (0 on the web and TV).
              { paddingBottom: (isTV ? tvSafe.y : compact ? 22 : 28) + insets.bottom },
              tall && { position: "absolute", left: 0, right: 0, top: windowTop + windowH + 24, paddingBottom: 0 },
              side,
            ]}
          >
            <Notice text={switchTracks.error ? t(errorKey(switchTracks.error)) : null} danger />
            <Scrubber
              label={t("playerPosition")}
              pos={pos}
              duration={dur}
              chapters={session?.chapters}
              onSeek={seek}
              onScrub={onScrub}
              clock={clock}
              tile={tile}
              forceHover={peek ?? undefined}
              preferFocus={scrubFirst}
              onFocusChange={(on) => {
                scrubFocused.current = on;
              }}
            />
            {compact ? (
              <>
                <View style={styles.times}>
                  <Text style={[type.mono, { color: color.sand }]}>{clock(pos)}</Text>
                  <Text style={[type.mono, { color: color.sand }]}>−{clock(Math.max(0, dur - pos))}</Text>
                </View>
                <View style={styles.bar}>
                  {session && (session.audio.length > 1 || offsetBox) ? (
                    <View style={styles.grow}>{menuButton("audio", t("playerAudio"), "sound")}</View>
                  ) : null}
                  {session?.subtitles.length || fileSubs.length ? (
                    <View style={styles.grow}>{menuButton("subtitles", t("playerSubtitles"), "sub")}</View>
                  ) : null}
                  {episodesButton}
                  {qualityButton}
                  {moreButton}
                  {isWeb && !isTV
                    ? glass(t(full ? "playerExitFullscreen" : "playerFullscreen"), "full", fullscreen)
                    : null}
                </View>
              </>
            ) : (
              <View style={styles.bar}>
                {playButton(false)}
                {/* TV: the remote's left and right seek (owner, 6 Dec). */}
                {isTV ? null : seekButton(-1)}
                {isTV ? null : seekButton(1)}
                {volumeBox}
                <Text style={[isTV ? type.tvCaption : type.mono, styles.clock]}>
                  {clock(pos)} / {clock(dur)}
                </Text>
                <View style={styles.grow} />
                {session && (session.audio.length > 1 || offsetBox)
                  ? menuButton("audio", t("playerAudio"), "sound")
                  : null}
                {session?.subtitles.length || fileSubs.length
                  ? menuButton("subtitles", t("playerSubtitles"), "sub")
                  : null}
                {p.next
                  ? glass(t(p.next.kind === "episode" ? "playerNext" : "playerUpNext"), "skip", goNext, false)
                  : null}
                {episodesButton}
                {qualityButton}
                {moreButton}
                {isWeb && !isTV
                  ? glass(t(full ? "playerExitFullscreen" : "playerFullscreen"), "full", fullscreen, true, {
                      end: true,
                    })
                  : null}
              </View>
            )}
          </View>

          {panel && (session || panel === "quality") ? (
            <View
              nativeID="player-panel"
              style={[
                styles.panel,
                isTV ? styles.panelTv : compact ? styles.panelSheet : styles.panelFloat,
                // The episode list is wider and as tall as the page allows (PG-9).
                panel === "episodes" && !isTV && !compact && styles.panelEpisodes,
                // The phone's sheet clears the navigation bar (its last row, Quality, sat under it) and the side bars.
                compact &&
                  !isTV && [sheetFoot(insets.bottom), { paddingLeft: insets.left, paddingRight: insets.right }],
                // Under its button (V32): the menu's right edge on the button's, kept inside the page.
                !isTV && !compact && anchor !== null && ["audio", "subtitles", "quality", "more"].includes(panel)
                  ? { right: Math.max(edge, Math.min(width - (panel === "more" ? 340 : 360) - edge, width - anchor)) }
                  : null,
              ]}
            >
              {panel === "audio" ? (
                <>
                  {(session?.audio.length ?? 0) > 1 ? audioMenu : null}
                  {offsetBox}
                </>
              ) : null}
              {panel === "subtitles" ? subtitleMenu : null}
              {panel === "quality" ? qualityMenu : null}
              {panel === "more" ? (
                <MoreMenu
                  label={t("playerMoreMenu")}
                  speedLabel={t("playerSpeed")}
                  speedNote={t("playerSpeedNote")}
                  lang={lang()}
                  rate={rate}
                  onRate={setRate}
                  rows={[
                    ...(video.current?.pip
                      ? [
                          {
                            label: t("playerPip"),
                            icon: "tv" as const,
                            kbd: "P",
                            onPress: () => (setPanel(null), video.current?.pip?.()),
                          },
                        ]
                      : []),
                    ...(video.current?.airplay
                      ? [
                          {
                            label: t("playerAirPlay"),
                            icon: "cast" as const,
                            onPress: () => (setPanel(null), video.current?.airplay?.()),
                          },
                        ]
                      : []),
                    ...(castable
                      ? [
                          {
                            label: t("playerOtherDevice"),
                            icon: "cast" as const,
                            onPress: () => (setPanel(null), castHere()),
                          },
                        ]
                      : []),
                    ...(tvOn ? [{ label: t("remotePlayOn"), icon: "tv" as const, onPress: toTv }] : []),
                    { label: t("playerInfo"), icon: "info", onPress: () => setPanel("info") },
                    ...(io.guest
                      ? []
                      : [{ label: t("playerReport"), icon: "flag" as const, onPress: () => setPanel("report") }]),
                  ]}
                />
              ) : null}
              {panel === "episodes" && p.titleId && p.season != null ? (
                <EpisodesSheet titleId={p.titleId} season={p.season} itemId={p.itemId} onClose={() => setPanel(null)} />
              ) : null}
              {panel === "tv" ? (
                <PlayOnTvSheet
                  itemId={p.itemId}
                  copyId={p.copyPick ? copyId : undefined}
                  title={p.title}
                  replace
                  onClose={() => setPanel(null)}
                />
              ) : null}
              {panel === "info" && session ? (
                <Sheet title={t("playerInfo")} onClose={() => setPanel(null)}>
                  <Text style={type.body}>{t(modeKey[session.mode])}</Text>
                  {session.reasons.map((r) => (
                    <Text key={r.code} style={type.meta}>
                      {reasonText(r)}
                    </Text>
                  ))}
                </Sheet>
              ) : null}
              {panel === "keys" ? (
                <Sheet title={t("keysTitle")} onClose={() => setPanel(null)}>
                  {PLAYER_KEYS.filter((k) => isWeb || nativeKey(k.does)).map((k) => (
                    <View key={k.label} style={styles.keyRow}>
                      <Text style={type.body}>{t(k.label)}</Text>
                      <View style={styles.keyCaps} aria-hidden>
                        {k.keys.map((c) => (
                          <Text key={c} style={styles.kbd}>
                            {c}
                          </Text>
                        ))}
                      </View>
                    </View>
                  ))}
                  {isWeb ? <Text style={type.meta}>{t("keysPictureClick")}</Text> : null}
                </Sheet>
              ) : null}
              {panel === "report" && ps ? (
                <Sheet title={t("playerReport")} onClose={() => setPanel(null)}>
                  <Report ps={ps} />
                </Sheet>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Skip intro or credits: only while the position is inside a marker the server sent (W6.11 makes them). */}
      {marker && !cardOn && !panel && !broken ? (
        <View
          style={[
            styles.skip,
            up && (compact ? styles.skipUpCompact : styles.skipUp),
            { marginRight: insets.right, marginBottom: insets.bottom },
          ]}
        >
          <Button
            label={t(skipKey[marker.kind])}
            icon="skip"
            variant="glass"
            autoFocus={isTV && !up}
            onPress={() => {
              offerTaken.current = Date.now();
              seek(marker.endMs);
            }}
            testID="skip"
          />
        </View>
      ) : null}

      {/* Above the controls while they show, so it covers none of their buttons. */}
      {cardOn && p.next && !broken && !panel && still === null ? (
        <NextCard
          up={up && !compact}
          foot={tall ? insets.bottom + space[4] : null}
          focus={isTV && !up}
          next={p.next}
          count={count}
          delay={delayS}
          onNext={() => {
            offerTaken.current = Date.now();
            goNext();
          }}
          onCancel={() => {
            offerTaken.current = Date.now();
            setNextCancelled(true);
          }}
        />
      ) : null}

      {/* Above the controls; while they show, under the title bar so no button hides it. */}
      {cue ? (
        <View pointerEvents="none" style={[styles.cueBox, up ? styles.cueHigh : null]}>
          <Text style={[styles.cue, cueLook(look, isTV)]} testID="cue">
            {cue}
          </Text>
        </View>
      ) : null}

      {flash && !broken ? (
        <View pointerEvents="none" style={styles.flash}>
          <Text style={[type.label, styles.flashText]} role="status">
            {flash}
          </Text>
        </View>
      ) : null}

      {/* "Schaust du noch?" (TvStillWatching): after the setting's number in a row without a press. */}
      {still !== null && p.next && !broken ? (
        <PlaybackError
          title={t("tvStillTitle")}
          body={`${t("tvStillPaused", { name: p.title })} · ${t("playerStillCount", { n: still })}`}
          actions={
            <>
              <Button label={t("tvStillGo")} icon="play" primary autoFocus onPress={goNext} testID="still-go" />
              <Button label={t("tvStillStop")} variant="glass" onPress={leave} />
            </>
          }
        />
      ) : null}

      {/* The error screen (README build default 11) over the last frame dimmed with the veil. */}
      {broken ? (
        <PlaybackError
          title={phase === "stopped" ? t(stopKey) : t("playerError")}
          body={
            phase === "error"
              ? [...failure.lines, others.length ? t("playerErrorOthers") : ""].filter(Boolean).join(" ")
              : undefined
          }
          actions={
            <>
              {/* An unreadable file stays unreadable until an admin fixes it: no Try again (PLAY-12d). */}
              {phase === "error" && failure.code !== "playback.unreadable" ? (
                <Button
                  label={t("retry")}
                  onPress={() => {
                    kept.current = false;
                    setFailure({ code: "", lines: [], kept: false });
                    begin(Math.round(live.current.pos));
                  }}
                  primary
                  autoFocus
                />
              ) : null}
              {others.map((c) => (
                <Button
                  key={c.id}
                  label={copyLine(c) || t("playerTrackUnknown")}
                  onPress={() =>
                    router.replace({
                      pathname: "/play/[it]",
                      params: {
                        it: p.itemId,
                        copy: c.id,
                        pick: "once",
                        start: String(Math.round(live.current.pos)),
                        ...queueParams(p.queue),
                      },
                    })
                  }
                />
              ))}
              {phase === "error" && ps && !io.guest ? (
                <Button label={t("playerReport")} variant="outline" onPress={() => setReporting(true)} />
              ) : null}
              {!io.guest ? (
                <Button
                  label={t("back")}
                  onPress={leave}
                  variant="ghost"
                  autoFocus={phase === "stopped" || failure.code === "playback.unreadable"}
                />
              ) : null}
            </>
          }
          note={phase === "error" && !io.guest ? t(errorNote(failure.kept)) : undefined}
          details={
            phase === "error"
              ? {
                  label: t("playerErrorDetails"),
                  lines: copied === null ? details : [...details, t(copied ? "playerErrorCopied" : "copyFailed")],
                  copy: copyDetails ? { label: t("playerErrorCopy"), onPress: copyDetails } : undefined,
                }
              : undefined
          }
        />
      ) : null}
      {broken && reporting && ps ? (
        <View style={styles.errorReport}>
          <Sheet title={t("playerReport")} onClose={() => setReporting(false)}>
            <Report ps={ps} />
          </Sheet>
        </View>
      ) : null}
    </PlayerRoot>
  );
}

/**
 * Playing on a Chromecast: the server's cast session (its own short-lived URLs), loaded on the Default Media
 * Receiver, followed about once a second and heartbeated like any session. "Watch here" (or the receiver going away)
 * brings the item back to this device at the receiver's position; the end of the item leaves the player.
 * ponytail: leaving the player screen stops the cast (the session ends with it); keep a mini bar in the app shell when
 * people want to browse while casting.
 */
function Casting(p: {
  itemId: string;
  copyId: string;
  copyPick?: CopyPick;
  startMs: number;
  title: string;
  receiver: string;
  onHere: (positionMs: number) => void;
}) {
  const leave = useLeave();
  const [state, setState] = useState<RemoteState>({
    positionMs: p.startMs,
    paused: false,
    connected: true,
    ended: false,
  });
  const [session, setSession] = useState<Session | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const ctl = useRef<RemoteControl | null>(null);
  const at = useRef(p.startMs);
  const cb = useRef(p);
  cb.current = p;

  // A worker loss or an expired session ends the server's session: a new one on the same receiver at the position,
  // from the device player's budget (`castGone`); `round` counts them, `reload` keeps the receiver while it swaps.
  const budget = useRef(retryBudget()).current;
  const [round, setRound] = useState(0);
  const reload = useRef(false);
  const expired = useRef(false);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The server's answer to a heartbeat; true when it ended the session (handled here). */
  const gone = (code: string | undefined, paused: boolean): boolean => {
    if (retry.current) return true; // a new session is already on its way
    const what = castGone(code, paused, budget, at.current);
    if (what === null) return false;
    if (what === "wait") expired.current = true;
    else if (what === "failed") {
      ctl.current?.stop();
      ctl.current = null;
      setFailed(t("playback.failed"));
    } else {
      reload.current = true;
      setSession(null);
      retry.current = setTimeout(() => {
        retry.current = null;
        setRound((n) => n + 1);
      }, what.reloadInMs);
    }
    return true;
  };
  const beat = (paused: boolean): Promise<boolean> =>
    !session
      ? Promise.resolve(false)
      : call(
          api().PATCH("/api/v1/playback-sessions/{ps}", {
            params: { path: { ps: session.id } },
            body: { positionMs: at.current, paused, buffering: false, events: [] },
          }),
        ).then(
          (r) => {
            if (r.stop) {
              ctl.current?.stop();
              ctl.current = null;
              setFailed(t("playerStopped"));
            }
            return false;
          },
          (e) => gone(e instanceof ApiError ? e.code : undefined, paused),
        );
  useEffect(
    () => () => {
      if (retry.current) clearTimeout(retry.current);
    },
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: one cast session per round, at the latest position
  useEffect(() => {
    let over = false;
    let ps: string | null = null;
    call(
      api().POST("/api/v1/playback-sessions/cast", {
        body: {
          itemId: p.itemId,
          copyId: p.copyId,
          ...(p.copyPick ? { copyPick: round ? keptPick(p.copyPick) : p.copyPick } : {}),
          startMs: Math.round(at.current),
        },
      }),
    )
      .then(async (s) => {
        ps = s.id;
        if (over) return;
        setSession(s);
        const c = await castLoad(castMedia(s, serverBase(), p.title, langName), (x) => {
          at.current = x.positionMs || at.current;
          budget.played(at.current);
          setState(x);
        });
        if (over) c.stop();
        else ctl.current = c;
      })
      .catch((e) => !over && setFailed(e instanceof ApiError ? t(errorKey(e)) : t("playerCastFailed")));
    return () => {
      over = true;
      // A new round keeps the receiver (its next load replaces the media); leaving the view stops the cast.
      if (reload.current) ctl.current?.detach();
      else ctl.current?.stop();
      reload.current = false;
      ctl.current = null;
      if (ps) call(api().DELETE("/api/v1/playback-sessions/{ps}", { params: { path: { ps } } })).catch(() => {});
    };
  }, [round]);

  // The receiver went away (stopped from the browser's Cast menu): back here. Idle after it played: the end of the
  // item leaves, unless the server says it ended the session (a dead stream also goes idle).
  // biome-ignore lint/correctness/useExhaustiveDependencies: on the receiver's change only; `beat` is this render's
  useEffect(() => {
    if (!ctl.current) return;
    if (state.ended) beat(false).then((handled) => !handled && leave());
    else if (!state.connected) cb.current.onHere(at.current);
  }, [state.ended, state.connected]);

  // Heartbeat with the receiver's position: play state, now playing, and the session stays open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-armed per session and play state, not per render
  useEffect(() => {
    if (!session) return;
    const timer = setInterval(() => beat(state.paused), session.heartbeatS * 1000);
    return () => clearInterval(timer);
  }, [session, state.paused]);

  const dur = session?.durationMs ?? 0;
  const seek = (ms: number) => ctl.current?.seek(Math.max(0, Math.min(ms, dur || ms)));
  return (
    <View role="main" style={styles.black}>
      <View style={styles.center}>
        <Icon name="cast" size={48} tint={color.sand} />
        <Text role="heading" aria-level={1} style={[type.t2, styles.say]}>
          {p.title}
        </Text>
        <Text style={[type.body, styles.say, { color: color.sand }]}>
          {failed ?? t("playerCastingOn", { name: p.receiver })}
        </Text>
        {failed ? null : (
          <View style={{ alignSelf: "stretch" }}>
            <Scrubber label={t("playerPosition")} pos={state.positionMs} duration={dur} onSeek={seek} clock={clock} />
            <Text style={[type.mono, styles.say, { color: color.sand }]}>
              {clock(state.positionMs)} / {clock(dur)}
            </Text>
          </View>
        )}
        <View style={styles.actions}>
          {failed ? null : (
            <>
              <Button
                label={t("playerBack10")}
                icon="rew"
                iconOnly
                variant="glass"
                onPress={() => seek(state.positionMs - 10_000)}
              />
              <Button
                label={state.paused ? t("playerPlay") : t("playerPause")}
                icon={state.paused ? "play" : "pause"}
                onPress={() => {
                  // A pause that outlasted the session: play opens a new one at the position.
                  if (!expired.current) return ctl.current?.toggle();
                  expired.current = false;
                  reload.current = true;
                  setSession(null);
                  setRound((n) => n + 1);
                }}
                primary
                autoFocus
              />
              <Button
                label={t("playerForward30")}
                icon="fwd"
                iconOnly
                variant="glass"
                onPress={() => seek(state.positionMs + 30_000)}
              />
            </>
          )}
          <Button label={t("playerCastStop")} onPress={() => p.onHere(at.current)} variant="glass" />
          <Button label={t("back")} onPress={leave} variant="ghost" icon="back" />
        </View>
      </View>
    </View>
  );
}

function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen().catch(() => {});
}

/** A panel with a heading and Close: why it plays like this, and the report. */
function Sheet({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <View role="dialog" aria-label={title} style={styles.sheet}>
      <Text style={[type.overline, { color: color.sand }]}>{title}</Text>
      {children}
      <Button label={t("playerClose")} onPress={onClose} icon="close" />
    </View>
  );
}

/** The next-episode card: its still, season and episode, name, length and language, and the countdown line. */
function NextCard(p: {
  up: boolean;
  /** An upright phone: its place from the bottom, under the controls (they sit right below the picture). */
  foot: number | null;
  /** TV: over the bare picture the play button takes the remote's focus. */
  focus: boolean;
  next: Item;
  /** Seconds left of the countdown, null when autoplay is off. */
  count: number | null;
  delay: number | null;
  onNext: () => void;
  onCancel: () => void;
}) {
  const n = p.next;
  const ink = (s: PressState) => (isTV && !s.focused ? color.cream : color.ink0);
  const play = useRef<ComponentRef<typeof View>>(null);
  useTvFocus(play, p.focus);
  const still = n.still ? artUrl(n.still.url, serverBase()) : null;
  // A title from the queue (APP-4) is no episode: "Als Nächstes" and "Abspielen".
  const label = n.kind === "episode" ? t("playerNext") : t("playerUpNext");
  // The button fills as the countdown runs (DeskPlayerEnd).
  const done = p.count !== null && p.delay ? Math.min(1, Math.max(0, 1 - p.count / p.delay)) : 0;
  return (
    <View
      role="dialog"
      aria-label={label}
      style={[
        styles.next,
        p.up ? styles.nextUp : null,
        p.foot === null ? null : [styles.nextPhone, { bottom: p.foot }],
      ]}
    >
      <View style={styles.nextRow}>
        <View style={styles.nextArt}>
          <Picture uri={still} ratio={16 / 9} title={n.name} small />
        </View>
        <View style={styles.grow}>
          <Text style={[type.overline, { color: color.sand }]}>
            {[
              label,
              n.season !== null && n.number !== null
                ? t("playerEpisodeShort", { season: n.season, n: n.number })
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
          <Text numberOfLines={isTV ? 2 : 1} style={isTV ? type.tvTitle : type.t3}>
            {n.name}
          </Text>
          {n.runtimeMs ? <Text style={type.meta}>{t("minutes", { n: Math.round(n.runtimeMs / 60_000) })}</Text> : null}
        </View>
      </View>
      <View style={styles.nextActions}>
        <Focusable
          accessibilityRole="button"
          ref={play}
          autoFocus
          hasTVPreferredFocus={p.focus}
          onPress={p.onNext}
          style={(s: PressState) => [
            styles.nextPlay,
            { backgroundColor: isTV && !s.focused ? color.glass : stateFill(color.amber, color.cream, s) },
          ]}
        >
          {(s: PressState) => (
            <>
              <View aria-hidden pointerEvents="none" style={[styles.nextFill, { width: `${done * 100}%` }]} />
              <Icon name="play" tint={ink(s)} />
              <Text style={[type.button, { color: ink(s) }]}>
                {p.count === null
                  ? n.kind === "episode"
                    ? t("playerNext")
                    : t("play")
                  : t("playerPlayIn", { n: p.count })}
              </Text>
            </>
          )}
        </Focusable>
        <Button label={t("playerWatchCredits")} onPress={p.onCancel} variant="glass" />
      </View>
    </View>
  );
}

/** One tap sends this session's report to the admins, with an optional note. */
function Report({ ps }: { ps: string }) {
  const [note, setNote] = useState("");
  const send = useMutation({
    mutationFn: () =>
      call(
        api().POST("/api/v1/playback-sessions/{ps}/report", {
          params: { path: { ps } },
          body: note.trim() ? { note: note.trim() } : {},
        }),
      ),
  });
  if (send.data) return <Notice text={t("playerReportSent", { names: send.data.sentTo.join(", ") })} />;
  return (
    <View style={styles.report}>
      <Field label={t("playerReportNote")} value={note} onChangeText={setNote} maxLength={2000} />
      <Button label={t("playerReportSend")} onPress={() => send.mutate()} disabled={send.isPending} />
      <Notice text={send.error ? t(errorKey(send.error)) : null} danger />
    </View>
  );
}

const edge = isTV ? tvSafe.x : space[8];

const styles = StyleSheet.create({
  black: { flex: 1, backgroundColor: "#000" },
  center: { flex: 1, justifyContent: "center", alignItems: "center", gap: space[4], padding: space[6] },
  // Under the start screen's "Starting…" line.
  grow: { flex: 1, minWidth: 0 },
  amber: { color: color.amber, fontWeight: "700" },
  say: { textAlign: "center", maxWidth: 640 },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: space[3] },
  dim: { backgroundColor: "rgba(0,0,0,0.45)" },
  veil: { position: "absolute", left: 0, right: 0 },
  // Tall, so the ramp is still dark where the title line sits (the ramp ends at 26%: about 125px).
  veilTop: { top: 0, height: isTV ? 640 : 480 },
  veilBottom: { bottom: 0, height: isTV ? 960 : 640, transform: [{ rotate: "180deg" }] },
  // Top-aligned, so Back sits on its place however tall the title lines are.
  head: { flexDirection: "row", alignItems: "flex-start", gap: space[4] },
  headText: { minHeight: isTV ? size.tvButton : 44, justifyContent: "center" },
  middleRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 28 },
  headClock: { alignItems: "flex-end" },
  headTime: { fontWeight: "700", color: color.cream },
  middle: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 40 },
  // paddingBottom: in place, with the navigation bar's inset.
  foot: { gap: space[3] },
  footCompact: { gap: space[2] },
  times: { flexDirection: "row", justifyContent: "space-between" },
  bar: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: isTV ? space[4] : space[2] },
  clock: { marginLeft: space[2], fontVariant: ["tabular-nums"] },
  play: {
    width: isTV ? 96 : 52,
    height: isTV ? 96 : 52,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.cream,
  },
  playBig: { width: 76, height: 76 },
  volume: { flexDirection: "row", alignItems: "center", gap: space[1], marginLeft: space[2] },
  // Above the button, joined to it by transparent padding, so the pointer never leaves the group on the way up.
  volumePop: { position: "absolute", bottom: "100%", right: 0, paddingBottom: space[2], alignItems: "flex-end" },
  volumeSlider: {
    paddingHorizontal: space[3],
    paddingVertical: space[2],
    borderRadius: radius.pill,
    alignItems: "center",
  },
  panel: { position: "absolute", gap: space[2] },
  panelFloat: { right: edge, bottom: 128, width: 360, maxWidth: "90%" },
  panelEpisodes: { width: 560, top: 96, justifyContent: "flex-end" },
  panelSheet: { left: 0, right: 0, bottom: 0, maxHeight: "90%" },
  panelTv: { top: tvSafe.y, bottom: tvSafe.y, right: tvSafe.x, width: 640, justifyContent: "flex-end" },
  offset: {
    gap: space[2],
    padding: space[4],
    borderRadius: radius.lg,
    backgroundColor: color.ink2,
    boxShadow: shadow.float,
  },
  sheet: {
    gap: space[3],
    padding: space[4],
    borderRadius: radius.lg,
    backgroundColor: color.ink2,
    boxShadow: shadow.float,
  },
  report: { gap: space[2] },
  keyRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[4] },
  keyCaps: { flexDirection: "row", gap: space[1] },
  kbd: {
    minWidth: 24,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
    textAlign: "center",
    fontFamily: mono,
    fontSize: 12,
    lineHeight: 18,
    color: color.sand,
  },
  flash: { position: "absolute", top: "40%", left: 0, right: 0, alignItems: "center" },
  unlock: { position: "absolute", top: 0, left: 0, right: 0, alignItems: "center" },
  // The double tap's ripple: a soft half disc on the tapped side with the jump so far.
  ripple: {
    position: "absolute",
    top: "15%",
    bottom: "15%",
    width: "35%",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  rippleLeft: { left: 0, borderTopRightRadius: 9999, borderBottomRightRadius: 9999 },
  rippleRight: { right: 0, borderTopLeftRadius: 9999, borderBottomLeftRadius: 9999 },
  flashText: {
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.md,
    backgroundColor: "rgba(0,0,0,0.6)",
    color: "#fff",
  },
  errorReport: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    padding: space[4],
  },
  skip: { position: "absolute", right: edge, bottom: isTV ? tvSafe.y : 48 },
  skipUp: { bottom: isTV ? 260 : 150 },
  skipUpCompact: { bottom: 96, right: 44 },
  cueBox: { position: "absolute", left: 0, right: 0, bottom: "12%", alignItems: "center", paddingHorizontal: space[6] },
  cueHigh: { bottom: undefined, top: isTV ? 160 : 96 },
  cue: {
    ...type.section,
    textAlign: "center",
    paddingHorizontal: space[2],
    color: "#fff",
  },
  next: {
    position: "absolute",
    right: edge,
    bottom: isTV ? tvSafe.y : 96,
    width: isTV ? 720 : 400,
    maxWidth: "92%",
    gap: isTV ? space[6] : space[4],
    padding: isTV ? space[6] : space[4],
    borderRadius: radius.lg,
    backgroundColor: "rgba(11,9,8,0.88)",
  },
  nextUp: { bottom: isTV ? 260 : 156 },
  nextPhone: { left: space[4], right: space[4], width: "auto", maxWidth: "100%" },
  nextRow: { flexDirection: "row", gap: isTV ? space[6] : space[4], alignItems: "flex-start" },
  nextArt: { width: isTV ? 320 : 140 },
  nextActions: { flexDirection: "row", flexWrap: "wrap", gap: isTV ? space[6] : space[3] },
  nextPlay: {
    flexGrow: 1,
    paddingHorizontal: space[4],
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space[2],
    borderRadius: radius.pill,
    overflow: "hidden",
  },
  nextFill: { position: "absolute", left: 0, top: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.12)" },
  resumeArt: { aspectRatio: 16 / 9, overflow: "hidden", backgroundColor: color.ink1 },
  resumePad: { paddingHorizontal: isTV ? space[8] : space[6] },
  resumeBody: { gap: space[3], paddingTop: space[4], paddingBottom: isTV ? space[8] : space[6] },
  resumeName: { gap: space[1] },
  resumeProgress: { gap: space[2] },
  resumeTrack: { height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: "rgba(246,236,221,0.25)" },
  resumeFill: { height: 4, backgroundColor: color.amber },
  resumeDim: { ...StyleSheet.absoluteFill, backgroundColor: color.veil },
  resumeHead: { flexDirection: "row", gap: 14, alignItems: "center", paddingTop: space[4] },
  resumeThumb: { width: 120 },
  quiet: {
    alignSelf: "center",
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space[3],
    borderRadius: radius.pill,
  },
  estimate: { padding: space[3], borderRadius: radius.sm, backgroundColor: color.ink3 },
});
