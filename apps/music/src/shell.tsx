// The frame around every page (README "Catodi Music layouts by width"): below 768 the tab bar with the mini player
// above it; 768–1023 an 84px icon rail; 1024–1199 the rail plus a top bar with search; from 1200 the 240px labelled
// sidebar, and from 1440 the 360px queue column. The player bar runs along the bottom at every desktop width.

import { loadAgain } from "@catodi/account";
import { useEvents } from "@catodi/account-ui/events";
import {
  Avatar,
  Button,
  color,
  duration,
  Focusable,
  finePointer,
  Icon,
  type IconName,
  type MenuAt,
  MenuPopover,
  type MenuSection,
  mono,
  type NavItem,
  navLink,
  PageGuard,
  type PressState,
  radius,
  routePath,
  Scrubber,
  Skeleton,
  seatStack,
  shadow,
  size,
  space,
  stackNow,
  stateFill,
  TabBar,
  TIP_DELAY,
  Toast,
  ToastShown,
  type,
  useDropSplash,
  useMountFocus,
  Wordmark,
} from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Href, router, usePathname } from "expo-router";
import {
  type ComponentProps,
  type ComponentRef,
  createContext,
  createElement,
  type DragEvent as DragEv,
  type KeyboardEvent as KeyEv,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Animated,
  BackHandler,
  PanResponder,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  type AlbumDetail,
  api,
  call,
  errorKey,
  type HistoryEntry,
  isWeb,
  music,
  type Page,
  type Track,
} from "./api.ts";
import { barMid, barParts, barSide, canClear, playedBefore, SEEK_ROW } from "./bar.ts";
import { homeOf } from "./browse.ts";
import { dropAt, landAt, type RowTops, removeClaims, shiftAt, swipeRemoves } from "./gestures.ts";
import { COLUMN, layoutFor, lengthText, loadColumn, queueColumn, RAIL, SIDE, saveColumn } from "./home.ts";
import { lang, t } from "./i18n.ts";
import { LinkNotice } from "./linknotice.tsx";
import { isBare } from "./lists.ts";
import { NowPlayingMore, SleepButton, swallowClick, useDislikeSkip, useSkipSwipe } from "./nowplaying.tsx";
import { usePlayer } from "./player.tsx";
import type { Podcast } from "./podcast-show.tsx";
import { isEpisode } from "./podcasts.ts";
import { clock, keyMove, upcoming } from "./queue.ts";
import { backHome, isCurrent, isGuest, pageHref, pagesAhead, phoneFrame, TABS, tabMove } from "./route.ts";
import { useSession } from "./session.tsx";
import { ShareQueueButton, ShareQueuePanel } from "./sharequeue.tsx";
import { Sheet, VolumeSlider } from "./sheet.tsx";
import { PlayerKeys } from "./shortcuts.tsx";
import { TakeOverPrompt } from "./takeover.tsx";
import { useFavourite, useTrackTaste } from "./taste.ts";
import { nextRepeat, repeatIcon } from "./transport.ts";
import { Cover, Failed, MusicGlyph, OutputChip, PlayGlyph, TrackRow, trackArtists, useNarrowRows } from "./ui.tsx";
import { hasTarget, type MusicKind, mayNewAlbums, requestKinds, showRequests } from "./wishes.ts";

// --- Toasts ---------------------------------------------------------------------------------------------------------

const ToastCtx = createContext<(text: string, danger?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

// --- Navigation -----------------------------------------------------------------------------------------------------

const NAV: readonly { href: string; label: () => string; icon: IconName }[] = [
  { href: "/", label: () => t("musicNavHome"), icon: "home" },
  { href: "/library", label: () => t("musicNavLibrary"), icon: "list" },
  { href: "/search", label: () => t("musicNavSearch"), icon: "search" },
  { href: "/playlists", label: () => t("musicPlaylists"), icon: "queue" },
];
/** What the sidebar holds below the tabs and the favourites; the phone's library page adds Downloads and Wrapped
 * (`MORE`). */
export const DISCOVER: readonly { href: string; label: () => string; icon: IconName }[] = [
  { href: "/discover", label: () => t("musicDiscover"), icon: "compass" },
  { href: "/charts", label: () => t("musicCharts"), icon: "pulse" },
  { href: "/podcasts", label: () => t("musicPodcasts"), icon: "sound" },
  { href: "/requests", label: () => t("requestsTitle"), icon: "wish" },
];
export const MORE: readonly { href: string; label: () => string; icon: IconName }[] = [
  { href: "/discover", label: () => t("musicDiscover"), icon: "compass" },
  { href: "/podcasts", label: () => t("musicPodcasts"), icon: "sound" },
  { href: "/downloads", label: () => t("musicDownloads"), icon: "download" },
  { href: "/charts", label: () => t("musicCharts"), icon: "pulse" },
  { href: "/requests", label: () => t("requestsTitle"), icon: "wish" },
  { href: "/wrapped", label: () => t("musicWrapped"), icon: "history" },
];
/** The profile's podcasts, which also say whether the server has them on (setting podcasts.enabled, ADMIN-26). */
export const podcastsQuery = {
  queryKey: ["podcasts"],
  queryFn: () => music<{ items: Podcast[]; enabled: boolean }>("GET", "/api/v1/me/podcasts"),
};
/** Nav entries without Podcasts while the server has them off. */
export function useNav<T extends { href: string }>(items: readonly T[]): readonly T[] {
  const { me } = useSession();
  const on = useQuery({ ...podcastsQuery, enabled: !!me }).data?.enabled !== false;
  const req = showRequests(me, useTargetsQuery().data?.items);
  return items.filter((n) => (on || n.href !== "/podcasts") && (req || n.href !== "/requests"));
}
/** The request targets (core/requests): enabled ones for people who may request, none for kids, all for admins. */
const useTargetsQuery = () =>
  useQuery({
    queryKey: ["request-targets"],
    queryFn: () => call(api().GET("/api/v1/request-targets")),
    enabled: !!useSession().me,
    staleTime: 5 * 60_000,
  });
/** The kinds this person may request here (`requestKinds` in wishes.ts); none while the targets load. */
export const useRequestKinds = () => requestKinds(useSession().me, useTargetsQuery().data?.items ?? []);
/** Whether this person has Requests at all (the nav entry and the page agree, MUS-7). */
export const useShowRequests = () => showRequests(useSession().me, useTargetsQuery().data?.items);
/** Whether a request could go anywhere: a service that takes music (true while the targets load). */
export const useHasTarget = () => {
  const targets = useTargetsQuery().data?.items;
  return !targets || hasTarget(targets);
};
export const useMayRequest = (kind: MusicKind) => useRequestKinds().includes(kind);
/** Whether "Always get new albums" is offered (`mayNewAlbums` in wishes.ts). */
export const useMayNewAlbums = () => mayNewAlbums(useSession().me, useTargetsQuery().data?.items ?? []);
/**
 * To a page: a push, so Back returns (the router's navigate updated a page of the same kind in place: album → "go to
 * album" → Back skipped the first album); nothing on the page itself.
 */
export const go = (href: string) => {
  if (stackNow().paths.at(-1) !== href) router.push(href as never);
};
/** Back in the history, or to `to` on a freshly opened link: a replace left the page twice in the history. */
export const backOr = (to: Href) => () => (router.canGoBack() ? router.back() : router.replace(to));
/** A tab switch replaces the page; `goTab` sets which way that replace slides (`tabPress`), the shell resets it. */
let replaceSlide: "push" | "pop" = "push";
/**
 * To the tab `href` (`tabMove`): back to it when it is in the stack; from Home a push (Back comes home, MUSIC-41);
 * else a replace sliding toward it (Search → Library comes in from the left); on the tab itself nothing.
 */
const goTab = (path: string, href: string) => {
  const paths = stackNow().paths;
  const move = tabMove(paths.at(-1) === path ? paths : [path], href, TABS);
  if (!move) return;
  if ("back" in move) return router.dismissTo(href as never);
  if ("push" in move) return router.push(href as never);
  replaceSlide = move.replace;
  if (move.drop) router.dismiss(move.drop);
  router.replace(href as never);
};
/** The root Stack's options: pushes slide in from the right, Back the other way, tab switches toward their tab. */
export const stackOptions = () => ({
  headerShown: false,
  contentStyle: { backgroundColor: color.ink0 },
  animation: "slide_from_right" as const,
  animationTypeForReplace: replaceSlide,
});

function NavLink({
  href,
  label,
  icon,
  path,
  wide,
  tip,
  sub,
}: {
  href: string;
  label: string;
  /** A second, quiet line (whose playlist it is). */
  sub?: string;
  icon: IconName;
  path: string;
  wide: boolean;
  /** The icon rail's: shows this link's name beside it; null hides it. */
  tip?: (t: { label: string; y: number } | null) => void;
}) {
  const on = isCurrent(path, href);
  const box = useRef<ComponentRef<typeof View>>(null);
  return (
    <Focusable
      ref={box}
      onHoverIn={tip && (() => box.current?.measureInWindow((_x, y, _w, h) => tip({ label, y: y + h / 2 })))}
      onHoverOut={tip && (() => tip(null))}
      onPressIn={tip && (() => tip(null))}
      accessibilityRole="link"
      aria-current={on ? "page" : undefined}
      aria-label={sub ? `${label}, ${sub}` : label}
      {...navLink(href, (h) => (TABS.includes(h) ? goTab(path, h) : go(h)))}
      style={(s: PressState) => [
        wide ? styles.sideLink : styles.railLink,
        { backgroundColor: stateFill(on ? color.ink3 : "transparent", on ? color.cream : color.sand, s) },
      ]}
    >
      <Icon name={icon} size={wide ? 20 : 24} tint={on ? color.cream : color.sand} />
      {wide ? (
        <View style={styles.sideText}>
          <Text style={[type.label, { color: on ? color.cream : color.sand }]} numberOfLines={1}>
            {label}
          </Text>
          {sub ? (
            <Text style={[type.caption, { color: color.dust }]} numberOfLines={1}>
              {sub}
            </Text>
          ) : null}
        </View>
      ) : null}
    </Focusable>
  );
}

/** The sidebar's playlist list with its "+": the same name field as the Playlists page, inline (answer 24). */
/** The person's playlists (sidebar, queue): one query, one cache entry. */
const playlistsQuery = {
  queryKey: ["playlists"],
  queryFn: () =>
    music<{ items: { id: string; name: string; isOwner: boolean; owner: { name: string } | null }[] }>(
      "GET",
      "/api/v1/me/playlists",
    ),
};

/**
 * The queue's context as the queue and Now Playing name it: none once it is a playlist that is gone (deleted here or
 * on another device), so "Then from <deleted playlist>" does not stay behind.
 */
export function useQueueContext() {
  const ctx = usePlayer().queue.context;
  const list = useQuery({ ...playlistsQuery, enabled: ctx?.kind === "playlist" });
  if (ctx?.kind === "playlist" && list.data && !list.data.items.some((x) => x.id === ctx.id)) return null;
  return ctx;
}

function SidePlaylists({ path }: { path: string }) {
  const qc = useQueryClient();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const field = useMountFocus(naming);
  const list = useQuery(playlistsQuery);
  const toast = useToast();
  const close = () => {
    setNaming(false);
    setName("");
  };
  const create = async () => {
    const n = name.trim();
    close();
    if (!n) return;
    try {
      const p = await music<{ id: string }>("POST", "/api/v1/me/playlists", { name: n });
      qc.invalidateQueries({ queryKey: ["playlists"] });
      go(`/playlist/${p.id}`);
    } catch (e) {
      toast(t(errorKey(e)));
    }
  };
  return (
    <>
      <View style={styles.sideHead}>
        <Text style={[styles.over, styles.grow]}>{t("musicPlaylists")}</Text>
        <Button label={t("musicNewPlaylist")} icon="plus" iconOnly variant="ghost" onPress={() => setNaming(true)} />
      </View>
      {naming ? (
        <TextInput
          ref={field}
          aria-label={t("musicNewPlaylist")}
          placeholder={t("musicNewPlaylist")}
          placeholderTextColor={color.sand}
          value={name}
          onChangeText={setName}
          onSubmitEditing={create}
          onBlur={create}
          onKeyPress={(e) => e.nativeEvent.key === "Escape" && close()}
          style={styles.sideField}
        />
      ) : null}
      {(list.data?.items ?? []).map((p) => (
        <NavLink
          key={p.id}
          href={`/playlist/${p.id}`}
          label={p.name}
          sub={p.isOwner || !p.owner ? undefined : t("musicSharedBy", { name: p.owner.name })}
          icon="list"
          path={path}
          wide
        />
      ))}
    </>
  );
}

function SideNav({ path, wide }: { path: string; wide: boolean }) {
  // The sidebar lists the playlists themselves below.
  const main = wide ? NAV.filter((n) => n.href !== "/playlists") : NAV;
  const discover = useNav(DISCOVER);
  const rail = useRailTip();
  const tip = wide ? undefined : rail.show;
  const nav = (
    <ScrollView
      role="navigation"
      aria-label={t("musicNav")}
      style={[wide ? styles.side : styles.rail, styles.sideScroll]}
      contentContainerStyle={wide ? styles.sideIn : styles.railIn}
    >
      {wide ? (
        <View style={styles.brand}>
          <MusicGlyph height={30} />
          <Wordmark size={19} />
          <Text style={[type.t3, styles.brandMusic]}>Music</Text>
        </View>
      ) : null}
      {main.map((n) => (
        <NavLink key={n.href} href={n.href} label={n.label()} icon={n.icon} path={path} wide={wide} tip={tip} />
      ))}
      {/* Favourites: beside the tabs on desktop; phones reach it from Home and Library. */}
      <NavLink href="/liked" label={t("musicLiked")} icon="heart" path={path} wide={wide} tip={tip} />
      {wide ? <View style={styles.sideGap} /> : null}
      {discover.map((n) => (
        <NavLink key={n.href} href={n.href} label={n.label()} icon={n.icon} path={path} wide={wide} tip={tip} />
      ))}
      {wide ? <SidePlaylists path={path} /> : null}
    </ScrollView>
  );
  return (
    // The name sits outside the ScrollView, which would clip it, and over the page beside the rail.
    <View style={styles.sideBox}>
      {nav}
      {rail.at ? (
        <View pointerEvents="none" aria-hidden style={[styles.railTip, { top: rail.at.y - RAIL_TIP_H / 2 }]}>
          <Text style={styles.railTipText} numberOfLines={1}>
            {rail.at.label}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const RAIL_TIP_H = 32;
/** The icon rail's names, like an icon button's (ui-core Button): with a mouse, after `TIP_DELAY` on a link. */
function useRailTip() {
  const top = useSafeAreaInsets().top;
  const [at, setAt] = useState<{ label: string; y: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = (next: typeof at) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!next || !finePointer()) return setAt(null);
    timer.current = setTimeout(() => setAt({ ...next, y: next.y - top }), TIP_DELAY);
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return { at, show };
}

/** A tab page's title; on a phone with the account picture beside it (Settings, Admin), as on Home. */
export function TabTitle({ title }: { title: string }) {
  const phone = layoutFor(useWindowDimensions().width) === "phone";
  return (
    <View style={[styles.tabTitle, phone && styles.tabTitlePhone]}>
      <Text role="heading" aria-level={1} style={[type.t1, phone && styles.grow, { fontSize: phone ? 26 : 30 }]}>
        {title}
      </Text>
      {phone ? <AccountButton /> : null}
    </View>
  );
}

type Pages = ReturnType<Transitions["getState"]>["routes"];
/** The native app's own forward history (`pagesAhead`), kept up to date by each page's focus (PageFrame). */
let pages: Pages = [];
let ahead: Pages = [];
const seePages = (now: Pages) => {
  ahead = pagesAhead(ahead, pages, now);
  pages = now;
};

/** Back and forward: the browser's own history (answer 5); in the native app the Stack and what Back closed in it. */
const history = (dir: -1 | 1) => {
  if (isWeb) return window.history.go(dir);
  if (dir < 0) return router.canGoBack() ? router.back() : undefined;
  const next = ahead.at(-1);
  if (next) router.push(pageHref(next) as never);
};

/** The avatar and its account menu (answer 4): a popover on desktop, a bottom sheet below 768 (MenuPopover). */
export function AccountButton() {
  const { me, signOut } = useSession();
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const ref = useRef<ComponentRef<typeof View>>(null);
  const name = me?.person.name ?? "";
  const account: MenuSection = {
    title: t("musicAccount"),
    items: [
      { label: t("musicNavSettings"), icon: "gear", onPress: () => go("/settings") },
      ...(me?.role === "admin"
        ? [{ label: t("musicAdmin"), icon: "pulse" as IconName, onPress: () => go("/admin") }]
        : []),
      { label: t("musicSignInOther"), icon: "tv", onPress: () => go("/approve-tv") },
      { label: t("signOut"), icon: "close", onPress: () => void signOut() },
    ],
  };
  if (!name) return null;
  return (
    <>
      <View ref={ref} collapsable={false}>
        <Avatar
          name={name}
          small
          label={t("musicAccountMenu", { name })}
          onPress={() =>
            ref.current?.measureInWindow((x, y, w, h) => setMenu({ x: x + w, y: y + h + 4, up: y, from: "button" }))
          }
        />
      </View>
      <MenuPopover
        label={t("musicAccount")}
        lead={t("musicSignedInAs", { name })}
        sections={[account]}
        at={menu}
        onClose={() => setMenu(null)}
      />
    </>
  );
}

/**
 * The top row from 768 (`mtop`): back and forward on the left, the avatar with the account menu on the right, and
 * from 1024 to 1199 the search field (the sidebar from 1200 has its own head, so the field stays there too).
 */
function TopBar({ search }: { search: boolean }) {
  const [q, setQ] = useState("");
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (!isWeb || !search) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (document.activeElement?.tagName ?? "").toLowerCase();
      if (e.key === "/" && tag !== "input" && tag !== "textarea") {
        e.preventDefault();
        field.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [search]);
  // Searches as you type, like the search page: the first pause opens it with the words, its field takes over.
  useEffect(() => {
    const text = q.trim();
    if (!text) return;
    const id = setTimeout(() => {
      setQ("");
      router.navigate(`/search?q=${encodeURIComponent(text)}` as never);
    }, 250);
    return () => clearTimeout(id);
  }, [q]);
  return (
    <View role="banner" style={styles.top}>
      <Button label={t("back")} icon="back" iconOnly variant="filled" onPress={() => history(-1)} />
      <Button label={t("musicForward")} icon="next" iconOnly variant="filled" onPress={() => history(1)} />
      {search ? (
        <View style={styles.searchPill}>
          <Icon name="search" tint={color.sand} />
          <TextInput
            ref={field}
            aria-label={t("musicSearchLabel")}
            placeholder={t("musicSearchShortcut")}
            placeholderTextColor={color.sand}
            value={q}
            onChangeText={setQ}
            onSubmitEditing={() => {
              setQ("");
              router.navigate(`/search?q=${encodeURIComponent(q.trim())}` as never);
            }}
            style={styles.searchInput}
          />
        </View>
      ) : null}
      <View style={styles.grow} />
      <AccountButton />
    </View>
  );
}

// --- Player bar, mini player, queue ----------------------------------------------------------------------------------

/** The format badge ("FLAC 24/96", "MP3"): technical, so only in the bar. */
export const quality = (tr: Track) => {
  const q = tr.quality;
  const codec = q.codec.toUpperCase();
  return q.lossless && q.bitDepth ? `${codec} ${q.bitDepth}/${Math.round(q.sampleRate / 100) / 10}` : codec;
};

/** Opens the queue: the drawer beside the page on desktop, a bottom sheet on the phone (player v1 spec). */
const QueueCtx = createContext<() => void>(() => {});
export const useOpenQueue = () => useContext(QueueCtx);

/**
 * The phone's queue sheet. The shell draws it; the iOS full player, a native modal over the shell, draws its own, or
 * the sheet opened behind the player (IOS-4, MUSIC-30).
 */
export function QueueSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dis = useSharedDislike();
  const insets = useSafeAreaInsets();
  return (
    <Sheet
      label={t("musicQueue")}
      at={open ? { x: 0, y: 0, from: "touch" } : null}
      onClose={onClose}
      head={<QueueHead onClose={onClose} />}
      // The sheet is a modal: a dislike from its ⋯ shows its Undo inside it, over the queue's bottom.
      overlay={
        dis.toast ? (
          <View pointerEvents="box-none" style={[styles.undoSlot, { bottom: insets.bottom }]}>
            {dis.toast}
          </View>
        ) : null
      }
    >
      <QueueList editable head={false} />
    </Sheet>
  );
}

/**
 * Dislike & skip from the bar, the queue, the full player and their ⋯ (useDislikeSkip): one 6 s Undo toast, drawn by
 * the shell, inside the queue sheet while it is open, and by a page that is a native modal (the iOS full player).
 */
const DislikeCtx = createContext<ReturnType<typeof useDislikeSkip>>({
  dislike: () => {},
  undoable: () => {},
  toast: null,
});
export const useSharedDislike = () => useContext(DislikeCtx);

/** A screen's navigation, for its transitions (the Stack's `screenLayout` hands it to PageFrame). */
type Transitions = {
  addListener(type: "transitionEnd", fn: (e: { data?: { closing: boolean } }) => void): () => void;
  addListener(type: "focus", fn: () => void): () => void;
  getState(): { index: number; routes: readonly { key: string; name: string; params?: object }[] };
};
/** The page under the full player has appeared (PageFrame): the dock may show again. */
const LandedCtx = createContext<() => void>(() => {});

/** The phone dock's height (mini player and tab bar, floating over the Stack's bottom): each page keeps clear of it. */
const DockCtx = createContext(0);

/** How wide the page is: the window without the navigation and the queue column beside it. */
const PageWidthCtx = createContext(0);
export const usePageWidth = () => useContext(PageWidthCtx);

/** Where it plays when not here: the speaker's or the other device's name (the mini player's room line). */
function useRoom() {
  const p = usePlayer();
  if (p.casting) return p.casting.name;
  const other =
    p.activeDeviceId && p.activeDeviceId !== p.deviceId ? p.devices.find((d) => d.id === p.activeDeviceId) : null;
  return other?.name ?? null;
}

/** A plain icon of the transport: cream, amber while its mode is on. */
function Ctl({
  label,
  icon,
  onPress,
  on = false,
  flip = false,
}: {
  label: string;
  icon: IconName;
  onPress: () => void;
  on?: boolean;
  flip?: boolean;
}) {
  return (
    <Focusable
      accessibilityRole="button"
      aria-label={label}
      onPress={onPress}
      style={(st: PressState) => [
        styles.ctl,
        { backgroundColor: stateFill("transparent", color.cream, st) },
        flip && styles.flip,
      ]}
    >
      <Icon name={icon} size={22} tint={on ? color.amber : color.cream} />
    </Focusable>
  );
}

function ShuffleCtl() {
  const p = usePlayer();
  const on = p.queue.shuffle;
  return (
    <Ctl
      label={on ? t("musicShuffleOn") : t("musicShuffleOff")}
      icon="shuffle"
      onPress={() => p.setShuffle(!on)}
      on={on}
    />
  );
}

function RepeatCtl() {
  const p = usePlayer();
  const mode = p.queue.repeat;
  return (
    <Ctl
      label={mode === "all" ? t("musicRepeatAll") : mode === "one" ? t("musicRepeatOne") : t("musicRepeatOff")}
      icon={repeatIcon(mode)}
      onPress={() => p.setRepeat(nextRepeat(mode))}
      on={mode !== "off"}
    />
  );
}

/** What the bar has no room for below 1200 (`barParts`): shuffle, repeat, mute and the volume, in the full player. */
export function BarExtras() {
  const parts = barParts(useWindowDimensions().width);
  if (parts.shuffleRepeat) return null;
  return (
    <View style={styles.extras}>
      <ShuffleCtl />
      <RepeatCtl />
      <Volume slider />
    </View>
  );
}

/** `compact` (768–1199): previous, play, next only; shuffle and repeat are in the full player (`BarExtras`). */
function Controls({ compact = false }: { compact?: boolean }) {
  const p = usePlayer();
  return (
    <View style={styles.controls}>
      {compact ? null : <ShuffleCtl />}
      <Ctl label={t("musicPrevious")} icon="skipLine" onPress={p.previous} flip />
      <Focusable
        accessibilityRole="button"
        aria-label={p.playing || p.buffering ? t("musicPause") : t("play")}
        onPress={p.toggle}
        style={(st: PressState) => [styles.playBtn, { backgroundColor: stateFill(color.cream, color.ink0, st) }]}
      >
        <PlayGlyph size={22} tint={color.ink0} />
      </Focusable>
      <Ctl label={t("musicNext")} icon="skipLine" onPress={p.next} />
      {compact ? null : <RepeatCtl />}
    </View>
  );
}

export function Progress({ thin = false, full = false }: { thin?: boolean; full?: boolean }) {
  const p = usePlayer();
  return (
    <View style={[styles.progress, (thin || full) && { maxWidth: "100%" }]}>
      {thin ? null : <Text style={styles.time}>{clock(p.positionMs)}</Text>}
      <View style={styles.grow}>
        <Scrubber
          label={t("musicPosition")}
          pos={p.positionMs}
          duration={p.durationMs}
          onSeek={p.seek}
          clock={clock}
          thumb="active"
        />
      </View>
      {thin ? null : (
        <Text style={styles.time}>{t("musicRemaining", { time: clock(p.durationMs - p.positionMs) })}</Text>
      )}
    </View>
  );
}

/** A round icon button of the bar (36, the spec's `size.chip`): amber and glow-filled when on. */
function BarIcon({
  label,
  icon,
  onPress,
  on,
}: {
  label: string;
  icon: IconName;
  onPress: () => void;
  /** undefined: an action, no pressed state. */
  on?: boolean;
}) {
  return (
    <Focusable
      accessibilityRole="button"
      aria-label={label}
      aria-pressed={on}
      onPress={onPress}
      style={(st: PressState) => [
        styles.chip,
        { backgroundColor: stateFill(on ? color.glowFill : "transparent", color.sand, st) },
      ]}
    >
      <Icon name={icon} size={18} tint={on ? color.amber : color.sand} />
    </Focusable>
  );
}

/** The heart on the bar (answer 23): the current track, on or off in place. */
function BarHeart({ track }: { track: Track }) {
  const fav = useFavourite("track", track.id);
  return (
    <BarIcon
      label={t(fav.on ? "musicHeartOn" : "musicHeart", { title: track.title })}
      icon={fav.on ? "heart" : "heartOutline"}
      on={fav.on}
      onPress={fav.toggle}
    />
  );
}

/** Dislike, heart, + Playlist (from 1200): dislike marks the track and skips it, as Now playing's ⋯ does. */
function BarTaste({ track }: { track: Track }) {
  const { dislike } = useContext(DislikeCtx);
  const taste = useTrackTaste([track.id]);
  const off = taste.get(track.id).disliked;
  return (
    <View style={styles.taste}>
      <BarIcon
        label={t("musicDislike")}
        icon={off ? "heartOffActive" : "heartOff"}
        on={off}
        // Disliked already: one tap takes it back; else dislike & skip with its Undo.
        onPress={off ? () => void taste.dislike(track.id) : dislike}
      />
      <BarHeart track={track} />
      <BarIcon
        label={t("musicAddToPlaylist")}
        icon="playlistAdd"
        onPress={() => router.push(`/playlists?add=${encodeURIComponent(track.id)}` as never)}
      />
    </View>
  );
}

/** Mute (from 1200) and the volume slider (from 1440): live while dragged, remembered by the player. */
function Volume({ slider }: { slider: boolean }) {
  const p = usePlayer();
  const before = useRef(1);
  const muted = p.volume === 0;
  return (
    <View style={[styles.volume, slider && { width: 120 }]}>
      <BarIcon
        label={muted ? t("musicUnmute") : t("musicMute")}
        icon="sound"
        on={muted}
        onPress={() => {
          if (muted) return p.setVolume(before.current || 1);
          before.current = p.volume;
          p.setVolume(0);
        }}
      />
      {slider ? (
        <VolumeSlider
          label={t("musicVolume")}
          value={Math.round(p.volume * 100)}
          onChange={(v) => p.setVolume(v / 100)}
        />
      ) : null}
    </View>
  );
}

function QueueButton({ open, onPress }: { open: boolean; onPress: () => void }) {
  return <Button label={t("musicQueue")} icon="queue" iconOnly variant="ghost" pressed={open} onPress={onPress} />;
}

/**
 * Nothing playing (spec "Idle"): instead of an empty slab, "Nichts läuft", what was heard last and a "Weiterhören"
 * pill that plays its album from that track, and the queue button.
 */
function DeskEmpty({ queueOpen, onQueue }: { queueOpen: boolean; onQueue?: () => void }) {
  const p = usePlayer();
  const toast = useToast();
  const { bottom } = useSafeAreaInsets();
  // The home page's query: one cache, no second request.
  const history = useQuery({
    queryKey: ["history"],
    queryFn: () => music<Page<HistoryEntry>>("GET", "/api/v1/me/history", undefined, { limit: 200 }),
  });
  const last = history.data?.items[0]?.track as unknown as Track | undefined;
  const resume = async () => {
    if (!last) return;
    try {
      const album = await music<AlbumDetail>("GET", `/api/v1/albums/${last.albumId}`);
      const at = Math.max(
        0,
        album.tracks.findIndex((x) => x.id === last.id),
      );
      p.play(album.tracks, at, { kind: "album", id: album.id, title: album.title });
    } catch (e) {
      toast(t(errorKey(e)));
    }
  };
  return (
    <View
      role="region"
      aria-label={t("musicNowPlaying")}
      style={[styles.pbarBox, styles.pbar, styles.pbarIdle, { paddingBottom: bottom }]}
    >
      <View style={styles.idleArt}>
        <Icon name="sound" size={18} tint={color.sand} />
      </View>
      <View style={styles.grow}>
        <Text style={type.label} numberOfLines={1}>
          {t("musicIdle")}
        </Text>
        {last ? (
          <Text style={type.meta} numberOfLines={1}>
            {t("musicLastHeard", { title: last.albumTitle })}
          </Text>
        ) : null}
      </View>
      {last ? (
        <Focusable
          accessibilityRole="button"
          aria-label={`${t("musicContinue")}: ${last.albumTitle}`}
          onPress={() => void resume()}
          style={(st: PressState) => [styles.resume, { backgroundColor: stateFill(color.amber, color.ink0, st) }]}
        >
          <Icon name="play" size={16} tint={color.onAmber} />
          <Text style={[type.caption, styles.resumeText]} numberOfLines={1}>
            {t("musicContinue")}
          </Text>
        </Focusable>
      ) : null}
      {onQueue ? <QueueButton open={queueOpen} onPress={onQueue} /> : null}
    </View>
  );
}

/**
 * The desktop bar (spec "Desktop Player Bar"): three columns `1fr auto 1fr` (bar.ts barSide), so the transport sits in
 * the window's middle at every width. Left: the cover (hover shows the expand badge), title and artist on one line
 * each with the quality, then dislike, heart and + Playlist from 1200 (the heart alone below). Right: lyrics, sleep,
 * the output pill, the track's ⋯, the queue and from 1200 mute and volume. Below 1200 the scrubber runs across the whole
 * bar, above the controls. It reaches the screen's bottom edge, its parts clear of an iPad's home indicator.
 * `onQueue` undefined: no queue button.
 */
function PlayerBar({ queueOpen, onQueue }: { queueOpen: boolean; onQueue?: () => void }) {
  const p = usePlayer();
  const { dislike } = useContext(DislikeCtx);
  const { width } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const tr = p.current;
  if (!tr) return <DeskEmpty queueOpen={queueOpen} onQueue={onQueue} />;
  const parts = barParts(width);
  return (
    <View role="region" aria-label={t("musicNowPlaying")} style={[styles.pbarBox, { paddingBottom: bottom }]}>
      {parts.seekRow ? (
        <View style={styles.seekRow}>
          <Progress full />
        </View>
      ) : null}
      <View style={[styles.pbar, parts.seekRow && styles.pbarLow]}>
        <View style={[barSide, styles.pbarNow]}>
          <Focusable
            accessibilityRole="link"
            aria-label={t("musicOpenPlayer", { title: tr.title })}
            onPress={() => go("/playing")}
            style={styles.pbarLink}
          >
            {(st: PressState) => (
              <>
                <View>
                  <Cover art={tr.art} size={parts.cover} title={tr.title} />
                  {st.hovered || st.focused ? (
                    <View style={styles.expand}>
                      <Icon name="full" size={12} tint={color.cream} />
                    </View>
                  ) : null}
                </View>
                <View style={styles.grow}>
                  <Text style={type.label} numberOfLines={1}>
                    {tr.title}
                  </Text>
                  <Text style={type.meta} numberOfLines={1}>
                    {width >= 1024 ? `${trackArtists(tr)} · ${quality(tr)}` : trackArtists(tr)}
                  </Text>
                </View>
              </>
            )}
          </Focusable>
          {isEpisode(tr.id) ? null : parts.taste ? <BarTaste track={tr} /> : <BarHeart track={tr} />}
          {/* The playing track's ⋯ (dislike, add to a playlist, radio, album, credits) right from the bar. */}
          {parts.more ? <NowPlayingMore bar track={tr} onCredits={() => go("/playing")} onDislike={dislike} /> : null}
        </View>
        <View style={[barMid, styles.pbarMid, { width: parts.middle }]}>
          <Controls compact={!parts.shuffleRepeat} />
          {parts.seekRow ? null : <Progress />}
        </View>
        <View style={[barSide, styles.pbarEnd]}>
          {parts.more ? <BarIcon label={t("musicLyrics")} icon="lyrics" onPress={() => go("/playing")} /> : null}
          {parts.more ? <SleepButton bar /> : null}
          <OutputChip bar compact={!parts.outputWords} style={styles.barPill} />
          {onQueue ? <QueueButton open={queueOpen} onPress={onQueue} /> : null}
          {parts.mute ? <Volume slider={parts.volumeSlider} /> : null}
        </View>
      </View>
    </View>
  );
}

/** The phone's mini player (spec mobile-mini): cover, title, artist · room, the output chip, play and next; the
 * scrubber runs inside the card under the row, inset by its padding, so the rounded corners never cut it. */
function MiniPlayer() {
  const p = usePlayer();
  const room = useRoom();
  const { width } = useWindowDimensions();
  // A sideways swipe on the track (cover and titles) skips or goes back (gestures.ts; Spotify and Apple Music do too).
  const swipe = useSkipSwipe(width);
  const tr = p.current;
  if (!tr) return null;
  return (
    <View role="region" aria-label={t("musicNowPlaying")} style={styles.miniWrap}>
      <View style={styles.mini} {...swipe.handlers}>
        <View style={styles.miniRow}>
          <Focusable
            accessibilityRole="link"
            aria-label={t("musicOpenPlayer", { title: tr.title })}
            onPress={() => go("/playing")}
            style={[styles.miniNow, styles.miniClip]}
          >
            <Animated.View style={[styles.miniNow, swipe.moved]}>
              <Cover art={tr.art} size={44} title={tr.title} round={8} />
              <View style={styles.grow}>
                <Text style={type.label} numberOfLines={1}>
                  {tr.title}
                </Text>
                <Text style={type.meta} numberOfLines={1}>
                  {trackArtists(tr)}
                  {room ? <Text style={{ color: color.amber }}>{` · ${room}`}</Text> : null}
                </Text>
              </View>
            </Animated.View>
          </Focusable>
          <OutputChip compact />
          <Focusable
            accessibilityRole="button"
            aria-label={p.playing || p.buffering ? t("musicPause") : t("play")}
            onPress={p.toggle}
            style={(st: PressState) => [
              styles.playBtn,
              { width: 44, height: 44 },
              { backgroundColor: stateFill(color.cream, color.ink0, st) },
            ]}
          >
            <PlayGlyph tint={color.ink0} />
          </Focusable>
          <Focusable
            accessibilityRole="button"
            aria-label={t("musicNext")}
            onPress={p.next}
            style={(st: PressState) => [styles.ctl, { backgroundColor: stateFill("transparent", color.cream, st) }]}
          >
            <Icon name="skipLine" size={20} tint={color.cream} />
          </Focusable>
        </View>
        {/* Seeks while browsing; a drag on it is never the card's skip swipe (Scrubber keeps its touch). */}
        <View style={styles.miniTrack}>
          <Progress thin />
        </View>
      </View>
    </View>
  );
}

/**
 * A row that moves, with its grip (the queue, a playlist). Touch (phones, tablets, a touch browser): the grip drags the
 * row up or down, landing on the nearest row (gestures.ts dropAt). A mouse: the row drags by HTML drag and drop (react-native-web's
 * View drops `draggable`, so it is a plain div) and Alt+Up/Down moves it. While one is dragged the rows between move
 * aside live (gestures.ts shiftAt), so the gap shows where it lands. Rows up to `after` stay where they are; every row
 * also has the ⋯ menu (Move up/down there for the keyboard and screen readers). With `onRemove`, a touch swipe left
 * takes the row away (the caller offers Undo).
 */
type Drag = RowTops & { list: string; to: number; y: number };
/** The row being dragged, one in the whole app; every row of its list reads it to stand aside. */
let drag: Drag | null = null;
const dragSubs = new Set<() => void>();
function setDrag(d: Drag | null) {
  if (
    d === drag ||
    (d && drag && d.list === drag.list && d.from === drag.from && d.to === drag.to && d.tops === drag.tops)
  )
    return;
  drag = d;
  for (const f of dragSubs) f();
}
const subDrag = (f: () => void) => {
  dragSubs.add(f);
  return () => {
    dragSubs.delete(f);
  };
};
const getDrag = () => drag;
/** Where each row of a list stands (its layout y, by index), section heads between them included (gestures.ts). */
const rowTops = new Map<string, number[]>();
export function MoveRow({
  list,
  index,
  after,
  total,
  onMove,
  onRemove,
  ...props
}: Omit<ComponentProps<typeof TrackRow>, "end"> & {
  /** Names the list, so a row dropped on another list's row moves nothing. */
  list: string;
  index: number;
  after: number;
  total: number;
  onMove: (from: number, to: number) => void;
  onRemove?: () => void;
}) {
  const { track } = props;
  const [near, setNear] = useState(false);
  // A touch drag is under way on this row (it follows the finger by `follow`, never by re-renders).
  const [lifted, setLifted] = useState(false);
  const touch = !isWeb || !finePointer();
  const narrow = useNarrowRows();
  const live = useRef({ index, after, total, onMove, onRemove, w: 360, h: 56 });
  live.current = { ...live.current, index, after, total, onMove, onRemove };
  const d = useSyncExternalStore(subDrag, getDrag, getDrag);
  const held = d?.list === list && d.from === index;
  const shift = d?.list === list && !held ? shiftAt(d, index, d.to) : 0;
  // The row's offset is always slide + follow, both Animated values: on Android a native-driven value swapped for a
  // plain number mid-drag kept its last value (0), so the held row stayed in its slot over a neighbour.
  const slide = useRef(new Animated.Value(0)).current;
  const follow = useRef(new Animated.Value(0)).current;
  const offset = useRef(Animated.add(slide, follow)).current;
  const active = d?.list === list;
  // With a mouse the browser draws what is dragged, so the held row shows where it lands; under a finger it follows.
  const target = held && d ? (lifted ? 0 : landAt(d, d.to)) : shift;
  useEffect(() => {
    // Dropped: the list has its new order already, so every row stands where it is at once.
    if (!active) return slide.setValue(0);
    Animated.timing(slide, { toValue: target, duration: 150, useNativeDriver: !isWeb }).start();
  }, [active, target, slide]);
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => setLifted(true),
      onPanResponderMove: (_, g) => {
        follow.setValue(g.dy);
        const { index: from, after: at, total: n } = live.current;
        const r = drag ?? { tops: [...(rowTops.get(list) ?? [])], from, h: live.current.h };
        setDrag({ ...r, list, to: dropAt(r, g.dy, at, n), y: 0 });
      },
      onPanResponderRelease: (_, g) => {
        swallowClick();
        follow.setValue(0);
        setLifted(false);
        const { index: from, after: at, total: n, onMove: move } = live.current;
        const to = drag ? dropAt(drag, g.dy, at, n) : from;
        if (to !== from) move(from, to);
        setDrag(null);
      },
      onPanResponderTerminate: () => {
        follow.setValue(0);
        setLifted(false);
        setDrag(null);
      },
    }),
  ).current;
  // Swipe left to remove (touch): the row follows the finger; past the line it slides out and goes.
  const x = useRef(new Animated.Value(0)).current;
  const swipe = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => !!live.current.onRemove && removeClaims(g.dx, g.dy),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => x.setValue(Math.min(0, g.dx)),
      onPanResponderRelease: (_, g) => {
        swallowClick();
        const { w, onRemove: remove } = live.current;
        if (!remove || !swipeRemoves(g.dx, g.vx, w))
          return Animated.spring(x, { toValue: 0, useNativeDriver: !isWeb }).start();
        Animated.timing(x, { toValue: -w, duration: 150, useNativeDriver: !isWeb }).start(() => {
          remove();
          x.setValue(0);
        });
      },
      onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: !isWeb }).start(),
    }),
  ).current;
  // Solid, so the row it passes over never shows through its text.
  const lift = held && d ? styles.lifted : null;
  const row = (
    <Animated.View
      onLayout={(e) => {
        const tops = rowTops.get(list) ?? [];
        tops[live.current.index] = e.nativeEvent.layout.y;
        rowTops.set(list, tops);
        live.current.w = e.nativeEvent.layout.width;
        live.current.h = e.nativeEvent.layout.height;
      }}
      style={[{ transform: [{ translateY: offset }] }, lift]}
      {...(touch && onRemove ? swipe.panHandlers : {})}
    >
      {onRemove ? (
        <Animated.View
          aria-hidden
          pointerEvents="none"
          style={[styles.swipeBin, { opacity: x.interpolate({ inputRange: [-72, 0], outputRange: [1, 0] }) }]}
        >
          <Icon name="trash" tint={color.danger} />
        </Animated.View>
      ) : null}
      <Animated.View style={{ transform: [{ translateX: x }] }}>
        <TrackRow
          {...props}
          end={
            // With a mouse the grip shows on hover and focus in the time's place, so it reserves no width of its own.
            <View style={touch ? styles.qend : undefined}>
              {narrow ? null : (
                <Text style={[styles.time, !touch && near && { opacity: 0 }]}>{clock(track.durationMs)}</Text>
              )}
              <View
                role="img"
                aria-label={t("musicDragToMove", { title: track.title })}
                style={[styles.grip, !touch && styles.gripOver, { opacity: touch || near ? 1 : 0 }]}
                {...(touch ? pan.panHandlers : {})}
              >
                <Icon name="grip" tint={color.sand} />
              </View>
            </View>
          }
        />
      </Animated.View>
    </Animated.View>
  );
  return isWeb && !touch
    ? createElement(
        "div",
        {
          draggable: true,
          onKeyDown: (e: KeyEv) => {
            const to = e.altKey ? keyMove(e.key, index, after, total) : null;
            if (to === null) return;
            e.preventDefault();
            onMove(index, to);
          },
          onDragStart: (e: DragEv) => {
            // Each row sits in its own div here: the rows' tops come from the divs (in order, heads between them).
            const el = e.currentTarget as unknown as HTMLElement;
            const rows = [...(el.parentElement?.children ?? [])].filter((n) => n.getAttribute("draggable") === "true");
            const k = rows.indexOf(el);
            const tops: number[] = [];
            rows.forEach((n, j) => {
              tops[index + j - k] = n.getBoundingClientRect().top;
            });
            setDrag({ list, from: index, to: index, tops, h: live.current.h, y: e.clientY });
            if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
          },
          // Where it lands counts from where the drag began (rows moving aside under the pointer change nothing).
          onDragOver: (e: DragEv) => {
            const g = drag;
            if (g?.list !== list) return;
            e.preventDefault();
            setDrag({ ...g, to: dropAt(g, e.clientY - g.y, after, total) });
          },
          onDrop: (e: DragEv) => {
            e.preventDefault();
            const g = drag;
            if (g?.list === list && g.to !== g.from) onMove(g.from, g.to);
            setDrag(null);
          },
          onDragEnd: () => setDrag(null),
          onMouseEnter: () => setNear(true),
          onMouseLeave: () => setNear(false),
          onFocus: () => setNear(true),
          onBlur: () => setNear(false),
        },
        row,
      )
    : row;
}

/** The queue's head: title, how many tracks and how long in all (once every song's length is known). The drawer, the sheet and the page keep it fixed above the scroll. */
export function QueueHead({
  level = 2,
  onClose,
}: {
  level?: 1 | 2;
  /** The drawer's close button (Esc does the same); the queue page has none. */
  onClose?: () => void;
}) {
  const p = usePlayer();
  const items = p.queue.items;
  // Sharing the queue (MU-6): never on a kids profile or a locked (shared demo) account, as the server says too.
  const { me } = useSession();
  const kids = me?.profile?.kidsMaxAge != null || !!me?.locked;
  const [sharing, setSharing] = useState(false);
  return (
    <View>
      <View style={styles.queueHead}>
        {/* The summary under the title: beside it the German one was cut off. */}
        <View style={styles.queueTitle}>
          <Text role="heading" aria-level={level} style={level === 1 ? type.t2 : type.t3}>
            {t("musicQueue")}
          </Text>
          {items.length ? (
            <Text style={type.meta} numberOfLines={1}>
              {[
                t("musicTracks", { n: items.length }),
                // Songs known by ID only have no length yet.
                items.some((r) => isBare(r.track))
                  ? null
                  : lengthText(
                      items.map((r) => r.track.durationMs),
                      lang(),
                    ),
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          ) : null}
        </View>
        {kids ? null : <ShareQueueButton open={sharing} onToggle={() => setSharing(!sharing)} />}
        {onClose ? <Button label={t("close")} icon="close" iconOnly variant="ghost" onPress={onClose} /> : null}
      </View>
      {sharing && !kids ? <ShareQueuePanel /> : null}
    </View>
  );
}

/** The queue's compact Now playing (spec mobile-queue): cover, title, artist · room, play, and the track's ⋯ menu. */
function QueueNow({ track }: { track: Track }) {
  const p = usePlayer();
  const { dislike } = useContext(DislikeCtx);
  const path = usePathname();
  const room = useRoom();
  return (
    <View style={styles.qnow}>
      <Focusable
        accessibilityRole="link"
        aria-label={t("musicOpenPlayer", { title: track.title })}
        onPress={() => (path === "/playing" ? undefined : go("/playing"))}
        style={styles.miniNow}
      >
        <Cover art={track.art} size={40} title={track.title} round={6} />
        <View style={styles.grow}>
          <Text style={[type.label, { color: color.amber }]} numberOfLines={1}>
            {track.title}
          </Text>
          <Text style={type.meta} numberOfLines={1}>
            {room ? `${trackArtists(track)} · ${room}` : trackArtists(track)}
          </Text>
        </View>
      </Focusable>
      <Focusable
        accessibilityRole="button"
        aria-label={p.playing || p.buffering ? t("musicPause") : t("play")}
        onPress={p.toggle}
        style={(st: PressState) => [
          styles.playBtn,
          { width: 36, height: 36 },
          { backgroundColor: stateFill(color.cream, color.ink0, st) },
        ]}
      >
        <PlayGlyph size={16} tint={color.ink0} />
      </Focusable>
      <NowPlayingMore track={track} onCredits={() => go("/playing")} onDislike={dislike} />
    </View>
  );
}

/** The queue's rows drawn at once; "Show more" adds as many (a queue holds up to 5000). */
const QUEUE_ROWS = 100;

export function QueueList({
  editable = false,
  level = 2,
  head = true,
  history = true,
}: {
  editable?: boolean;
  level?: 1 | 2;
  /** False where the caller keeps the QueueHead fixed above the scroll. */
  head?: boolean;
  /** False hides the "Zuletzt gespielt" toggle. */
  history?: boolean;
}) {
  const p = usePlayer();
  const q = p.queue;
  const ctx = useQueueContext();
  const { undoable } = useContext(DislikeCtx);
  const [past, setPast] = useState(false);
  const [rows, setRows] = useState(QUEUE_ROWS);
  const now = q.items[q.at];
  const next = upcoming(q);
  const mine = next.mine.slice(0, rows);
  const then = next.rest.slice(0, rows - mine.length);
  const similar = next.similar.slice(0, rows - mine.length - then.length);
  const total = q.items.length;
  const played = playedBefore(q.items, q.at);
  // The songs of a long list are looked up when their rows show.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `look` belongs to the player, not to a render
  useEffect(() => p.look((past ? played[0]?.index : null) ?? q.at, q.at + 1 + rows), [q, rows, past]);
  const row = (r: { item: (typeof q.items)[number]; index: number }) => {
    if (isBare(r.item.track)) return <Skeleton key={r.item.key} style={styles.rowSkeleton} />;
    const remove = () => {
      const { item, index } = r;
      p.remove(index);
      undoable(t("musicRemovedTitle", { title: item.track.title }), t("musicRemovedFromQueue"), "trash", () =>
        p.restore(item, index),
      );
    };
    const menu: MenuSection[] = [
      {
        title: t("musicPositionOf", { n: r.index + 1, total }),
        items: [
          { label: t("musicPlayNext"), icon: "skip", onPress: () => p.move(r.index, q.at + 1) },
          { label: t("musicMoveUp"), icon: "up", onPress: () => p.move(r.index, r.index - 1) },
          { label: t("musicMoveDown"), icon: "down", onPress: () => p.move(r.index, r.index + 1) },
          { label: t("musicRemoveFromQueue"), icon: "trash", onPress: remove },
        ],
      },
      {
        items: [
          isEpisode(r.item.track.id)
            ? { label: t("musicGoToPodcast"), icon: "sound", onPress: () => go(homeOf(r.item.track)) }
            : { label: t("musicGoToAlbum"), icon: "disc", onPress: () => go(homeOf(r.item.track)) },
        ],
      },
    ];
    return editable ? (
      <MoveRow
        key={r.item.key}
        list="queue"
        index={r.index}
        after={q.at}
        total={total}
        onMove={p.move}
        onRemove={remove}
        track={r.item.track}
        cover
        onPress={() => p.jump(r.index)}
        menu={menu}
      />
    ) : (
      <TrackRow
        key={r.item.key}
        track={r.item.track}
        cover
        onPress={() => p.jump(r.index)}
        end={<Text style={styles.time}>{clock(r.item.track.durationMs)}</Text>}
      />
    );
  };
  // "Leeren" sits on the first "next" label (the spec's phone queue), on one line at any width.
  const clear =
    editable && canClear(q.at, total) ? (
      <Focusable
        role="button"
        onPress={() => {
          const before = q;
          p.clear();
          undoable(t("musicQueueCleared"), t("musicQueueClearedNote", { n: total - q.at - 1 }), "trash", () =>
            p.unclear(before),
          );
        }}
        style={(st: PressState) => [styles.clear, { backgroundColor: stateFill("transparent", color.cream, st) }]}
      >
        <Text style={[type.caption, styles.clearText]} numberOfLines={1}>
          {t("musicClear")}
        </Text>
      </Focusable>
    ) : null;
  return (
    <View style={styles.queue}>
      {head ? <QueueHead level={level} /> : null}
      {p.loading && !now ? (
        // The server's queue is on its way: rows held in place, never "empty" for a moment.
        <View style={styles.queue}>
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} style={styles.rowSkeleton} />
          ))}
        </View>
      ) : now ? (
        <QueueNow track={now.track} />
      ) : (
        // QueueColumn "Nothing playing": a 72px circle with the queue icon, the title and one centred sentence.
        <View style={styles.qempty}>
          <View style={styles.qemptyIcon}>
            <Icon name="queue" size={32} tint={color.sand} />
          </View>
          <Text style={[type.t3, styles.center]}>{t("musicQueueIsEmpty")}</Text>
          <Text style={[type.caption, styles.center, { color: color.sand }]}>{t("musicQueueIsEmptyHint")}</Text>
        </View>
      )}
      {history && played.length ? (
        <Focusable
          accessibilityRole="button"
          aria-expanded={past}
          onPress={() => setPast(!past)}
          style={(st: PressState) => [styles.pastToggle, { backgroundColor: stateFill(color.ink1, color.cream, st) }]}
        >
          <Icon name="history" size={16} tint={color.sand} />
          <Text style={[type.caption, styles.grow, { color: color.sand }]} numberOfLines={1}>
            {t(past ? "musicHideHistory" : "musicShowHistory", { n: played.length })}
          </Text>
          <Icon name={past ? "up" : "down"} size={16} tint={color.sand} />
        </Focusable>
      ) : null}
      {history && past ? (
        <View style={styles.history}>
          {played.map((r) =>
            isBare(r.item.track) ? (
              <Skeleton key={r.item.key} style={styles.rowSkeleton} />
            ) : (
              <TrackRow key={r.item.key} track={r.item.track} cover onPress={() => p.jump(r.index)} />
            ),
          )}
        </View>
      ) : null}
      {mine.length ? (
        <View style={styles.queueSect}>
          <Text style={[styles.over, styles.grow, styles.sectLabel]} numberOfLines={1}>
            {t("musicNextFromYou")}
          </Text>
          {clear}
        </View>
      ) : null}
      {mine.map(row)}
      {then.length ? (
        <View style={styles.queueSect}>
          <Text style={[styles.over, styles.grow, styles.sectLabel]} numberOfLines={1}>
            {ctx ? t("musicThenFrom", { title: ctx.title }) : t("musicThen")}
          </Text>
          {mine.length ? null : clear}
        </View>
      ) : null}
      {then.map(row)}
      {similar.length ? (
        <View style={styles.queueSect}>
          <Text style={[styles.over, styles.grow, styles.sectLabel]} numberOfLines={1}>
            {t("musicSimilar")}
          </Text>
          {mine.length || then.length ? null : clear}
        </View>
      ) : null}
      {similar.map(row)}
      {total - q.at - 1 > rows ? (
        <Button label={t("musicShowMore")} variant="outline" onPress={() => setRows(rows + QUEUE_ROWS)} />
      ) : null}
      {now && !mine.length && !then.length && !similar.length ? (
        <Text style={type.meta}>{t("musicQueueEmpty")}</Text>
      ) : null}
    </View>
  );
}

// --- The shell -------------------------------------------------------------------------------------------------------

/**
 * Every Stack page's frame on a phone (the Stack's `screenLayout`), inside the animated screen (route.ts
 * `phoneFrame`): the back chevron on every page below a tab's root (answer 5; the approval screens draw their own,
 * MUSIC-35), else the status bar's inset (MUSIC-7); the full player also keeps clear of the navigation bar. It reads
 * the page's own route, so the page under a pushed one is not pushed down while the new one slides in (30 Nov).
 */
export function PageFrame({
  route,
  navigation,
  children,
}: {
  route: { name: string; params?: object };
  navigation: Transitions;
  children: ReactNode;
}) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const phone = layoutFor(width) === "phone";
  // A phone page draws the brand's glyph in its own header: the splash's goes with its first paint.
  useDropSplash();
  const dock = useContext(DockCtx);
  const landed = useContext(LandedCtx);
  useEffect(
    () =>
      navigation.addListener("focus", () => {
        seatStack(navigation);
        const { index, routes } = navigation.getState();
        seePages(routes.slice(0, index + 1));
      }),
    [navigation],
  );
  useEffect(
    () =>
      navigation.addListener("transitionEnd", (e) => {
        if (!e.data?.closing && route.name !== "playing") landed();
      }),
    [navigation, route.name, landed],
  );
  const f = phone
    ? phoneFrame(
        routePath(route.name, route.params),
        NAV.map((n) => n.href),
      )
    : null;
  return (
    <View
      style={[
        styles.fill,
        f?.top && { paddingTop: insets.top },
        f?.bottom && { paddingBottom: insets.bottom },
        f?.dock && { paddingBottom: dock },
      ]}
    >
      {f?.back ? (
        <View style={[styles.backRow, { marginTop: insets.top }]}>
          <View style={styles.backBtn}>
            <Button
              label={t("back")}
              icon="back"
              iconOnly
              variant="ghost"
              onPress={backOr(route.name.startsWith("admin/") ? "/admin" : "/")}
            />
          </View>
        </View>
      ) : null}
      <PageGuard failed={<PageMissing />}>{children}</PageGuard>
    </View>
  );
}

/** A page whose code did not load (`PageGuard`): says so like any failed load, and loads the app again. */
function PageMissing() {
  const q = useQuery({
    queryKey: ["page code"],
    queryFn: () => loadAgain(api().GET("/api/v1/health")).then(() => null),
    enabled: true,
    gcTime: 0,
    staleTime: 0,
  });
  return q.error ? <Failed q={q} /> : null;
}

export function Shell({ children }: { children: ReactNode }) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const layout = layoutFor(width);
  const [toast, setToast] = useState<{ text: string; danger: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((text: string, danger = false) => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ text, danger });
    timer.current = setTimeout(() => setToast(null), 4000);
  }, []);
  // Albums that came or changed with a scan (music.scan) show on Home, in the Library and on the pages open now,
  // without a reload; what is shown stays until the new answer is there.
  const qc = useQueryClient();
  useEvents(["music-library.changed"], () => {
    for (const k of ["albums", "library", "genre", "album", "artist", "follows", "discover", "search"])
      void qc.invalidateQueries({ queryKey: [k] });
  });
  // The server lost the stream's place (asleep past its 48 h): every answer may be stale.
  useEvents(["reset"], () => void qc.invalidateQueries());
  // A stream that could not start says why, on whatever page is open (MUSIC-29).
  const failed = usePlayer().failed;
  useEffect(() => {
    if (failed) show(failed.text, true);
  }, [failed, show]);
  // Android's Back on a page with nothing under it goes Home (`backHome`); on Home it leaves the app. Added once, so it
  // runs after the router's and the pages' own (lyrics, sheets).
  const home = useRef((): boolean => false);
  home.current = () => {
    if (!backHome(path, router.canGoBack())) return false;
    goTab(path, "/");
    return true;
  };
  useEffect(() => {
    if (isWeb) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => home.current());
    return () => sub.remove();
  }, []);
  const bare =
    ["/sign-in", "/connect", "/setup", "/join", "/recover", "/oauth/consent"].includes(path) || isGuest(path);
  // On a native phone the full player is a modal that slides down after the path has changed: the dock stays hidden
  // until the page under it has appeared (PageFrame's transitionEnd; `duration.landed` at most), so it never shows
  // over the player.
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (isWeb || layout !== "phone") return setHeld(false);
    if (path === "/playing") return setHeld(true);
    const timer = setTimeout(() => setHeld(false), duration.landed);
    return () => clearTimeout(timer);
  }, [path, layout]);
  const landed = useCallback(() => setHeld(false), []);
  // A tab press set the next replace's direction; anything after it (a push, Back) slides as usual.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on every navigation
  useEffect(() => {
    replaceSlide = "push";
  }, [path]);
  const fullPlayer = layout === "phone" && (path === "/playing" || held);
  // From 1440 the queue column sits beside the page (`column`, remembered on this device; an empty queue starts
  // closed), below it slides over from the right when asked for (`over`; answer 11). The queue button and Esc close
  // it everywhere (M1).
  const wide = queueColumn(width);
  const [column, setColumn] = useState(loadColumn);
  const [over, setOver] = useState(false);
  const queueOn = wide ? column : over;
  const setQueueOn = useCallback(
    (on: boolean) => {
      if (!wide) return setOver(on);
      setColumn(on);
      saveColumn(on);
    },
    [wide],
  );
  const { loading, queue } = usePlayer();
  const empty = !queue.items.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the queue has come
  useEffect(() => {
    if (!loading && empty) setColumn(false);
  }, [loading]);
  // The phone's queue is a sheet over whatever page is open (player v1 spec), not a page of its own.
  const [sheet, setSheet] = useState(false);
  // Kept while the full player hides the dock: the pages under it keep their layout.
  const [dock, setDock] = useState(0);
  useEffect(() => {
    if (!isWeb || !queueOn) return;
    const onKey = (e: KeyboardEvent) =>
      e.key === "Escape" &&
      !e.defaultPrevented &&
      !document.querySelector('[role="menu"],[role="dialog"]') &&
      setQueueOn(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [queueOn, setQueueOn]);
  // One tree for every width and page: `children` (the Stack and its pages) keeps its place, so a resize across a
  // breakpoint swaps only the frame around it and an open dialog, a typed field or the scroll stay (no remount).
  const phone = layout === "phone";
  const chrome = !bare && !phone && path !== "/playing";
  const queueShown = chrome && queueOn && path !== "/queue";
  const pageWidth = width - (chrome ? (layout === "side" ? SIDE : RAIL) + (queueShown && wide ? COLUMN : 0) : 0);
  const items: NavItem[] = NAV.map((n) => ({
    label: n.label(),
    icon: n.icon,
    current: isCurrent(path, n.href),
    onPress: () => goTab(path, n.href),
  }));
  const body = (
    // A tablet (Android draws edge to edge): the side nav and top bar keep clear of the system bars, the player bar
    // itself at the bottom.
    <View style={[styles.fill, !phone && !bare && { paddingTop: insets.top }]}>
      <View style={styles.row}>
        {chrome ? <SideNav path={path} wide={layout === "side"} /> : null}
        <View style={styles.fill}>
          {chrome ? <TopBar search={layout !== "rail" && path !== "/search"} /> : null}
          {/* On a phone each page keeps clear of the system bars in its own frame (`PageFrame`). */}
          <View style={styles.fill}>{children}</View>
        </View>
        {queueShown ? (
          <View role="complementary" aria-label={t("musicQueue")} style={[styles.qcol, !wide && styles.qslide]}>
            <View style={styles.qhead}>
              <QueueHead onClose={() => setQueueOn(false)} />
            </View>
            <ScrollView contentContainerStyle={styles.qcolIn}>
              <QueueList editable head={false} />
            </ScrollView>
          </View>
        ) : null}
      </View>
      {bare ? null : phone ? (
        // Floats over the Stack's bottom, so the Stack keeps its height when the full player (a modal) hides it.
        fullPlayer ? null : (
          <View style={styles.dock} onLayout={(e) => setDock(e.nativeEvent.layout.height)}>
            <MiniPlayer />
            <TabBar label={t("musicNav")} items={items} bottomInset={insets.bottom} />
          </View>
        )
      ) : (
        <PlayerBar queueOpen={chrome && queueOn} onQueue={chrome ? () => setQueueOn(!queueOn) : undefined} />
      )}
    </View>
  );
  const dis = useDislikeSkip();
  const openQueue = useCallback(() => (phone ? setSheet(true) : setQueueOn(!queueOn)), [phone, queueOn, setQueueOn]);
  const sheetOpen = sheet && phone;
  // Above the dock or the player bar; the full player has neither.
  const above = insets.bottom + (fullPlayer ? 0 : phone ? 150 : 104);
  const shownToast = useMemo(
    () => (toast ? <Toast text={toast.text} icon={toast.danger ? "info" : "check"} danger={toast.danger} /> : null),
    [toast],
  );
  return (
    <ToastCtx.Provider value={show}>
      <ToastShown.Provider value={shownToast}>
        <QueueCtx.Provider value={openQueue}>
          <DislikeCtx.Provider value={dis}>
            <LandedCtx.Provider value={landed}>
              <DockCtx.Provider value={dock}>
                <PageWidthCtx.Provider value={pageWidth}>{body}</PageWidthCtx.Provider>
              </DockCtx.Provider>
            </LandedCtx.Provider>
            <QueueSheet open={sheetOpen} onClose={() => setSheet(false)} />
          </DislikeCtx.Provider>
        </QueueCtx.Provider>
        {bare ? null : <TakeOverPrompt />}
        {bare || !isWeb ? null : <PlayerKeys />}
        {bare ? null : <LinkNotice />}
        {dis.toast && !sheetOpen ? (
          <View pointerEvents="box-none" style={[styles.undoSlot, { bottom: above }, !phone && styles.undoDesk]}>
            {dis.toast}
          </View>
        ) : null}
        {toast ? (
          <View
            pointerEvents="none"
            style={[styles.toast, { bottom: insets.bottom + (layout === "phone" ? 150 : 104) }]}
          >
            {shownToast}
          </View>
        ) : null}
      </ToastShown.Provider>
    </ToastCtx.Provider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0, minHeight: 0, backgroundColor: color.ink0 },
  row: { flex: 1, flexDirection: "row", minHeight: 0 },
  grow: { flex: 1, minWidth: 0 },
  sideScroll: { flex: 1 },
  sideIn: { paddingVertical: 20, paddingHorizontal: space[3], gap: 2 },
  railIn: { alignItems: "center", gap: 6, paddingVertical: 20 },
  sideText: { flex: 1, minWidth: 0 },
  sideGap: { height: space[3] },
  sideHead: { flexDirection: "row", alignItems: "center", marginTop: 6 },
  sideField: {
    ...type.body,
    minHeight: 40,
    paddingHorizontal: space[3],
    borderRadius: radius.sm,
    color: color.cream,
    backgroundColor: color.ink2,
    outlineStyle: "none",
  } as never,
  side: { width: SIDE, backgroundColor: color.ink1 },
  rail: { width: RAIL, backgroundColor: color.ink1 },
  sideBox: { flexGrow: 0, flexShrink: 0, zIndex: 3 },
  railTip: {
    position: "absolute",
    left: RAIL - space[2],
    height: RAIL_TIP_H,
    width: 320,
    alignItems: "flex-start",
  },
  railTipText: {
    ...type.label,
    fontSize: 13,
    lineHeight: 20,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    color: color.cream,
    backgroundColor: color.ink3,
    boxShadow: shadow.float,
  },
  tabTitle: { flexDirection: "row", alignItems: "center", gap: space[3], flexGrow: 1, minWidth: 0 },
  tabTitlePhone: { width: "100%", minHeight: size.touch },
  brand: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: space[3],
    paddingBottom: 18,
    paddingTop: 4,
  },
  brandMusic: { fontWeight: "400", color: color.sand, fontSize: 19 },
  sideLink: {
    minHeight: 44,
    paddingHorizontal: space[3],
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    borderRadius: radius.sm,
  },
  railLink: { width: 56, height: 56, alignItems: "center", justifyContent: "center", borderRadius: radius.md },
  // zIndex: the back and forward tooltips hang below the row, and the page after it would paint over them.
  top: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[8],
    zIndex: 2,
  },
  searchPill: {
    flex: 1,
    maxWidth: 520,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    borderRadius: 9999,
    backgroundColor: color.ink2,
    boxShadow: `inset 0 0 0 1px ${color.line}`,
  },
  searchInput: { ...type.body, flex: 1, minHeight: 44, color: color.cream, outlineStyle: "none" } as never,
  qcol: { width: COLUMN, flexGrow: 0, backgroundColor: color.ink1, boxShadow: `inset 1px 0 0 ${color.line}` },
  qslide: {
    position: "absolute",
    right: 0,
    top: 0,
    bottom: 0,
    zIndex: 5,
    boxShadow: `-12px 0 32px rgba(0,0,0,.4), inset 1px 0 0 ${color.line}`,
  } as never,
  history: { gap: 6, opacity: 0.7 },
  pastToggle: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[3],
    borderRadius: radius.sm,
  },
  qnow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  lifted: {
    zIndex: 2,
    borderRadius: radius.sm,
    backgroundColor: color.ink3,
    boxShadow: "0 6px 16px rgba(0,0,0,.45)",
  },
  grip: { width: 24, alignItems: "center", cursor: "grab" } as never,
  swipeBin: { position: "absolute", top: 0, bottom: 0, right: space[4], justifyContent: "center" },
  gripOver: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, width: "auto", justifyContent: "center" },
  qempty: { alignItems: "center", gap: space[3], paddingTop: 64, paddingHorizontal: 20 },
  center: { textAlign: "center" },
  qemptyIcon: {
    width: 72,
    height: 72,
    borderRadius: 9999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.ink2,
  },
  qend: { flexDirection: "row", alignItems: "center", gap: space[2] },
  backBtn: { alignSelf: "flex-start" },
  backRow: { minHeight: 48, justifyContent: "center", paddingHorizontal: space[2] },
  qhead: { paddingTop: 20, paddingBottom: space[2], paddingHorizontal: space[4] },
  qcolIn: { paddingBottom: 20, paddingHorizontal: space[4] },
  queue: { gap: 6 },
  queueTitle: { flex: 1, minWidth: 0 },
  // As tall as its "Leeren" button from the first paint, so the rows never move down when the queue comes.
  queueHead: {
    flexDirection: "row",
    alignItems: "center",
    alignContent: "center",
    gap: space[2],
    minHeight: size.touch,
    paddingBottom: space[2],
  },
  rowSkeleton: { height: 56, borderRadius: radius.sm },
  clear: {
    minHeight: 32,
    flexShrink: 0,
    paddingHorizontal: space[2],
    justifyContent: "center",
    borderRadius: radius.sm,
  },
  clearText: { color: color.cream, fontWeight: "700" },
  // The label shrinks (ellipsis) and keeps a gap to "Leeren"; its own top margin would set it below the button.
  queueSect: { flexDirection: "row", alignItems: "center", marginTop: 10, gap: space[2] },
  sectLabel: { marginTop: 0 },
  over: { ...type.overline, color: color.dust, marginTop: 10 },
  pbarBox: { backgroundColor: color.ink2, boxShadow: `0 -1px 0 ${color.line}` },
  pbar: { minHeight: 88, flexDirection: "row", alignItems: "center", gap: 20, paddingHorizontal: 20 },
  pbarLow: { minHeight: 64 },
  seekRow: { height: SEEK_ROW, justifyContent: "flex-end", paddingHorizontal: 20 },
  pbarIdle: { minHeight: 72, justifyContent: "space-between", gap: space[4] },
  idleArt: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.ink3,
  },
  resume: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    borderRadius: 9999,
  },
  resumeText: { color: color.onAmber, fontWeight: "700" },
  pbarNow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  taste: { flexDirection: "row", alignItems: "center", gap: space[1], flexShrink: 0 },
  expand: {
    position: "absolute",
    top: 4,
    right: 4,
    padding: 3,
    borderRadius: radius.sm,
    backgroundColor: color.veil,
  },
  pbarLink: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    borderRadius: radius.sm,
  },
  volume: { flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 4 },
  chip: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: 9999 },
  barPill: { maxWidth: 160 },
  pbarMid: { alignItems: "center", gap: 6 },
  pbarEnd: { flexDirection: "row", alignItems: "center", gap: 8, justifyContent: "flex-end" },
  controls: { flexDirection: "row", alignItems: "center", gap: space[4] },
  // The first icon lines up with the title above it, not its touch area.
  extras: { flexDirection: "row", alignItems: "center", gap: space[2], marginLeft: -11 },
  ctl: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 9999 },
  flip: { transform: [{ scaleX: -1 }] },
  playBtn: { width: 48, height: 48, alignItems: "center", justifyContent: "center", borderRadius: 9999 },
  progress: { flexDirection: "row", alignItems: "center", gap: 10, width: "100%", maxWidth: 560 },
  time: { fontFamily: mono, fontSize: 13, color: color.sand, fontVariant: ["tabular-nums"] },
  miniWrap: { paddingHorizontal: space[2], paddingBottom: space[2] },
  // The progress is a row of its own inside the padding: inset, never cut by the rounded corners.
  mini: {
    // A mouse drag would select the titles, and a selection ends the swipe on the web.
    userSelect: "none",
    padding: space[2],
    paddingBottom: 0,
    borderRadius: radius.md,
    backgroundColor: color.ink2,
    boxShadow: `inset 0 0 0 1px ${color.line}`,
  },
  miniRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  miniNow: { flex: 1, flexDirection: "row", alignItems: "center", gap: space[3], minWidth: 0 },
  // The swiped cover and titles slide out of the card, not over the play button.
  miniClip: { overflow: "hidden" },
  miniTrack: { marginHorizontal: space[1] },
  toast: { position: "absolute", left: space[4] },
  dock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  undoSlot: { position: "absolute", left: 0, right: 0, height: 0 },
  undoDesk: { left: "30%", right: "30%" },
});
