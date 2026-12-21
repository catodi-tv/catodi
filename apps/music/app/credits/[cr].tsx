// Credits (answer 20): who made a song, by role, from the tags; opened from a track's ⋯, the "Credits" line under an
// album's tracks and Now playing's ⋯. An album id shows every song's credits one after the other.
import { color, Focusable, linkPress, space, type } from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type AlbumDetail, music } from "../../src/api";
import { creditGroups, type TrackCredit } from "../../src/credits";
import { t } from "../../src/i18n";
import { DetailSkeleton, Failed, Scroll } from "../../src/ui";

type Song = { id: string; title: string };
type Credits = { trackId: string; credits: TrackCredit[] };

export default function CreditsPage() {
  const { cr, title } = useLocalSearchParams<{ cr: string; title?: string }>();
  const { width } = useWindowDimensions();
  const album = cr.startsWith("al_");
  const q = useQuery({
    queryKey: ["credits", cr],
    queryFn: async (): Promise<{ heading: string; songs: (Song & { credits: TrackCredit[] })[] }> => {
      if (!album) {
        const r = await music<Credits>("GET", `/api/v1/tracks/${cr}/credits`);
        return { heading: title ?? "", songs: [{ id: cr, title: "", credits: r.credits }] };
      }
      const a = await music<AlbumDetail>("GET", `/api/v1/albums/${cr}`);
      const all = await Promise.all(a.tracks.map((x) => music<Credits>("GET", `/api/v1/tracks/${x.id}/credits`)));
      return {
        heading: a.title,
        songs: a.tracks.map((x, i) => ({ id: x.id, title: x.title, credits: all[i]?.credits ?? [] })),
      };
    },
  });
  if (!q.data && q.error) return <Failed q={q} />;
  if (!q.data) return <DetailSkeleton width={width} />;
  return (
    <Scroll width={width}>
      <View style={styles.head}>
        <Text style={[type.overline, { color: color.sand }]}>{t("musicCredits")}</Text>
        <Text role="heading" aria-level={1} style={[type.t1, { fontSize: width < 768 ? 26 : 34 }]}>
          {q.data.heading}
        </Text>
      </View>
      {q.data.songs.map((s) => {
        const groups = creditGroups(s.credits);
        return (
          <View key={s.id} style={styles.song}>
            {s.title ? (
              <Text role="heading" aria-level={2} style={type.t2}>
                {s.title}
              </Text>
            ) : null}
            {groups.length ? (
              groups.map((g) => (
                <View key={g.role} style={styles.group}>
                  <Text style={[type.overline, { color: color.sand }]}>{t(ROLE[g.role])}</Text>
                  <View style={styles.names}>
                    {g.people.map((p) => (
                      <Focusable
                        key={`${p.artistId}:${p.detail ?? ""}`}
                        accessibilityRole="link"
                        aria-label={p.name}
                        {...({ href: `/artist/${p.artistId}` } as object)}
                        onPress={linkPress(`/artist/${p.artistId}`, () =>
                          router.push(`/artist/${p.artistId}` as never),
                        )}
                        style={styles.name}
                      >
                        <Text style={type.label}>{p.name}</Text>
                        {p.detail ? <Text style={type.meta}> · {p.detail}</Text> : null}
                      </Focusable>
                    ))}
                  </View>
                </View>
              ))
            ) : (
              <Text style={type.meta}>{t("musicCreditsNone")}</Text>
            )}
          </View>
        );
      })}
    </Scroll>
  );
}

const ROLE = {
  composer: "musicRoleComposer",
  lyricist: "musicRoleLyricist",
  producer: "musicRoleProducer",
  performer: "musicRolePerformer",
  conductor: "musicRoleConductor",
  arranger: "musicRoleArranger",
  engineer: "musicRoleEngineer",
  mixer: "musicRoleMixer",
  remixer: "musicRoleRemixer",
} as const;

const styles = StyleSheet.create({
  head: { gap: space[2] },
  song: { gap: space[3] },
  group: { gap: space[1] },
  names: { flexDirection: "row", flexWrap: "wrap", columnGap: space[4] },
  name: { flexDirection: "row", alignItems: "center", minHeight: 36 },
});
