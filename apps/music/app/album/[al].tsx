// An album (board DeskAlbum): the cover beside kind and year, title, artists, counts and format; play (the one
// amber action), shuffle, favourite, more; then the tracks by disc. A track plays the album from there.
import { Badge, Button, color, Focusable, linkPress, type MenuAt, MenuPopover, space, type } from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useRef, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { askAgain } from "../../src/again";
import { type AlbumDetail, music } from "../../src/api";
import { askFiles } from "../../src/file-change";
import { lengthText } from "../../src/home";
import { lang, t } from "../../src/i18n";
import { MissingTracks } from "../../src/missing";
import { usePlayer } from "../../src/player";
import { useSession } from "../../src/session";
import { backOr, useMayRequest, useToast } from "../../src/shell";
import { useFavourite } from "../../src/taste";
import {
  ArtistLink,
  Cover,
  DetailSkeleton,
  Failed,
  loaded,
  Scroll,
  shareLink,
  shuffleFrom,
  TrackRow,
  useNarrowRows,
  useTrackRows,
} from "../../src/ui";

const KINDS = {
  album: "musicKindAlbum",
  single: "musicKindSingle",
  ep: "musicKindEp",
  compilation: "musicKindCompilation",
  soundtrack: "musicKindSoundtrack",
  live: "musicKindLive",
  other: "musicKindAlbum",
} as const;

export default function AlbumPage() {
  // `song`: a shared song's link (sharePath) opens its album with the song marked.
  const { al, song } = useLocalSearchParams<{ al: string; song?: string }>();
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const big = width >= 1024;
  const player = usePlayer();
  const toast = useToast();
  const fav = useFavourite("album", al);
  const mayRequest = useMayRequest("album");
  const mayTracks = useMayRequest("track");
  const admin = useSession().me?.role === "admin";
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const more = useRef<ComponentRef<typeof View>>(null);
  const q = useQuery({ queryKey: ["album", al], queryFn: () => music<AlbumDetail>("GET", `/api/v1/albums/${al}`) });
  const a = q.data;
  const row = useTrackRows(a?.tracks ?? [], { albumId: al });
  const narrow = useNarrowRows();
  if (!q.data && q.error) return <Failed q={q} />;
  if (!a)
    return (
      <DetailSkeleton
        width={width}
        cover={phone ? Math.min(width - 2 * space[4], 280) : big ? 232 : 168}
        title={phone ? 34 : 52}
        large={big}
      />
    );

  const ctx = { kind: "album" as const, id: a.id, title: a.title };
  // Play and shuffle are the buttons; the ⋯ keeps the rest (answer 22's list without those two).
  const menu = loaded(player, toast, {
    title: a.title,
    ctx,
    tracks: async () => a.tracks,
    radio: { kind: "album", id: a.id },
  });
  const discs = [...new Set(a.tracks.map((x) => x.discNumber))];
  const first = a.tracks[0];
  const quality = first
    ? `${first.quality.codec.toUpperCase()}${first.quality.lossless && first.quality.bitDepth ? ` ${first.quality.bitDepth}/${Math.round(first.quality.sampleRate / 100) / 10}` : ""}`
    : "";
  const kind = t(KINDS[a.type ?? (a.isCompilation ? "compilation" : "album")]);
  const size = phone ? Math.min(width - 2 * space[4], 280) : big ? 232 : 168;
  // A long classical title filled the whole screen in the big size.
  const small = phone || a.title.length > 48;
  return (
    <Scroll width={width}>
      <View style={[styles.head, phone && styles.headPhone]}>
        <Cover art={a.art} size={size} title={a.title} round={14} />
        <View style={styles.facts}>
          <Text style={[type.overline, { color: color.sand }]}>{[kind, a.year].filter(Boolean).join(" · ")}</Text>
          <Text
            role="heading"
            aria-level={1}
            style={[small ? type.displaySm : type.display, { fontSize: small ? 30 : 48, lineHeight: small ? 34 : 52 }]}
          >
            {a.title}
          </Text>
          <View style={styles.line}>
            {a.artists.length ? (
              a.artists.map((r) => (
                <ArtistLink
                  key={r.artistId}
                  id={r.artistId}
                  name={r.name}
                  style={[type.label, { color: color.cream }]}
                />
              ))
            ) : (
              <Text style={type.label}>{t("musicVarious")}</Text>
            )}
            <Text style={type.meta}>
              · {t("musicTracks", { n: a.trackCount })} · {lengthText([a.durationMs], lang())}
            </Text>
            {quality ? <Badge label={quality} /> : null}
          </View>
          <View style={styles.buttons}>
            <Button label={t("play")} icon="play" primary large={big} onPress={() => player.play(a.tracks, 0, ctx)} />
            <Button
              label={t("musicShuffle")}
              icon="shuffle"
              large={big}
              onPress={() => shuffleFrom(player, a.tracks, ctx)}
            />
            <Button
              label={fav.on ? t("musicFavouriteOn") : t("musicFavourite")}
              icon={fav.on ? "heart" : "heartOutline"}
              iconOnly
              large={big}
              onPress={fav.toggle}
            />
            <View ref={more} collapsable={false}>
              <Button
                label={t("musicMore")}
                icon="more"
                iconOnly
                large={big}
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
      <View>
        <View style={styles.header} aria-hidden>
          <Text style={[type.overline, styles.hn]}>#</Text>
          <Text style={[type.overline, { flex: 1, color: color.dust }]}>{t("musicColTitle")}</Text>
          {narrow ? null : (
            <Text style={[type.overline, { color: color.dust, marginRight: 56 }]}>{t("musicColDuration")}</Text>
          )}
        </View>
        {discs.map((d) => (
          <View key={d}>
            {discs.length > 1 ? <Text style={[type.overline, styles.disc]}>{t("musicDisc", { n: d })}</Text> : null}
            {a.tracks.map((tr, i) =>
              tr.discNumber === d ? (
                <TrackRow
                  key={tr.id}
                  {...row(tr)}
                  n={tr.trackNumber ?? i + 1}
                  marked={tr.id === song}
                  playing={player.current?.id === tr.id}
                  onPress={() => player.play(a.tracks, i, ctx)}
                />
              ) : null,
            )}
          </View>
        ))}
      </View>
      {mayTracks ? <MissingTracks al={a.id} /> : null}
      <Focusable
        accessibilityRole="link"
        aria-label={t("musicCredits")}
        {...({ href: `/credits/${a.id}` } as object)}
        onPress={linkPress(`/credits/${a.id}`, () => router.push(`/credits/${a.id}` as never))}
        style={styles.creditsLink}
      >
        <Text style={[type.label, { color: color.sand }]}>{t("musicCredits")}</Text>
      </Focusable>
      <MenuPopover
        label={t("musicMore")}
        at={menuAt}
        onClose={() => setMenuAt(null)}
        sections={[
          // The track menu's order (trackActions): next, queue · playlist · radio · artist, credits · share.
          { items: menu.items.slice(2, 4) },
          ...menu.items.slice(4).map((item) => ({ items: [item] })),
          {
            items: [
              ...(a.artists[0]
                ? [
                    {
                      label: t("musicGoToArtist"),
                      icon: "user" as const,
                      onPress: () => router.push(`/artist/${a.artists[0]?.artistId}` as never),
                    },
                  ]
                : []),
              {
                label: t("musicCredits"),
                icon: "info" as const,
                onPress: () => router.push(`/credits/${a.id}` as never),
              },
            ],
          },
          {
            items: [
              {
                label: t("musicShare"),
                icon: "share" as const,
                onPress: () => shareLink(`/album/${a.id}`, toast),
              },
            ],
          },
          ...(mayRequest
            ? [
                {
                  items: [
                    {
                      label: t("requestAgain"),
                      icon: "wish" as const,
                      onPress: () =>
                        void askAgain({
                          kind: "album",
                          id: a.id,
                          q: [a.title, ...a.artists.map((r) => r.name)].join(" "),
                        }),
                    },
                  ],
                },
              ]
            : []),
          ...(admin
            ? [
                {
                  items: [
                    {
                      label: t("musicToTrash"),
                      icon: "trash" as const,
                      danger: true,
                      onPress: () =>
                        askFiles({
                          change: { action: "trash", album: a.id },
                          name: a.title,
                          onDone: backOr("/library"),
                        }),
                    },
                  ],
                },
              ]
            : []),
        ]}
      />
    </Scroll>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "flex-end", gap: space[8] },
  headPhone: { flexDirection: "column", alignItems: "flex-start", gap: space[4] },
  facts: { flex: 1, gap: 10, minWidth: 0, maxWidth: "100%" },
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: space[2] },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[3],
    paddingBottom: space[2],
  },
  hn: { width: 24, textAlign: "right", color: color.dust },
  creditsLink: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center", paddingHorizontal: space[3] },
  disc: { color: color.sand, paddingHorizontal: space[3], paddingTop: space[4], paddingBottom: space[2] },
});
