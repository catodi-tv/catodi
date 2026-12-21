// A shared queue's guest page (MU-6, products/music/guest/spec.md): no sign-in, no app chrome, the token in the path is
// the only capability. It shows what the sharer plays (cover, title, artist, who shares, up next, until when, the
// lyrics) and, after "Listen along", plays it in sync with the sharer through its own <audio> (src/guest.ts decides).
// No listens, no scrobbles: the guest calls record nothing.
import type { guest, library } from "@catodi/contract/music";
import { Button, color, Empty, Notice, space, type } from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { z } from "zod";
import { ApiError, errorKey, music, type Stream, serverBase } from "../../src/api";
import { MusicBrand } from "../../src/brand";
import { gainFactor } from "../../src/gapless";
import { guestStep, type Loaded, listenerId, nextPoll, shareEnded } from "../../src/guest";
import { t, when } from "../../src/i18n";
import { Cover } from "../../src/ui";

type View_ = z.output<typeof guest.GuestQueue>;
type Lyrics = z.output<typeof library.Lyrics>;

export default function GuestPage() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const [listener] = useState(listenerId);
  const [joined, setJoined] = useState(false);
  const [lyricsOn, setLyricsOn] = useState(false);
  const { width } = useWindowDimensions();
  const base = `/api/v1/music/guest/${token}`;
  const got = useRef(Date.now());
  const share = useQuery({
    queryKey: ["guest-queue", token],
    queryFn: async () => {
      const v = await music<View_>("GET", base, undefined, { listener });
      got.current = Date.now();
      return v;
    },
    // The app's queries wait for a sign-in; a guest has none.
    enabled: true,
    retry: false,
    refetchInterval: (q) => nextPoll(q.state.error),
  });
  // A refused poll (Stop sharing, expiry, the sharer away) ends the page: React Query keeps the last answer on error.
  // A failure that may pass keeps the last answer, says so, and asks again later.
  const ended = shareEnded(share.error);
  const v = ended ? undefined : share.data;
  // The sharer's changes pushed (GET …/live): ask again at once, so a skip or a seek is heard within a second or two.
  // Polling stays the fallback (a proxy that holds the stream back; EventSource reconnects by itself).
  useEffect(() => {
    if (typeof EventSource === "undefined" || ended) return;
    const es = new EventSource(`${serverBase()}${base}/live?listener=${listener}`);
    const again = () => void share.refetch();
    es.addEventListener("change", again);
    es.addEventListener("end", () => {
      es.close();
      again();
    });
    return () => es.close();
  }, [base, listener, ended, share.refetch]);
  const trackId = v?.track?.id;
  const lyrics = useQuery({
    queryKey: ["guest-lyrics", token, trackId],
    queryFn: () => music<Lyrics>("GET", `${base}/lyrics`, undefined, { listener }),
    enabled: lyricsOn && !!trackId,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });

  // The guest's player: one <audio> (web only), steered by each answer.
  const audio = useRef<HTMLAudioElement | null>(null);
  const loaded = useRef<Loaded>(null);
  const loading = useRef(false);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const a = document.createElement("audio");
    a.preload = "auto";
    a.addEventListener("ended", () => void share.refetch());
    // A URL that stopped working (it ran out during a long own pause): the next answer loads the track again.
    a.addEventListener("error", () => {
      loaded.current = null;
    });
    audio.current = a;
    return () => {
      a.pause();
      a.removeAttribute("src");
    };
  }, [share.refetch]);
  useEffect(() => {
    const a = audio.current;
    if (!a) return;
    if (!v) {
      a.pause();
      loaded.current = null;
      return;
    }
    if (loading.current) return;
    const at = loaded.current ? loaded.current.startMs + a.currentTime * 1000 : null;
    const step = guestStep(v, Date.now() - got.current, joined, loaded.current, at);
    if (step.do === "pause") return void a.pause();
    if (step.do === "play") return void a.play().catch(() => {});
    if (step.do === "seek") {
      a.currentTime = step.atMs / 1000;
      return void a.play().catch(() => {});
    }
    const id = v.track?.id as string;
    const startMs = step.atMs;
    loading.current = true;
    void (async () => {
      const ask = (format?: "opus" | "aac") =>
        music<Stream>("POST", `${base}/streams`, { trackId: id, ...(format ? { format } : {}) }, { listener });
      // The sharer's web player gets the original; one this browser cannot play comes as the server's transcode.
      let s = await ask();
      if (s.format === "original" && !a.canPlayType(s.mimeType))
        s = await ask(a.canPlayType("audio/ogg; codecs=opus") ? "opus" : "aac");
      const bytes = s.seek === "bytes";
      loaded.current = { trackId: id, seek: s.seek, startMs: bytes ? 0 : startMs };
      a.src = serverBase() + s.url + (bytes ? "" : `?t=${Math.floor(startMs / 1000)}`);
      a.volume = gainFactor(s.gainDb);
      if (bytes) a.currentTime = startMs / 1000;
      await a.play();
    })()
      .catch(() => {
        // A refused autoplay keeps what loaded; anything else tries again with the next answer.
        if (a.src === "") loaded.current = null;
      })
      .finally(() => {
        loading.current = false;
      });
  }, [v, joined, base, listener]);

  const phone = width < 768;
  if (!v)
    return (
      <View role="main" style={[styles.page, styles.centre]}>
        <MusicBrand />
        {share.error ? (
          <Empty
            title={t(errorKey(share.error))}
            action={
              share.error instanceof ApiError && share.error.code === "network" ? (
                <Button label={t("retry")} variant="outline" onPress={() => void share.refetch()} />
              ) : null
            }
          />
        ) : (
          <Text style={[type.body, { color: color.sand }]}>{t("loading")}</Text>
        )}
      </View>
    );
  const track = v.track;
  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.inner, { padding: phone ? space[4] : space[12] }]}>
      <View role="main" style={styles.column}>
        <MusicBrand />
        <Text style={[type.body, { color: color.sand }]}>{t("musicGuestSharedBy", { name: v.sharedBy })}</Text>
        {share.error ? <Notice text={t(errorKey(share.error))} danger /> : null}
        {track ? (
          <>
            <Cover art={track.art} size={phone ? 280 : 360} title={track.title} />
            <View style={styles.text}>
              <Text role="heading" aria-level={1} style={type.t1}>
                {track.title}
              </Text>
              <Text style={[type.body, { color: color.sand }]}>
                {[track.artist, track.album].filter(Boolean).join(" · ")}
              </Text>
              {v.playing ? null : (
                <Text style={[type.meta, { color: color.amber }]}>{t("musicGuestPaused", { name: v.sharedBy })}</Text>
              )}
            </View>
            <View style={styles.row}>
              {joined ? (
                <Button label={t("musicPause")} icon="pause" variant="outline" onPress={() => setJoined(false)} />
              ) : (
                <Button
                  label={t("musicGuestListen")}
                  icon="play"
                  primary
                  large
                  glow
                  autoFocus
                  onPress={() => {
                    // Inside the tap: iOS Safari lets this <audio> play later only when a tap started it once.
                    audio.current?.play().catch(() => {});
                    setJoined(true);
                  }}
                />
              )}
              <Button
                label={t("musicLyrics")}
                icon="lyrics"
                variant="ghost"
                onPress={() => setLyricsOn(!lyricsOn)}
                aria-expanded={lyricsOn}
              />
            </View>
            {lyricsOn ? (
              <Text style={[type.body, { color: color.sand }]}>
                {lyrics.data
                  ? (lyrics.data.synced?.map((l) => l.text).join("\n") ?? lyrics.data.plain ?? "")
                  : lyrics.error
                    ? t(errorKey(lyrics.error))
                    : t("loading")}
              </Text>
            ) : null}
          </>
        ) : (
          <Empty title={t("musicGuestNothing")} />
        )}
        {v.next.length ? (
          <View style={styles.text}>
            <Text role="heading" aria-level={2} style={type.t3}>
              {t("musicGuestNext")}
            </Text>
            {v.next.map((n) => (
              <View key={n.item} style={styles.next}>
                <Cover art={n.art} size={40} title={n.title} />
                <View style={styles.grow}>
                  <Text style={type.label} numberOfLines={1}>
                    {n.title}
                  </Text>
                  <Text style={type.meta} numberOfLines={1}>
                    {n.artist ?? n.album}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        ) : null}
        <Text style={[type.caption, { color: color.sand }]}>{t("guestUntil", { date: when(v.expiresAt) })}</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.ink0 },
  centre: { alignItems: "center", justifyContent: "center", gap: space[6], padding: space[6] },
  inner: { flexGrow: 1, alignItems: "center" },
  column: { width: "100%", maxWidth: 560, gap: space[5], alignItems: "flex-start" },
  text: { gap: space[2], width: "100%" },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[3] },
  next: { flexDirection: "row", alignItems: "center", gap: space[3] },
  grow: { flex: 1, minWidth: 0 },
});
