// The title page's parts: My list, the phone's action tiles, "Laden", the cast row with the crew, "Mehr wie das",
// the sticky title bar, the collection link and reporting a problem with the title. Each loads its own small call, so
// the title screen paints without waiting for them. Add to (addto.tsx) and Report open as sheets from the page's
// "More" menu; Share is the sheet in share.tsx.
import type { Schemas } from "@catodi/client";
import {
  Button,
  backRow,
  CastCard,
  ContentRow,
  castWidth,
  color,
  Field,
  Focusable,
  gutter,
  Icon,
  type IconName,
  isTV,
  isWeb,
  LanguageTable,
  Notice,
  Picture,
  PosterCard,
  type PressState,
  ProgressRing,
  posterWidth,
  radius,
  space,
  stateFill,
  type,
  useReveal,
} from "@catodi/ui-core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Href, router } from "expo-router";
import { type ComponentRef, type ReactNode, useRef, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { api, call, errorKey, serverBase } from "./api.ts";
import { useTitleMenu } from "./cardmenu.tsx";
import { cardFace, cardLabel, titleHref } from "./cards.tsx";
import {
  cancelDownload,
  type DownloadOffer,
  DownloadSheet,
  pauseDownload,
  resumeDownload,
  useRecords,
  useWho,
} from "./downloads.tsx";
import { useAction } from "./hooks.ts";
import { problemKey } from "./household.ts";
import { t } from "./i18n.ts";
import { artUrl } from "./library.ts";
import { Sheet, useOpen } from "./listparts.tsx";
import { useScope } from "./query.tsx";
import { boxSetText, type castAndCrew, castFits, downloadTile, relatedWhy, setOnList } from "./title.ts";
import { toast } from "./toast.ts";
import { goBack } from "./ui.tsx";

/** A card of the cast row: an actor with the part, or the crew with the job (`castAndCrew`). */
export type CastPerson = ReturnType<typeof castAndCrew<{ url: string } | null>>[number];

type Problem = Schemas["ContentProblem"];

/**
 * "Auf meine Liste" / "Auf meiner Liste": the watchlist toggle, glass and large over the title's backdrop, or a
 * phone action tile. Both labels share one cell (`swap`). The state comes with the title screen (`onList`), so the
 * label is right in the first paint; a change writes it into the cached screens.
 */
export function MyListToggle({
  ti,
  on,
  tile = false,
  compact = false,
}: {
  ti: string;
  on: boolean;
  tile?: boolean;
  compact?: boolean;
}) {
  const scope = useScope();
  const qc = useQueryClient();
  const act = useMutation({
    mutationFn: async (was: boolean) => {
      const p = { params: { path: { ref: ti } } };
      await call(was ? api().DELETE("/api/v1/me/watchlist/{ref}", p) : api().PUT("/api/v1/me/watchlist/{ref}", p));
      return !was;
    },
    // The label flips at once (optimistic); a refusal flips it back with the reason.
    onMutate: (was) => setOnList(qc, scope, ti, !was),
    onSuccess: () => {
      // Home's cards read My list's refs.
      void qc.invalidateQueries({ queryKey: [...scope, "watchlist", "refs"] });
    },
    onError: (e, was) => {
      setOnList(qc, scope, ti, was);
      toast(t(errorKey(e)), true);
    },
  });
  const toggle = () => act.mutate(on);
  const label = on ? t("myListOn") : t("myListAdd");
  const icon = on ? "check" : "plus";
  const disabled = act.isPending;
  if (tile)
    return (
      <ActionTile
        label={t("myList")}
        name={label}
        icon={icon}
        tint={on ? color.amber : color.cream}
        onPress={toggle}
        disabled={disabled}
      />
    );
  if (compact)
    return <Button label={label} icon={icon} iconOnly variant="outline" onPress={toggle} disabled={disabled} />;
  return (
    <Button
      label={label}
      swap={on ? t("myListAdd") : t("myListOn")}
      icon={icon}
      variant="glass"
      large
      onPress={toggle}
      disabled={disabled}
    />
  );
}

/** A phone action: an icon over a short label, no ground of its own; the actions of a row share its width. */
export function ActionTile({
  label,
  name = label,
  icon,
  tint = color.cream,
  glyph,
  onPress,
  disabled = false,
}: {
  label: string;
  /** The accessible name, when the short label does not say it all. */
  name?: string;
  icon: IconName;
  tint?: string;
  /** Drawn in the icon's place (the download's ProgressRing). */
  glyph?: ReactNode;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Focusable
      accessibilityRole="button"
      aria-label={name}
      onPress={onPress}
      disabled={disabled}
      style={(s: PressState) => [styles.tile, { backgroundColor: stateFill("transparent", color.cream, s) }]}
    >
      <View style={styles.tileIcon}>{glyph ?? <Icon name={icon} size={24} tint={tint} />}</View>
      <Text style={styles.tileText}>{label}</Text>
    </Focusable>
  );
}

/** A person's page (W8.7), the cast cards' link. */
export const personHref = (pe: string) => `/person/${pe}`;

/**
 * Besetzung (DeskFilm, PhoneFilm): the cast and then the crew ("Regie", "Idee"; `castAndCrew`) as cards with their
 * photo, or the initials without one, as many as fit in one row; "Alle 20 zeigen" beside the heading lays out all of
 * them. Each card is a link to the person's page.
 */
export function CastRow({ people }: { people: readonly CastPerson[] }) {
  const { width } = useWindowDimensions();
  const [all, setAll] = useState(false);
  const gap = width < 768 ? space[3] : space[5];
  const fits = castFits(width - 2 * gutter(width, isTV), castWidth(width), gap);
  const box = useRef<ComponentRef<typeof View>>(null);
  const reveal = useReveal(box);
  if (!people.length) return null;
  return (
    <View ref={box} onFocus={reveal} style={styles.cast} aria-label={t("titleCast")}>
      <View style={styles.rowhead}>
        <Text role="heading" aria-level={2} style={width < 768 ? type.t3 : type.section}>
          {t("titleCast")}
        </Text>
        {people.length > fits && !all ? (
          <Button label={t("castAll", { n: people.length })} variant="ghost" onPress={() => setAll(true)} />
        ) : null}
      </View>
      <View style={[styles.castGrid, { gap, paddingRight: gutter(width, isTV) }]}>
        {(all ? people : people.slice(0, fits)).map((c) => (
          <CastCard
            key={c.id}
            name={c.name}
            character={c.role}
            photo={c.photo ? artUrl(c.photo.url, serverBase()) : null}
            href={personHref(c.id)}
            onPress={() => router.push(personHref(c.id) as Href)}
          />
        ))}
      </View>
    </View>
  );
}

/**
 * "Mehr wie das" (DeskFilm, PhoneFilm, DeskSeries): titles from the library like this one, each card with its reason
 * in a `why` line, and the same card menu as every other row. Nothing until the call answers, and nothing when there
 * is nothing like it; it sits below the cast, out of the first screen, so it moves nothing that was in view.
 */
export function RelatedRow({ ti }: { ti: string }) {
  const scope = useScope();
  const w = posterWidth(useWindowDimensions().width);
  const { menu, sheet } = useTitleMenu();
  const related = useQuery({
    queryKey: [...scope, "related", ti],
    queryFn: () => call(api().GET("/api/v1/titles/{ti}/related", { params: { path: { ti } } })),
  });
  const items = related.data?.items ?? [];
  if (!items.length) return null;
  return (
    <>
      <ContentRow
        title={t("relatedTitle")}
        caption={t("relatedCaption")}
        arrows={{ back: t("rowBack"), next: t("rowNext") }}
      >
        {items.map(({ title: c, why }) => (
          <PosterCard
            key={c.id}
            href={titleHref(c.id)}
            menu={menu(c)}
            {...cardFace(c)}
            why={relatedWhy(why, t)}
            label={`${cardLabel(c)}, ${relatedWhy(why, t)}`}
            width={w}
            onPress={() => router.push({ pathname: "/title/[ti]", params: { ti: c.id } })}
          />
        ))}
      </ContentRow>
      {sheet}
    </>
  );
}

/**
 * Download (README build default 8; every device but a TV, and only with the download flag): one button.
 * Idle, a tap opens the quality choice. While it runs it shows where it is (preparing or downloading with a ring and
 * the percentage, paused, failed) and a tap opens a sheet to pause, resume, retry or cancel. Once every file is on the
 * device it says Downloaded and a tap opens Downloads. A phone action tile or a glass pill.
 */
export function DownloadButton({ offer, tile }: { offer: DownloadOffer; tile: boolean }) {
  const records = useRecords();
  const who = useWho() ?? { personId: "" };
  const [sheet, setSheet] = useState<"pick" | "status" | null>(null);
  const state = downloadTile(records, offer.titleId, records, { server: serverBase(), ...who });
  if (!offer.items.length && state.kind === "idle") return null;
  const pct = state.kind === "preparing" || state.kind === "saving" ? state.pct : null;
  const label = {
    idle: t("dlTile"),
    preparing: pct === null ? t("dlTileWaiting") : t("dlTilePreparing", { pct }),
    saving: pct === null ? t("dlTileWaiting") : t("dlTileLoading", { pct }),
    paused: t("dlTilePaused"),
    failed: t("dlTileFailed"),
    done: t("dlTileDone"),
  }[state.kind];
  const onPress =
    state.kind === "idle"
      ? () => setSheet("pick")
      : state.kind === "done"
        ? () => router.push("/downloads" as Href)
        : () => setSheet("status");
  const busy = state.kind === "preparing" || state.kind === "saving";
  const glyph = busy ? <ProgressRing value={pct === null ? null : pct / 100} /> : undefined;
  // A tile is narrow: the ring says it runs, and a failed one is tried again by the tap itself.
  const failed = state.kind === "failed";
  const short = busy && pct !== null ? `${pct} %` : failed ? t("retry") : label;
  const icon = state.kind === "done" ? "check" : state.kind === "failed" ? "close" : "download";
  const ids = state.kind === "idle" ? [] : state.ids;
  const act = (fn: (id: string) => Promise<void>) => async () => {
    setSheet(null);
    try {
      for (const id of ids) await fn(id);
    } catch (e) {
      toast(t(errorKey(e)), true);
    }
  };
  return (
    <>
      {tile ? (
        <ActionTile
          label={short}
          name={failed ? `${label}, ${short}` : label}
          icon={icon}
          glyph={glyph}
          onPress={failed ? act(resumeDownload) : onPress}
        />
      ) : (
        <Button
          label={label}
          // Reserved while the number counts up, so the buttons beside it stand still; else as wide as its word.
          swap={busy ? t("dlTileLoading", { pct: 100 }) : undefined}
          icon={icon}
          glyph={glyph}
          variant="glass"
          large
          onPress={onPress}
        />
      )}
      {sheet === "pick" ? <DownloadSheet offer={offer} onClose={() => setSheet(null)} /> : null}
      {sheet === "status" && state.kind !== "idle" && state.kind !== "done" ? (
        <Sheet title={offer.titleName} onClose={() => setSheet(null)}>
          <Text style={type.body}>{label}</Text>
          {busy ? <Button label={t("dlPause")} icon="pause" onPress={act(pauseDownload)} /> : null}
          {state.kind === "paused" || state.kind === "failed" ? (
            <Button
              label={state.kind === "failed" ? t("retry") : t("dlResume")}
              icon="play"
              primary
              onPress={act(resumeDownload)}
            />
          ) : null}
          <Button label={t("dlCancel")} icon="close" danger onPress={act(cancelDownload)} />
        </Sheet>
      ) : null}
    </>
  );
}

/**
 * The sticky title bar (board DeskFilmSticky, README build default 2): once the page scrolled past its hero it takes
 * the top bar's place (`useBarCover`), on the same `glass-bar` and at the same height, with Back where Back always
 * is, the poster, the name and a short line, the play button, My list and search. Desktop and tablet only.
 */
export function StickyBar({
  ti,
  onList,
  name,
  line,
  poster,
  play,
}: {
  ti: string;
  onList: boolean;
  name: string;
  line: string;
  poster: string | null;
  play: ReactNode;
}) {
  const { width } = useWindowDimensions();
  return (
    <View style={[styles.sticky, backRow(width), { paddingRight: gutter(width) }]} aria-label={name}>
      <Button label={t("back")} icon="back" iconOnly variant="ghost" onPress={goBack} />
      <View style={styles.stickyPoster}>
        <Picture uri={poster} ratio={2 / 3} />
      </View>
      <View style={styles.grow}>
        <Text style={type.t3} numberOfLines={1}>
          {name}
        </Text>
        <Text style={[type.caption, { color: color.sand }]} numberOfLines={1}>
          {line}
        </Text>
      </View>
      {play}
      <MyListToggle ti={ti} on={onList} compact />
      <Button label={t("navSearch")} icon="search" iconOnly variant="ghost" onPress={() => router.push("/search")} />
    </View>
  );
}

/**
 * The title's collection: "Teil der Sammlung „…“ · 3 Titel" under the overview (desktop), or a row with the count and
 * how much of it was watched (PhoneFilm). A link to the collection.
 */
export function CollectionLink({ box, row = false }: { box: Schemas["BoxSet"]; row?: boolean }) {
  const href = `/collections/${box.id}`;
  const open = () => router.push({ pathname: "/collections/[co]", params: { co: box.id } });
  const text = boxSetText(box, t);
  const name = t("titleInCollection", { name: box.name });
  return (
    <Focusable
      accessibilityRole="link"
      aria-label={row ? `${name}, ${text.meta}, ${text.watched}` : `${name} · ${text.meta}`}
      {...(isWeb ? ({ href } as object) : {})}
      onPress={open}
      style={(s: PressState) => [
        row ? styles.group : styles.inline,
        { backgroundColor: stateFill(row ? color.ink2 : "transparent", color.cream, s) },
      ]}
    >
      {(s: PressState) =>
        row ? (
          <>
            <Icon name="list" tint={color.amber} />
            <View style={styles.grow}>
              <Text style={type.label}>{name}</Text>
              <Text style={type.meta}>{[text.meta, text.watched].join(" · ")}</Text>
            </View>
            <Icon name="next" tint={color.sand} />
          </>
        ) : (
          <>
            <Icon name="list" tint={color.sand} />
            <Text style={[type.label, { color: color.sand }, s.hovered && styles.underline]}>
              {`${name} · ${text.meta}`}
            </Text>
          </>
        )
      }
    </Focusable>
  );
}

const PROBLEMS = Object.keys(problemKey) as Problem[];

/** "Report a problem": what is wrong with the title and a note; the admins see it, the answer shows in settings. */
export function ReportSheet({
  ti,
  series,
  itemId,
  copyId,
  onClose,
}: {
  ti: string;
  series: boolean;
  itemId?: string;
  copyId?: string;
  onClose: () => void;
}) {
  const [problem, setProblem] = useState<Problem | null>(null);
  const [note, setNote] = useState("");
  const act = useAction();
  const open = useOpen();
  const send = () =>
    act.run(async () => {
      if (!problem) return;
      await call(
        api().POST("/api/v1/content-reports", {
          body: {
            titleId: ti,
            problem,
            ...(itemId ? { itemId } : {}),
            ...(copyId ? { copyId } : {}),
            ...(note.trim() ? { note: note.trim() } : {}),
          },
        }),
      ).catch((e) => {
        // Closed while it was sending: the sheet cannot say it any more.
        if (!open.current) toast(t(errorKey(e)), true);
        throw e;
      });
      if (open.current) onClose();
      toast(t("contentSent"));
    });
  return (
    <Sheet
      title={t("playerReport")}
      onClose={onClose}
      foot={
        <>
          {act.error ? <Notice text={act.error} danger /> : null}
          <Button label={t("playerReportSend")} onPress={send} disabled={act.busy || !problem} primary large />
        </>
      }
    >
      <LanguageTable
        label={t("contentProblem")}
        rows={PROBLEMS.filter((p) => series || p !== "missing-episode").map((p) => ({
          key: p,
          title: t(problemKey[p]),
        }))}
        value={problem}
        onSelect={(p) => setProblem(p as Problem)}
        onRequest={() => {}}
      />
      <Field label={t("contentNote")} value={note} onChangeText={setNote} maxLength={1000} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  tile: {
    flex: 1,
    minHeight: 60,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 2,
    paddingVertical: space[2],
    borderRadius: radius.md,
  },
  tileIcon: { height: 24, justifyContent: "center" },
  tileText: { ...type.caption, fontSize: 12, lineHeight: 16, color: color.sand, textAlign: "center" },
  cast: { gap: space[4] },
  rowhead: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 14, minHeight: 44 },
  castGrid: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start" },
  inline: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: space[2],
    minHeight: 44,
    paddingHorizontal: space[2],
    marginLeft: -space[2],
    borderRadius: radius.sm,
  },
  underline: { textDecorationLine: "underline" },
  group: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    minHeight: 64,
    paddingVertical: 14,
    paddingHorizontal: space[4],
    borderRadius: radius.lg,
  },
  grow: { flex: 1, minWidth: 0 },
  sticky: { height: 72, flexDirection: "row", alignItems: "center", gap: space[4] },
  stickyPoster: { width: 32, borderRadius: 6, overflow: "hidden" },
});
