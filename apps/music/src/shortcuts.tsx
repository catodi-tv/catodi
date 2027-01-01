// The web player's keyboard shortcuts and OS media integration (MUSIC-38): keys.ts' map bound to the document, the
// `?` overlay, and `navigator.mediaSession` (title, artists and cover for the OS overlay and lock screen, the playing
// state, the position, and play/pause/seek/next/previous for media keys). Mounted once by the shell; it only reads
// the player's public API, so the player itself stays as it is.
import { Button, color, Dialog, mono, space, type } from "@catodi/ui-core";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { artUrl, isWeb, type Track } from "./api.ts";
import { t } from "./i18n.ts";
import { KEY_LIST, keyTarget, musicKey, muteStep } from "./keys.ts";
import { usePlayer } from "./player.tsx";
import { isEpisode } from "./podcasts.ts";
import { useToast } from "./shell.tsx";
import { useFavourite } from "./taste.ts";
import { trackArtists } from "./ui.tsx";
import { clampVolume } from "./volume.ts";

export function PlayerKeys() {
  const player = usePlayer();
  const toast = useToast();
  const [sheet, setSheet] = useState(false);
  const like = useRef<(() => void) | null>(null);
  const muted = useRef(1);
  const now = useRef(player);
  now.current = player;
  useEffect(() => {
    if (!isWeb) return;
    const down = (e: KeyboardEvent) => {
      const k = musicKey(e, keyTarget(document.activeElement));
      if (!k) return;
      if ("act" in k && k.act === "press") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) (document.activeElement as HTMLElement | null)?.click();
        return;
      }
      // An open menu or dialog keeps its keys; only `?` passes, to close the overlay.
      const open = document.querySelector('[role="menu"],[role="dialog"]');
      if (open && !("act" in k && k.act === "keys")) return;
      const p = now.current;
      if (!("act" in k && k.act === "keys") && !p.current) return;
      e.preventDefault();
      // Space is the player's alone: the focused row or button never gets it (a row restarted its track, M14).
      if (e.key === " ") e.stopPropagation();
      if ("seek" in k) p.seek(Math.max(0, Math.min(p.positionMs + k.seek, p.durationMs || Number.POSITIVE_INFINITY)));
      else if ("volume" in k) {
        const v = clampVolume(Math.round((p.volume + k.volume) * 10) / 10);
        p.setVolume(v);
        toast(t("playerVolume", { n: Math.round(v * 100) }));
      } else if (k.act === "toggle") p.toggle();
      else if (k.act === "next") p.next();
      else if (k.act === "previous") p.previous();
      else if (k.act === "mute") {
        const m = muteStep(p.volume, muted.current);
        muted.current = m.last;
        p.setVolume(m.volume);
        toast(m.volume === 0 ? t("playerMuted") : t("playerVolume", { n: Math.round(m.volume * 100) }));
      } else if (k.act === "like") like.current?.();
      else setSheet((s) => !s);
    };
    // Its keyup too: a focused button presses on Space's keyup.
    const up = (e: KeyboardEvent) => {
      if (e.key !== " " || !musicKey(e, keyTarget(document.activeElement)) || !now.current.current) return;
      if (document.querySelector('[role="menu"],[role="dialog"]')) return;
      e.preventDefault();
      e.stopPropagation();
    };
    // Capture: before the focused element's own handlers.
    document.addEventListener("keydown", down, true);
    document.addEventListener("keyup", up, true);
    return () => {
      document.removeEventListener("keydown", down, true);
      document.removeEventListener("keyup", up, true);
    };
  }, [toast]);
  useMediaSession(player);
  const cur = player.current;
  return (
    <>
      {cur && !isEpisode(cur.id) ? <LikeKey key={cur.id} track={cur} bind={like} /> : null}
      {sheet ? <KeySheet close={() => setSheet(false)} /> : null}
    </>
  );
}

/** L likes or unlikes the playing song (its heart elsewhere follows: the same query). */
function LikeKey({ track, bind }: { track: Track; bind: { current: (() => void) | null } }) {
  const fav = useFavourite("track", track.id);
  const toast = useToast();
  bind.current = () => {
    void fav.toggle();
    toast(fav.on ? t("musicHeart", { title: track.title }) : t("musicHeartOn", { title: track.title }));
  };
  useEffect(
    () => () => {
      bind.current = null;
    },
    [bind],
  );
  return null;
}

const Kbd = ({ k }: { k: string }) => (
  <View style={styles.kbd}>
    <Text style={styles.kbdText}>{k}</Text>
  </View>
);

function KeySheet({ close }: { close: () => void }) {
  return (
    <Dialog label={t("keysTitle")} onClose={close} width={380}>
      <View style={styles.sheet}>
        <Text role="heading" aria-level={2} style={[type.overline, { color: color.sand }]}>
          {t("keysTitle")}
        </Text>
        {KEY_LIST.map((r) => (
          <View key={r.label} style={styles.row}>
            <Text style={type.body}>{t(r.label)}</Text>
            <View style={styles.keys} aria-hidden>
              {r.keys.map((k) => (
                <Kbd key={k} k={k} />
              ))}
            </View>
          </View>
        ))}
        <Text style={[type.caption, { color: color.dust }]}>{t("keysNote")}</Text>
        <Button label={t("done")} variant="ghost" onPress={close} autoFocus />
      </View>
    </Dialog>
  );
}

/** The OS media overlay, lock screen and media keys (web). The browser shows it while the page's audio plays. */
function useMediaSession(player: ReturnType<typeof usePlayer>) {
  const ms = isWeb && typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
  const now = useRef(player);
  now.current = player;
  const cur = player.current;
  useEffect(() => {
    if (!ms) return;
    if (!cur) {
      ms.metadata = null;
      return;
    }
    const art = ([320, 640] as const).flatMap((w) => {
      const src = artUrl(cur.art, w);
      return src ? [{ src, sizes: `${w}x${w}` }] : [];
    });
    ms.metadata = new MediaMetadata({
      title: cur.title,
      artist: trackArtists(cur),
      album: cur.albumTitle,
      artwork: art,
    });
  }, [ms, cur]);
  useEffect(() => {
    if (ms) ms.playbackState = cur ? (player.playing ? "playing" : "paused") : "none";
  }, [ms, cur, player.playing]);
  // The position only on a play, pause, seek or track change (the OS runs the clock itself in between).
  const { positionMs, durationMs, playing } = player;
  const at = useRef(0);
  useEffect(() => {
    if (!ms?.setPositionState || !cur) return;
    const jumped = Math.abs(positionMs - at.current) > 2000;
    at.current = positionMs;
    if (!jumped && playing) return;
    try {
      if (durationMs > 0)
        ms.setPositionState({
          duration: durationMs / 1000,
          position: Math.min(positionMs, durationMs) / 1000,
          playbackRate: 1,
        });
    } catch {}
  }, [ms, cur, positionMs, durationMs, playing]);
  useEffect(() => {
    if (!ms) return;
    const p = () => now.current;
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => !p().playing && p().toggle()],
      ["pause", () => p().playing && p().toggle()],
      ["nexttrack", () => p().next()],
      ["previoustrack", () => p().previous()],
      ["seekto", (d) => d.seekTime != null && p().seek(d.seekTime * 1000)],
      ["seekbackward", (d) => p().seek(Math.max(0, p().positionMs - (d.seekOffset ?? 10) * 1000))],
      ["seekforward", (d) => p().seek(p().positionMs + (d.seekOffset ?? 10) * 1000)],
    ];
    for (const [a, h] of handlers)
      try {
        ms.setActionHandler(a, h);
      } catch {} // an action this browser does not know
    return () => {
      for (const [a] of handlers)
        try {
          ms.setActionHandler(a, null);
        } catch {}
    };
  }, [ms]);
}

const styles = StyleSheet.create({
  sheet: { gap: 10, padding: space[5] },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3], minHeight: 28 },
  keys: { flexDirection: "row", gap: space[1] },
  kbd: {
    minWidth: 24,
    height: 24,
    paddingHorizontal: 6,
    borderRadius: 6,
    boxShadow: `inset 0 0 0 1.5px ${color.line}`,
    alignItems: "center",
    justifyContent: "center",
  },
  kbdText: { fontFamily: mono, fontSize: 12, lineHeight: 14, color: color.sand },
});
