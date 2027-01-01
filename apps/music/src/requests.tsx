// Requests in Catodi Music (core/requests): albums, tracks and artists the library does not have, from the download
// app's own search or else MusicBrainz. Search shows them under "Not in the library"; an artist's page switches its
// new albums on; /requests lists the person's own (and, for managers, everyone's to decide). The request routes are
// core's, through the typed client.
import type { Schemas } from "@catodi/client";
import {
  Badge,
  Button,
  color,
  decorative,
  type MenuAt,
  MenuPopover,
  Row,
  radius,
  Skeleton,
  Switch,
  size,
  space,
  type,
} from "@catodi/ui-core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ComponentRef, useRef, useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { askAgain } from "./again.tsx";
import { api, call, errorKey, music } from "./api.ts";
import { retryWhileDown } from "./home.ts";
import { t } from "./i18n.ts";
import { useSession } from "./session.tsx";
import { useMayNewAlbums, useToast } from "./shell.tsx";
import { Cover, Head, useOnce } from "./ui.tsx";
import { busyRetry, catalogueState, type MusicKind, newAlbumsNote, requestInput } from "./wishes.ts";

export type Requestable = Schemas["Requestable"];
export type { MusicKind } from "./wishes.ts";
export { requestInput, statusKey } from "./wishes.ts";

const KINDS = {
  album: "musicKindAlbum",
  ep: "musicKindEp",
  single: "musicKindSingle",
  track: "musicRequestKindTrack",
  artist: "musicRequestKindArtist",
} as const;

/** The search for what can be requested, one cache for the search page and an artist's own page. */
const searchFor = (kind: MusicKind, q: string) => ({
  queryKey: ["requestable", kind, q],
  staleTime: 10 * 60_000,
  retry: false,
  queryFn: () => call(api().GET("/api/v1/requests/search", { params: { query: { q, kind } } })),
});
type Found = Awaited<ReturnType<ReturnType<typeof searchFor>["queryFn"]>>;

/** Sends a request. `asked`: how it stands once it is made (by someone else counts too), for the row to show. */
export function useRequest(subject: string, kind: MusicKind) {
  const toast = useToast();
  const qc = useQueryClient();
  const [asked, setAsked] = useState<Schemas["RequestStatus"] | null>(null);
  const send = async (releases?: "all") => {
    try {
      const r = await call(api().POST("/api/v1/requests", { body: requestInput(subject, kind, releases) }));
      // Taken down here, but the download app did not take it: say why (Requests sends it again).
      if (r.status === "failed" && r.detail) toast(t(r.detail.code as never));
      setAsked(r.status);
      for (const k of ["requests", "requestable"]) qc.invalidateQueries({ queryKey: [k] });
    } catch (e) {
      const k = errorKey(e);
      if (k === "request.already-requested") setAsked("processing");
      // The library has it after all: ask again (broken) rather than a dead end, never for an artist (the server refuses).
      else if (!(k === "request.already-available" && kind !== "artist" && askAgain({ subject }))) toast(t(k));
    }
  };
  return { asked, send };
}
export const AskedBadge = ({ status }: { status: Schemas["RequestStatus"] }) => (
  <Badge label={t(status === "failed" ? "requestFailed" : "musicRequested")} kind="requested" />
);

/** An artist's "Always get new albums" (its search hit): whether it is on, the line that explains it, and the switch. */
function useNewAlbums(item: Requestable | undefined) {
  const toast = useToast();
  const qc = useQueryClient();
  const role = useSession().me?.role;
  const { once } = useOnce();
  const on = item?.newAlbums ?? null;
  const note = newAlbumsNote(on, role === "manager" || role === "admin");
  const show = (newAlbums: typeof on) =>
    qc.setQueriesData<Found>(
      { queryKey: ["requestable", "artist"] },
      (d) => d && { ...d, items: d.items.map((i) => (i.subject === item?.subject ? { ...i, newAlbums } : i)) },
    );
  // It flips at once; a refusal puts it back and says why, and then the server's own answer counts.
  const toggle = once(async () => {
    if (!item) return;
    if (on && !on.canStop) return toast(t(note));
    show(on ? null : { request: "", pending: false, canStop: true });
    try {
      if (on) await call(api().POST("/api/v1/requests/{rq}/cancel", { params: { path: { rq: on.request } } }));
      else {
        const r = await call(api().POST("/api/v1/requests", { body: requestInput(item.subject, "artist", "new") }));
        if (r.status === "failed") {
          show(null);
          toast(t((r.detail?.code ?? "requestFailed") as never));
        }
      }
    } catch (e) {
      show(on);
      // Someone else switched it on meanwhile: the answer below says so.
      if (errorKey(e) !== "request.already-requested") toast(t(errorKey(e)));
    }
    await Promise.all([["requests"], ["requestable", "artist"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
  });
  return { on: !!on, pending: !!on?.pending, note, toggle };
}

/**
 * An artist page's "Always get new albums", for people who may request where the download app can do it. Its place is
 * there from the start: nothing moves when the answer comes. An artist the catalogue does not know has no switch.
 */
export function NewAlbums({ ar, name }: { ar: string; name: string }) {
  const may = useMayNewAlbums();
  const r = useQuery({ ...searchFor("artist", name), enabled: may });
  const here = (r.data?.items ?? []).filter((i) => i.titleId === ar);
  // Two artists of one name: the one it is on for.
  const item = here.find((i) => i.newAlbums) ?? here[0];
  const { on, note, toggle } = useNewAlbums(item);
  if (!may) return null;
  const line =
    item || r.isPending
      ? note
      : r.data && r.data.catalogue !== "unreachable"
        ? "musicNewAlbumsUnknown"
        : "musicCatalogueUnreachable";
  return (
    <View style={styles.newAlbums}>
      <Row
        title={t("musicRequestNewAlbums")}
        detail={t(line)}
        end={
          <View style={styles.switch}>
            {item ? (
              <Switch label={t("musicRequestNewAlbums")} value={on} onChange={toggle} />
            ) : r.isPending ? (
              <Skeleton style={styles.waitingSwitch} />
            ) : null}
          </View>
        }
      />
    </View>
  );
}

/** The catalogue's own picture of a hit or a request, an artist's round: over the letter, which shows where it has none
 *  or cannot be loaded (tour M38). */
export function RequestArt({ of }: { of: { name: string; kind: string; posterUrl: string | null } }) {
  const artist = of.kind === "artist";
  const round = artist ? 24 : radius.sm;
  return (
    <View>
      <Cover art={null} size={48} title={of.name} round={round} initials={artist} />
      {of.posterUrl ? (
        <Image
          source={{ uri: of.posterUrl }}
          {...decorative}
          style={[StyleSheet.absoluteFill, { borderRadius: round }]}
        />
      ) : null}
    </View>
  );
}

/** One requestable row: cover, name, kind and year, then one tap on "Wünschen"; afterwards the button is the status
 *  (answer 27). An artist opens a small menu instead with every album (answer 28) and "Always get new albums", which it
 *  keeps, to switch that off again. */
function RequestableRow({ item }: { item: Requestable }) {
  const kind = item.kind as MusicKind;
  const { asked, send } = useRequest(item.subject, kind);
  const albums = useNewAlbums(item);
  const mayNew = useMayNewAlbums();
  const [at, setAt] = useState<MenuAt | null>(null);
  const [missing, setMissing] = useState<number | null>(null);
  const more = useRef<ComponentRef<typeof View>>(null);
  const artist = kind === "artist";
  const status = asked ?? (item.requested ? "processing" : null);
  const open = () => {
    more.current?.measureInWindow((x, y, w, h) => setAt({ x: x + w, y: y + h + space[1], up: y, from: "button" }));
    if (!item.subject.startsWith("mbid:")) return;
    music<{ missing: number }>("GET", `/api/v1/music/artists/${item.subject.split(":").pop()}/albums`)
      .then((r) => setMissing(r.missing))
      .catch(() => setMissing(null));
  };
  const facts = [
    t(KINDS[item.release ?? kind]),
    item.year,
    item.tracks ? t("musicTracks", { n: item.tracks }) : null,
    artist && status ? t(status === "failed" ? "requestFailed" : "musicRequested") : null,
  ];
  return (
    <View style={styles.row}>
      <RequestArt of={item} />
      <View style={styles.grow}>
        <Text style={type.label} numberOfLines={3}>
          {item.name}
        </Text>
        <Text style={type.meta}>{facts.filter(Boolean).join(" · ")}</Text>
        {albums.on ? (
          <Text style={[type.meta, { color: color.sand }]}>
            {t("musicRequestNewAlbums")} · {t("musicNewAlbumsOn")}
          </Text>
        ) : null}
        {status === "pending" || albums.pending ? (
          <Text style={[type.meta, { color: color.sand }]}>{t("musicRequestApprover")}</Text>
        ) : null}
      </View>
      {status && !(artist && mayNew) ? (
        <AskedBadge status={status} />
      ) : (
        <View ref={more} collapsable={false}>
          <Button label={t("requestButton")} variant="outline" onPress={() => (artist ? open() : send())} />
        </View>
      )}
      {artist ? (
        <MenuPopover
          label={t("requestButton")}
          at={at}
          onClose={() => setAt(null)}
          sections={[
            {
              items: [
                ...(status
                  ? []
                  : [
                      {
                        label: missing == null ? t("musicRequestAll") : t("musicRequestMissing", { n: missing }),
                        icon: "plus" as const,
                        onPress: () => send("all"),
                      },
                    ]),
                ...(mayNew
                  ? [
                      {
                        label: t("musicRequestNewAlbums"),
                        sub: t(albums.note),
                        selected: albums.on,
                        onPress: albums.toggle,
                      },
                    ]
                  : []),
              ],
            },
          ]}
        />
      ) : null}
    </View>
  );
}

/** Search's "Not in the library" section, one kind at a time. It stays in place from the first keystroke: rows of the
 *  list's own height while it searches, the hits (the last ones, dimmed, while the next words' are on their way), "no
 *  matches", "no catalogue answers" while it asks again by itself (`busyRetry`), or a quiet "couldn't reach the
 *  catalogue"; "Try again" asks only the catalogue, at once. */
export function Requestables({ q, kind }: { q: string; kind: MusicKind }) {
  const r = useQuery({
    ...searchFor(kind, q),
    enabled: q.length >= 2,
    refetchInterval: (x) =>
      retryWhileDown(x) || busyRetry(catalogueState({ ...x.state, fetching: false }), x.state.dataUpdateCount),
    placeholderData: (last, of) => (of?.queryKey[1] === kind && last?.items.some((i) => !i.titleId) ? last : undefined),
  });
  const state = catalogueState({ data: r.data, fetching: r.isFetching, error: r.error });
  const items = (r.data?.items ?? []).filter((i) => !i.titleId);
  const line = (...keys: Parameters<typeof t>[0][]) => <Text style={type.meta}>{keys.map((k) => t(k)).join(" ")}</Text>;
  return (
    <View style={styles.section}>
      <Head title={t("musicNotInLibrary")} note={t("musicNotInLibraryNote")} />
      {state === "items" ? (
        <View style={[styles.section, r.isPlaceholderData && { opacity: 0.55 }]}>
          {items.map((i) => (
            <RequestableRow key={i.subject} item={i} />
          ))}
        </View>
      ) : state === "searching" ? (
        <View role="status" aria-label={t("musicCatalogueSearching")} style={styles.section}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} delay={0} style={styles.waiting} />
          ))}
        </View>
      ) : (
        <View role="status" style={styles.status}>
          {state === "none"
            ? line("musicCatalogueNone")
            : state === "unreachable"
              ? line("musicCatalogueUnreachable")
              : state === "busy"
                ? line("musicCatalogueBusy", "musicAutoRetry")
                : line("musicCatalogueSearching")}
          {state === "none" ? null : (
            <Button label={t("retry")} variant="ghost" disabled={r.isFetching} onPress={() => void r.refetch()} />
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  newAlbums: { maxWidth: 640 },
  // As tall as the switch, with or without one.
  switch: { minHeight: size.touch, justifyContent: "center" },
  waitingSwitch: { width: 52, height: 32, borderRadius: radius.pill },
  waiting: { height: 64, maxWidth: 640, borderRadius: radius.md },
  section: { gap: space[2] },
  row: { flexDirection: "row", alignItems: "center", gap: space[3], minHeight: 64, flexWrap: "wrap" },
  grow: { flex: 1, minWidth: 140 },
  // As tall as the Try again button, so the line does not jump when it comes or goes.
  status: { flexDirection: "row", alignItems: "center", gap: space[3], minHeight: size.touch, flexWrap: "wrap" },
});
