// Someone wants your room (board PhoneTakeover): when another person asks to play on a speaker where your music plays,
// a sheet names them and counts down. Both buttons are equal and focus starts on "Keep listening"; Esc and close mean
// the same (answers 16); only the timeout lets them in (the server's rule).

import { useEvents } from "@catodi/account-ui/events";
import { Button, color, Dialog, space, type } from "@catodi/ui-core";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { music, type Track } from "./api.ts";
import { t } from "./i18n.ts";
import { usePlayer } from "./player.tsx";
import { closeAnswer, openQuestion, secondsLeft, type TakeOver } from "./rooms.ts";

export function TakeOverPrompt() {
  const p = usePlayer();
  // Asked of this profile only: a kids profile is not asked about the grown-up's speaker, nor answers for it.
  const meId = p.profileId ?? "";
  const [q, setQ] = useState<TakeOver | null>(null);
  const [now, setNow] = useState(Date.now);
  // "Zu ihrer Warteschlange": once it is let through (a tap, or no answer in time) their songs join this queue.
  const adopt = useCallback(
    (q: TakeOver) => {
      if (q.choice !== "addToQueue" || !q.trackIds.length) return;
      music<{ items: Track[] }>("POST", "/api/v1/tracks/lookup", { ids: q.trackIds })
        .then((r) => {
          for (const tr of r.items) p.addToQueue(tr);
        })
        .catch(() => {});
    },
    [p],
  );
  const check = useCallback(async () => {
    if (!meId) return;
    const r = await music<{ items: TakeOver[] }>("GET", "/api/v1/music/take-overs").catch(() => null);
    setNow(Date.now());
    setQ(r ? openQuestion(r.items, meId, Date.now()) : null);
  }, [meId]);
  useEffect(() => {
    check();
  }, [check]);
  useEvents(["music-take-over.asked", "music-take-over.answered"], check, !!meId);
  useEffect(() => {
    if (!q) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      if (secondsLeft(q, Date.now()) === 0) {
        setQ(null);
        adopt(q);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [q, adopt]);
  if (!q) return null;
  const answer = (a: "accepted" | "refused") => {
    setQ(null);
    if (a === "accepted") adopt(q);
    music("POST", `/api/v1/music/take-overs/${q.id}/answer`, { answer: a }).catch(() => {});
  };
  return (
    <Dialog label={t("musicTakeOverTitle", { name: q.from.name })} onClose={() => answer(closeAnswer)}>
      <View style={styles.body}>
        <Text role="heading" aria-level={2} style={type.t3}>
          {t("musicTakeOverTitle", { name: q.from.name })}
        </Text>
        <Text style={type.body}>{q.choice === "replace" ? t("musicTakeOverReplace") : t("musicTakeOverAdd")}</Text>
        <Text style={[type.meta, { color: color.sand }]} aria-live="polite">
          {t("musicTakeOverCountdown", { n: secondsLeft(q, now) })}
        </Text>
        <Text style={[type.meta, { color: color.dust }]}>{t("musicTakeOverNote")}</Text>
        <View style={styles.buttons}>
          <Button label={t("musicTakeOverLet")} variant="filled" onPress={() => answer("accepted")} />
          <Button label={t("musicTakeOverKeep")} variant="filled" onPress={() => answer("refused")} autoFocus />
        </View>
      </View>
    </Dialog>
  );
}

const styles = StyleSheet.create({
  body: { padding: space[6], gap: space[3] },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[3], justifyContent: "flex-end" },
});
