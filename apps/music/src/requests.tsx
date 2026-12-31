// Requests in Catodi Music (core/requests): albums, tracks and artists from MusicBrainz that the library
// does not have. Search shows them under "Not in the library"; /requests lists the person's own (and, for managers,
// everyone's to decide). The request routes are core's, through the typed client.
import type { Schemas } from "@catodi/client";
import { Badge, Button, color, decorative, type MenuAt, MenuPopover, radius, size, space, type } from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ComponentRef, useRef, useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { askAgain } from "./again.tsx";
import { api, call, errorKey, music } from "./api.ts";
import { retryWhileDown } from "./home.ts";
import { t } from "./i18n.ts";
import { useToast } from "./shell.tsx";
import { Cover, Head } from "./ui.tsx";
import { busyRetry, catalogueState, type MusicKind, requestInput } from "./wishes.ts";

export type Requestable = Schemas["Requestable"];
export type { MusicKind } from "./wishes.ts";
export { requestInput, statusKey } from "./wishes.ts";

const kindKey = (k: string) =>
  k === "track" ? "musicRequestKindTrack" : k === "artist" ? "musicRequestKindArtist" : "musicKindAlbum";

/** One requestable row: cover, name, kind and year, then one tap on "Wünschen". An artist opens a small menu with
 *  "every missing album (n)" and "only new albums" (answer 28); afterwards the button is the status (answer 27). */
function RequestableRow({ item }: { item: Requestable }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [done, setDone] = useState<{ label: string; pending: boolean } | null>(null);
  const [at, setAt] = useState<MenuAt | null>(null);
  const [missing, setMissing] = useState<number | null>(null);
  const more = useRef<ComponentRef<typeof View>>(null);
  const kind = item.kind as MusicKind;
  const send = async (releases?: "all" | "new") => {
    try {
      const r = await call(api().POST("/api/v1/requests", { body: requestInput(item.subject, kind, releases) }));
      setDone({ label: t("musicRequested"), pending: r.status === "pending" });
      qc.invalidateQueries({ queryKey: ["requests"] });
    } catch (e) {
      const k = errorKey(e);
      if (k === "request.already-requested") setDone({ label: t("musicRequested"), pending: false });
      // The library has it after all: ask again (broken), never for an artist (the server refuses).
      else if (!(k === "request.already-available" && kind !== "artist" && askAgain({ subject: item.subject })))
        toast(t(k));
    }
  };
  const open = () => {
    more.current?.measureInWindow((x, y, w, h) => setAt({ x: x + w, y: y + h + space[1], up: y, from: "button" }));
    const mbid = item.subject.split(":").pop();
    music<{ missing: number }>("GET", `/api/v1/music/artists/${mbid}/albums`)
      .then((r) => setMissing(r.missing))
      .catch(() => setMissing(null));
  };
  return (
    <View style={styles.row}>
      <View>
        <Cover art={null} size={48} title={item.name} round={kind === "artist" ? 24 : undefined} />
        {/* The Cover Art Archive's front (albums): over the letter, which shows where it has none (tour M38). */}
        {item.posterUrl ? (
          <Image source={{ uri: item.posterUrl }} {...decorative} style={[StyleSheet.absoluteFill, styles.poster]} />
        ) : null}
      </View>
      <View style={styles.grow}>
        <Text style={type.label} numberOfLines={1}>
          {item.name}
        </Text>
        <Text style={type.meta} numberOfLines={1}>
          {[t(kindKey(kind)), item.year].filter(Boolean).join(" · ")}
        </Text>
        {done?.pending ? <Text style={[type.meta, { color: color.sand }]}>{t("musicRequestApprover")}</Text> : null}
      </View>
      {done ? (
        <Badge label={done.label} kind="requested" />
      ) : (
        <View ref={more} collapsable={false}>
          <Button label={t("requestButton")} variant="outline" onPress={() => (kind === "artist" ? open() : send())} />
        </View>
      )}
      {kind === "artist" ? (
        <MenuPopover
          label={t("requestButton")}
          at={at}
          onClose={() => setAt(null)}
          sections={[
            {
              items: [
                {
                  label: missing == null ? t("musicRequestAll") : t("musicRequestMissing", { n: missing }),
                  onPress: () => send("all"),
                },
                { label: t("musicRequestNewAlbums"), sub: t("musicRequestNewNote"), onPress: () => send("new") },
              ],
            },
          ]}
        />
      ) : null}
    </View>
  );
}

/** Search's "Not in the library" section: MusicBrainz, one kind at a time (one call a second is its rule). It stays
 *  in place from the first keystroke: searching, the hits, "no matches", "MusicBrainz is overloaded" while it asks again
 *  by itself (`busyRetry`), or a quiet "couldn't reach the catalogue"; "Try again" asks only the catalogue, at once. */
export function Requestables({ q, kind }: { q: string; kind: MusicKind }) {
  const r = useQuery({
    queryKey: ["requestable", kind, q],
    enabled: q.length >= 2,
    staleTime: 10 * 60_000,
    retry: false,
    refetchInterval: (x) =>
      retryWhileDown(x) || busyRetry(catalogueState({ ...x.state, fetching: false }), x.state.dataUpdateCount),
    queryFn: () => call(api().GET("/api/v1/requests/search", { params: { query: { q, kind } } })),
  });
  const state = catalogueState({ data: r.data, fetching: r.isFetching, error: r.error });
  const items = (r.data?.items ?? []).filter((i) => !i.titleId);
  const line = (...keys: Parameters<typeof t>[0][]) => <Text style={type.meta}>{keys.map((k) => t(k)).join(" ")}</Text>;
  return (
    <View style={styles.section}>
      <Head
        title={t("musicNotInLibrary")}
        note={t(r.data?.catalogue === "target" ? "musicNotInLibraryTarget" : "musicNotInLibraryNote")}
      />
      {state === "items" ? (
        items.map((i) => <RequestableRow key={i.subject} item={i} />)
      ) : (
        <View role="status" style={styles.status}>
          {state === "none"
            ? line("musicCatalogueNone")
            : state === "unreachable"
              ? line("musicCatalogueUnreachable")
              : state === "busy"
                ? line("musicCatalogueBusy", "musicAutoRetry")
                : line("musicCatalogueSearching")}
          {state === "unreachable" || state === "retrying" || state === "busy" ? (
            <Button label={t("retry")} variant="ghost" disabled={r.isFetching} onPress={() => void r.refetch()} />
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  poster: { borderRadius: radius.sm },
  section: { gap: space[2] },
  row: { flexDirection: "row", alignItems: "center", gap: space[3], minHeight: 64, flexWrap: "wrap" },
  grow: { flex: 1, minWidth: 140 },
  // As tall as the Try again button, so the line does not jump when it comes or goes.
  status: { flexDirection: "row", alignItems: "center", gap: space[3], minHeight: size.touch, flexWrap: "wrap" },
});
