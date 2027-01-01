// An artist (board DeskArtist, answers 18, 19): the round photo (a Commons photo with its credit; without one a 2x2
// of the album covers, else initials) beside the name, fan art or the
// photo blurred and dimmed behind; Abspielen (Beliebt, then the artist's radio), Folgen, ⋯; Beliebt from what was
// played here; the releases by type as grids, then the albums they appear on.
import { Button, color, decorative, type MenuAt, MenuPopover, radius, space, type } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { type ComponentRef, useRef, useState } from "react";
import { Image, Linking, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type Artist, type ArtistDetail, artUrl, errorKey, music, type Track } from "../../src/api";
import { releaseGroups } from "../../src/browse";
import { t } from "../../src/i18n";
import { MissingAlbumCard, useMissingAlbums } from "../../src/missing";
import { usePlayer } from "../../src/player";
import { Mosaic } from "../../src/playlistcover";
import { NewAlbums } from "../../src/requests";
import { useMayRequest, useToast } from "../../src/shell";
import { useFavourite } from "../../src/taste";
import {
  AlbumCard,
  ArtistCard,
  artistSource,
  DetailSkeleton,
  Failed,
  Head,
  LackingArtistCard,
  loaded,
  Scroll,
  Shelf,
  startRadio,
  TrackRow,
  useOnce,
  useTrackRows,
} from "../../src/ui";

/** The page's one answer: the artist with its discography, Beliebt and whether the profile follows. */
type Screen = { artist: ArtistDetail; popular: Track[]; following: boolean };

export default function ArtistPage() {
  const { ar } = useLocalSearchParams<{ ar: string }>();
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const player = usePlayer();
  const toast = useToast();
  const fav = useFavourite("artist", ar);
  const qc = useQueryClient();
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const more = useRef<ComponentRef<typeof View>>(null);
  const { once } = useOnce();
  // One screen, one answer: the first paint has everything, so nothing moves when a part comes later.
  const key = ["artist", ar, "screen"];
  const q = useQuery({ queryKey: key, queryFn: () => music<Screen>("GET", `/api/v1/me/artists/${ar}/screen`) });
  const mayAlbum = useMayRequest("album");
  const missing = useMissingAlbums(ar, mayAlbum);
  // Who the same people listen to: the last shelf, so nothing above it moves when it comes.
  const alike = useQuery({
    queryKey: ["artist", ar, "similar"],
    queryFn: () =>
      music<{ artists: Artist[]; missing: { mbid: string; name: string }[] }>(
        "GET",
        `/api/v1/me/artists/${ar}/similar`,
      ),
    staleTime: 3_600_000,
  }).data;
  const lacking = mayAlbum ? (alike?.missing ?? []) : [];
  const popular = q.data?.popular ?? [];
  const row = useTrackRows(popular, { artistId: ar });
  if (!q.data && q.error) return <Failed q={q} />;
  if (!q.data) return <DetailSkeleton width={width} round title={phone ? 38 : 60} buttonRows={phone ? 2 : 1} />;
  const a = q.data.artist;
  const following = q.data.following;
  // The button flips at once; a refusal puts it back and says why.
  const toggleFollow = once(async () => {
    const flip = (on: boolean) => qc.setQueryData<Screen>(key, (d) => (d ? { ...d, following: on } : d));
    flip(!following);
    try {
      await music(following ? "DELETE" : "PUT", `/api/v1/me/follows/${a.id}`);
      if (!following) toast(t("musicFollowedToast", { name: a.name }));
      qc.invalidateQueries({ queryKey: ["follows"] });
      qc.invalidateQueries({ queryKey: ["discover"] });
    } catch (e) {
      flip(following);
      toast(t(errorKey(e)));
    }
  });
  const ctx = { kind: "artist" as const, id: a.id, title: a.name };
  const menu = loaded(player, toast, artistSource(a));
  const groups = releaseGroups(a.albums);
  const releases = [
    [t("musicAlbums"), groups.albums],
    [t("musicSinglesEps"), groups.singles],
    [t("musicKindLive"), groups.live],
    [t("musicMoreReleases"), groups.more],
  ] as const;
  const wide = width >= 1200;
  const card = phone ? 140 : wide ? 150 : 176;
  const backdrop = artUrl(a.art, 1280);
  const photoSize = phone ? 160 : 200;
  // A Commons photo shows its author and licence, linked to its page (the licence asks for it).
  const credit = a.photo?.credit;
  return (
    <Scroll width={width}>
      <View style={[styles.head, phone && styles.headPhone]}>
        {backdrop ? (
          <Image
            source={{ uri: backdrop }}
            {...decorative}
            style={[styles.backdrop, { filter: "blur(48px) brightness(0.45)" } as object]}
          />
        ) : null}
        <View style={{ width: photoSize, gap: space[2] }}>
          <Mosaic
            arts={a.photo ? [a.art].flatMap((x) => x ?? []) : a.albums.flatMap((al) => al.art ?? []).slice(0, 4)}
            size={photoSize}
            title={a.name}
            round={photoSize / 2}
            initials
          />
          {credit ? (
            <Text
              role="link"
              aria-label={t("musicPhotoCreditHint")}
              onPress={() => Linking.openURL(credit.url)}
              numberOfLines={2}
              style={[type.meta, { fontSize: 11, lineHeight: 14 }]}
            >
              {t("musicPhotoCredit", {
                credit: [credit.author, credit.license].filter(Boolean).join(", ") || "Wikimedia Commons",
              })}
            </Text>
          ) : null}
        </View>
        <View style={styles.facts}>
          <Text style={[type.overline, { color: color.sand }]}>{t("musicArtistKicker")}</Text>
          <Text
            role="heading"
            aria-level={1}
            style={[type.display, { fontSize: phone ? 34 : 56, lineHeight: phone ? 38 : 60 }]}
          >
            {a.name}
          </Text>
          <Text style={type.meta}>
            {t("musicAlbumsCount", { n: a.albumCount })} · {t("musicTracks", { n: a.trackCount })}
          </Text>
          <View style={styles.buttons}>
            <Button label={t("musicPlayShort")} icon="play" primary large onPress={menu.play} />
            <Button
              label={t("musicStartRadio")}
              icon="radio"
              large
              onPress={() => startRadio(player, { kind: "artist", id: a.id }, toast)}
            />
            <Button
              label={following ? t("musicFollowing") : t("musicFollow")}
              swap={following ? t("musicFollow") : t("musicFollowing")}
              icon={following ? "check" : "plus"}
              large
              onPress={toggleFollow}
            />
            <View ref={more} collapsable={false}>
              <Button
                label={t("musicCardMore", { title: a.name })}
                icon="more"
                iconOnly
                large
                onPress={() =>
                  more.current?.measureInWindow((x, y, w, h) =>
                    setMenuAt({ x: x + w, y: y + h + 4, up: y, from: "button" }),
                  )
                }
              />
            </View>
          </View>
        </View>
      </View>
      <NewAlbums ar={a.id} name={a.name} />
      <View style={[styles.body, wide && styles.bodyWide]}>
        {popular.length ? (
          <View style={[styles.section, wide && { flex: 1, minWidth: 0 }]}>
            <Head title={t("musicPopular")} note={t("musicPopularNote")} />
            <View>
              {popular.map((tr, i) => (
                <TrackRow
                  key={tr.id}
                  {...row(tr)}
                  n={i + 1}
                  playing={player.current?.id === tr.id}
                  onPress={() => player.play(popular, i, ctx)}
                />
              ))}
            </View>
          </View>
        ) : null}
        {a.albums.length || missing.length ? (
          <View style={[styles.releases, wide && { flex: 1, minWidth: 0 }]}>
            {releases.map(([title, albums]) =>
              albums.length || (albums === groups.albums && missing.length) ? (
                <View key={title} style={styles.section}>
                  <Head title={title} />
                  <View style={styles.grid}>
                    {albums.map((al) => (
                      <AlbumCard key={al.id} album={al} width={card} ownArtist={a.id} />
                    ))}
                    {/* MusicBrainz names the studio albums the library lacks. */}
                    {albums === groups.albums
                      ? missing.map((m) => <MissingAlbumCard key={m.subject} album={m} width={card} />)
                      : null}
                  </View>
                </View>
              ) : null,
            )}
          </View>
        ) : null}
      </View>
      {a.appearsOn.length ? (
        <View style={styles.section}>
          <Head title={t("musicAppearsOn")} />
          <Shelf label={t("musicAppearsOn")}>
            {a.appearsOn.map((al) => (
              <AlbumCard key={al.id} album={al} width={card} />
            ))}
          </Shelf>
        </View>
      ) : null}
      {alike?.artists.length || lacking.length ? (
        <View style={styles.section}>
          <Head title={t("musicSimilarArtists")} />
          <Shelf label={t("musicSimilarArtists")}>
            {alike?.artists.map((x) => (
              <ArtistCard key={x.id} artist={x} width={card} />
            ))}
            {lacking.map((x) => (
              <LackingArtistCard key={x.mbid} name={x.name} width={card} />
            ))}
          </Shelf>
        </View>
      ) : null}
      <MenuPopover
        label={t("musicCardMore", { title: a.name })}
        at={menuAt}
        onClose={() => setMenuAt(null)}
        sections={[
          { items: menu.items.slice(1) },
          {
            items: [
              {
                label: fav.on ? t("musicFavouriteOn") : t("musicFavourite"),
                icon: fav.on ? ("heart" as const) : ("heartOutline" as const),
                onPress: fav.toggle,
              },
            ],
          },
        ]}
      />
    </Scroll>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "flex-end", gap: space[8], position: "relative", borderRadius: radius.md },
  headPhone: { flexDirection: "column", alignItems: "flex-start", gap: space[4] },
  backdrop: {
    position: "absolute",
    left: -space[8],
    right: -space[8],
    top: -space[6],
    bottom: -space[2],
    opacity: 0.55,
  },
  facts: { flex: 1, gap: 10, minWidth: 0, maxWidth: "100%" },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: space[2] },
  section: { gap: 14 },
  releases: { gap: space[8] },
  body: { gap: space[8] },
  bodyWide: { flexDirection: "row", alignItems: "flex-start" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space[4] },
});
