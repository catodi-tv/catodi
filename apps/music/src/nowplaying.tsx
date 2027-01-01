// The parts of Now playing (boards NowPlayingDesk, PhoneNowPlaying, PhoneLyrics; phone layout player-v1-spec): the ⋯
// menu in the answers' order (9), the sleep timer button and its menu (10), the lyrics and the credits, and the
// phone's taste row, transport, scrubber, dislike undo toast and cast-lost banner.
import {
  Button,
  color,
  Focusable,
  Icon,
  type IconName,
  type MenuAt,
  MenuPopover,
  mono,
  type PressState,
  radius,
  Scrubber,
  space,
  stateFill,
  type,
} from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { type ComponentRef, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  Animated,
  BackHandler,
  Dimensions,
  type LayoutChangeEvent,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { isWeb, music, type Track } from "./api.ts";
import { menuUp, takeBackKey } from "./bar.ts";
import { homeOf, sharePath } from "./browse.ts";
import { followsLyrics, swipeClaims, swipeSkip } from "./gestures.ts";
import { t } from "./i18n.ts";
import { usePlayer } from "./player.tsx";
import { isEpisode } from "./podcasts.ts";
import { clock, lineAt } from "./queue.ts";
import { quality, useToast } from "./shell.tsx";
import { minutesLeft, SLEEP_MINUTES, sleepLeftMs, stopsAfter } from "./sleep.ts";
import { useDislike, useFavourite } from "./taste.ts";
import {
  type Control,
  dislikeAndSkip,
  nextRepeat,
  nextSpeed,
  repeatIcon,
  skipBy,
  speedLabel,
  transport,
} from "./transport.ts";
import { addToPlaylistItem, PlayGlyph, shareLink, startRadio } from "./ui.tsx";

export type Panel = "lyrics" | "queue" | "credits";

/** A button that opens a floating menu under it (`bar`: in the player bar, above the bar's top edge). */
function useMenuAt(bar = false) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [at, setAt] = useState<MenuAt | null>(null);
  const open = () =>
    ref.current?.measureInWindow((x, y, w, h) =>
      setAt({ x: x + w, y: y + h + 4, up: menuUp(y, h, bar, Dimensions.get("window").width), from: "button" }),
    );
  return { ref, at, open, close: () => setAt(null) };
}

/** The ⋯ of Now playing: playlist, radio · album, artist, credits · share · dislike (last, after a divider). */
export function NowPlayingMore({
  track,
  onCredits,
  onDislike,
  glass = false,
  bar = false,
}: {
  track: Track;
  /** The round glass button of Now playing's header (now-playing-desk); the bar's is a ghost. */
  glass?: boolean;
  /** In the player bar: the menu opens above the bar's top edge. */
  bar?: boolean;
  onCredits: () => void;
  /** Dislike & skip with its undo (useDislikeSkip). */
  onDislike: () => void;
}) {
  const p = usePlayer();
  const toast = useToast();
  const m = useMenuAt(bar);
  const artist = track.artists.find((a) => a.role === "main");
  // An episode has its show and its link; the rest is for songs (as in trackActions).
  const song = !isEpisode(track.id);
  return (
    <>
      <View ref={m.ref} collapsable={false}>
        <Button label={t("musicMoreNow")} icon="more" iconOnly variant={glass ? "glass" : "ghost"} onPress={m.open} />
      </View>
      <MenuPopover
        label={t("musicMoreNow")}
        dividers
        at={m.at}
        onClose={m.close}
        sections={[
          ...(song
            ? [
                {
                  items: [
                    addToPlaylistItem([track.id], toast),
                    {
                      label: t("musicStartRadio"),
                      icon: "radio" as const,
                      onPress: () => void startRadio(p, { kind: "track", id: track.id }, toast),
                    },
                  ],
                },
              ]
            : []),
          {
            items: [
              {
                label: t(song ? "musicGoToAlbum" : "musicGoToPodcast"),
                icon: song ? "disc" : "sound",
                onPress: () => router.push(homeOf(track) as never),
              },
              ...(song && artist
                ? [
                    {
                      label: t("musicGoToArtist"),
                      icon: "user" as const,
                      onPress: () => router.push(`/artist/${artist.artistId}` as never),
                    },
                  ]
                : []),
              ...(song ? [{ label: t("musicCredits"), icon: "info" as const, onPress: onCredits }] : []),
            ],
          },
          {
            items: [
              {
                label: t("musicShare"),
                icon: "share",
                onPress: () => shareLink(sharePath(track), toast),
              },
            ],
          },
          ...(song
            ? [{ items: [{ label: t("musicDislike"), icon: "close" as const, danger: true, onPress: onDislike }] }]
            : []),
        ]}
      />
    </>
  );
}

/**
 * The moon: opens the timer menu; while a timer runs it shows the time left ("23 Min."). `compact`: the phone
 * player's round button, a pill with "23m" while a timer runs.
 */
export function SleepButton({
  compact = false,
  glass = false,
  bar = false,
}: {
  compact?: boolean;
  glass?: boolean;
  /** In the player bar: the menu opens above the bar's top edge. */
  bar?: boolean;
}) {
  const p = usePlayer();
  const m = useMenuAt(bar);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!p.sleep) return;
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [p.sleep]);
  const left = p.sleep
    ? sleepLeftMs(
        p.sleep,
        now,
        p.durationMs - p.positionMs,
        stopsAfter(p.sleep, p.queue.items[p.queue.at + 1]?.track ?? null),
      )
    : 0;
  const same = (n: number) => p.sleep?.kind === "time" && Math.abs(p.sleep.endsAt - now - n * 60_000) < 1500;
  const label = p.sleep
    ? Number.isFinite(left)
      ? t("musicSleepMin", { n: minutesLeft(left) })
      : t("musicSleepEndOfAlbum")
    : t("musicSleepTimer");
  return (
    <>
      <View ref={m.ref} collapsable={false}>
        {compact ? (
          <Round label={label} icon="moon" pressed={!!p.sleep} onPress={m.open}>
            {p.sleep && Number.isFinite(left) ? (
              <Text style={styles.pillText}>{t("musicSleepShort", { n: minutesLeft(left) })}</Text>
            ) : null}
          </Round>
        ) : (
          <Button
            label={label}
            icon="moon"
            iconOnly={!p.sleep}
            variant={glass ? "glass" : p.sleep ? "filled" : "ghost"}
            onPress={m.open}
          />
        )}
      </View>
      <MenuPopover
        label={t("musicSleepTimer")}
        at={m.at}
        onClose={m.close}
        note={t("musicSleepNote")}
        sections={[
          {
            items: [
              ...SLEEP_MINUTES.map((n) => ({
                label: t("musicSleepMin", { n }),
                selected: same(n),
                onPress: () => p.setSleep({ kind: "time", endsAt: Date.now() + n * 60_000 }),
              })),
              {
                label: t("musicSleepEndOfTrack"),
                selected: p.sleep?.kind === "track",
                onPress: () => p.setSleep({ kind: "track" }),
              },
              ...(p.current
                ? [
                    {
                      label: t("musicSleepEndOfAlbum"),
                      selected: p.sleep?.kind === "album",
                      onPress: () => p.setSleep({ kind: "album", albumId: (p.current as { albumId: string }).albumId }),
                    },
                  ]
                : []),
            ],
          },
          ...(p.sleep
            ? [{ items: [{ label: t("musicSleepStop"), icon: "close" as const, onPress: () => p.setSleep(null) }] }]
            : []),
        ]}
      />
    </>
  );
}

type Lyrics = { synced: { ms: number; text: string }[] | null; plain: string | null; instrumental: boolean };

/**
 * The lyrics' scroll in the apps (the web scrolls the sung line into view itself): `onLine` gets the sung line's centre
 * in the scroll's content and scrolls it to the middle.
 */
export function useFollowLine() {
  const ref = useRef<ComponentRef<typeof ScrollView>>(null);
  const viewH = useRef(0);
  // A hand scroll holds the follow; it picks up again a few seconds after the scroll ends (gestures.ts).
  const scrolledAt = useRef(0);
  const hold = () => {
    scrolledAt.current = Date.now();
  };
  return {
    scroll: {
      ref,
      onLayout: (e: LayoutChangeEvent) => {
        viewH.current = e.nativeEvent.layout.height;
      },
      onScrollBeginDrag: hold,
      onScrollEndDrag: hold,
      onMomentumScrollEnd: hold,
    },
    onLine: (centre: number) => {
      if (followsLyrics(scrolledAt.current, Date.now()))
        ref.current?.scrollTo({ y: Math.max(0, centre - viewH.current / 2), animated: true });
    },
  };
}

export function LyricsPanel({ trackId, onLine }: { trackId: string; onLine?: (centre: number) => void }) {
  const p = usePlayer();
  const lyrics = useQuery({
    queryKey: ["lyrics", trackId],
    retry: false,
    queryFn: () => music<Lyrics>("GET", `/api/v1/tracks/${trackId}/lyrics`),
  });
  const line = lyrics.data?.synced ? lineAt(lyrics.data.synced, p.positionMs) : -1;
  // The line being sung stays in view (web; the panel scrolls).
  const sung = useRef<{ scrollIntoView?: (o: object) => void }>(null);
  // The web: a wheel or touch scroll over the lines holds the follow for a few seconds (the apps: useFollowLine).
  const box = useRef<ComponentRef<typeof View>>(null);
  const scrolledAt = useRef(0);
  useEffect(() => {
    const el = isWeb ? (box.current as unknown as HTMLElement | null) : null;
    if (!el?.addEventListener) return;
    const hold = () => {
      scrolledAt.current = Date.now();
    };
    el.addEventListener("wheel", hold, { passive: true });
    el.addEventListener("touchmove", hold, { passive: true });
    return () => {
      el.removeEventListener("wheel", hold);
      el.removeEventListener("touchmove", hold);
    };
  }, []);
  // The apps: where each line sits (in the panel, and the panel in the scroll), for `onLine`.
  const top = useRef(0);
  const at = useRef<{ y: number; h: number }[]>([]);
  const follow = useRef(onLine);
  follow.current = onLine;
  useEffect(() => {
    if (line < 0) return;
    // Not returned: a newer Chrome answers scrollIntoView with a promise, which React would call as the cleanup.
    if (isWeb) {
      if (followsLyrics(scrolledAt.current, Date.now()))
        sung.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    } else {
      const l = at.current[line];
      if (l) follow.current?.(top.current + l.y + l.h / 2);
    }
  }, [line]);
  return (
    <View
      ref={box}
      style={{ gap: space[1], paddingHorizontal: space[2], paddingVertical: space[2] }}
      aria-live="polite"
      onLayout={(e) => {
        top.current = e.nativeEvent.layout.y;
      }}
    >
      {lyrics.data?.synced ? (
        lyrics.data.synced.map((l, i) => (
          // A line is a button: a tap, a click or Enter plays from there (focus ring: the shared :focus-visible).
          <Focusable
            // biome-ignore lint/suspicious/noArrayIndexKey: lines may repeat
            key={i}
            ref={i === line ? (sung as never) : undefined}
            accessibilityRole="button"
            aria-label={t("musicPlayFromLine", { line: l.text || "♪", time: clock(l.ms) })}
            onPress={() => p.seek(l.ms)}
            onLayout={(e) => {
              at.current[i] = { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height };
            }}
            style={(st: PressState) => [styles.line, { backgroundColor: stateFill("transparent", color.cream, st) }]}
          >
            <Text
              style={[
                type.t3,
                {
                  fontSize: 26,
                  lineHeight: 34,
                  fontWeight: "800",
                  color: i === line ? color.cream : i < line ? color.sand : color.dust,
                },
              ]}
            >
              {l.text || "♪"}
            </Text>
          </Focusable>
        ))
      ) : lyrics.data?.plain ? (
        <Text style={type.bodyLg}>{lyrics.data.plain}</Text>
      ) : lyrics.isPending ? null : (
        <Text style={type.meta}>{t("musicNoLyrics")}</Text>
      )}
    </View>
  );
}

const ROLES = [
  ["main", "musicRoleMain"],
  ["featured", "musicRoleFeatured"],
  ["remixer", "musicRoleRemixer"],
  ["composer", "musicRoleComposer"],
  ["producer", "musicRoleProducer"],
] as const;

/** Credits (answer 20): every credited artist of the track under its role; each opens the artist. */
export function CreditsPanel({ track }: { track: Track }) {
  const groups = ROLES.map(([role, key]) => [key, track.artists.filter((a) => a.role === role)] as const).filter(
    ([, list]) => list.length,
  );
  if (!groups.length) return <Text style={type.meta}>{t("musicNoCredits")}</Text>;
  return (
    <View style={{ gap: space[4] }}>
      {groups.map(([key, list]) => (
        <View key={key} style={{ gap: space[1] }}>
          <Text style={[type.overline, { color: color.sand }]}>{t(key)}</Text>
          {list.map((a) => (
            <Text
              key={a.artistId}
              role="link"
              style={type.bodyLg}
              onPress={() => router.push(`/artist/${a.artistId}` as never)}
            >
              {a.name}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

// --- The phone player (player-v1-spec) ------------------------------------------------------------------------------

/** A 44px round control on `ink-200` with a hairline; `on` takes the amber fill. Children (a "23m") make it a pill. */
export function Round({
  label,
  icon,
  on = false,
  pressed,
  onPress,
  children,
}: {
  label: string;
  icon: IconName;
  on?: boolean;
  pressed?: boolean;
  onPress: () => void;
  children?: ReactNode;
}) {
  return (
    <Focusable
      accessibilityRole="button"
      aria-label={label}
      aria-pressed={pressed}
      onPress={onPress}
      style={(s: PressState) => [
        styles.round,
        children ? styles.pill : null,
        on
          ? { backgroundColor: stateFill(color.glowFill, color.amber, s), borderColor: color.amber }
          : { backgroundColor: stateFill(color.ink2, color.cream, s) },
      ]}
    >
      <Icon name={icon} size={children ? 16 : 20} tint={on ? color.amber : color.cream} />
      {children}
    </Focusable>
  );
}

/** The quality badge ("FLAC 24/96"): technical, quiet, opposite the taste buttons. */
export function QualityBadge({ track }: { track: Track }) {
  // While casting: what the speaker gets (SONOS-6).
  const q = usePlayer().castQuality;
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>{quality(q ? { ...track, quality: q } : track)}</Text>
    </View>
  );
}

/** Under title and artist: Dislike & skip, Like and + Playlist on the left, the quality on the right. */
export function TasteRow({ track, onDislike }: { track: Track; onDislike: () => void }) {
  const fav = useFavourite("track", track.id);
  const toast = useToast();
  return (
    <View style={styles.row}>
      <View style={styles.group}>
        <Round label={t("musicDislikeSkip")} icon="heartOff" onPress={onDislike} />
        <Round
          label={t(fav.on ? "musicHeartOn" : "musicHeart", { title: track.title })}
          icon={fav.on ? "heart" : "heartOutline"}
          on={fav.on}
          pressed={fav.on}
          onPress={fav.toggle}
        />
        <Round
          label={t("musicAddToPlaylist")}
          icon="playlistAdd"
          onPress={() => addToPlaylistItem([track.id], toast).onPress()}
        />
      </View>
      <QualityBadge track={track} />
    </View>
  );
}

/** The full-width 6px scrubber with the mono times under it. */
export function PhoneProgress() {
  const p = usePlayer();
  return (
    <View style={{ gap: space[1] }}>
      <Scrubber
        thick
        thumb="active"
        label={t("musicPosition")}
        pos={p.positionMs}
        duration={p.durationMs}
        onSeek={p.seek}
        clock={clock}
      />
      <View style={styles.row}>
        <Text style={styles.time}>{clock(p.positionMs)}</Text>
        <Text style={styles.time}>{t("musicRemaining", { time: clock(p.durationMs - p.positionMs) })}</Text>
      </View>
    </View>
  );
}

/** The amber play/pause in the middle of the transport. */
function PlayPause({ size = 72 }: { size?: number }) {
  const p = usePlayer();
  return (
    <Focusable
      accessibilityRole="button"
      aria-label={p.playing || p.buffering ? t("musicPause") : t("play")}
      onPress={p.toggle}
      style={(s: PressState) => [
        styles.play,
        { width: size, height: size, backgroundColor: stateFill(color.amber, color.onAmber, s) },
      ]}
    >
      <PlayGlyph size={Math.round(size * 0.44)} tint={color.onAmber} />
    </Focusable>
  );
}

/** A plain transport icon (skip, shuffle, repeat): cream, amber when on. */
function Ghost({
  label,
  icon,
  on = false,
  flip = false,
  size = 24,
  onPress,
}: {
  label: string;
  icon: IconName;
  on?: boolean;
  flip?: boolean;
  size?: number;
  onPress: () => void;
}) {
  return (
    <Focusable
      accessibilityRole="button"
      aria-label={label}
      onPress={onPress}
      style={(s: PressState) => [
        styles.ghost,
        { backgroundColor: stateFill("transparent", color.cream, s) },
        flip && styles.flip,
      ]}
    >
      <Icon name={icon} size={size} tint={on ? color.amber : color.cream} />
    </Focusable>
  );
}

/** A pill with an icon and a mono figure: the podcast's speed, −15 and +30. */
function FigurePill({
  label,
  icon,
  figure,
  onPress,
  fixed,
}: {
  label: string;
  icon?: IconName;
  figure: string;
  onPress: () => void;
  /** One width for every figure (the speed), so the row never shifts when it changes. */
  fixed?: boolean;
}) {
  return (
    <Focusable
      accessibilityRole="button"
      aria-label={label}
      onPress={onPress}
      style={(s: PressState) => [
        styles.round,
        styles.pill,
        fixed && styles.pillFixed,
        { backgroundColor: stateFill(color.ink2, color.cream, s) },
      ]}
    >
      {icon ? <Icon name={icon} size={16} /> : null}
      <Text style={styles.figure}>{figure}</Text>
    </Focusable>
  );
}

/** Five controls: shuffle, previous, play, next, repeat; a podcast: speed, −15 s, play, +30 s, sleep timer. */
export function PhoneTransport({ mode }: { mode: "music" | "podcast" }) {
  const p = usePlayer();
  const s = p.queue;
  const control: Record<Control, () => ReactNode> = {
    shuffle: () => (
      <Ghost
        label={s.shuffle ? t("musicShuffleOn") : t("musicShuffleOff")}
        icon="shuffle"
        on={s.shuffle}
        onPress={() => p.setShuffle(!s.shuffle)}
      />
    ),
    previous: () => <Ghost label={t("musicPrevious")} icon="skipLine" flip size={28} onPress={p.previous} />,
    play: () => <PlayPause />,
    next: () => <Ghost label={t("musicNext")} icon="skipLine" size={28} onPress={p.next} />,
    repeat: () => (
      <Ghost
        label={
          s.repeat === "all" ? t("musicRepeatAll") : s.repeat === "one" ? t("musicRepeatOne") : t("musicRepeatOff")
        }
        icon={repeatIcon(s.repeat)}
        on={s.repeat !== "off"}
        onPress={() => p.setRepeat(nextRepeat(s.repeat))}
      />
    ),
    speed: () => (
      <FigurePill
        label={t("musicSpeed", { speed: speedLabel(p.rate) })}
        figure={speedLabel(p.rate)}
        fixed
        onPress={() => p.setRate(nextSpeed(p.rate))}
      />
    ),
    back15: () => (
      <FigurePill
        label={t("musicBack15")}
        icon="rew"
        figure="15"
        onPress={() => p.seek(skipBy(p.positionMs, p.durationMs, -15_000))}
      />
    ),
    forward30: () => (
      <FigurePill
        label={t("musicForward30")}
        icon="fwd"
        figure="30"
        onPress={() => p.seek(skipBy(p.positionMs, p.durationMs, 30_000))}
      />
    ),
    sleep: () => <SleepButton compact />,
  };
  return (
    <View style={[styles.transport, mode === "podcast" && { gap: space[3] }]}>
      {transport(mode).map((c) => (
        <View key={c}>{control[c]()}</View>
      ))}
    </View>
  );
}

/**
 * Dislike & skip from the player (the taste row and the ⋯): marks, skips at once and offers the undo for 6 s. The
 * toast floats over the bottom, so nothing moves.
 */
export function useDislikeSkip() {
  const p = usePlayer();
  const mark = useDislike();
  const [undo, setUndo] = useState<{ title: string; note: string; icon: IconName; run: () => void } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 6000);
    return () => clearTimeout(timer);
  }, [undo]);
  // The undo runs seconds later: it looks the item up in the queue as it is then.
  const now = useRef(p);
  now.current = p;
  const dislike = useCallback(() => {
    const tr = p.current;
    const key = p.queue.items[p.queue.at]?.key;
    if (!tr || !key) return;
    const run = dislikeAndSkip(
      { id: tr.id, key, positionMs: p.positionMs },
      {
        mark: (id, d) => void mark(id, d).catch(() => {}),
        next: p.next,
        indexOf: (k) => now.current.queue.items.findIndex((i) => i.key === k),
        jump: (i, ms) => now.current.jump(i, ms),
      },
    );
    setUndo({
      title: t("musicSkippedTitle", { title: tr.title }),
      note: t("musicMarkedDisliked"),
      icon: "heartOffActive",
      run,
    });
  }, [p, mark]);
  /** The same toast for another step it takes back (a queue row swiped away). */
  const undoable = useCallback(
    (title: string, note: string, icon: IconName, run: () => void) => setUndo({ title, note, icon, run }),
    [],
  );
  const toast = undo ? (
    <View style={styles.toast} role="status" aria-live="polite">
      <Icon name={undo.icon} tint={color.cream} />
      <View style={styles.grow}>
        <Text style={[type.label, { color: color.cream }]} numberOfLines={1}>
          {undo.title}
        </Text>
        <Text style={type.meta} numberOfLines={1}>
          {undo.note}
        </Text>
      </View>
      <Focusable
        accessibilityRole="button"
        aria-label={t("musicUndo")}
        onPress={() => {
          undo.run();
          setUndo(null);
        }}
        style={(s: PressState) => [styles.undo, { backgroundColor: stateFill(color.glowFill, color.amber, s) }]}
      >
        <Text style={[type.caption, { fontWeight: "700", color: color.amber }]}>{t("musicUndo")}</Text>
      </Focusable>
    </View>
  ) : null;
  return { dislike, undoable, toast };
}

/**
 * A sideways swipe skips (the Now playing cover, the mini player; gestures.ts): left the next track, right the one
 * before, as Spotify does on both and Apple Music on its mini player. What it is on follows the finger, slides out,
 * and the new track slides in from the other side (transform only).
 */
/**
 * Web: a swipe ends with a pointer up on what it moved over (a row, the mini player's link), whose click would also
 * fire. The click right after a swipe goes nowhere.
 */
export function swallowClick() {
  if (!isWeb || typeof document === "undefined") return;
  const stop = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  document.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => document.removeEventListener("click", stop, { capture: true }), 400);
}

export function useSkipSwipe(width: number) {
  const p = usePlayer();
  const now = useRef({ p, width });
  now.current = { p, width };
  const x = useRef(new Animated.Value(0)).current;
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => swipeClaims(g.dx, g.dy),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => x.setValue(g.dx),
      onPanResponderRelease: (_, g) => {
        swallowClick();
        const { width: w } = now.current;
        const to = swipeSkip(g.dx, g.vx, w);
        if (!to) return Animated.spring(x, { toValue: 0, useNativeDriver: !isWeb }).start();
        const out = to === "next" ? -w : w;
        Animated.timing(x, { toValue: out, duration: 120, useNativeDriver: !isWeb }).start(() => {
          now.current.p[to]();
          x.setValue(-out / 3);
          Animated.spring(x, { toValue: 0, useNativeDriver: !isWeb }).start();
        });
      },
      onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: !isWeb }).start(),
    }),
  ).current;
  return { handlers: pan.panHandlers, moved: { transform: [{ translateX: x }] } };
}

/**
 * The speaker stopped answering (player-v1-spec "cast fail"). It may still play (SONOS-9: this phone's own Wi-Fi
 * dropped), so this phone stays quiet: one tap carries on here, the banner goes once the speaker answers again.
 */
export function CastLostBanner() {
  const p = usePlayer();
  const { width, height } = useWindowDimensions();
  if (!p.castLost) return null;
  return (
    <View style={styles.banner} role="alert">
      <Icon name="info" size={16} tint={color.danger} />
      <Text style={[type.caption, styles.grow, { color: color.danger }]}>
        {t("musicCastLost", { room: p.castLost })}
      </Text>
      <Button
        label={t(takeBackKey(Platform.OS, Math.min(width, height) >= 600))}
        variant="ghost"
        onPress={() => void p.takeBack()}
      />
      <Focusable
        accessibilityRole="button"
        aria-label={t("close")}
        onPress={p.dismissCastLost}
        style={styles.bannerClose}
      >
        <Icon name="close" size={16} tint={color.danger} />
      </Focusable>
    </View>
  );
}

/** No cover: the album in type on `ink-100`, "Kein Cover" over it. */
export function NoCover({ track, size }: { track: Track; size: number }) {
  return (
    <View style={[styles.noCover, { width: size, height: size }]} aria-hidden>
      <Text style={[type.overline, { color: color.dust }]}>{t("musicNoCover")}</Text>
      <Text style={type.t2} numberOfLines={3}>
        {track.albumTitle}
      </Text>
      <Text style={[type.body, { color: color.sand }]} numberOfLines={1}>
        {track.artists.find((a) => a.role === "main")?.name ?? ""}
      </Text>
    </View>
  );
}

/** The phone's lyrics as their own screen: the track on top, the lines, and the small transport at the bottom. */
export function LyricsScreen({ track, cover, onClose }: { track: Track; cover: ReactNode; onClose: () => void }) {
  const p = usePlayer();
  const follow = useFollowLine();
  // Android's Back closes the lyrics first, like Esc on the web: they are a state of /playing, not a route of their own.
  useEffect(() => {
    if (isWeb) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose]);
  return (
    <View style={styles.lyricsPage}>
      <View role="banner" style={styles.lyricsHead}>
        {cover}
        <View style={styles.grow}>
          <Text style={[type.label, { color: color.cream }]} numberOfLines={1}>
            {track.title}
          </Text>
          <Text style={type.meta} numberOfLines={1}>
            {track.artists.map((a) => a.name).join(", ")}
          </Text>
        </View>
        <Button label={t("close")} icon="down" iconOnly variant="ghost" onPress={onClose} />
      </View>
      <ScrollView role="main" {...follow.scroll} style={styles.grow} contentContainerStyle={styles.lyricsBody}>
        <LyricsPanel trackId={track.id} onLine={follow.onLine} />
      </ScrollView>
      <View style={styles.lyricsFoot}>
        <PhoneProgress />
        <View style={[styles.transport, { gap: space[5] }]}>
          <Ghost label={t("musicPrevious")} icon="skipLine" flip onPress={p.previous} />
          <PlayPause size={52} />
          <Ghost label={t("musicNext")} icon="skipLine" onPress={p.next} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  group: { flexDirection: "row", alignItems: "center", gap: space[2] },
  round: {
    width: 44,
    height: 44,
    borderRadius: 9999,
    borderWidth: 1,
    borderColor: color.line,
    alignItems: "center",
    justifyContent: "center",
  },
  pill: { width: "auto", flexDirection: "row", gap: space[1], paddingHorizontal: space[3] },
  // The widest speed ("1.5×", "0.8×": four mono figures at 13 px, about 32 px) with room to spare; no language
  // changes it (transport.ts speedLabel).
  pillFixed: { minWidth: 60, paddingHorizontal: 0 },
  pillText: { ...type.caption, color: color.cream },
  figure: { fontFamily: mono, fontSize: 13, color: color.cream, fontVariant: ["tabular-nums"] },
  badge: {
    borderRadius: radius.xs,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.ink2,
    paddingVertical: space[1],
    paddingHorizontal: space[2],
  },
  badgeText: { fontFamily: mono, fontSize: 12, fontWeight: "700", letterSpacing: 0.6, color: color.sand },
  time: { fontFamily: mono, fontSize: 13, color: color.sand, fontVariant: ["tabular-nums"] },
  transport: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space[5] },
  play: { alignItems: "center", justifyContent: "center", borderRadius: 9999 },
  ghost: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 9999 },
  flip: { transform: [{ scaleX: -1 }] },
  toast: {
    position: "absolute",
    left: space[4],
    right: space[4],
    bottom: space[4],
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    padding: space[3],
    paddingHorizontal: space[4],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.ink3,
  },
  undo: {
    borderRadius: 9999,
    borderWidth: 1,
    borderColor: color.amber,
    paddingVertical: space[1],
    paddingHorizontal: space[3],
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: space[2],
    paddingHorizontal: space[3],
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: color.danger,
    backgroundColor: color.ink2,
  },
  bannerClose: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  noCover: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.ink1,
    padding: space[5],
    justifyContent: "flex-end",
    gap: space[1],
  },
  // A lyric line's button; the panel's side padding leaves room for the focus ring (3 px out, 3 px wide) in the scroll.
  line: { paddingVertical: 2, borderRadius: radius.sm },
  lyricsPage: { flex: 1, backgroundColor: color.ink0 },
  lyricsHead: { flexDirection: "row", alignItems: "center", gap: space[3], padding: space[4], paddingTop: space[6] },
  lyricsBody: { flexGrow: 1, padding: space[5], justifyContent: "center" },
  lyricsFoot: {
    gap: space[3],
    padding: space[5],
    paddingTop: space[3],
    backgroundColor: color.ink1,
    borderTopWidth: 1,
    borderColor: color.line,
  },
});
