// One of the day's mixes (music.discover), or a playlist ListenBrainz made for the profile: its generated cover, title
// and tracks; play is the amber action.
import { Button, color, space, type } from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { ApiError, type ForYou, type Mix, music, type Track } from "../../src/api";
import { lengthText, type MixLike, madeMix, mixFace } from "../../src/home";
import { lang, t } from "../../src/i18n";
import { usePlayer } from "../../src/player";
import { DetailSkeleton, Failed, GenCover, Scroll, shuffleFrom, TrackRow, useTrackRows } from "../../src/ui";

export default function MixPage() {
  const { mx } = useLocalSearchParams<{ mx: string }>();
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const player = usePlayer();
  const q = useQuery({
    queryKey: ["mix", mx],
    queryFn: async () => {
      if (mx.startsWith("mx_")) return music<Mix & { tracks: Track[] }>("GET", `/api/v1/me/mixes/${mx}`);
      const made = (await music<ForYou>("GET", "/api/v1/me/for-you")).playlists.find((p) => p.id === mx);
      if (!made) throw new ApiError("mix.not-found", 404);
      return madeMix(made);
    },
  });
  const m: (MixLike & { id: string; tracks: Track[] }) | undefined = q.data;
  const row = useTrackRows(m?.tracks ?? []);
  if (!q.data && q.error) return <Failed q={q} />;
  if (!m) return <DetailSkeleton width={width} />;
  const face = mixFace(m, t);
  const names = (m.titleParts.artists ?? []).slice(0, 3).join(", ");
  const why = names ? t("musicMixWhy", { names }) : "";
  const ctx = { kind: "mix" as const, id: m.id, title: face.title };
  return (
    <Scroll width={width}>
      <View style={[styles.head, phone && styles.headPhone]}>
        <GenCover kicker={face.kicker} title={face.title} ground={face.ground} size={phone ? 200 : 232} />
        <View style={styles.facts}>
          <Text style={[type.overline, { color: color.sand }]}>{face.kicker}</Text>
          <Text
            role="heading"
            aria-level={1}
            style={[type.display, { fontSize: phone ? 30 : 48, lineHeight: phone ? 34 : 52 }]}
          >
            {face.title}
          </Text>
          <Text style={type.meta}>
            {[
              t("musicTracks", { n: m.tracks.length }),
              lengthText(
                m.tracks.map((x) => x.durationMs),
                lang(),
              ),
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
          {why ? <Text style={[type.body, { color: color.sand }]}>{why}</Text> : null}
          <View style={styles.buttons}>
            <Button label={t("play")} icon="play" primary large onPress={() => player.play(m.tracks, 0, ctx)} />
            <Button label={t("musicShuffle")} icon="shuffle" large onPress={() => shuffleFrom(player, m.tracks, ctx)} />
          </View>
        </View>
      </View>
      <View>
        {m.tracks.map((tr, i) => (
          <TrackRow
            key={tr.id}
            {...row(tr)}
            cover
            playing={player.current?.id === tr.id}
            onPress={() => player.play(m.tracks, i, ctx)}
          />
        ))}
      </View>
    </Scroll>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "flex-end", gap: space[8] },
  headPhone: { flexDirection: "column", alignItems: "flex-start", gap: space[4] },
  facts: { flex: 1, gap: 10, minWidth: 0, maxWidth: "100%" },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: space[2] },
});
