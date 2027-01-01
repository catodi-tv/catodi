// Catodi Music's own parts on ui-core (README "Catodi Music", bundle.css `cover`, `gen`, `tr`, `eq`, `out`): square
// covers, generated mix covers, album cards, track rows and the track menu. Every word comes from i18n.

import { passing } from "@catodi/account";
import { copyText } from "@catodi/account-ui";
import {
  Button,
  type CardMenu,
  ContentRow,
  color,
  decorative,
  Empty,
  Focusable,
  finePointer,
  hoverOutline,
  Icon,
  linkPress,
  type MenuAt,
  type MenuItem,
  MenuPopover,
  type MenuSection,
  MoreButton,
  mono,
  type PressState,
  radius,
  Skeleton,
  size as sizes,
  space,
  stateFill,
  type,
  useCardMenu,
  useNear,
} from "@catodi/ui-core";
import { router } from "expo-router";
import {
  type ComponentRef,
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Image,
  PixelRatio,
  ScrollView,
  Share,
  type StyleProp,
  StyleSheet,
  Text,
  type TextStyle,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { SvgXml } from "react-native-svg";
import { AgainHost, askAgain } from "./again.tsx";
import {
  type Album,
  type AlbumDetail,
  type Art,
  type Artist,
  artUrl,
  errorKey,
  isWeb,
  music,
  serverBase,
  type Track,
} from "./api.ts";
import {
  albumLinkOf,
  artBucket,
  groundOf,
  homeOf,
  initialsOf,
  oneAtATime,
  rowPress,
  sharePath,
  shuffleStart,
  type TrackAction,
  trackActions,
} from "./browse.ts";
import { trackArtists } from "./credits.ts";
import { askFiles, FilesHost } from "./file-change.tsx";
import { t } from "./i18n.ts";
import { allOf, ready, restOf, type SongList } from "./lists.ts";
import { usePlayer } from "./player.tsx";
import { PlaylistPickerHost, pickPlaylist } from "./playlistpicker.tsx";
import { isEpisode } from "./podcasts.ts";
import { type Context, clock } from "./queue.ts";
import { useSession } from "./session.tsx";
import { useMayRequest, useToast } from "./shell.tsx";
import { useTrackTaste } from "./taste.ts";
import { playGlyph } from "./transport.ts";

const web = (props: Record<string, unknown>) => (isWeb ? (props as object) : {});

// The Catodi Music glyph (the cat behind a record), as in the boards and public/favicon.svg; `cream` and `glow`
// follow the theme.
const glyph = (cream: string, glow: string, ink: string) =>
  `<svg viewBox="14 7 72 90" xmlns="http://www.w3.org/2000/svg"><path d="M30 31 L32 11 L44 22 Q50 20.5 56 22 L68 11 L70 31 Q72 53 50 53 Q28 53 30 31 Z" fill="${cream}" stroke="${cream}" stroke-width="3" stroke-linejoin="round"/><ellipse cx="42" cy="32" rx="3" ry="4" fill="#1E1206"/><ellipse cx="58" cy="32" rx="3" ry="4" fill="#1E1206"/><circle cx="50" cy="66" r="28" fill="${ink}" stroke="${cream}" stroke-width="5"/><circle cx="50" cy="66" r="20" fill="none" stroke="${cream}" stroke-opacity="0.28" stroke-width="1.5"/><circle cx="50" cy="66" r="10" fill="${glow}"/><circle cx="50" cy="66" r="2" fill="${ink}"/></svg>`;
export const MusicGlyph = ({ height = 30 }: { height?: number }) => (
  <View aria-hidden>
    <SvgXml xml={glyph(color.cream, color.amber, "#16110D")} width={(height * 72) / 90} height={height} />
  </View>
);

/** A square cover; without art `ink-100` with the title in type (README "Imagery"). Decorative. */
/**
 * The lines a title may take: one for a single word, so a word too long for the line ends in "…" instead of breaking
 * inside it (the web breaks any word in a multi-line text: "ARIRAN / G" on a phone tile, tour M40).
 */
export const titleLines = (title: string, lines: number) => (/\s/.test(title.trim()) ? lines : 1);

export function Cover({
  art,
  size,
  title,
  round = radius.sm,
  initials = false,
}: {
  art: Art | null;
  size: number;
  title: string;
  round?: number;
  /** An artist without a photo: the initials on `ink-200` (as in CastCard), not the name. */
  initials?: boolean;
}) {
  const uri = artUrl(art, artBucket(size * PixelRatio.get()));
  // No picture: a generated cover in the house style (a ground picked by the title, the record's quarter circle).
  const g = !uri && !initials ? GROUNDS[groundOf(title)]() : null;
  return (
    <View
      style={[
        styles.cover,
        {
          width: size,
          height: size,
          borderRadius: round,
          backgroundColor: uri ? (art?.seedColor ?? color.ink1) : initials ? color.ink2 : (g?.bg ?? color.ink1),
        },
      ]}
      aria-hidden
    >
      {g ? (
        <View
          style={[
            styles.genDot,
            {
              backgroundColor: g.dot,
              width: size * 0.68,
              height: size * 0.68,
              right: -size * 0.34,
              bottom: -size * 0.34,
            },
          ]}
        />
      ) : null}
      {uri ? (
        <Image source={{ uri }} style={StyleSheet.absoluteFill} {...decorative} />
      ) : initials ? (
        <View style={styles.initials}>
          <Text style={[type.t2, { fontSize: Math.round(size / 3), color: color.cream }]}>{initialsOf(title)}</Text>
        </View>
      ) : size >= 96 ? (
        <View style={styles.missing}>
          <Text
            style={[type.t3, { color: g?.ink ?? color.cream }]}
            numberOfLines={titleLines(title, size < 128 ? 2 : 3)}
          >
            {title}
          </Text>
        </View>
      ) : size >= 36 ? (
        // Too small for the title: its first letter, so a missing cover is never an empty box.
        <View style={styles.initials}>
          <Text style={[type.t3, { fontSize: Math.round(size / 2.2), color: g?.ink ?? color.cream }]}>
            {[...title.trim()][0]?.toUpperCase() ?? ""}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const GROUNDS = {
  amber: () => ({ bg: color.amber, ink: color.onAmber, dot: color.onAmber }),
  teal: () => ({ bg: color.coverTeal, ink: "#f6ecdd", dot: "#f6ecdd" }),
  plum: () => ({ bg: color.coverPlum, ink: "#f6ecdd", dot: color.amber }),
  ink: () => ({ bg: color.ink3, ink: color.cream, dot: color.amber }),
  rust: () => ({ bg: color.coverRust, ink: "#f6ecdd", dot: "#f6ecdd" }),
} as const;

/** A generated cover (`cover gen gen-*`): kicker and title on a coloured ground with the record's quarter circle. */
export function GenCover({
  kicker,
  title,
  ground,
  size,
}: {
  kicker: string;
  title: string;
  ground: keyof typeof GROUNDS;
  size: number;
}) {
  const g = GROUNDS[ground]();
  return (
    <View style={[styles.cover, styles.gen, { width: size, height: size, backgroundColor: g.bg }]} aria-hidden>
      <View
        style={[
          styles.genDot,
          {
            backgroundColor: g.dot,
            width: size * 0.68,
            height: size * 0.68,
            right: -size * 0.34,
            bottom: -size * 0.34,
          },
        ]}
      />
      <Text style={[styles.genKicker, { color: g.ink }]}>{kicker}</Text>
      <Text
        style={[styles.genTitle, { color: g.ink, fontSize: size >= 160 ? 22 : 19, lineHeight: size >= 160 ? 24 : 21 }]}
      >
        {title}
      </Text>
    </View>
  );
}

/** Three amber bars: what is playing (`eq`). Still, so it costs nothing on a weak device. */
export const Eq = () => (
  <View style={styles.eq} aria-label={t("musicPlayingNow")} role="img">
    {[0.6, 1, 0.4].map((h) => (
      <View key={h} style={[styles.eqBar, { height: 14 * h }]} />
    ))}
  </View>
);

const underline = { textDecorationLine: "underline" } as const;

type Insets = { top: number; bottom: number; left: number; right: number };
const BYLINE_GAP = space[1];
/**
 * A byline name's touch area (touch only): 13 px above and below brings an 18 px line to 44 (ui-rules 4.3); sideways
 * half the gap, so two names never claim the same spot.
 */
const bylineSlop: Insets = { top: 13, bottom: 13, left: BYLINE_GAP / 2, right: BYLINE_GAP / 2 };
/** A byline wrapped to more lines: sideways only, so a name never takes taps meant for the line above or below. */
const bylineSlopWrapped: Insets = { ...bylineSlop, top: 0, bottom: 0 };
const bylineLine = StyleSheet.flatten(type.meta)?.lineHeight ?? 18;

/**
 * An artist's name as its own link (album bylines, the album header): its own hover underline and focus ring.
 * `slop` grows its touch area without moving anything: `hitSlop` on the phone apps, an invisible frame on the web
 * (react-native-web ignores `hitSlop`).
 */
export function ArtistLink({
  id,
  name,
  style = type.meta,
  slop,
  to = `/artist/${id}`,
  oneLine = false,
}: {
  id: string;
  name: string;
  /** Where it goes; the artist's page unless it is an album (`AlbumLink`). */
  to?: string;
  /** Truncates to one line instead of wrapping. */
  oneLine?: boolean;
  style?: StyleProp<TextStyle>;
  slop?: Insets;
}) {
  const href = to;
  return (
    <Focusable
      accessibilityRole="link"
      aria-label={name}
      {...web({ href })}
      onPress={linkPress(href, () => router.push(href as never))}
      hitSlop={slop}
      pressRetentionOffset={slop}
      style={styles.artistLink}
    >
      {(s: PressState) => (
        <>
          {isWeb && slop ? (
            <View
              style={{
                position: "absolute",
                top: -slop.top,
                bottom: -slop.bottom,
                left: -slop.left,
                right: -slop.right,
              }}
            />
          ) : null}
          <Text numberOfLines={oneLine ? 1 : undefined} style={[style, s.hovered && underline]}>
            {name}
          </Text>
        </>
      )}
    </Focusable>
  );
}

/** An album's name as a link, styled and behaving like `ArtistLink`. */
export const AlbumLink = ({ id, name, style }: { id: string; name: string; style?: StyleProp<TextStyle> }) => (
  <ArtistLink id={id} name={name} style={style} to={`/album/${id}`} oneLine />
);

/**
 * "Halden Vey, Kaede Mori · 2024" under an album or track: each artist a link to their page, the rest plain text.
 * A various-artists compilation says so without a link.
 */
export function Byline({
  artists,
  rest,
  various = false,
  lines,
}: {
  artists: readonly { artistId: string; name: string }[];
  /** What follows the names ("2024"). */
  rest?: string | number | null;
  various?: boolean;
  /** At most this many lines: what does not fit is cut off. */
  lines?: number;
}) {
  const [wrapped, setWrapped] = useState(false);
  const { fontScale } = useWindowDimensions();
  const slop = finePointer() ? undefined : wrapped ? bylineSlopWrapped : bylineSlop;
  return (
    <View
      style={[
        styles.byline,
        wrapped && lines ? { maxHeight: lines * bylineLine * fontScale, overflow: "hidden" } : undefined,
      ]}
      onLayout={(e) => setWrapped(e.nativeEvent.layout.height > bylineLine * 1.5)}
    >
      {artists.length ? (
        artists.map((a, i) => (
          <View key={a.artistId} style={styles.bylineItem}>
            <ArtistLink id={a.artistId} name={a.name} slop={slop} />
            {i < artists.length - 1 ? <Text style={type.meta}>,</Text> : null}
          </View>
        ))
      ) : various ? (
        <Text style={type.meta}>{t("musicVarious")}</Text>
      ) : null}
      {rest ? <Text style={type.meta}>{artists.length || various ? `· ${rest}` : String(rest)}</Text> : null}
    </View>
  );
}

/**
 * The round amber play button of a card (CoverCard): a sibling of the card's link, shown on desktop while the card is
 * hovered or has focus, the card's second Tab stop. Touch has none: there the card opens and its page plays.
 */
export function CardPlay({
  title,
  shown,
  onPress,
  style,
}: {
  title: string;
  shown: boolean;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  if (!finePointer()) return null;
  return (
    <View style={[styles.playBtn, style, { opacity: shown ? 1 : 0 }]}>
      <Focusable
        accessibilityRole="button"
        aria-label={t("musicPlayCard", { title })}
        onPress={onPress}
        style={(s: PressState) => [styles.playHit, { backgroundColor: stateFill(color.amber, color.onAmber, s) }]}
      >
        <Icon name="play" tint={color.onAmber} />
      </Focusable>
    </View>
  );
}

/**
 * A square card (album, artist, mix, playlist), the one rule for every card: the card is ONE real link to its page
 * (hover draws the sand outline and underlines the name), and only its round play button plays (desktop, on hover
 * or focus). The ⋯ menu fades in beside it; `byline` (artist links) sits under the link, never inside it.
 */
export function SquareCard({
  title,
  meta,
  metaColor,
  label,
  byline,
  href,
  width,
  art,
  menu,
  round = false,
  hideTitle = false,
  onPlay,
}: {
  onPlay?: () => void;
  title: string;
  /** The art already says it (a generated cover): the name stays the link's label, only the meta shows. */
  hideTitle?: boolean;
  meta?: string;
  metaColor?: string;
  /** The link's accessible name when the meta is drawn by `byline`; default `title, meta`. */
  label?: string;
  /** Under the link, with links of its own (an album's artists). */
  byline?: ReactNode;
  href: string;
  width: number;
  art: ReactNode;
  menu?: CardMenu;
  round?: boolean;
}) {
  const m = useCardMenu(menu);
  const { near, events } = useNear();
  return (
    <View style={{ width }} {...events} {...m.events}>
      <Focusable
        accessibilityRole="link"
        aria-label={label ?? (meta ? `${title}, ${meta}` : title)}
        {...web({ href })}
        onPress={linkPress(href, () => router.push(href as never))}
        onLongPress={menu ? m.sheet : undefined}
        style={styles.cardLink}
      >
        {(s: PressState) => (
          <>
            <View
              style={[{ borderRadius: round ? width / 2 : radius.md, overflow: "hidden" }, s.hovered && hoverOutline]}
            >
              {art}
            </View>
            {hideTitle ? null : (
              <Text style={[type.label, s.hovered && underline]} numberOfLines={titleLines(title, 2)}>
                {title}
              </Text>
            )}
            {meta ? (
              <Text style={[type.meta, metaColor ? { color: metaColor } : null, hideTitle && s.hovered && underline]}>
                {meta}
              </Text>
            ) : null}
          </>
        )}
      </Focusable>
      {byline ? <View style={styles.cardBelow}>{byline}</View> : null}
      {menu ? <MoreButton label={menu.label} shown={near || m.open} onPress={m.fromButton} anchor={m.more} /> : null}
      {onPlay ? <CardPlay title={title} shown={near} onPress={onPlay} style={{ top: width - 44 - space[2] }} /> : null}
      {m.popover}
    </View>
  );
}

/** An album without the artist whose page it is on: the others and the year are left. */
const withoutArtist = <A extends Pick<Album, "artists">>(a: A, ownArtist?: string): A =>
  ownArtist ? { ...a, artists: a.artists.filter((x) => x.artistId !== ownArtist) } : a;

export const albumMeta = (a: Pick<Album, "artists" | "year" | "isCompilation">) =>
  [a.isCompilation && !a.artists.length ? t("musicVarious") : a.artists.map((x) => x.name).join(", "), a.year]
    .filter(Boolean)
    .join(" · ");

/** An album's artists and year as links (cards, the search's top result). */
export const AlbumByline = ({ album }: { album: Pick<Album, "artists" | "year" | "isCompilation"> }) => (
  <Byline artists={album.artists} rest={album.year} various={album.isCompilation} lines={2} />
);

/** What playing an album fetches (its card, the Home quick tiles, the search's top result). */
export const albumSource = (album: Pick<Album, "id" | "title">) => ({
  title: album.title,
  ctx: { kind: "album" as const, id: album.id, title: album.title },
  tracks: async () => (await music<AlbumDetail>("GET", `/api/v1/albums/${album.id}`)).tracks,
  radio: { kind: "album" as const, id: album.id },
});

/** What playing an artist fetches (their most played here, then on). */
export const artistSource = (artist: Pick<Artist, "id" | "name">) => ({
  title: artist.name,
  ctx: { kind: "artist" as const, id: artist.id, title: artist.name },
  tracks: async () =>
    (await music<{ tracks: Track[] }>("GET", `/api/v1/me/artists/${artist.id}/play`, undefined, { count: 30 })).tracks,
  // Shuffle: every song of their own, not only what Play starts with.
  songs: { path: "/api/v1/tracks/ids", query: { artist: artist.id, sort: "album" } },
  radio: { kind: "artist" as const, id: artist.id },
});

export function AlbumCard({
  album,
  width,
  ownArtist,
}: {
  album: Album;
  width: number;
  /** The artist whose page this is: its name is left out (`useTrackRows` does the same for rows). */
  ownArtist?: string;
}) {
  const player = usePlayer();
  const toast = useToast();
  const h = loaded(player, toast, albumSource(album));
  return (
    <SquareCard
      title={album.title}
      label={[album.title, albumMeta(album)].filter(Boolean).join(", ")}
      byline={<AlbumByline album={withoutArtist(album, ownArtist)} />}
      href={`/album/${album.id}`}
      width={width}
      // Without a cover: ink-100 with the title in type (README "Imagery").
      art={<Cover art={album.art} size={width} title={album.title} round={radius.md} />}
      onPlay={h.play}
      menu={{ label: t("musicCardMore", { title: album.title }), items: h.items }}
    />
  );
}

/** Why an artist is suggested ("Like …"), under its card. */
const because = (note?: string) =>
  note ? (
    <Text style={type.meta} numberOfLines={2}>
      {note}
    </Text>
  ) : null;

export function ArtistCard({ artist, width, note }: { artist: Artist; width: number; note?: string }) {
  const player = usePlayer();
  const toast = useToast();
  const h = loaded(player, toast, artistSource(artist));
  return (
    <SquareCard
      title={artist.name}
      meta={`${t("musicAlbumsCount", { n: artist.albumCount })} · ${t("musicTracks", { n: artist.trackCount })}`}
      href={`/artist/${artist.id}`}
      width={width}
      round
      byline={because(note)}
      art={<Cover art={artist.art} size={width} title={artist.name} round={width / 2} initials />}
      onPlay={h.play}
      menu={{ label: t("musicCardMore", { title: artist.name }), items: h.items }}
    />
  );
}

/** An artist the library lacks: opens the search for the name, where their albums can be requested. */
export function LackingArtistCard({ name, width, note }: { name: string; width: number; note?: string }) {
  return (
    <SquareCard
      title={name}
      meta={t("musicNotInLibrary")}
      metaColor={color.requested}
      href={`/search?q=${encodeURIComponent(name)}`}
      width={width}
      round
      byline={because(note)}
      art={<Cover art={null} size={width} title={name} round={width / 2} initials />}
    />
  );
}

/** Main artists of a track ("Halden Vey feat. Mirela Okonjo" is left to the credits: names joined). */
export { trackArtists };

/**
 * The track menu (`⋯` on a row), in the designer's order (answer 23): play next, queue · add to a playlist · radio ·
 * album, artist, credits · dislike. The album entry is left out on its own album (an episode's leads to its show);
 * "Gefällt mir" is the heart on the row, an item only on phones (TrackRow). `disliked` flips the last item to its undo.
 */
export function trackMenu(
  tr: Track,
  player: ReturnType<typeof usePlayer>,
  toast: (s: string) => void,
  opts: { onAlbum?: string; disliked?: boolean; onDislike?: () => void; again?: boolean; trash?: boolean } = {},
): MenuSection[] {
  const artist = tr.artists.find((a) => a.role === "main");
  const dislike =
    opts.onDislike ??
    (async () => {
      try {
        await music("PUT", `/api/v1/me/taste/track/${tr.id}`, { disliked: !opts.disliked });
        if (!opts.disliked) toast(t("musicDislikedToast"));
      } catch (e) {
        toast(t(errorKey(e)));
      }
    });
  const item: Record<TrackAction, MenuItem> = {
    next: {
      label: t("musicPlayNext"),
      icon: "skip",
      onPress: () => {
        player.playNext(tr);
        toast(t("musicNextQueued"));
      },
    },
    queue: {
      label: t("musicAddToQueue"),
      icon: "queue",
      onPress: () => {
        player.addToQueue(tr);
        toast(t("musicQueued"));
      },
    },
    playlist: addToPlaylistItem([tr.id], toast),
    radio: {
      label: t("musicStartRadio"),
      icon: "radio",
      onPress: () => void startRadio(player, { kind: "track", id: tr.id }, toast),
    },
    album: {
      label: t(isEpisode(tr.id) ? "musicGoToPodcast" : "musicGoToAlbum"),
      icon: isEpisode(tr.id) ? "sound" : "disc",
      onPress: () => router.push(homeOf(tr) as never),
    },
    artist: {
      label: t("musicGoToArtist"),
      icon: "user",
      onPress: () => router.push(`/artist/${artist?.artistId}` as never),
    },
    credits: {
      label: t("musicCredits"),
      icon: "info",
      onPress: () => router.push(`/credits/${tr.id}?title=${encodeURIComponent(tr.title)}` as never),
    },
    share: { label: t("musicShare"), icon: "share", onPress: () => shareLink(sharePath(tr), toast) },
    again: {
      label: t("requestAgain"),
      icon: "wish",
      onPress: () => void askAgain({ kind: "track", id: tr.id, q: `${tr.title} ${trackArtists(tr)}`.trim() }),
    },
    dislike: {
      label: opts.disliked ? t("musicDislikeUndo") : t("musicDislike"),
      icon: opts.disliked ? "heartOffActive" : "heartOff",
      onPress: dislike,
    },
    trash: {
      label: t("musicToTrash"),
      icon: "trash",
      danger: true,
      onPress: () => askFiles({ change: { action: "trash", track: tr.id }, name: tr.title }),
    },
  };
  return trackActions(tr, opts.onAlbum, opts.again, opts.trash).map((group) => ({ items: group.map((a) => item[a]) }));
}

/** "Teilen": the phone apps open the share sheet, the web copies the link. */
export function shareLink(path: string, toast: (s: string) => void) {
  const url = (isWeb ? location.origin : serverBase()) + path;
  if (!isWeb) return void Share.share({ message: url }).catch(() => {});
  void copyText(url).then((ok) => toast(ok ? t("musicLinkCopied") : url));
}

/**
 * The props every list of tracks gives its rows: heart, disliked state and the menu, with the taste of the whole list
 * read in one call. `albumId` leaves "Zum Album" out on the album's own page, `artistId` the artist's link on its own
 * page; `extra` adds menu sections (remove).
 */
export function useTrackRows(
  tracks: readonly Track[],
  o: { albumId?: string; artistId?: string; extra?: (tr: Track) => MenuSection[]; batch?: number } = {},
) {
  const player = usePlayer();
  const toast = useToast();
  const taste = useTrackTaste(
    tracks.map((x) => x.id),
    o.batch,
  );
  const again = useMayRequest("track");
  const trash = useSession().me?.role === "admin";
  return (tr: Track) => {
    const mine = taste.get(tr.id);
    return {
      track: tr,
      ownAlbum: o.albumId,
      ownArtist: o.artistId,
      favourite: mine.favourite,
      disliked: mine.disliked,
      // A disliked row's taste column shows the dislike: one tap takes it back.
      onHeart: () => void (mine.disliked ? taste.dislike(tr.id) : taste.heart(tr.id)),
      menu: [
        ...trackMenu(tr, player, toast, {
          onAlbum: o.albumId,
          disliked: mine.disliked,
          again,
          trash,
          onDislike: () => {
            void taste.dislike(tr.id);
            if (!mine.disliked) toast(t("musicDislikedToast"));
          },
        }),
        ...(o.extra?.(tr) ?? []),
      ],
    };
  };
}

/** "Zur Playlist hinzufügen": the picker of the page, or (no page hosts it) the playlists page in add mode. */
export const addToPlaylistItem = (ids: string[], toast: (s: string) => void): MenuItem => ({
  label: t("musicAddToPlaylist"),
  icon: "playlistAdd",
  onPress: () => {
    if (!pickPlaylist(ids, toast)) router.push(`/playlists?add=${encodeURIComponent(ids[0] ?? "")}` as never);
  },
});

/** Shuffle starts at a random track, wherever it is pressed (answer: shuffle everywhere). */
export const shuffleFrom = (
  player: ReturnType<typeof usePlayer>,
  tracks: readonly Track[],
  ctx: Context | null,
  random: () => number = Math.random,
) => player.play(tracks, shuffleStart(tracks.length, random), ctx, { shuffle: true });

/**
 * Plays a long list from one of its rows: what is loaded (`shown`, whose first song is the list's row `from`) at
 * once, the rest of the list around it as soon as its IDs are here. `list` null: `shown` is all of it.
 */
export const playFrom = (
  player: ReturnType<typeof usePlayer>,
  toast: (s: string) => void,
  list: SongList | null,
  shown: readonly Track[],
  first: number,
  ctx: Context,
  from = 0,
) =>
  player.play(shown, first, ctx, {
    rest: list
      ? restOf(list, shown, first, from).catch((e) => {
          toast(t(errorKey(e)));
          return null;
        })
      : undefined,
  });

/** Shuffles a whole list, whatever of it is loaded (of one longer than the queue a random part). */
export async function shuffleList(
  player: ReturnType<typeof usePlayer>,
  toast: (s: string) => void,
  list: SongList,
  ctx: Context,
) {
  try {
    const all = await allOf(list, true);
    const at = shuffleStart(all.length);
    if (all.length) player.play(await ready(all, at), at, ctx, { shuffle: true });
  } catch (e) {
    toast(t(errorKey(e)));
  }
}

/**
 * What a card's play button and its ⋯ menu do (answer 22): Abspielen, Zufällig, Als Nächstes, Zur Warteschlange,
 * Radio starten, Zur Playlist hinzufügen. The tracks are fetched when one is pressed, not for every card.
 */
export function loaded(
  player: ReturnType<typeof usePlayer>,
  toast: (s: string) => void,
  o: {
    title: string;
    ctx: Context;
    tracks: () => Promise<Track[]>;
    /** What Shuffle draws from, when that is more than `tracks`. */
    songs?: SongList;
    radio?: { kind: "track" | "album" | "artist" | "genre"; id: string };
  },
) {
  const run = (fn: (tracks: Track[]) => void) => async () => {
    try {
      const tracks = await ready(await o.tracks(), 0);
      if (tracks.length) fn(tracks);
    } catch (e) {
      toast(t(errorKey(e)));
    }
  };
  const seed = o.radio;
  const { songs } = o;
  const play = run((tr) => player.play(tr, 0, o.ctx));
  const items: MenuItem[] = [
    { label: t("musicPlayShort"), icon: "play", onPress: play },
    {
      label: t("musicShuffle"),
      icon: "shuffle",
      onPress: songs ? () => shuffleList(player, toast, songs, o.ctx) : run((tr) => shuffleFrom(player, tr, o.ctx)),
    },
    {
      label: t("musicPlayNext"),
      icon: "skip",
      onPress: run((tr) => {
        player.playNext(...tr);
        toast(t("musicNextQueued"));
      }),
    },
    {
      label: t("musicAddToQueue"),
      icon: "queue",
      onPress: run((tr) => {
        player.addToQueue(...tr);
        toast(t("musicQueued"));
      }),
    },
    {
      label: t("musicAddToPlaylist"),
      icon: "playlistAdd",
      onPress: run((tr) => {
        const ids = tr.map((x) => x.id);
        if (!pickPlaylist(ids, toast)) router.push(`/playlists?add=${encodeURIComponent(ids[0] ?? "")}` as never);
      }),
    },
    // After "add to a playlist", as in the track menu (trackActions).
    ...(seed
      ? [{ label: t("musicStartRadio"), icon: "radio" as const, onPress: () => void startRadio(player, seed, toast) }]
      : []),
  ];
  return { play, items };
}

/** A list on a phone: its rows leave out the time and an unused heart, so the title gets the room. */
export const useNarrowRows = () => useWindowDimensions().width < 600;

const likeItem = (onPress: () => void): MenuItem => ({ label: t("musicFavourite"), icon: "heartOutline", onPress });

/**
 * A track row (`tr`): number or cover, title and artists, duration, ⋯ menu. Playing: `glow-fill` and an amber title
 * with the eq; focus is the ring, never the same look. `onPress` plays, by the one rule of `rowPress`: with a mouse a
 * double-click or the play button that replaces the number or covers the cover on hover and focus; a tap, Enter or
 * a screen reader at once. One Tab stop per row (the play button is the pointer's shortcut, Enter does the same).
 */
export function TrackRow({
  track,
  n,
  cover = false,
  playing = false,
  onPress,
  menu,
  end,
  extra,
  ownAlbum,
  ownArtist,
  favourite,
  disliked = false,
  onHeart,
  marked = false,
}: {
  track: Track;
  /** The song a shared link names: a quiet fill, and the page opens at it. */
  marked?: boolean;
  /**
   * The heart on the row (answer 23); `onHeart` shows it. On a disliked row it is the dislike, and undoes it. On a
   * phone only a liked or disliked song has it, so the title gets the room; the others like from the ⋯ menu.
   */
  favourite?: boolean;
  onHeart?: () => void;
  /** Shown sand and with words, never hidden (README "Catodi Music"). */
  disliked?: boolean;
  n?: number | null;
  cover?: boolean;
  playing?: boolean;
  onPress: () => void;
  menu?: MenuSection[];
  /** Replaces the duration (the queue's grip), which a phone has no room for. */
  end?: ReactNode;
  /** Extra info (date, plays) after the artists and album; it truncates first. */
  extra?: string;
  /** The album whose page this is: its name is left out of the meta line (`useTrackRows` passes it). */
  ownAlbum?: string;
  /** The artist whose page this is: its name is left out. */
  ownArtist?: string;
}) {
  const [at, setAt] = useState<MenuAt | null>(null);
  const more = useRef<ComponentRef<typeof View>>(null);
  const self = useRef<ComponentRef<typeof View>>(null);
  // shortcut: only the web scrolls to it, as shared links open there; give Scroll a ref once the apps open links.
  useEffect(() => {
    if (marked && isWeb) (self.current as unknown as HTMLElement | null)?.scrollIntoView({ block: "center" });
  }, [marked]);
  const sounding = usePlayer().playing && playing;
  const fine = finePointer();
  const { near, events } = useNear();
  const lit = fine && near && (cover || n != null);
  const lead = cover ? 40 : 24;
  const album = albumLinkOf(track, ownAlbum);
  // On a phone the extra takes its own line, so the artist and album keep the whole first one.
  const narrow = useNarrowRows();
  const names = track.artists.filter((a) => (a.role === "main" || a.role === "featured") && a.artistId !== ownArtist);
  const like = onHeart && narrow && !favourite && !disliked;
  const sections = like && menu ? [...menu.slice(0, 1), { items: [likeItem(onHeart)] }, ...menu.slice(1)] : menu;
  const label = `${track.title}, ${trackArtists(track)}${album ? `, ${album.title}` : ""}${extra ? `, ${extra}` : ""}${disliked ? `, ${t("musicDisliked")}` : ""}, ${clock(track.durationMs)}`;
  return (
    <View ref={self} style={styles.trWrap} {...events}>
      <View style={styles.trBox}>
        <Focusable
          accessibilityRole="button"
          aria-label={label}
          aria-current={playing ? "true" : undefined}
          onPress={(e) => {
            if (rowPress(fine, (e.nativeEvent as unknown as { detail?: number }).detail) === "play") onPress();
          }}
          {...web({
            onContextMenu: menu
              ? (e: { preventDefault: () => void; nativeEvent: { clientX: number; clientY: number } }) => {
                  e.preventDefault();
                  setAt({ x: e.nativeEvent.clientX, y: e.nativeEvent.clientY, from: "pointer" });
                }
              : undefined,
          })}
          style={(s: PressState) => [
            styles.trHit,
            // A single click selects the row (it takes the focus; a double click or Enter plays): shown as pressed.
            {
              backgroundColor: stateFill(playing ? color.glowFill : marked ? color.ink2 : "transparent", color.cream, {
                hovered: s.hovered,
                pressed: s.pressed || (fine && s.focused),
              }),
            },
          ]}
        />
        {/* The artist and album links sit beside the row's button, not in it (a link inside a button is not allowed); the rest lets taps through to the button. */}
        <View style={[styles.tr, extra && narrow && styles.trThree]} pointerEvents="box-none">
          {cover ? (
            <View pointerEvents="none">
              <Cover art={track.art} size={40} title={track.title} round={6} />
            </View>
          ) : n != null ? (
            <Text pointerEvents="none" style={[styles.n, playing && { color: color.amber }, lit && { opacity: 0 }]}>
              {n}
            </Text>
          ) : null}
          <View style={styles.grow} pointerEvents="box-none">
            <Text
              pointerEvents={isWeb ? "none" : undefined}
              onPress={isWeb ? undefined : onPress}
              numberOfLines={1}
              style={[
                disliked ? type.body : type.label,
                playing && { color: color.amber },
                disliked && { color: color.dust },
              ]}
            >
              {track.title}
            </Text>
            {/* One line truncated once at its end (MUS-9: artist and album were cut separately, the artist after a
                few letters): the extra gives way first, then the album, then the artist. Only the artist and album links
                take presses; the rest goes through to the row's button. */}
            {/* Native: a Text with pressable spans answers every touch on its whole line, so a tap beside the links
                must play the row itself (else the lower half of the row was dead on phones). */}
            <Text pointerEvents="box-none" numberOfLines={1} style={type.meta} onPress={isWeb ? undefined : onPress}>
              {names.map((a, i) => (
                <Fragment key={a.artistId}>
                  {i > 0 ? ", " : null}
                  {a.artistId && !isEpisode(track.id) ? (
                    <Text
                      accessibilityRole="link"
                      {...web({ href: `/artist/${a.artistId}` })}
                      onPress={linkPress(`/artist/${a.artistId}`, () => router.push(`/artist/${a.artistId}` as never))}
                    >
                      {a.name}
                    </Text>
                  ) : (
                    a.name
                  )}
                </Fragment>
              ))}
              {album ? (
                <>
                  {names.length ? " · " : null}
                  <Text
                    accessibilityRole="link"
                    {...web({ href: `/album/${album.id}` })}
                    onPress={linkPress(`/album/${album.id}`, () => router.push(`/album/${album.id}` as never))}
                  >
                    {album.title}
                  </Text>
                </>
              ) : null}
              {extra && !narrow ? ` · ${extra}` : null}
              {disliked ? ` · ${t("musicWillSkip")}` : null}
            </Text>
            {extra && narrow ? (
              <Text pointerEvents="none" numberOfLines={1} style={type.meta}>
                {extra}
              </Text>
            ) : null}
          </View>
          {sounding ? (
            <View pointerEvents="none">
              <Eq />
            </View>
          ) : null}
          {end ??
            (narrow ? null : (
              <Text pointerEvents="none" style={[styles.dur]}>
                {clock(track.durationMs)}
              </Text>
            ))}
        </View>
      </View>
      {lit ? (
        <Focusable
          accessibilityRole="button"
          aria-label={t("musicPlayCard", { title: track.title })}
          tabIndex={-1}
          onPress={onPress}
          style={[styles.lead, { width: space[3] + lead + space[2] }]}
        >
          <View style={[styles.leadIcon, { width: lead, height: lead }, cover && styles.leadVeil]}>
            <Icon name="play" size={cover ? 22 : 18} tint={color.cream} />
          </View>
        </Focusable>
      ) : null}
      {onHeart && !like ? (
        // The taste column: the heart, or on a disliked row the dislike itself, which one tap takes back.
        <Focusable
          accessibilityRole="button"
          aria-label={
            disliked
              ? t("musicUndislike", { title: track.title })
              : t(favourite ? "musicHeartOn" : "musicHeart", { title: track.title })
          }
          aria-pressed={disliked || !!favourite}
          onPress={onHeart}
          style={(s: PressState) => [styles.iconBtn, { backgroundColor: stateFill("transparent", color.sand, s) }]}
        >
          <Icon
            name={disliked ? "heartOffActive" : favourite ? "heart" : "heartOutline"}
            tint={disliked ? color.cream : favourite ? color.amber : color.sand}
          />
        </Focusable>
      ) : null}
      {menu ? (
        <View ref={more} collapsable={false}>
          <Focusable
            accessibilityRole="button"
            aria-label={t("musicTrackMore", { title: track.title })}
            onPress={() =>
              more.current?.measureInWindow((x, y, w, h) =>
                setAt({ x: x + w, y: y + h + space[1], up: y, from: "button" }),
              )
            }
            style={(s: PressState) => [styles.iconBtn, { backgroundColor: stateFill("transparent", color.sand, s) }]}
          >
            <Icon name="more" tint={color.sand} />
          </Focusable>
        </View>
      ) : null}
      {sections ? (
        <MenuPopover
          label={t("musicTrackMore", { title: track.title })}
          sections={sections}
          at={at}
          onClose={() => setAt(null)}
        />
      ) : null}
    </View>
  );
}

/** A heading (h2) over a block, with an optional quiet note beside it (`rowhead`). */
export function Head({
  title,
  note,
  level = 2,
  end,
}: {
  title: string;
  note?: string;
  level?: 2 | 3;
  end?: ReactNode;
}) {
  return (
    <View style={styles.head}>
      <Text role="heading" aria-level={level} style={type.t2}>
        {title}
      </Text>
      {note ? <Text style={[type.body, { color: color.dust }]}>{note}</Text> : null}
      <View style={styles.grow} />
      {end}
    </View>
  );
}

export { PlayOnChip as OutputChip } from "./playon.tsx";

const styles = StyleSheet.create({
  cover: { overflow: "hidden", position: "relative", flexShrink: 0 },
  // At the top: the record's quarter circle is at the bottom, in the title's own colour on some grounds.
  missing: { ...StyleSheet.absoluteFill, padding: space[3] },
  playHit: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 9999 },
  initials: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  playBtn: {
    position: "absolute",
    right: space[2],
    bottom: space[2],
    width: 44,
    height: 44,
    borderRadius: 9999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.amber,
  },
  gen: { padding: space[3], gap: space[2] },
  genDot: { position: "absolute", borderRadius: 9999 },
  genKicker: { ...type.overline, fontSize: 11, opacity: 0.8 },
  genTitle: { ...type.t3, fontWeight: "800" },
  eq: { flexDirection: "row", alignItems: "flex-end", gap: 2, height: 14 },
  eqBar: { width: 3, backgroundColor: color.amber, borderRadius: 1 },
  cardLink: { gap: 6, borderRadius: radius.md },
  trWrap: { flexDirection: "row", alignItems: "center", gap: space[1] },
  lead: { position: "absolute", left: 0, top: 0, bottom: 0, paddingLeft: space[3], justifyContent: "center" },
  leadIcon: { alignItems: "center", justifyContent: "center", borderRadius: 6 },
  leadVeil: { backgroundColor: color.veil },
  artistLink: { borderRadius: radius.xs, flexShrink: 1 },
  cardBelow: { marginTop: 6 },
  byline: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: BYLINE_GAP },
  bylineItem: { flexDirection: "row", alignItems: "baseline", maxWidth: "100%", flexShrink: 1 },
  trBox: { flex: 1, minHeight: 56 },
  trHit: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, borderRadius: radius.sm },
  tr: {
    flex: 1,
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[3],
    borderRadius: radius.sm,
  },
  trThree: { paddingVertical: space[1] },
  n: { width: 24, textAlign: "right", fontFamily: mono, fontSize: 13, color: color.dust },
  dur: { fontFamily: mono, fontSize: 13, color: color.sand },
  grow: { flex: 1, minWidth: 0 },
  iconBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 9999 },
  head: { flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: space[3] },
});

type PageScroll = {
  /** Calls `f` at every scroll step; the answer stops it. */
  onScroll(f: () => void): () => void;
  /** Scrolls so that the place `offset` px below the top of `view` is at the page's top. */
  toTop(view: ComponentRef<typeof View> | null, offset: number): void;
};
const PageScrollCtx = createContext<PageScroll | null>(null);
/** The page's scroll, for a list that draws only what is near the screen (longlist.tsx). */
export const usePageScroll = () => useContext(PageScrollCtx);

/**
 * A scrolling page (`mmain`): 24/32 padding on desktop, 16 on phones, sections 32 apart. `over` floats above it and
 * does not scroll (the letter rail on phones).
 */
export function Scroll({ children, width, over }: { children: ReactNode; width: number; over?: ReactNode }) {
  const pad = width < 768 ? space[4] : space[8];
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const main = useRef<ComponentRef<typeof View>>(null);
  const [heard] = useState(() => new Set<() => void>());
  const [page] = useState<PageScroll>(() => ({
    onScroll(f) {
      heard.add(f);
      return () => void heard.delete(f);
    },
    // From the page's own start, never from where it is scrolled to: that is late after the page's height changed.
    toTop: (view, offset) =>
      main.current?.measureInWindow((_x, top) =>
        view?.measureInWindow((_vx, y) =>
          scroller.current?.scrollTo({ y: space[6] + y - top + offset, animated: false }),
        ),
      ),
  }));
  return (
    <View style={pageStyles.fill}>
      <ScrollView
        ref={scroller}
        scrollEventThrottle={16}
        onScroll={() => {
          for (const f of heard) f();
        }}
        // A tap on a result while the keyboard is up acts at once (the default spends it on closing the keyboard).
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: pad, paddingTop: space[6], gap: space[8] }}
      >
        <View ref={main} collapsable={false} role="main" style={pageStyles.main}>
          <PageScrollCtx.Provider value={page}>{children}</PageScrollCtx.Provider>
        </View>
      </ScrollView>
      {over}
      <PlaylistPickerHost />
      <AgainHost />
      <FilesHost />
    </View>
  );
}

/**
 * A sideways row of cards: the Catodi app's row (ui-core ContentRow), so a desktop mouse gets its ← / → arrows on
 * hover (a plain wheel does not scroll sideways, tour M2). The page's own heading names it.
 */
export const Shelf = ({ children, label }: { children: ReactNode; label: string }) => (
  <ContentRow title={label} head={false} bleed={false} arrows={{ back: t("rowBack"), next: t("rowNext") }}>
    {children}
  </ContentRow>
);

/** A heading and a shelf of square cards while they load, in the real ones' shape: the covers land where they wait. */
export const ShelfSkeleton = ({ card }: { card: number }) => (
  <View style={{ gap: 14 }}>
    <Skeleton style={{ height: 28, width: 160, borderRadius: radius.xs }} />
    <View style={{ flexDirection: "row", gap: space[4], overflow: "hidden" }}>
      {Array.from({ length: 6 }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders
        <Skeleton key={i} style={{ width: card, height: card, borderRadius: radius.md }} />
      ))}
    </View>
  </View>
);

const pageStyles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: color.ink0 },
  main: { gap: space[8] },
  failed: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[3] },
  failedText: { color: color.danger, flexShrink: 1 },
});

let radioStarting = false;
/** Starts a radio from a seed: the server picks what fits (music.discover), the player plays it as the context. */
export async function startRadio(
  player: ReturnType<typeof usePlayer>,
  seed: { kind: "track" | "album" | "artist" | "genre"; id: string },
  toast: (s: string) => void,
) {
  // The server reads the whole library for it (seconds on a big one): say so at once, and a second press while it
  // works starts nothing more (tour M26: the first press looked dead, the second started a second radio).
  if (radioStarting) return;
  radioStarting = true;
  toast(t("musicRadioStarting"));
  try {
    const r = await music<{ name: string | null; tracks: unknown[] }>("POST", "/api/v1/me/radio", { seed, count: 25 });
    const tracks = r.tracks as Track[];
    if (tracks.length) player.play(tracks, 0, { kind: "radio", id: seed.id, title: r.name ?? "" });
    else toast(t("musicRadioEmpty"));
  } catch (e) {
    toast(t(errorKey(e)));
  } finally {
    radioStarting = false;
  }
}

/** A detail page while it loads (cover, title, a few rows): skeletons that only show after a beat (no flash). */
export function DetailSkeleton({
  width,
  round = false,
  cover,
  title,
  large = true,
  buttonRows = 1,
}: {
  width: number;
  round?: boolean;
  /** The page's own cover size, title line height and button size, so its head lands where the skeleton was. */
  cover?: number;
  title?: number;
  large?: boolean;
  /** The rows the head's buttons wrap to (an artist's four on a phone: two). */
  buttonRows?: number;
}) {
  const phone = width < 768;
  const side = cover ?? (phone ? 160 : 200);
  const button = { height: large ? sizes.button : sizes.touch, width: 112, borderRadius: radius.pill };
  return (
    <Scroll width={width}>
      <View
        aria-hidden
        style={
          phone
            ? { alignItems: "flex-start", gap: space[4] }
            : { flexDirection: "row", alignItems: "flex-end", gap: space[8] }
        }
      >
        <Skeleton style={{ width: side, height: side, borderRadius: round ? side / 2 : 14 }} />
        <View style={{ gap: 10, flex: phone ? undefined : 1, alignSelf: phone ? "stretch" : undefined }}>
          <Skeleton style={{ width: 120, height: 16, borderRadius: radius.xs }} />
          <Skeleton style={{ width: "60%", height: title ?? (phone ? 34 : 52), borderRadius: radius.xs }} />
          <Skeleton style={{ width: 200, height: 20, borderRadius: radius.xs }} />
          <View style={{ gap: 8, marginTop: space[2] }}>
            {Array.from({ length: buttonRows }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: placeholders
              <View key={i} style={{ flexDirection: "row", gap: 8 }}>
                <Skeleton style={button} />
                <Skeleton style={button} />
              </View>
            ))}
          </View>
        </View>
      </View>
      <View aria-hidden style={{ gap: space[2] }}>
        {Array.from({ length: 6 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders
          <Skeleton key={i} style={{ height: 56, borderRadius: radius.sm }} />
        ))}
      </View>
    </Scroll>
  );
}

/**
 * A load that failed and has nothing to show: what happened, the next step and Retry (busy while it asks again, so a
 * second tap sends nothing). An unreachable server is the dim cat and says it tries again by itself (every query's
 * `retryWhileDown`). `compact`: one line in a page that keeps what it shows, or has more to show.
 */
export function Failed({
  q,
  compact = false,
}: {
  q: { error: unknown; isFetching: boolean; refetch: () => unknown };
  compact?: boolean;
}) {
  const down = passing(q.error);
  const busy = q.isFetching;
  const retry = (
    <Button
      label={busy ? t("musicRetrying") : t("retry")}
      swap={busy ? t("retry") : t("musicRetrying")}
      variant="outline"
      disabled={busy}
      onPress={() => void q.refetch()}
    />
  );
  const what = t(errorKey(q.error));
  if (compact)
    return (
      <View role="alert" style={pageStyles.failed}>
        <Text style={[type.body, pageStyles.failedText]}>{down ? `${what} ${t("musicAutoRetry")}` : what}</Text>
        {retry}
      </View>
    );
  return (
    <Empty
      level={1}
      dim={down}
      title={what}
      body={down ? `${t("serverDownBody")} ${t("musicAutoRetry")}` : undefined}
      action={retry}
    />
  );
}

/**
 * The glyph of a play/pause button: pause while it plays, play while not, and a spinner while the sound is on its way
 * (`buffering`: the stream asked for, the buffer filling, or a speaker that has not shown the tap yet), so a tap
 * answers at once even before there is sound. The spinner waits a beat (no flash on a resume that sounds at once); the
 * box keeps the glyph's size, nothing moves.
 */
export function PlayGlyph({ size = 20, tint }: { size?: number; tint: string }) {
  const p = usePlayer();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!p.buffering) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), 150);
    return () => clearTimeout(timer);
  }, [p.buffering]);
  const glyph = playGlyph({ buffering: slow && p.buffering, playing: p.playing });
  if (glyph === "spinner")
    return (
      <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator size="small" color={tint} />
      </View>
    );
  return <Icon name={glyph} size={size} tint={tint} />;
}

/** A screen's actions one at a time (`oneAtATime`): wrap each with `once`; `busy` greys the buttons meanwhile. */
export function useOnce() {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const once = <A extends unknown[]>(fn: (...a: A) => Promise<unknown>) => oneAtATime(fn, running, setBusy);
  return { busy, once };
}

/** A list while it loads: rows of the list's own height (track rows: 56), shown after a beat (no flash). */
export const ListSkeleton = ({ rows = 6, height = 56 }: { rows?: number; height?: number }) => (
  <View aria-hidden style={{ gap: space[2] }}>
    {Array.from({ length: rows }, (_, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: placeholders
      <Skeleton key={i} style={{ height, borderRadius: radius.sm }} />
    ))}
  </View>
);
