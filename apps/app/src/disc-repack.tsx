// A disc image's row in Admin → Health (products/video/health/spec.md, "Disc images"): the offer to repackage it, the
// question which film when the disc has several, how far it is, and that the image may go once the new file is there.
import type { Schemas } from "@catodi/client";
import { Button, Choice, color, Dialog, Progress, space, type } from "@catodi/ui-core";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { codeKey } from "./admin.ts";
import { api, call } from "./api.ts";
import { useAction } from "./hooks.ts";
import { t } from "./i18n.ts";
import { langName } from "./library.ts";
import { clock } from "./player.ts";

type Issue = Schemas["HealthIssue"];
type Film = Schemas["DiscFilm"];

/** `onTrash` asks to delete the image. */
export function DiscRepack({ issue, reload, onTrash }: { issue: Issue; reload: () => void; onTrash: () => void }) {
  const act = useAction();
  const [films, setFilms] = useState<Film[] | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const { disc } = issue;
  if (!disc || !issue.fileId) return null;
  const path = { params: { path: { mf: issue.fileId } } };
  const close = () => setFilms(null);
  const start = (playlist: number) =>
    act.run(async () => {
      close();
      await call(api().POST("/api/v1/library-health/discs/{mf}/repack", { ...path, body: { playlist } }));
      reload();
    });
  // One film: it starts. Several of about the same length: only a person knows which one they want.
  const look = () =>
    act.run(async () => {
      const found = (await call(api().GET("/api/v1/library-health/discs/{mf}", path))).films;
      if (found.length === 1 && found[0]) return start(found[0].playlist);
      setPicked(found[0]?.playlist ?? null);
      setFilms(found);
    });
  const cancel = () =>
    act.run(async () => {
      await call(api().DELETE("/api/v1/library-health/discs/{mf}/repack", path));
      reload();
    });
  const why = act.error ?? (disc.code ? t(codeKey(disc.code) ?? "disc.failed") : null);
  const says = {
    offer: t("probe.bluray-iso"),
    failed: t("probe.bluray-iso"),
    "read-only": t("probe.bluray-iso"),
    waiting: t("discWaiting"),
    running: t("discRunning", { n: Math.round((disc.progress ?? 0) * 100) }),
    done: t("discDone"),
  }[disc.state];
  const film = films?.find((f) => f.playlist === picked);
  const sound = [...new Set(film?.audio.flatMap((l) => (l ? [langName(l)] : [])))].join(", ");

  return (
    <View style={styles.box}>
      <Text style={[type.caption, { color: color.sand }]}>{says}</Text>
      {disc.state === "running" ? (
        <View style={styles.bar}>
          <Progress value={disc.progress ?? 0} />
        </View>
      ) : null}
      {why ? <Text style={[type.caption, { color: color.danger }]}>{why}</Text> : null}
      {disc.state === "offer" || disc.state === "failed" ? (
        <View style={styles.action}>
          <Button
            label={t(disc.state === "offer" ? "discRepack" : "retry")}
            variant="outline"
            onPress={look}
            disabled={act.busy}
          />
        </View>
      ) : null}
      {disc.state === "waiting" || disc.state === "running" ? (
        <View style={styles.action}>
          <Button label={t("cancel")} variant="outline" onPress={cancel} disabled={act.busy} />
        </View>
      ) : null}
      {disc.state === "done" ? (
        <View style={styles.action}>
          <Button label={t("discTrash")} variant="outline" icon="trash" onPress={onTrash} />
        </View>
      ) : null}
      {films ? (
        <Dialog label={t("discWhich")} onClose={close} onEnter={() => picked !== null && void start(picked)}>
          <View style={styles.sheet}>
            <Text role="heading" aria-level={2} style={type.t2}>
              {t("discWhich")}
            </Text>
            <Text style={[type.body, { color: color.sand }]}>{t("discWhichHint")}</Text>
            <Choice
              label={t("discLength")}
              value={picked}
              onChange={setPicked}
              options={films.map((f) => ({ value: f.playlist, label: clock(f.durationMs) }))}
            />
            {sound ? <Text style={type.caption}>{t("discSound", { langs: sound })}</Text> : null}
            <View style={styles.foot}>
              <Button label={t("cancel")} variant="ghost" onPress={close} />
              <Button label={t("discRepack")} primary onPress={() => picked !== null && void start(picked)} />
            </View>
          </View>
        </Dialog>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: space[2] },
  // Progress lies over a picture elsewhere (absolute, 10 px in): a strip of its own here.
  bar: { height: 24, marginHorizontal: -10 },
  action: { alignSelf: "flex-start", maxWidth: "100%" },
  sheet: { gap: space[4], padding: space[6] },
  foot: { flexDirection: "row", justifyContent: "flex-end", gap: space[3] },
});
