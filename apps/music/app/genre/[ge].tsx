// A genre (MUSIC-36, owner 1 Dec 2026): what the Library's genre tile opens instead of replacing the queue. The name
// and counts; Play (the genre's radio) and Shuffle (its songs); its most played songs here, its artists and its albums
// (60 at a time). Laid out as the artist page (board DeskArtist) without the photo.
import { Button, color, space, type } from "@catodi/ui-core";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type Album, type Artist, errorKey, music, type Page, type Track } from "../../src/api";
import { t } from "../../src/i18n";
import { usePlayer } from "../../src/player";
import { useToast } from "../../src/shell";
import {
  AlbumCard,
  ArtistCard,
  DetailSkeleton,
  Failed,
  Head,
  Scroll,
  Shelf,
  shuffleFrom,
  startRadio,
  TrackRow,
  useTrackRows,
} from "../../src/ui";

type Genre = { id: string; name: string; albumCount: number; trackCount: number };
type Screen = { genre: Genre; popular: Track[]; artists: Artist[] };

export default function GenrePage() {
  const { ge } = useLocalSearchParams<{ ge: string }>();
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const player = usePlayer();
  const toast = useToast();
  const q = useQuery({
    queryKey: ["genre", ge],
    queryFn: () => music<Screen>("GET", `/api/v1/me/genres/${ge}/screen`),
  });
  const albums = useInfiniteQuery({
    queryKey: ["genre", ge, "albums"],
    initialPageParam: "",
    getNextPageParam: (p: Page<Album>) => p.nextCursor ?? undefined,
    queryFn: ({ pageParam }) =>
      music<Page<Album>>("GET", "/api/v1/albums", undefined, {
        genre: ge,
        sort: "artist",
        order: "asc",
        limit: 60,
        cursor: pageParam || undefined,
      }),
  });
  const popular = q.data?.popular ?? [];
  const row = useTrackRows(popular);
  if (!q.data && q.error) return <Failed q={q} />;
  if (!q.data) return <DetailSkeleton width={width} title={phone ? 38 : 60} />;
  const g = q.data.genre;
  const ctx = { kind: "tracks" as const, id: null, title: g.name };
  const shuffle = async () => {
    try {
      const all = await music<Page<Track>>("GET", "/api/v1/tracks", undefined, { genre: g.id, limit: 200 });
      if (all.items.length) shuffleFrom(player, all.items, ctx);
    } catch (e) {
      toast(t(errorKey(e)));
    }
  };
  const wide = width >= 1200;
  const card = phone ? 140 : wide ? 150 : 176;
  const list = albums.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Scroll width={width}>
      <View style={styles.facts}>
        <Text style={[type.overline, { color: color.sand }]}>{t("musicGenreKicker")}</Text>
        <Text
          role="heading"
          aria-level={1}
          style={[type.display, { fontSize: phone ? 34 : 56, lineHeight: phone ? 38 : 60 }]}
        >
          {g.name}
        </Text>
        <Text style={type.meta}>
          {t("musicAlbumsCount", { n: g.albumCount })} · {t("musicTracks", { n: g.trackCount })}
        </Text>
        <View style={styles.buttons}>
          <Button
            label={t("musicPlayShort")}
            icon="play"
            primary
            large
            onPress={() => startRadio(player, { kind: "genre", id: g.id }, toast)}
          />
          <Button label={t("musicShuffle")} icon="shuffle" large onPress={shuffle} />
        </View>
      </View>
      {popular.length ? (
        <View style={styles.section}>
          <Head title={t("musicPopular")} note={t("musicPopularNote")} />
          <View>
            {popular.map((tr, i) => (
              <TrackRow
                key={tr.id}
                {...row(tr)}
                cover
                playing={player.current?.id === tr.id}
                onPress={() => player.play(popular, i, ctx)}
              />
            ))}
          </View>
        </View>
      ) : null}
      {q.data.artists.length ? (
        <View style={styles.section}>
          <Head title={t("musicArtists")} />
          <Shelf label={t("musicArtists")}>
            {q.data.artists.map((a) => (
              <ArtistCard key={a.id} artist={a} width={card} />
            ))}
          </Shelf>
        </View>
      ) : null}
      {list.length ? (
        <View style={styles.section}>
          <Head title={t("musicAlbums")} />
          <View style={styles.grid}>
            {list.map((al) => (
              <AlbumCard key={al.id} album={al} width={card} />
            ))}
          </View>
          {albums.hasNextPage ? (
            <Button
              label={t("musicShowMore")}
              variant="outline"
              onPress={() => albums.fetchNextPage()}
              disabled={albums.isFetchingNextPage}
            />
          ) : null}
        </View>
      ) : null}
    </Scroll>
  );
}

const styles = StyleSheet.create({
  facts: { gap: 10 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: space[2] },
  section: { gap: 14 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space[4] },
});
