// "Request again" (owner: it must always be possible to request media again): an album or track the library has, or
// one a plain request found already there, is asked for once more because it is broken or will not play. A small
// dialog asks what is wrong (music has one answer) and an optional note. One host per page (inside `Scroll`), as for
// the playlist picker; `askAgain` says false when no page hosts it.
import { Button, Choice, Dialog, Field, space, type } from "@catodi/ui-core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { api, call, errorKey } from "./api.ts";
import { t } from "./i18n.ts";
import { useToast } from "./shell.tsx";
import { useOnce } from "./ui.tsx";
import { againInput, againSubject } from "./wishes.ts";

/** A known catalogue subject, or a library album or track found in the catalogue by name when asked. */
export type AgainOf = { subject: string } | { kind: "album" | "track"; id: string; q: string };

const hosts = new Set<(o: AgainOf) => void>();

export function askAgain(o: AgainOf): boolean {
  const host = [...hosts].at(-1);
  host?.(o);
  return !!host;
}

async function subjectOf(o: AgainOf) {
  if ("subject" in o) return o.subject;
  const r = await call(api().GET("/api/v1/requests/search", { params: { query: { q: o.q, kind: o.kind } } }));
  if (r.catalogue === "unreachable") throw new Error("unreachable");
  return againSubject(r.items, o.id);
}

export function AgainHost() {
  const qc = useQueryClient();
  const toast = useToast();
  const [of, setOf] = useState<AgainOf | null>(null);
  const [note, setNote] = useState("");
  const { busy, once } = useOnce();
  useEffect(() => {
    hosts.add(setOf);
    return () => void hosts.delete(setOf);
  }, []);
  if (!of) return null;
  const close = () => {
    setOf(null);
    setNote("");
  };
  const send = once(async () => {
    try {
      const subject = await subjectOf(of);
      if (!subject) return toast(t("musicCatalogueNone"));
      await call(api().POST("/api/v1/requests", { body: againInput(subject, note) }));
      qc.invalidateQueries({ queryKey: ["requests"] });
      close();
      toast(t("musicRequested"));
    } catch (e) {
      const k = errorKey(e);
      if (k === "request.already-requested") {
        close();
        toast(t("musicRequested"));
      } else
        toast(e instanceof Error && e.message === "unreachable" ? t("music-request.musicbrainz-unreachable") : t(k));
    }
  });
  return (
    <Dialog label={t("requestAgain")} onClose={close} onEnter={() => void send()}>
      <View style={{ gap: space[4], padding: space[6] }}>
        <Text role="heading" aria-level={2} style={type.t2}>
          {t("requestAgain")}
        </Text>
        <Choice
          label={t("contentProblem")}
          value="broken"
          onChange={() => {}}
          options={[{ value: "broken", label: t("againBroken") }]}
        />
        <Field label={t("contentNote")} value={note} onChangeText={setNote} maxLength={500} />
        <View style={{ flexDirection: "row", gap: space[3], justifyContent: "flex-end" }}>
          <Button label={t("cancel")} variant="ghost" onPress={close} />
          <Button label={t("requestAgain")} primary disabled={busy} onPress={() => void send()} />
        </View>
      </View>
    </Dialog>
  );
}
