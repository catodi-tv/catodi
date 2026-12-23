// "Neu und bald" (board DeskNew) and the Home row "Gerade beliebt": an entry says what it is and offers one thing, play
// it when the library has it, wish it when it does not (or only its language), show the state of a wish.
// Kids and people who may not request see no wish buttons (and the server sends kids no TMDB entries at all).
import type { Schemas } from "@catodi/client";
import {
  Button,
  ContentRow,
  color,
  Focusable,
  isTV,
  Picture,
  PosterCard,
  type PressState,
  radius,
  space,
  type,
} from "@catodi/ui-core";
import { useState } from "react";
import { type StyleProp, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from "react-native";
import { api, call } from "./api";
import { entryAction, type NewEntry, shortDate } from "./discover";
import { art, openTitle } from "./home-ui";
import { lang, t } from "./i18n";
import { langName } from "./library";
import { canRequest } from "./requests";
import { RequestButtons, RequestSheet, useRequestAction, useRequests } from "./requests-ui";
import { useNewTab } from "./screens";
import { useSession } from "./session";

/** "Serie · 2024 · Out 16 Dec": the entry's kind, year and what the date means. */
export function entryMeta(e: NewEntry, tab: Schemas["NewTab"], now = Date.now()): string {
  const day = new Date(now).toISOString().slice(0, 10);
  const date = e.date
    ? t(tab === "added" ? "newAddedOn" : e.date > day ? "newReleaseOn" : "newReleaseSince", {
        date: shortDate(e.date, lang(), now),
      })
    : null;
  return [
    t(e.kind === "movie" ? "requestKindMovie" : "requestKindSeries"),
    e.year,
    e.newEpisodes ? t("newEpisodesN", { n: e.newEpisodes }) : null,
    date,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The one thing an entry offers (see `entryAction`). */
export function EntryAction({ e }: { e: NewEntry }) {
  const { me } = useSession();
  const may = canRequest(me);
  const mine = useRequests({ mine: true }, may);
  const open = (mine.data?.items ?? []).find(
    (r) => r.subject === e.subject && ["pending", "approved", "processing"].includes(r.status),
  );
  const cancel = useRequestAction((rq: string) =>
    call(api().POST("/api/v1/requests/{rq}/cancel", { params: { path: { rq } } })),
  );
  const action = entryAction(e, { mayRequest: may, requested: !!open });
  if (action === "none") return null;
  const play = (
    <Button
      label={t("requestWatch")}
      name={`${t("requestWatch")}, ${e.name}`}
      variant="outline"
      onPress={() => e.titleId && openTitle(e.titleId)}
    />
  );
  if (action === "play") return play;
  if (action === "requested")
    return (
      <View style={styles.pills}>
        {open?.status === "pending" ? (
          <Button
            label={t("requestCancel")}
            name={`${t("requestCancel")}, ${e.name}`}
            variant="ghost"
            onPress={() => cancel.mutate(open.id)}
          />
        ) : null}
      </View>
    );
  const subject = e.subject as string;
  if (action === "play-wish-lang")
    return (
      <View style={styles.pills}>
        {play}
        <RequestButtons
          subject={subject}
          kind={e.kind}
          langs={[e.missingLang as string]}
          what={e.name}
          label={(l) => t("requestIn", { lang: l ? langName(l) : "" })}
          sheet
        />
      </View>
    );
  return <RequestButtons subject={subject} kind={e.kind} what={e.name} sheet />;
}

/** A status line: a dot in the status colour and a word ("Nicht da", "In der Mediathek", "Deutsch fehlt"). */
export function Status({ tone, text }: { tone: "none" | "ok" | "info"; text: string }) {
  const tint = tone === "ok" ? color.available : tone === "info" ? color.requested : color.dust;
  return (
    <View style={styles.status}>
      <View style={[styles.dot, { backgroundColor: tint }]} aria-hidden />
      <Text style={[type.caption, { color: tint, fontWeight: tone === "none" ? "400" : "700" }]}>{text}</Text>
    </View>
  );
}

/**
 * One entry as a row of the list (DeskNew): poster, name, meta, a status line and the one action. The poster and name
 * open it: the title page when the library has it, else the request sheet (what it is, and the request).
 */
export function NewRow({ e, tab, first }: { e: NewEntry; tab: Schemas["NewTab"]; first: boolean }) {
  const { me } = useSession();
  const phone = useWindowDimensions().width < 768;
  const may = canRequest(me);
  const mine = useRequests({ mine: true }, may);
  const [sheet, setSheet] = useState(false);
  const asked = (mine.data?.items ?? []).some(
    (r) => r.subject === e.subject && ["pending", "approved", "processing"].includes(r.status),
  );
  const status = e.titleId
    ? e.missingLang
      ? { tone: "info" as const, text: t("newMissingLang", { lang: langName(e.missingLang) }) }
      : tab === "added" // every row there is in the library: saying so on each is noise
        ? null
        : { tone: "ok" as const, text: t("newInLibrary") }
    : asked
      ? { tone: "info" as const, text: t("newRequested") }
      : e.subject
        ? { tone: "none" as const, text: t("newNotThere") }
        : null;
  return (
    <View style={[styles.row, !first && styles.hair, phone && styles.rowPhone]}>
      <Focusable
        focusInside
        role="link"
        aria-label={e.name}
        disabled={!e.titleId && !e.subject}
        onPress={() => (e.titleId ? openTitle(e.titleId) : setSheet(true))}
        style={(s: PressState) => [styles.open, isTV && s.focused && styles.openTv]}
      >
        <View style={styles.poster}>
          <Picture uri={e.poster ? art(e.poster) : e.posterUrl} ratio={2 / 3} small title={e.name} />
        </View>
        <View style={styles.text}>
          <Text style={type.label} numberOfLines={1}>
            {e.name}
          </Text>
          <Text style={type.meta} numberOfLines={1}>
            {entryMeta(e, tab)}
          </Text>
          {status ? <Status {...status} /> : null}
        </View>
      </Focusable>
      <View style={[styles.end, phone && styles.endPhone]}>
        <EntryAction e={e} />
      </View>
      {sheet && e.subject ? (
        <RequestSheet
          subject={e.subject}
          kind={e.kind}
          langs={asked ? [] : undefined}
          onClose={() => setSheet(false)}
        />
      ) : null}
    </View>
  );
}

/**
 * "Gerade beliebt" on Home: a row of posters with the wish button under each; nothing without entries. `style` wraps
 * it (Home's native list gives each section its gap and gutter) only when it has entries.
 */
export function TrendingRow({ style }: { style?: StyleProp<ViewStyle> }) {
  const { width } = useWindowDimensions();
  const q = useNewTab("trending");
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  const w = width < 768 ? 120 : 160;
  const row = (
    <ContentRow
      title={t("homeTrending")}
      caption={t("homeTrendingCaption")}
      arrows={{ back: t("rowBack"), next: t("rowNext") }}
      level={3}
    >
      {items.map((e) => (
        <View key={e.subject ?? e.name} style={{ width: w, gap: space[2] }}>
          <PosterCard
            title={e.name}
            image={e.poster ? art(e.poster) : e.posterUrl}
            meta={[e.year, e.titleId ? t("newInLibrary") : null].filter(Boolean).join(" · ") || undefined}
            width={w}
            href={e.titleId ? `/title/${e.titleId}` : undefined}
            onPress={e.titleId ? () => openTitle(e.titleId as string) : undefined}
          />
          {e.titleId && !e.missingLang ? null : <EntryAction e={e} />}
        </View>
      ))}
    </ContentRow>
  );
  return style ? <View style={style}>{row}</View> : row;
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingVertical: space[2],
    paddingHorizontal: space[4],
    minHeight: 92,
  },
  hair: { boxShadow: `inset 0 1px 0 ${color.line}` },
  status: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  rowPhone: { flexWrap: "wrap" },
  endPhone: { width: "100%", alignItems: "flex-start" },
  open: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    cursor: "pointer",
    ...(isTV ? { padding: space[3], borderRadius: radius.md } : {}),
  },
  openTv: { backgroundColor: color.ink3, boxShadow: `inset 0 0 0 4px ${color.amber}` },
  poster: { width: isTV ? 64 : 48 },
  text: { flex: 1, minWidth: 0, gap: 2 },
  end: { flexShrink: 0, alignItems: "flex-end" },
  pills: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
});
