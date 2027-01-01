// Discover, beside the video app's: new releases of the artists the profile plays, likes and follows, artists it might
// like, albums its most played artists made that the library lacks, and what ListenBrainz made for it. One answer
// (music.discover) from what the server keeps; only ListenBrainz' playlists come on their own, last, so nothing moves.
import { Button, Empty, type } from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type Artist, type ForYou, music } from "../src/api";
import { MixCard, ReleaseShelf, useDiscover } from "../src/discover";
import { madeMix } from "../src/home";
import { t } from "../src/i18n";
import { go, useMayRequest } from "../src/shell";
import { ArtistCard, Failed, Head, LackingArtistCard, Scroll, Shelf, ShelfSkeleton } from "../src/ui";

export default function Discover() {
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const card = phone ? 140 : 164;
  const mayAlbum = useMayRequest("album");
  const q = useDiscover();
  const made = useQuery({ queryKey: ["for-you"], queryFn: () => music<ForYou>("GET", "/api/v1/me/for-you") });
  const playlists = (made.data?.playlists ?? []).filter((p) => p.tracks.length);
  const d = q.data;
  // What nobody here can get is no suggestion; that a favourite artist has something new is news all the same.
  const artists = (d?.artists ?? []).filter((a) => a.artist || mayAlbum);
  const missing = mayAlbum ? (d?.missing ?? []) : [];
  const none = d && !d.releases.length && !artists.length && !missing.length;
  const section = (title: string, children: ReactNode, note?: string) => (
    <View style={styles.section}>
      <Head title={title} note={phone ? undefined : note} />
      {children}
    </View>
  );
  return (
    <Scroll width={width}>
      <View style={styles.head}>
        <Text role="heading" aria-level={1} style={[type.t1, { fontSize: phone ? 26 : 30 }]}>
          {t("musicDiscover")}
        </Text>
        <Button label={t("musicCharts")} icon="pulse" variant="outline" onPress={() => go("/charts")} />
      </View>
      {q.isPending ? (
        <>
          <ShelfSkeleton card={card} />
          <ShelfSkeleton card={card} />
        </>
      ) : null}
      {!d && q.error ? <Failed q={q} /> : null}
      {none ? (
        d.state === "listen" ? (
          <Empty title={t("musicDiscoverListen")} body={t("musicDiscoverListenBody")} />
        ) : (
          <Empty
            title={t("musicDiscoverQuiet")}
            body={t(d.state === "off" ? "musicDiscoverOffBody" : "musicDiscoverQuietBody")}
          />
        )
      ) : null}
      {d?.releases.length
        ? section(
            t("musicNewReleases"),
            <ReleaseShelf label={t("musicNewReleases")} items={d.releases} width={card} />,
            t("musicNewReleasesNote"),
          )
        : null}
      {artists.length
        ? section(
            t("musicDiscoverArtists"),
            <Shelf label={t("musicDiscoverArtists")}>
              {artists.map((a) => {
                const note = t("musicDiscoverLike", { names: a.because.join(", ") });
                return a.artist ? (
                  <ArtistCard key={a.mbid} artist={a.artist as unknown as Artist} width={card} note={note} />
                ) : (
                  <LackingArtistCard key={a.mbid} name={a.name} width={card} note={note} />
                );
              })}
            </Shelf>,
          )
        : null}
      {missing.length
        ? section(
            t("musicDiscoverMissing"),
            <ReleaseShelf label={t("musicDiscoverMissing")} items={missing} width={card} />,
            t("musicDiscoverMissingNote"),
          )
        : null}
      {playlists.length
        ? section(
            t("musicDiscoverMade"),
            <Shelf label={t("musicDiscoverMade")}>
              {playlists.map((p) => (
                <MixCard key={p.id} m={madeMix(p)} width={card} />
              ))}
            </Shelf>,
          )
        : null}
    </Scroll>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 },
  section: { gap: 14 },
});
