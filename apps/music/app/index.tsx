// Music Home (boards Main, PhoneHome, Home1024; README "Home rhythm": each title once). The greeting with the way to
// the favourites, Weiterhören (the albums of the recent listens), the recent songs, the day's mixes
// (music.discover), "Deine Alben" (favourite albums), new releases of followed artists, and the newest albums the
// album shelves above do not already show. Every query runs at once; an empty shelf is left out.
import {
  Button,
  color,
  Empty,
  Focusable,
  linkPress,
  type PressState,
  radius,
  Skeleton,
  size,
  space,
  stateFill,
  type,
} from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type Album, type HistoryEntry, type Mix, music, type Page, type Track } from "../src/api";
import { greeting, homeRows, homeState, mixFace, recentOnce, wrappedSeason } from "../src/home";
import { t } from "../src/i18n";
import { usePlayer } from "../src/player";
import { useSession } from "../src/session";
import { AccountButton, go, useToast } from "../src/shell";
import {
  AlbumCard,
  GenCover,
  Head,
  loaded,
  MusicGlyph,
  Scroll,
  Shelf,
  SquareCard,
  TrackRow,
  useTrackRows,
} from "../src/ui";

/** The album a listen came from, as a card: the history carries its id, title, cover and the song's artists. */
const albumOf = (tr: Track) =>
  ({
    id: tr.albumId,
    title: tr.albumTitle,
    art: tr.art,
    // The album's own artists, so a compilation says "Various artists" as its page does (MUS-5).
    artists: tr.albumArtists,
    year: null,
    isCompilation: !tr.albumArtists.length,
  }) as unknown as Album;

function MixCard({ m, width }: { m: Mix; width: number }) {
  const player = usePlayer();
  const toast = useToast();
  const face = mixFace(m, t);
  const h = loaded(player, toast, {
    title: face.title,
    ctx: { kind: "mix", id: m.id, title: face.title },
    tracks: async () => (await music<Mix & { tracks: Track[] }>("GET", `/api/v1/me/mixes/${m.id}`)).tracks,
  });
  return (
    <SquareCard
      hideTitle
      title={`${face.kicker}: ${face.title}`}
      meta={face.meta || t("musicTracks", { n: m.trackCount })}
      href={`/mix/${m.id}`}
      width={width}
      art={<GenCover kicker={face.kicker} title={face.title} ground={face.ground} size={width} />}
      onPlay={h.play}
      menu={{ label: t("musicCardMore", { title: face.title }), items: h.items }}
    />
  );
}

export default function Home() {
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const { me } = useSession();
  const player = usePlayer();
  const history = useQuery({
    queryKey: ["history"],
    queryFn: () => music<Page<HistoryEntry>>("GET", "/api/v1/me/history", undefined, { limit: 200 }),
  });
  const mixes = useQuery({ queryKey: ["mixes"], queryFn: () => music<{ items: Mix[] }>("GET", "/api/v1/me/mixes") });
  const newest = useQuery({
    queryKey: ["albums", "new"],
    queryFn: () =>
      music<Page<Album>>("GET", "/api/v1/albums", undefined, { sort: "addedAt", order: "desc", limit: 30 }),
  });

  const followed = useQuery({
    queryKey: ["follows", "new"],
    queryFn: () => music<{ items: Album[] }>("GET", "/api/v1/me/follows/new", undefined, { limit: 20 }),
  });
  const liked = useQuery({
    queryKey: ["favourites", "album"],
    queryFn: () => music<Page<Album>>("GET", "/api/v1/me/favourites/album", undefined, { limit: 20 }),
  });
  const years = useQuery({
    queryKey: ["wrapped"],
    queryFn: () => music<{ years: number[] }>("GET", "/api/v1/me/wrapped"),
  });
  const wrapped = wrappedSeason(new Date(), years.data?.years ?? []);
  const played = (history.data?.items ?? []).map((h) => h.track as unknown as Track);
  const recent = recentOnce(played.map(albumOf), 20);
  const songs = recentOnce(played, phone ? 4 : 6);
  const songRow = useTrackRows(songs);
  const rows = homeRows(recent, liked.data?.items ?? [], newest.data?.items ?? [], 20);
  const cover = phone ? 140 : 164;
  const loading = history.isPending || newest.isPending;
  const state = homeState(loading, history.isError || newest.isError, !!(rows.recent.length || rows.fresh.length));
  const empty = state === "empty" || state === "down";

  return (
    <Scroll width={width}>
      {/* The phone's avatar (in once the session is) is taller than the greeting: its height is held from the start. */}
      <View style={[styles.hello, phone && { minHeight: size.touch }]}>
        {phone ? <MusicGlyph height={28} /> : null}
        <Text role="heading" aria-level={1} style={[type.t1, styles.grow, { fontSize: phone ? 26 : 30 }]}>
          {t(greeting(new Date().getHours()), { name: me?.person.name ?? "" })}
        </Text>
        {phone ? <AccountButton /> : null}
      </View>
      {state === "down" ? (
        <Empty
          dim
          title={t("serverDown")}
          body={t("serverDownBody")}
          action={
            <Button
              label={t("retry")}
              variant="outline"
              onPress={() => {
                history.refetch();
                newest.refetch();
              }}
            />
          }
        />
      ) : state === "empty" ? (
        <Empty title={t("musicEmptyTitle")} body={t("musicEmptyBody")} />
      ) : null}
      {/* Favourites one tap away (owner, 12 Dec 2026): the songs and the albums tab of the same page. */}
      <View style={styles.yours}>
        <Button label={t("musicLikedSongs")} icon="heart" variant="outline" onPress={() => go("/liked")} />
        <Button label={t("musicLikedAlbums")} icon="heart" variant="outline" onPress={() => go("/liked?tab=albums")} />
      </View>
      {loading ? (
        // The "Jump back in" shelf's shape, its heading included, so the covers land where they wait.
        <View style={styles.section}>
          <Skeleton style={{ height: 28, width: 160, borderRadius: radius.xs }} />
          <View style={[styles.row, { overflow: "hidden" }]}>
            {Array.from({ length: 6 }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: placeholders
              <Skeleton key={i} style={{ width: cover, height: cover, borderRadius: radius.md }} />
            ))}
          </View>
        </View>
      ) : rows.recent.length ? (
        <View style={styles.section}>
          <Head title={t("musicContinue")} />
          <Shelf label={t("musicContinue")}>
            {rows.recent.map((a) => (
              <AlbumCard key={a.id} album={a} width={cover} />
            ))}
          </Shelf>
        </View>
      ) : null}
      {songs.length ? (
        <View style={styles.section}>
          <Head
            title={t("musicRecentlyPlayed")}
            end={<Button label={t("homeSeeAll")} variant="ghost" onPress={() => go("/history")} />}
          />
          <View>
            {songs.map((tr, i) => (
              <TrackRow
                key={tr.id}
                {...songRow(tr)}
                cover
                playing={player.current?.id === tr.id}
                onPress={() => player.play(songs, i, { kind: "tracks", id: null, title: t("musicRecentlyPlayed") })}
              />
            ))}
          </View>
        </View>
      ) : null}
      {wrapped ? (
        <Focusable
          accessibilityRole="link"
          aria-label={`${t("musicWrappedCard")}. ${t("musicWrappedCardBody", { year: wrapped })}`}
          {...({ href: "/wrapped" } as object)}
          onPress={linkPress("/wrapped", () => router.push("/wrapped" as never))}
          style={(s: PressState) => [styles.wrapped, { backgroundColor: stateFill(color.amber, color.onAmber, s) }]}
        >
          <Text style={[type.t2, { color: color.onAmber }]}>{t("musicWrappedCard")}</Text>
          <Text style={[type.body, { color: color.onAmber }]}>{t("musicWrappedCardBody", { year: wrapped })}</Text>
        </Focusable>
      ) : null}
      {mixes.data?.items.length ? (
        <View style={styles.section}>
          <Head title={t("musicMadeForYou")} note={t("musicMadeForYouNote")} />
          <Shelf label={t("musicMadeForYou")}>
            {mixes.data.items.map((m) => (
              <MixCard key={m.id} m={m} width={cover} />
            ))}
          </Shelf>
        </View>
      ) : !loading && !empty ? (
        <View style={styles.section}>
          <Head title={t("musicMadeForYou")} />
          <Text style={type.meta}>{t("musicNoMixes")}</Text>
        </View>
      ) : null}
      {rows.favourites.length ? (
        <View style={styles.section}>
          <Head
            title={t("musicLikedAlbums")}
            end={<Button label={t("homeSeeAll")} variant="ghost" onPress={() => go("/liked?tab=albums")} />}
          />
          <Shelf label={t("musicLikedAlbums")}>
            {rows.favourites.map((a) => (
              <AlbumCard key={a.id} album={a} width={cover} />
            ))}
          </Shelf>
        </View>
      ) : null}
      {followed.data?.items.length ? (
        <View style={styles.section}>
          <Head title={t("musicNewReleases")} note={t("musicNewReleasesNote")} />
          <Shelf label={t("musicNewReleases")}>
            {followed.data.items.map((a) => (
              <AlbumCard key={a.id} album={a} width={cover} />
            ))}
          </Shelf>
        </View>
      ) : null}
      {rows.fresh.length ? (
        <View style={styles.section}>
          <Head title={t("musicNewInLibrary")} note={t("musicNewNote")} />
          <Shelf label={t("musicNewInLibrary")}>
            {rows.fresh.map((a) => (
              <AlbumCard key={a.id} album={a} width={cover} />
            ))}
          </Shelf>
        </View>
      ) : null}
    </Scroll>
  );
}

const styles = StyleSheet.create({
  section: { gap: 14 },
  hello: { flexDirection: "row", alignItems: "center", gap: 10 },
  yours: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  row: { flexDirection: "row", gap: space[4] },
  wrapped: { gap: space[1], padding: space[5], borderRadius: radius.md },
  grow: { flex: 1, minWidth: 0, paddingRight: space[2] },
});
