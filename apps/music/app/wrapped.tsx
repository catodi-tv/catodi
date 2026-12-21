// Your year in music (board PhoneWrapped, answer 30). Phone: a six-page story (hours, per month, number-one artist,
// top 5, newly discovered, one card with "save as playlist"). Desktop and tablet: the same sections on one scrolling
// page. "Dein Jahr in Musik" (?view=year) holds the year picker and the full top songs list behind the story.
import { Button, Choice, color, Empty, Focusable, Icon, radius, space, type } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { type ReactElement, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type Art, errorKey, music, type Track } from "../src/api";
import { lang, t } from "../src/i18n";
import { usePlayer } from "../src/player";
import { useToast } from "../src/shell";
import { Cover, Failed, Scroll, TrackRow, trackMenu, useOnce } from "../src/ui";
import { barKinds, hm, listenTime, monthBars, playlistItems, STORY, storyStep, type Wrapped } from "../src/wrapped";

type Top = Wrapped["topArtists"][number];
const nameOf = (x: Top) => String((x.card as { name?: unknown }).name ?? "");
const artOf = (x: Top) => ((x.card as { art?: Art | null }).art ?? null) as Art | null;

export default function WrappedPage() {
  const { width } = useWindowDimensions();
  const { view } = useLocalSearchParams<{ view?: string }>();
  const player = usePlayer();
  const toast = useToast();
  const qc = useQueryClient();
  const years = useQuery({
    queryKey: ["wrapped"],
    queryFn: () => music<{ years: number[] }>("GET", "/api/v1/me/wrapped"),
  });
  const [picked, setPicked] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const { busy, once } = useOnce();
  const year = picked ?? years.data?.years[0] ?? null;
  const w = useQuery({
    queryKey: ["wrapped", year],
    enabled: year !== null,
    queryFn: () => music<Wrapped>("GET", `/api/v1/me/wrapped/${year}`),
  });
  if (!years.data && years.error)
    return (
      <Scroll width={width}>
        <Failed q={years} />
      </Scroll>
    );
  const none = years.data && !years.data.years.length ? t("musicWrappedNone") : null;
  if (none)
    return (
      <Scroll width={width}>
        <Empty level={1} title={t("musicWrapped")} body={none} />
      </Scroll>
    );
  const d = w.data;
  const phone = width < 768;
  const yearPage = view === "year";
  const n = (x: number) => x.toLocaleString(lang());
  const letters = Array.from({ length: 12 }, (_, i) =>
    new Date(2026, i, 1).toLocaleDateString(lang(), { month: "narrow" }),
  );
  const tracks = (d?.topTracks ?? []).map((x) => x.card as unknown as Track);
  const playTracks = (from: number, list: Track[], title: string) =>
    player.play(list, from, { kind: "tracks", id: null, title });
  const savePlaylist = once(async () => {
    if (!d) return;
    const name = t("musicWrappedTitle", { year: d.year });
    try {
      await music("POST", "/api/v1/me/playlists", { name, items: playlistItems(d.year, d.topTracks) });
      qc.invalidateQueries({ queryKey: ["playlists"] });
      toast(t("musicWrappedSaved", { name }));
    } catch (e) {
      toast(t(errorKey(e)));
    }
  });
  const picker =
    (years.data?.years.length ?? 0) > 1 ? (
      <Choice
        label={t("musicYear")}
        value={year ?? 0}
        onChange={(y) => {
          setPicked(y);
          setPage(0);
        }}
        options={(years.data?.years ?? []).map((y) => ({ value: y, label: String(y) }))}
      />
    ) : null;

  if (!d) return <Scroll width={width}>{picker}</Scroll>;

  // --- The sections: the story shows one at a time, the wide page all of them.
  const top = d.topArtists[0];
  const spent = (ms: number) => {
    const x = listenTime(ms);
    return "h" in x ? t("musicHours", { n: n(x.h) }) : t("musicMinutes", { n: x.min });
  };
  // "Your top 5" with two songs said top 5 and showed 2 (tour M1): the heading counts what is there.
  const topN = t("musicTopFive", { n: Math.min(5, tracks.length) });
  const byTop = top ? tracks.filter((tr) => tr.artists.some((a) => a.artistId === top.card.id)) : [];
  const day = d.topDay ? hm(d.topDay.listenedMs) : null;
  const sections: Record<(typeof STORY)[number], () => ReactElement> = {
    year: () => (
      <View style={styles.hero}>
        <Text role="heading" aria-level={1} style={[type.t1, { fontSize: phone ? 26 : 34 }]}>
          {t("musicWrappedTitle", { year: d.year })}
        </Text>
        <Text style={[type.display, styles.big]}>{spent(d.listenedMs)}</Text>
        <Text style={type.bodyLg}>
          {t("musicWrappedHeard", {
            songs: t("musicWrappedSongs", { n: d.tracks }),
            artists: t("musicWrappedArtists", { n: d.artists }),
          })}
        </Text>
      </View>
    ),
    months: () => (
      <View style={styles.card}>
        <Text role="heading" aria-level={2} style={[type.overline, { color: color.sand }]}>
          {t("musicPerMonth")}
        </Text>
        <View style={styles.bars} aria-hidden>
          {monthBars(d.months).map((part, i) => (
            <View key={letters[i] ?? i} style={styles.barCol}>
              <View style={styles.barTrack}>
                <View
                  style={[
                    styles.bar,
                    { height: `${Math.max(2, part * 100)}%` },
                    barKinds(d.months, d.peakMonth)[i] === "plain" && { backgroundColor: color.line },
                  ]}
                />
              </View>
              <Text style={[type.caption, { color: color.dust }]}>{letters[i]}</Text>
            </View>
          ))}
        </View>
        {d.peakMonth !== null ? (
          <Text style={type.body}>
            {t("musicPeakMonth", {
              month: new Date(2026, d.peakMonth, 1).toLocaleDateString(lang(), { month: "long" }),
            })}
          </Text>
        ) : null}
        {d.topDay && day ? (
          <Text style={type.body}>
            {t("musicTopDay", {
              date: new Date(d.topDay.date).toLocaleDateString(lang(), { day: "numeric", month: "long" }),
              time: day.h ? t("musicHoursMinutes", { h: day.h, min: day.min }) : t("musicMinutes", { n: day.min }),
            })}
          </Text>
        ) : null}
      </View>
    ),
    artist: () =>
      top ? (
        <View style={[styles.card, styles.artist]}>
          <Cover art={artOf(top)} size={phone ? 160 : 200} title={nameOf(top)} round={phone ? 80 : 100} />
          <View style={{ gap: space[1] }}>
            <Text style={[type.overline, { color: color.sand }]}>{t("musicTopArtist")}</Text>
            <Text style={type.t2}>{nameOf(top)}</Text>
            <Text style={type.meta}>{t("musicPlayedTimes", { n: top.plays })}</Text>
            <View style={styles.buttons}>
              {byTop.length ? (
                <Button label={t("play")} primary onPress={() => playTracks(0, byTop, nameOf(top))} />
              ) : null}
              <Button
                label={t("musicGoToArtist")}
                variant="outline"
                onPress={() => router.push(`/artist/${top.card.id}` as never)}
              />
            </View>
          </View>
        </View>
      ) : (
        <View />
      ),
    top5: () => (
      <View>
        <Text role="heading" aria-level={2} style={type.t3}>
          {topN}
        </Text>
        {tracks.slice(0, 5).map((tr, i) => (
          <TrackRow
            key={tr.id}
            n={i + 1}
            track={tr}
            playing={player.current?.id === tr.id}
            onPress={() => playTracks(i, tracks.slice(0, 5), topN)}
            menu={trackMenu(tr, player, toast)}
          />
        ))}
      </View>
    ),
    discovered: () => (
      <View style={{ gap: space[2] }}>
        <Text role="heading" aria-level={2} style={type.t3}>
          {t("musicNewArtists")}
        </Text>
        <View style={styles.found}>
          {d.newArtists.slice(0, 6).map((a) => (
            <View key={a.card.id} style={styles.foundOne}>
              <Cover art={artOf(a)} size={72} title={nameOf(a)} round={36} />
              <Text style={[type.meta, { color: color.cream }]} numberOfLines={2}>
                {nameOf(a)}
              </Text>
            </View>
          ))}
        </View>
      </View>
    ),
    card: () => (
      <View style={[styles.card, styles.share]}>
        <Text style={[type.overline, { color: color.sand }]}>{t("musicWrappedOneCard")}</Text>
        <Text style={[type.display, styles.big]}>{spent(d.listenedMs)}</Text>
        <Text style={type.body}>{[top ? nameOf(top) : null, tracks[0]?.title].filter(Boolean).join(" · ")}</Text>
        <Text style={type.meta}>{t("musicWrappedCardNote")}</Text>
        <View style={styles.buttons}>
          <Button label={t("musicSaveAsPlaylist")} primary disabled={busy} onPress={savePlaylist} />
          <Button
            label={t("musicWrappedAllSongs")}
            variant="outline"
            onPress={() => router.setParams({ view: "year" })}
          />
        </View>
      </View>
    ),
  };

  // --- The "Dein Jahr in Musik" page: the year picker and the full top songs.
  if (yearPage)
    return (
      <Scroll width={width}>
        <Text role="heading" aria-level={1} style={[type.t1, { fontSize: phone ? 26 : 34 }]}>
          {t("musicWrappedYearPage")}
        </Text>
        {picker}
        <View>
          <Text role="heading" aria-level={2} style={type.t3}>
            {t("musicTopSongs")}
          </Text>
          {tracks.map((tr, i) => (
            <TrackRow
              key={tr.id}
              n={i + 1}
              track={tr}
              playing={player.current?.id === tr.id}
              onPress={() => playTracks(i, tracks, t("musicTopSongs"))}
              menu={trackMenu(tr, player, toast)}
            />
          ))}
        </View>
        <View style={styles.buttons}>
          <Button label={t("musicWrapped")} variant="outline" onPress={() => router.setParams({ view: undefined })} />
        </View>
      </Scroll>
    );

  if (!phone)
    return (
      <Scroll width={width}>
        {picker}
        {STORY.map((s) => (
          <View key={s}>{sections[s]()}</View>
        ))}
      </Scroll>
    );

  // --- The phone story.
  return (
    <View style={styles.story}>
      <View style={styles.dashes}>
        {STORY.map((s, i) => (
          <Focusable
            key={s}
            accessibilityRole="button"
            aria-label={t("musicWrappedPage", { n: i + 1, total: STORY.length })}
            onPress={() => setPage(i)}
            style={styles.dashHit}
          >
            <View style={[styles.dash, i <= page && { backgroundColor: color.amber }]} />
          </Focusable>
        ))}
        <Focusable
          accessibilityRole="button"
          aria-label={t("musicWrappedClose")}
          onPress={() => router.setParams({ view: "year" })}
          style={styles.close}
        >
          <Icon name="close" tint={color.cream} />
        </Focusable>
      </View>
      <View style={styles.page}>{sections[STORY[page] ?? "year"]()}</View>
      {page < STORY.length - 1 ? (
        <View style={styles.next}>
          <Button label={t("musicWrappedNext")} primary onPress={() => setPage((p) => storyStep(p, 1))} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { gap: space[2] },
  big: { fontSize: 56, lineHeight: 60, color: color.amber },
  card: { gap: space[3], padding: space[4], borderRadius: radius.md, backgroundColor: color.ink2, maxWidth: 640 },
  artist: { alignItems: "center" },
  share: { borderWidth: 1, borderColor: color.amber },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  bars: { flexDirection: "row", gap: 6, height: 120 },
  barCol: { flex: 1, alignItems: "center", gap: 4 },
  barTrack: { flex: 1, width: "100%", justifyContent: "flex-end" },
  bar: { width: "100%", borderRadius: 3, backgroundColor: color.amber },
  found: { flexDirection: "row", flexWrap: "wrap", gap: space[4] },
  foundOne: { width: 88, alignItems: "center", gap: space[1] },
  story: { flex: 1, padding: space[4], gap: space[4] },
  dashes: { flexDirection: "row", alignItems: "center", gap: 4 },
  dashHit: { flex: 1, paddingVertical: space[2] },
  dash: { height: 3, borderRadius: 2, backgroundColor: color.line },
  close: { padding: space[2] },
  page: { flex: 1, justifyContent: "center" },
  next: { flexDirection: "row", justifyContent: "flex-end" },
});
