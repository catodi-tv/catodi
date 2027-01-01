// One download on this device: its page from the saved screens (`/downloads?dl=…`), and the offline player
// (`/downloads/play?dl=…`, full-screen). Plays from the device
// (a File URL on the web, a file:// URI natively): the MP4's sound tracks (switching needs the native player; the
// web build downloads one) and the WebVTT files drawn by the player's own subtitle line (src/vtt.ts). The position
// goes into the offline queue on every pause and seek and every 30 s, sent once the server answers (src/downloads).
// No playback session is opened. No cat in the player (principle 8).
import { resumeRewind } from "@catodi/client/playback";
import { Button, Choice, color, Notice, Page, space, type } from "@catodi/ui-core";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { BackHandler, Image, Platform, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isWeb } from "./api.ts";
import { device } from "./device";
import { playStart, queueOffline, useMySaved, useWho } from "./downloads.tsx";
import { t } from "./i18n.ts";
import { trackLang } from "./library.ts";
import { type Saved, startOf } from "./offline.ts";
import { clock } from "./player.ts";
import { AirPlayButton, useFullscreen, useLandscapeOnPhone, Video, type VideoHandle } from "./Video";
import { type Cue, cueAt, parseVtt } from "./vtt.ts";

const SAVE_EVERY_MS = 30_000;
/** Back to the list it was opened from (a push, so Android's Back finds it too), or to it on a fresh link. */
const leave = () => (router.canGoBack() ? router.back() : router.replace("/downloads"));

/**
 * `play`: the player (its own route, `/downloads/play`, so no bar or tab bar frames it, as the online player), from
 * `start` when given; closing leaves, back onto the item's page when it came from there.
 */
export function OfflineItem({ dl, play = false, start }: { dl: string; play?: boolean; start?: number }) {
  // Only this profile's: a link or Back must not open another one's.
  const s = useMySaved().find((x) => x.id === dl);
  const [poster, setPoster] = useState<string | null>(null);
  useEffect(() => {
    if (s?.poster) void device.readText(dl, "poster").then(setPoster);
  }, [dl, s?.poster]);
  // Android's Back closes the player onto the page it came from, as a player route goes back to its title.
  useEffect(() => {
    if (!play || isWeb) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      leave();
      return true;
    });
    return () => sub.remove();
  }, [play]);
  // What this device knows at once, then the server's place when that is newer.
  const [resume, setResume] = useState(0);
  const at = s?.position?.at;
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again once a play here moved the place
  useEffect(() => {
    if (!s || play) return;
    let gone = false;
    setResume(startOf(s));
    void playStart(s).then((ms) => !gone && setResume(ms));
    return () => {
      gone = true;
    };
  }, [s?.id, at, play]);
  if (s?.state !== "saved")
    return (
      <Page title={t("dlList")} top={<Button label={t("back")} onPress={leave} />}>
        <Notice text={t("dlGone")} />
      </Page>
    );
  if (play) return <OfflinePlayer s={s} start={start} onClose={leave} />;
  return (
    <Page title={s.titleName} top={<Button label={t("back")} onPress={leave} />}>
      {poster ? <Image source={{ uri: poster }} style={styles.poster} accessibilityIgnoresInvertColors /> : null}
      {s.name !== s.titleName ? <Text style={type.section}>{s.name}</Text> : null}
      {s.overview ? <Text style={type.body}>{s.overview}</Text> : null}
      <Text style={type.meta}>
        {[
          ...s.audio.map((a) => trackLang(a.lang, t)),
          ...s.subtitles.map((x) => `CC ${x.lang?.toUpperCase() ?? t("playerTrackUnknown")}`),
        ].join(" · ")}
      </Text>
      <Button
        label={resume ? t("playFrom", { time: clock(resume) }) : t("play")}
        onPress={() => router.push({ pathname: "/downloads/play", params: { dl, start: String(resume) } })}
        primary
        autoFocus
      />
    </Page>
  );
}

function OfflinePlayer({ s, start: from, onClose }: { s: Saved; start?: number; onClose: () => void }) {
  const [plays, setPlays] = useState(false);
  useLandscapeOnPhone(plays);
  useFullscreen();
  const insets = useSafeAreaInsets();
  const who = useWho();
  // Android's picture in picture shows this whole screen small: the bar stays away meanwhile.
  const [pip, setPip] = useState(false);
  const video = useRef<VideoHandle>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [audio, setAudio] = useState(
    Math.max(
      0,
      s.audio.findIndex((a) => a.default),
    ),
  );
  const [sub, setSub] = useState<number | null>(null);
  const [cues, setCues] = useState<Cue[]>([]);
  const [pos, setPos] = useState(0);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [start, setStart] = useState(from ?? startOf(s));
  const posRef = useRef(0);
  // Set on leaving: the element's unload reports time 0, which must not overwrite the position.
  const closed = useRef(false);
  const savedAt = useRef(0);
  const duration = s.runtimeMs ?? 0;
  const save = (ms = posRef.current, watched = duration > 0 && ms >= duration * 0.9) => {
    if (!closed.current) void queueOffline(s, who, ms, watched).catch(() => {});
  };

  useEffect(() => {
    let made: string | null = null;
    void device.fileUrl(s.id, "video").then((u) => {
      made = u;
      if (u) setUrl(u);
      else setError(t("dlGone"));
    });
    return () => {
      if (made?.startsWith("blob:")) URL.revokeObjectURL(made);
    };
  }, [s.id]);
  useEffect(() => {
    if (sub === null) return setCues([]);
    void device.readText(s.id, `sub${sub}.vtt`).then((x) => setCues(x ? parseVtt(x) : []));
  }, [s.id, sub]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: saves the last position once, on leaving
  useEffect(
    () => () => {
      save();
      closed.current = true;
    },
    [],
  );

  /** When the picture was paused (0: playing); a resume after a long pause steps back (`resumeRewind`). */
  const pausedAt = useRef(0);
  const seek = (ms: number) => {
    const to = Math.max(0, duration ? Math.min(ms, duration - 1000) : ms);
    pausedAt.current = 0; // a jump while paused is where it goes on
    video.current?.seek(to);
    save(to);
  };
  const close = () => {
    save();
    closed.current = true;
    onClose();
  };
  return (
    <View role="main" style={styles.black}>
      {url ? (
        <Video
          // A sound switch reloads the file at the same place: the native player picks the track by its order.
          key={`${url}:${audio}`}
          ref={video}
          url={url}
          meta={{ title: s.titleName, artist: s.name !== s.titleName ? s.name : undefined }}
          startMs={start}
          audioOrdinal={audio}
          onPip={(on) => setPip(on && Platform.OS === "android")}
          onTime={(ms) => {
            posRef.current = ms;
            setPos(ms);
            if (ms - savedAt.current > SAVE_EVERY_MS || ms < savedAt.current) {
              savedAt.current = ms;
              save(ms);
            }
          }}
          onState={(x) => {
            if (!x.playing && !x.buffering && !paused) {
              save();
              pausedAt.current = Date.now();
            }
            if (x.playing && pausedAt.current) {
              const to = resumeRewind(Date.now() - pausedAt.current, posRef.current);
              pausedAt.current = 0;
              if (to < posRef.current) video.current?.seek(to);
            }
            setPaused(!x.playing);
            if (x.picture === "shown") setPlays(true);
          }}
          onError={(code) => setError(`${t("playerError")} (${code})`)}
          onEnded={() => {
            save(duration || posRef.current, true);
            closed.current = true;
            onClose();
          }}
        />
      ) : null}
      <View
        style={[
          pip && styles.gone,
          styles.bar,
          {
            paddingBottom: space[3] + insets.bottom,
            paddingLeft: space[3] + insets.left,
            paddingRight: space[3] + insets.right,
          },
        ]}
      >
        {/* The subtitle line sits on top of the controls, so they never cover it. */}
        <View pointerEvents="none" style={styles.cueBox}>
          <Text style={styles.cue} testID="cue">
            {cueAt(cues, pos)}
          </Text>
        </View>
        <Text style={type.meta}>{`${clock(pos)}${duration ? ` / ${clock(duration)}` : ""}`}</Text>
        <View style={styles.row}>
          <Button
            label={paused ? t("playerPlay") : t("playerPause")}
            onPress={() => (paused ? video.current?.play() : video.current?.pause())}
          />
          <Button label={t("playerBack10")} onPress={() => seek(pos - 10_000)} />
          <Button label={t("playerForward30")} onPress={() => seek(pos + 30_000)} />
          {!isWeb && s.audio.length > 1 ? (
            <Choice<number>
              label={t("playerAudio")}
              value={audio}
              onChange={(n) => {
                setStart(posRef.current);
                setAudio(n);
              }}
              options={s.audio.map((a, i) => ({ value: i, label: trackLang(a.lang, t) }))}
            />
          ) : null}
          {s.subtitles.length ? (
            <Choice<number | null>
              label={t("playerSubtitles")}
              value={sub}
              onChange={setSub}
              options={[
                { value: null, label: t("playerSubtitlesOff") },
                ...s.subtitles.map((x, i) => ({ value: i, label: trackLang(x.lang, t) })),
              ]}
            />
          ) : null}
          <AirPlayButton label={t("playerAirPlay")} />
          <Button label={t("back")} onPress={close} />
        </View>
        <Notice text={error} danger />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  gone: { display: "none" },
  poster: { width: 160, aspectRatio: 2 / 3, borderRadius: 8 },
  black: { flex: 1, backgroundColor: "#000" },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
  cueBox: { alignItems: "center", paddingHorizontal: space[6] },
  cue: { ...type.section, textAlign: "center", backgroundColor: "rgba(0,0,0,0.6)", color: color.cream },
  bar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    padding: space[3],
    gap: space[2],
    backgroundColor: "rgba(0,0,0,0.55)",
  },
});
