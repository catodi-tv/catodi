// Discover's parts: the card of a title the library may lack, a row of them (Home's "Trending" too), the person's own
// requests in short, and the filter panel. What a filter means: discover.ts.
import type { Schemas } from "@catodi/client";
import type { Key } from "@catodi/i18n";
import {
  Button,
  CardSkeleton,
  Chip,
  ContentRow,
  color,
  Field,
  Focusable,
  isTV,
  type MenuAt,
  PosterCard,
  posterWidth,
  radius,
  space,
  type,
} from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { type Href, router } from "expo-router";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Platform, type StyleProp, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from "react-native";
import { api, call } from "./api";
import {
  type DiscoverCard as Card,
  type DiscoverType,
  datedRow,
  discoverMeta,
  type Explore,
  type ExploreWords,
  exploreAll,
  exploreCount,
  exploreHref,
  exploreMore,
  flip,
  type Named,
  ORIGINALS,
  OUT,
  RATINGS,
  rowList,
  SOON_WHEN,
  TYPES,
  WHEN,
  withType,
} from "./discover";
import { FilterSheet, filterWords, Group, PanelScroll } from "./filter-ui";
import { art } from "./home-ui";
import { lang, t } from "./i18n";
import { langName } from "./library";
import { discoverHref, openDiscover } from "./open-subject";
import { useScope } from "./query";
import { canRequest, type Request, requestSteps, statusText } from "./requests";
import { useRequests, useTargets } from "./requests-ui";
import { useDiscover, useTags } from "./screens";
import { useSession } from "./session";

type Row = Schemas["DiscoverScreen"]["rows"][number];

const ROW: Record<Row["key"], Key> = {
  episodes: "discoverRowEpisodes",
  added: "discoverRowAdded",
  home: "discoverRowHome",
  anime: "discoverRowAnime",
  series: "discoverRowSeries",
  trending: "discoverRowTrending",
  cinema: "discoverRowCinema",
  soon: "discoverRowSoon",
};
export const TYPE: Record<DiscoverType, Key> = { movie: "navMovies", series: "navShows", anime: "discoverAnime" };

/** The words of the filters; `genres` are the type's, from the list's answer. */
export const exploreWords = (genres: readonly Named[]): ExploreWords => ({
  when: (w) =>
    w === "month" || w === "season" || w === "year"
      ? t(({ month: "discoverWhenMonth", season: "discoverWhenSeason", year: "discoverWhenYear" } as const)[w])
      : filterWords.decade(w),
  out: (o) => t(({ home: "discoverOutHome", cinema: "discoverRowCinema", soon: "discoverRowSoon" } as const)[o]),
  score: filterWords.rating,
  genre: (id) => genres.find((g) => g.id === id)?.name ?? t("browseGenre"),
  original: langName,
  hideOwned: t("discoverHideOwned"),
});

const OPEN = ["pending", "approved", "processing"];
/** My requests, newest change first (none without the right), and the subjects still on their way. */
export function useMine() {
  const { me } = useSession();
  const q = useRequests({ mine: true }, canRequest(me));
  const items = q.data?.items;
  const settled = !canRequest(me) || !q.isPending;
  return useMemo(
    () => ({
      settled,
      items: items ?? [],
      asked: new Set((items ?? []).filter((r) => OPEN.includes(r.status)).map((r) => r.subject)),
    }),
    [items, settled],
  );
}

/** A title, in the library or not: poster, name, score and date, and its mark (in the library, requested). */
export function DiscoverCard({
  c,
  width,
  asked,
  dated,
  owned = true,
}: {
  c: Card;
  width: number;
  asked: ReadonlySet<string>;
  /** The line under it says the date the row is about; else the year. */
  dated: boolean;
  /** Off in the library's own rows: every title there is in it. */
  owned?: boolean;
}) {
  const requested = !!c.subject && asked.has(c.subject);
  const badge = requested ? t("newRequested") : owned && c.titleId ? t("discoverOwned") : undefined;
  const meta = c.newEpisodes ? t("newEpisodesN", { n: c.newEpisodes }) : discoverMeta(c, dated, lang());
  const why = c.missingLang ? t("newMissingLang", { lang: langName(c.missingLang) }) : undefined;
  return (
    <PosterCard
      title={c.name}
      image={c.poster ? art(c.poster) : c.posterUrl}
      meta={meta || undefined}
      why={why}
      badge={badge}
      badgeKind={requested ? "requested" : undefined}
      label={[c.name, t(c.kind === "movie" ? "requestKindMovie" : "requestKindSeries"), meta, badge, why]
        .filter(Boolean)
        .join(", ")}
      width={width}
      href={discoverHref(c)}
      onPress={() => openDiscover(c)}
    />
  );
}

/** One of Discover's rows; "See all" opens the list behind it. */
export function DiscoverRow({
  row,
  types,
  asked,
  title = t(ROW[row.key]),
  level = 2,
}: {
  row: Row;
  types: readonly DiscoverType[];
  asked: ReadonlySet<string>;
  title?: string;
  level?: 2 | 3;
}) {
  const { width } = useWindowDimensions();
  const all = rowList(row.key, types);
  return (
    <ContentRow
      title={title}
      arrows={{ back: t("rowBack"), next: t("rowNext") }}
      level={level}
      more={all ? { label: t("homeSeeAll"), onPress: () => router.push(exploreHref(all) as Href) } : undefined}
    >
      {row.items.map((c) => (
        <DiscoverCard
          key={c.titleId ?? c.subject}
          c={c}
          width={posterWidth(width)}
          asked={asked}
          dated={datedRow(row.key)}
          owned={row.key !== "episodes" && row.key !== "added"}
        />
      ))}
    </ContentRow>
  );
}

/**
 * "Trending" on Home: Discover's row; nothing without entries. `style` wraps it (Home's native list gives each section
 * its gap and gutter) only when it has entries.
 */
export function TrendingRow({ style }: { style?: StyleProp<ViewStyle> }) {
  const screen = useDiscover().data;
  const { asked } = useMine();
  const trending = screen?.rows.find((r) => r.key === "trending");
  if (!screen || !trending) return null;
  const row = <DiscoverRow row={trending} types={screen.types} asked={asked} title={t("homeTrending")} level={3} />;
  return style ? <View style={style}>{row}</View> : row;
}

/**
 * What a search finds outside the library (TMDB, through the server), for people with somewhere to send a request;
 * undefined: not for this person, or too short to ask.
 */
export function useRequestable(q: string) {
  const { me } = useSession();
  const scope = useScope();
  const targets = useTargets(canRequest(me));
  const on = q.length >= 2 && canRequest(me) && !!targets.data?.items.some((x) => x.enabled);
  const found = useQuery({
    queryKey: [...scope, "requests", "search", q, "most"],
    // Everything the catalogue finds: what the library has takes places too, and only the rest shows.
    queryFn: () => call(api().GET("/api/v1/requests/search", { params: { query: { q, limit: 40 } } })),
    enabled: on,
    retry: false,
    placeholderData: (prev) => prev,
  });
  if (!on) return undefined;
  const all = found.data?.items ?? [];
  const items = all.filter((x) => !x.titleId);
  return {
    items,
    /** How many of the hits the library has. */
    have: all.length - items.length,
    loading: found.isPending,
    down: !!found.error || found.data?.catalogue === "unreachable",
    fetching: found.isFetching,
    retry: () => void found.refetch(),
  };
}

/** Search's "Not in the library": a row under the library's hits; a card opens the title's page, where it is requested. */
export function RequestableRow({ found }: { found: Found }) {
  const width = posterWidth(useWindowDimensions().width);
  const { asked } = useMine();
  if (found.down) return <CatalogueDown found={found} />;
  if (!found.loading && !found.items.length) return null;
  return (
    <ContentRow title={t("personNotInLibrary")} arrows={{ back: t("rowBack"), next: t("rowNext") }}>
      {found.loading
        ? // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity
          Array.from({ length: 7 }, (_, i) => <CardSkeleton key={i} width={width} />)
        : found.items.map((x) => <RequestableCard key={x.subject} x={x} width={width} asked={asked} />)}
    </ContentRow>
  );
}

type Found = NonNullable<ReturnType<typeof useRequestable>>;

/** A title the library lacks, found by name; it opens its page, where it is requested. */
export function RequestableCard({
  x,
  width,
  asked,
}: {
  x: Found["items"][number];
  width: number;
  asked: ReadonlySet<string>;
}) {
  const kind = t(x.kind === "movie" ? "requestKindMovie" : "requestKindSeries");
  const meta = [kind, x.year].filter(Boolean).join(" · ");
  const badge = asked.has(x.subject) ? t("newRequested") : undefined;
  return (
    <PosterCard
      title={x.name}
      image={x.posterUrl}
      meta={meta}
      badge={badge}
      badgeKind={badge ? "requested" : undefined}
      label={[x.name, meta, badge].filter(Boolean).join(", ")}
      width={width}
      href={discoverHref(x)}
      onPress={() => openDiscover(x)}
    />
  );
}

/** The catalogue did not answer: says so, with "Try again". */
export const CatalogueDown = ({ found }: { found: Found }) => (
  <View role="status" style={styles.down}>
    <Text style={type.meta}>{t("musicCatalogueUnreachable")}</Text>
    <Button label={t("retry")} variant="ghost" disabled={found.fetching} onPress={found.retry} />
  </View>
);

/** My requests in short: three (a phone: one), those under way first, each opens its title; and the way to all. */
export function MyRequests({ items }: { items: readonly Request[] }) {
  const phone = useWindowDimensions().width < 768;
  const over = (r: Request) => (OPEN.includes(r.status) ? 0 : 1);
  const some = items.filter((r) => r.status !== "cancelled").sort((a, b) => over(a) - over(b));
  if (!some.length) return null;
  return (
    <View role="region" aria-label={t("requestsMine")} style={[styles.mine, phone && styles.minePhone]}>
      <Text role="heading" aria-level={2} style={[type.label, phone && styles.mineTitle]}>
        {t("requestsMine")}
      </Text>
      {some.slice(0, phone ? 1 : 3).map((r) => {
        const tint = { available: color.available, failed: color.danger, progress: color.requested, ended: color.sand }[
          requestSteps(r).state
        ];
        return (
          <Focusable
            key={r.id}
            role="link"
            aria-label={`${r.name}, ${statusText(r, t)}`}
            onPress={() => openDiscover(r)}
            style={styles.wish}
          >
            <Text style={type.label} numberOfLines={1}>
              {r.name}
            </Text>
            <View style={styles.status}>
              <View style={[styles.dot, { backgroundColor: tint }]} aria-hidden />
              <Text style={[type.caption, styles.wishText, { color: tint }]} numberOfLines={1}>
                {statusText(r, t)}
              </Text>
            </View>
          </Focusable>
        );
      })}
      <Button
        label={t("homeSeeAll")}
        name={`${t("requestsMine")}: ${t("homeSeeAll")}`}
        variant="ghost"
        onPress={() => router.push("/requests")}
      />
    </View>
  );
}

/** Discover's filter panel. `onClose` leaves it; `onShow` (its main button) shows the list. */
export function ExplorePanel({
  at,
  f,
  set,
  types,
  genres,
  onClose,
  onShow,
}: {
  at: MenuAt;
  f: Explore;
  set: (f: Explore) => void;
  types: readonly DiscoverType[];
  genres: readonly Named[];
  onClose: () => void;
  onShow: () => void;
}) {
  const w = exploreWords(genres);
  const [more, setMore] = useState(exploreMore(f));
  /** Chips of which one is on, "All" first. */
  const oneOf = <T extends string | number>(
    all: readonly T[],
    on: T | undefined,
    label: (v: T) => string,
    pick: (v: T | undefined) => void,
  ) =>
    [undefined, ...all].map((v) => (
      <Chip
        key={v ?? "all"}
        label={v === undefined ? t("filterSeenAll") : label(v)}
        on={on === v}
        onPress={() => pick(v)}
      />
    ));
  const originals = f.original && !ORIGINALS.some((l) => l === f.original) ? [f.original, ...ORIGINALS] : ORIGINALS;
  return (
    <FilterSheet
      at={at}
      onClose={onClose}
      foot={
        <>
          <Button label={t("discoverShow")} primary onPress={onShow} />
          <Button
            label={t("filterReset")}
            variant="ghost"
            onPress={() => set({ ...exploreAll(f.type), sort: f.sort })}
            disabled={!exploreCount(f)}
          />
        </>
      }
    >
      <Group label={t("discoverType")}>
        {TYPES.filter((x) => types.includes(x)).map((x) => (
          <Chip key={x} label={t(TYPE[x])} on={x === f.type} focus={x === f.type} onPress={() => set(withType(f, x))} />
        ))}
      </Group>
      <Group label={t("discoverWhen")}>
        {oneOf(f.out === "soon" ? SOON_WHEN : WHEN, f.when, w.when, (when) => set({ ...f, when }))}
      </Group>
      {f.out === "soon" ? null : (
        <Group label={t("sortRating")}>
          {oneOf(
            RATINGS,
            f.score,
            (n) => t("filterRatingValue", { n }),
            (score) => set({ ...f, score }),
          )}
        </Group>
      )}
      {genres.length ? (
        <Group label={t("browseGenre")}>
          {genres.map((g) => (
            <Chip
              key={g.id}
              label={g.name}
              on={f.genre.includes(g.id)}
              onPress={() => set({ ...f, genre: flip(f.genre, g.id) })}
            />
          ))}
        </Group>
      ) : null}
      {/* It stays where it is when the rest opens under it, so the remote keeps its place. */}
      <View style={styles.start}>
        <Button
          label={t(more ? "discoverLess" : "discoverMore")}
          icon={more ? "up" : "down"}
          variant="outline"
          onPress={() => setMore(!more)}
        />
      </View>
      {more ? (
        <>
          <Group label={t("discoverOut")}>
            {oneOf(f.type === "movie" ? OUT : OUT.filter((o) => o !== "cinema"), f.out, w.out, (out) =>
              set({ ...f, out }),
            )}
          </Group>
          <TagFilter tags={f.tag} set={(tag) => set({ ...f, tag })} />
          {f.type === "anime" ? null : (
            <Group label={t("discoverOriginal")}>
              {oneOf<string>(originals, f.original, langName, (original) => set({ ...f, original }))}
            </Group>
          )}
          <Group label={t("discoverLibrary")}>
            <Chip
              label={t("discoverHideOwned")}
              on={!!f.hideOwned}
              onPress={() => set({ ...f, hideOwned: !f.hideOwned || undefined })}
            />
          </Group>
        </>
      ) : null}
    </FilterSheet>
  );
}

/** Tags: a small search and what it finds as chips; the ones on when the search began stay in front. */
function TagFilter({ tags, set }: { tags: readonly Named[]; set: (tags: Named[]) => void }) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const top = useRef(0);
  const scrollTo = useContext(PanelScroll);
  // Only a new search moves the chips: one that jumped or vanished at a press would lose the remote's focus.
  const [first, setFirst] = useState(tags);
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(id);
  }, [text]);
  const found = useTags(q);
  const hits = q ? (found.data?.items ?? []) : [];
  const shown = [...first, ...hits.filter((h) => !first.some((x) => x.id === h.id))];
  return (
    <View style={styles.tags} onLayout={(e) => (top.current = e.nativeEvent.layout.y)}>
      <Field
        // A frame later: Android's own scroll to the focused field comes first. A mouse needs no jump.
        onFocus={Platform.OS === "web" ? undefined : () => requestAnimationFrame(() => scrollTo(top.current))}
        label={t("discoverTags")}
        placeholder={t("discoverTagSearch")}
        value={text}
        onChangeText={(v) => {
          setText(v);
          setFirst(tags);
        }}
        onSubmitEditing={() => setQ(text.trim())}
        autoCapitalize="none"
        maxLength={80}
      />
      {shown.length ? (
        <View role="group" aria-label={t("discoverTags")} style={styles.found}>
          {shown.map((x) => (
            <Chip
              key={x.id}
              label={x.name}
              on={tags.some((y) => y.id === x.id)}
              onPress={() => set(flip(tags, x, (a, b) => a.id === b.id))}
            />
          ))}
        </View>
      ) : null}
      {q && found.data && !found.isPlaceholderData && !hits.length ? (
        <Text style={type.meta} aria-live="polite">
          {t("discoverTagNone")}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  down: { flexDirection: "row", alignItems: "center", gap: space[3], flexWrap: "wrap" },
  mine: {
    flexDirection: "row",
    alignItems: "center",
    gap: isTV ? space[12] : space[6],
    paddingVertical: space[2],
    paddingHorizontal: space[5],
    borderRadius: radius.md,
    backgroundColor: color.ink2,
  },
  minePhone: { flexWrap: "wrap", columnGap: space[3], rowGap: 0, paddingHorizontal: space[4] },
  mineTitle: { width: "100%", color: color.sand },
  // TV: the remote's ring keeps clear of the words and of the next one.
  wish: {
    flex: 1,
    minWidth: 0,
    gap: 2,
    borderRadius: radius.xs,
    ...(isTV ? { paddingHorizontal: space[4], paddingVertical: space[2] } : null),
  },
  wishText: { flexShrink: 1, fontWeight: "700" },
  status: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  start: { flexDirection: "row" },
  tags: { gap: space[3] },
  found: { flexDirection: "row", flexWrap: "wrap", gap: isTV ? space[4] : space[2] },
});
