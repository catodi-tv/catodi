// Now playing. Desktop and tablet (board NowPlayingDesk): a full window, the cover left, Lyrics / Queue / Credits
// tabs right; the player bar stays the controls, and from 768 to 1199 shuffle, repeat and the volume it has no room
// for sit under the title; Esc or the chevron closes. Phone (player-v1-spec): the header
// with where it plays from and the ⋯, the cover, title and artist at full width, the taste row with the quality, the
// scrubber, five transport controls (a podcast's speed and skips instead of shuffle and repeat), and Lyrics · Output ·
// Sleep · Queue. Lyrics open as their own screen, the queue as a sheet over the player.
import { Button, color, Focusable, space, ToastShown, type } from "@catodi/ui-core";
import { router, useIsFocused } from "expo-router";
import { useContext, useEffect, useRef, useState } from "react";
import {
  Animated,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { artUrl, isWeb } from "../src/api";
import { barParts } from "../src/bar";
import { albumLinkOf } from "../src/browse";
import { Chips } from "../src/chips";
import { t } from "../src/i18n";
import { NothingPlaying } from "../src/nothing";
import {
  CastLostBanner,
  CreditsPanel,
  LyricsPanel,
  LyricsScreen,
  NoCover,
  NowPlayingMore,
  type Panel,
  PhoneProgress,
  PhoneTransport,
  Round,
  SleepButton,
  TasteRow,
  useFollowLine,
  useSkipSwipe,
} from "../src/nowplaying";
import { usePlayer } from "../src/player";
import { PlaylistPickerHost } from "../src/playlistpicker";
import { pullClaims, pullDismisses } from "../src/route";
import { BarExtras, QueueList, QueueSheet, useOpenQueue, useQueueContext, useSharedDislike } from "../src/shell";
import { minutesLeft } from "../src/sleep";
import { useFavourite } from "../src/taste";
import { coverGround } from "../src/tint";
import { contextKey, modeOf } from "../src/transport";
import { AlbumLink, ArtistLink, Cover, OutputChip, trackArtists } from "../src/ui";

const close = () => (router.canGoBack() ? router.back() : router.navigate("/"));

/**
 * The phone player follows a pull down on its header and cover (transform only) and closes past `pullDismisses`;
 * native-stack's fullScreenModal has no swipe to dismiss on Android. The scrubber, the volume and the queue sheet sit
 * outside the pulled area and keep their own gestures.
 * ponytail: when the page is taller than the screen, the ScrollView takes a drag on the cover (Android intercepts
 * it); the header, outside the ScrollView, always pulls. Add gesture-handler's simultaneous gestures if that matters.
 */
function usePullDown(on: boolean, height: number) {
  const y = useRef(new Animated.Value(0)).current;
  const h = useRef(height);
  h.current = height;
  // Without history close() navigates Home and the player stays mounted: drop the drag once it has left the screen
  // (a reset right after close() snapped it back before Home slid in), or it reopens moved.
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) y.setValue(0);
  }, [focused, y]);
  const back = () => Animated.spring(y, { toValue: 0, useNativeDriver: !isWeb }).start();
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => pullClaims(g.dx, g.dy),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => y.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_, g) => {
        if (!pullDismisses(g.dy, g.vy, h.current)) return back();
        close();
      },
      onPanResponderTerminate: back,
    }),
  ).current;
  return { moved: { transform: [{ translateY: y }] }, handlers: on ? pan.panHandlers : {} };
}

/** The phone player's height without its cover (dp): header, titles, taste row, progress, transport, tools, gaps. */
const PHONE_ROWS = 460;

export default function Playing() {
  const { width, height } = useWindowDimensions();
  const phone = width < 768;
  const p = usePlayer();
  const tr = p.current;
  const fav = useFavourite("track", tr?.id ?? "");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [lyrics, setLyrics] = useState(false);
  const openQueue = useOpenQueue();
  // The shell draws the Undo toast; only the iOS phone player, a native modal over the shell, draws it too.
  const { dislike, toast: undo } = useSharedDislike();
  const pull = usePullDown(phone && !isWeb, height);
  const insets = useSafeAreaInsets();
  // Phone: the cover takes what the header and the rows under it (titles down to the tools) leave above the home
  // indicator. A fixed share of the height clipped the tools on short screens (IOS-5 at 0.42, a 16:9 Android at 0.34).
  const size = phone
    ? Math.max(160, Math.min(width - 2 * space[6], height - insets.top - insets.bottom - PHONE_ROWS))
    : Math.min(width * 0.38, height - (barParts(width).shuffleRepeat ? 280 : 340), 520);
  // A sideways swipe on the cover skips (left) or goes back (right); a pull down still closes (its own direction).
  const swipe = useSkipSwipe(size);
  const follow = useFollowLine();
  // The iOS phone player is a native modal over the shell: what the shell draws (its queue sheet, its toasts) would
  // open behind it (IOS-4, MUSIC-30), so the player draws its own.
  const modal = phone && Platform.OS === "ios";
  const toast = modal ? undo : null;
  const said = useContext(ToastShown);
  const top = insets.top + space[4];
  const [queueOn, setQueueOn] = useState(false);
  useEffect(() => {
    if (!isWeb) return;
    const esc = (e: KeyboardEvent) => {
      // A menu or dialog open on top takes the Esc itself; the lyrics screen closes before the player.
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[role="menu"],[role="dialog"]')) return;
      if (lyrics) setLyrics(false);
      else close();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [lyrics]);
  const started = useQueueContext();
  // A similar song that followed the queue plays from no album or playlist.
  const ctx =
    p.queue.items[p.queue.at]?.origin === "autoplay" ? { kind: null, id: null, title: t("musicSimilar") } : started;
  if (!tr)
    return (
      <View role="main" style={styles.page}>
        <NothingPlaying phone={phone} />
      </View>
    );
  // The window tints towards the cover (web: a gradient; elsewhere the plain ground).
  const ground = coverGround(tr.art?.seedColor, color.ink0, (color.ink0 as string) === "#000000");
  const tint = isWeb && ground !== color.ink0 ? ({ backgroundImage: ground } as object) : null;
  const shown: Panel | null = phone ? panel : (panel ?? "lyrics");
  const mode = modeOf(tr.id);
  const podcast = mode === "podcast";
  // Where it plays from: the album or playlist (a podcast: its show), centred in the phone's header.
  const fromTitle = podcast ? tr.albumTitle : ctx?.title;
  const from = (start = false) => (
    <View style={[styles.from, start && { alignItems: "flex-start" }]}>
      {fromTitle ? (
        <>
          <Text style={[type.overline, { color: color.sand }]}>{t(contextKey(ctx?.kind ?? null, podcast))}</Text>
          <Focusable
            accessibilityRole="link"
            aria-label={fromTitle}
            style={styles.fromLink}
            onPress={() =>
              podcast
                ? router.navigate(`/podcast/${tr.albumId}` as never)
                : ctx?.kind === "album" && ctx.id
                  ? router.navigate(`/album/${ctx.id}` as never)
                  : ctx?.kind === "playlist" && ctx.id
                    ? router.navigate(`/playlist/${ctx.id}` as never)
                    : undefined
            }
          >
            <Text style={[type.caption, styles.center, { fontWeight: "700" }]} numberOfLines={1}>
              {fromTitle}
            </Text>
          </Focusable>
        </>
      ) : null}
    </View>
  );
  const more = (
    <NowPlayingMore
      track={tr}
      glass={!phone}
      onDislike={dislike}
      onCredits={() =>
        phone ? router.push(`/credits/${tr.id}?title=${encodeURIComponent(tr.title)}` as never) : setPanel("credits")
      }
    />
  );
  const tools = (
    <>
      <SleepButton glass />
      {more}
    </>
  );
  const linked = tr.artists.filter((a) => a.role === "main" || a.role === "featured");
  const artistStyle = [type.body, { color: color.sand }];
  const deskStyle = [type.label, { color: color.sand }];
  const album = albumLinkOf(tr);
  const artistLinks = (style: typeof artistStyle) =>
    linked.map((a, i) => (
      <View key={a.artistId} style={styles.artistItem}>
        <ArtistLink id={a.artistId} name={a.name} style={style} />
        {i < linked.length - 1 ? <Text style={style}>,</Text> : null}
      </View>
    ));
  const head = (
    <View style={styles.titleRow}>
      <View style={styles.grow}>
        <Text role="heading" aria-level={1} style={type.t1}>
          {tr.title}
        </Text>
        {podcast ? (
          <Text style={[type.label, { color: color.sand }]}>{trackArtists(tr)}</Text>
        ) : (
          <>
            <View style={styles.artistRow}>{artistLinks(deskStyle)}</View>
            {album ? <AlbumLink id={album.id} name={album.title} style={deskStyle} /> : null}
          </>
        )}
      </View>
      {podcast ? null : (
        <Button
          label={fav.on ? t("musicFavouriteOn") : t("musicFavourite")}
          icon={fav.on ? "heart" : "heartOutline"}
          iconOnly
          variant="ghost"
          onPress={fav.toggle}
        />
      )}
    </View>
  );
  const body =
    shown === "queue" ? (
      <QueueList editable history={!phone} />
    ) : shown === "credits" ? (
      <CreditsPanel track={tr} />
    ) : shown === "lyrics" ? (
      <LyricsPanel trackId={tr.id} onLine={follow.onLine} />
    ) : null;
  const cover = (
    <Animated.View
      style={[{ alignSelf: "center" }, swipe.moved]}
      role="img"
      aria-label={t("musicCover", { title: tr.albumTitle })}
      {...swipe.handlers}
    >
      {artUrl(tr.art, 640) ? (
        <Cover art={tr.art} size={size} title={tr.albumTitle} round={14} />
      ) : (
        <NoCover track={tr} size={size} />
      )}
    </Animated.View>
  );

  if (!phone)
    return (
      <View style={[styles.page, tint]}>
        <View role="banner" style={[styles.header, { padding: space[4], paddingHorizontal: space[8] }]}>
          <Button label={t("musicClosePlayer")} icon="down" iconOnly variant="glass" onPress={close} />
          {from(true)}
          {tools}
        </View>
        <View style={styles.deskBanner}>
          <CastLostBanner />
        </View>
        <View role="main" style={styles.desk}>
          <View style={[styles.left, { width: size }]}>
            {cover}
            {head}
            <BarExtras />
          </View>
          <View style={styles.right}>
            <Chips
              label={t("musicNowPlaying")}
              value={shown ?? "lyrics"}
              onChange={setPanel}
              options={(["lyrics", "queue", "credits"] as const).map((k) => ({
                value: k,
                label: t(k === "lyrics" ? "musicLyrics" : k === "queue" ? "musicQueue" : "musicCredits"),
              }))}
            />
            <ScrollView {...follow.scroll} contentContainerStyle={{ paddingVertical: space[4] }}>
              {body}
            </ScrollView>
          </View>
        </View>
      </View>
    );

  if (lyrics)
    return (
      <LyricsScreen
        track={tr}
        cover={<Cover art={tr.art} size={48} title={tr.albumTitle} round={10} />}
        onClose={() => setLyrics(false)}
      />
    );
  const artistLine = podcast
    ? `${trackArtists(tr)} · ${t("musicMinLeft", { n: minutesLeft(p.durationMs - p.positionMs) })}`
    : trackArtists(tr);
  return (
    <Animated.View style={[styles.page, tint, pull.moved]}>
      <View role="banner" style={[styles.header, styles.phoneHeader]} {...pull.handlers}>
        <Button label={t("musicClosePlayer")} icon="down" iconOnly variant="ghost" onPress={close} />
        {from()}
        {more}
      </View>
      <ScrollView contentContainerStyle={[styles.inner, { paddingBottom: space[4] + insets.bottom }]}>
        <CastLostBanner />
        <View role="main" style={styles.main}>
          <View {...pull.handlers}>{cover}</View>
          <View style={styles.titles}>
            <Text role="heading" aria-level={1} style={type.t2} numberOfLines={2}>
              {tr.title}
            </Text>
            {linked.length && !podcast ? (
              <View style={styles.artistRow}>{artistLinks(artistStyle)}</View>
            ) : (
              <Text style={[type.body, { color: color.sand }]} numberOfLines={1}>
                {artistLine}
              </Text>
            )}
            {album && !podcast ? <AlbumLink id={album.id} name={album.title} style={artistStyle} /> : null}
          </View>
          {podcast ? null : <TasteRow track={tr} onDislike={dislike} />}
          <PhoneProgress />
          <PhoneTransport mode={mode} />
          <View style={styles.tools}>
            {podcast ? null : <Round label={t("musicLyrics")} icon="lyrics" onPress={() => setLyrics(true)} />}
            <View style={styles.output}>
              <OutputChip />
            </View>
            {podcast ? null : <SleepButton compact />}
            <Round label={t("musicQueue")} icon="queue" onPress={modal ? () => setQueueOn(true) : openQueue} />
          </View>
        </View>
      </ScrollView>
      {toast}
      {modal && said ? (
        <View pointerEvents="none" style={[styles.said, { top }]}>
          {said}
        </View>
      ) : null}
      {modal ? <QueueSheet open={queueOn} onClose={() => setQueueOn(false)} /> : null}
      <PlaylistPickerHost />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.ink0 },
  inner: { padding: space[4], gap: space[4], width: "100%", alignSelf: "center" },
  phoneHeader: { paddingHorizontal: space[4], paddingTop: space[2] },
  header: { flexDirection: "row", alignItems: "center", gap: space[2] },
  // A long name ends in "…" before the buttons: its link may not grow past the box.
  from: { flex: 1, minWidth: 0, alignItems: "center" },
  fromLink: { maxWidth: "100%" },
  center: { textAlign: "center", color: color.cream },
  main: { gap: space[4] },
  artistRow: { flexDirection: "row", flexWrap: "wrap" },
  artistItem: { flexDirection: "row" },
  titles: { gap: space[1], marginTop: space[1] },
  output: { flexShrink: 1, minWidth: 0, alignItems: "center" },
  desk: { flex: 1, flexDirection: "row", gap: space[8], paddingHorizontal: space[8], paddingBottom: space[4] },
  deskBanner: { paddingHorizontal: space[8] },
  left: { gap: space[4] },
  right: { flex: 1, minWidth: 0, gap: space[2] },
  titleRow: { flexDirection: "row", alignItems: "center", gap: space[1] },
  grow: { flex: 1, minWidth: 0 },
  tools: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  said: { position: "absolute", left: space[4], right: space[4], alignItems: "center" },
});
