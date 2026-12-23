// Browse films or shows (boards DeskBrowse and PhoneBrowse): the heading with the order and genre selects, the
// language chips and a grid that fills the width (3 columns on a phone, 7 at 1440), 60 cards at a time. Every card
// has the card menu; "Mehr zeigen" keeps the place and moves the focus to the first new card; Back from a title
// lands where the person was (src/place-ui.ts).
import {
  Button,
  color,
  Empty,
  Focusable,
  gutter,
  Icon,
  isTV,
  isWeb,
  listWindow,
  type MenuAt,
  MenuPopover,
  type PressState,
  radius,
  size,
  space,
  stateFill,
  tvLit,
  type,
} from "@catodi/ui-core";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { FlatList, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useTitleMenu } from "../../src/cardmenu";
import { CardGrid, ChipBar, GridRow, useGridRows } from "../../src/cards";
import { type Filters, filterLine, filterQuery, filtersFrom } from "../../src/discover";
import { ActiveFilters, FilterButton, FilterPanel, filterWords } from "../../src/filter-ui";
import { lang, t } from "../../src/i18n";
import { chipStore } from "../../src/library";
import { cardAt, usePlace } from "../../src/place-ui";
import { type Sort, useBrowse } from "../../src/screens";
import { Failed, Gone } from "../../src/ui";

const SORTS: readonly Sort[] = ["added", "name", "year", "rating"];

/** The page's widest column. */
const MAX = isTV ? 1920 : 1600;

export default function Browse() {
  const params = useLocalSearchParams<{
    kind: string;
    genre?: string;
    sort?: string;
    seen?: string;
    decade?: string;
    rating?: string;
    picture?: string;
  }>();
  const kind = params.kind === "series" ? "series" : "movie";
  // Genre, order and filters live in the URL (VAPP-2): a reload or a shared link keeps them; Home's genre tiles open
  // Browse already filtered (`?genre=`).
  const genre = params.genre || null;
  const sort: Sort = SORTS.find((x) => x === params.sort) ?? "added";
  const filters = filtersFrom(params);
  const setGenre = (g: string | null) => router.setParams({ genre: g ?? undefined });
  const setSort = (v: Sort) => router.setParams({ sort: v === "added" ? undefined : v });
  const setFilters = (f: Filters) => {
    const q = filterQuery(f);
    router.setParams({ ...q, rating: q.rating ? String(q.rating) : undefined });
  };
  // The open menu floats over the grid (MenuPopover): nothing on the page moves.
  const [open, setOpen] = useState<{ which: "sort" | "genre" | "filter"; at: MenuAt } | null>(null);
  const browse = useBrowse(kind, genre ?? undefined, sort, filters);
  const { width } = useWindowDimensions();
  const phone = width < 768;
  const first = browse.data?.pages[0];
  const cards = browse.data?.pages.flatMap((p) => p.items) ?? [];
  const { menu: cardMenu, sheet } = useTitleMenu();
  const place = usePlace(!!browse.data);
  // "Mehr zeigen": the index of the first card the next page brings, focused once it is there.
  const firstNew = useRef<number | null>(null);
  useEffect(() => {
    const n = firstNew.current;
    if (n === null || cards.length <= n) return;
    firstNew.current = null;
    cardAt(place.current, n)?.focus({ preventScroll: true });
  }, [cards.length, place]);
  const sorts: { value: Sort; label: string }[] = [
    { value: "added", label: t("sortAdded") },
    { value: "name", label: t("sortName") },
    { value: "year", label: t("sortYear") },
    { value: "rating", label: t("sortRating") },
  ];
  const genres = [
    { value: null, label: t("browseAllGenres") },
    ...(first?.genres ?? []).map((g) => ({ value: g.id, label: g.name })),
  ];
  const menu = <V,>(label: string, options: { value: V; label: string }[], value: V, set: (v: V) => void) => (
    <MenuPopover
      label={label}
      at={open?.at ?? null}
      onClose={() => setOpen(null)}
      sections={[
        { items: options.map((o) => ({ label: o.label, selected: o.value === value, onPress: () => set(o.value) })) },
      ]}
    />
  );

  const pad = gutter(width, isTV);
  const frame = { paddingHorizontal: pad, paddingTop: phone ? space[4] : 40, paddingBottom: space[16] };
  const grid = useGridRows(cards, Math.min(width, MAX) - 2 * pad);
  const head = (
    <>
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text role="heading" aria-level={1} style={[type.t1, !phone && styles.bigTitle]}>
            {t(kind === "series" ? "navShows" : "navMovies")}
          </Text>
          {/* Always there (a space when empty), so the heading's height never changes under an open Filter panel. */}
          <Text style={[phone ? type.caption : type.body, { color: color.sand }]} numberOfLines={phone ? 2 : 1}>
            {(first && (first.matches !== first.total || genre)
              ? [t("filterOf", { n: first.matches, total: first.total }), filterLine(filters, filterWords, lang())]
                  .filter(Boolean)
                  .join(" · ")
              : "") || "\u00a0"}
          </Text>
        </View>
        <View style={styles.selects}>
          <FilterButton
            filters={filters}
            open={open?.which === "filter"}
            onOpen={(at) => setOpen({ which: "filter", at })}
          />
          <Select
            label={t("browseSort")}
            value={sorts.find((s) => s.value === sort)?.label ?? ""}
            showLabel={!phone}
            open={open?.which === "sort"}
            onOpen={(at) => setOpen({ which: "sort", at })}
          />
          {/* Shown while loading too, so the heading keeps its shape; gone only when there are no genres. */}
          {!first || first.genres.length ? (
            <Select
              label={t("browseGenre")}
              value={genres.find((g) => g.value === genre)?.label ?? ""}
              showLabel={!phone}
              open={open?.which === "genre"}
              onOpen={(at) => setOpen({ which: "genre", at })}
            />
          ) : null}
        </View>
      </View>
      <ActiveFilters filters={filters} set={setFilters} />
      <FilterPanel
        at={open?.which === "filter" ? open.at : null}
        filters={filters}
        set={setFilters}
        matches={first?.matches}
        kind={kind}
        onClose={() => setOpen(null)}
      />
      {open?.which === "sort" ? menu(t("browseSort"), sorts, sort, setSort) : null}
      {open?.which === "genre" ? menu(t("browseGenre"), genres, genre, setGenre) : null}
      {browse.error ? null : <ChipBar chips={first?.chips} onChange={chipStore.set} />}
      <Failed of={browse} />
      {browse.data && cards.length === 0 ? (
        Object.values(filters).some((v) => (Array.isArray(v) ? v.length : v)) ? (
          <Empty title={t("filterNone")} body={t("filterNoneBody")} />
        ) : (
          <Empty title={t(kind === "series" ? "browseNoShows" : "browseNoMovies")} body={t("browseEmptyBody")} />
        )
      ) : null}
    </>
  );
  const skeletons = !browse.data && !browse.error ? 14 : 0;
  const more = browse.hasNextPage ? (
    <Button
      label={t("browseMore")}
      onPress={() => {
        firstNew.current = cards.length;
        browse.fetchNextPage();
      }}
      disabled={browse.isFetchingNextPage}
    />
  ) : null;
  if (params.kind !== "movie" && params.kind !== "series")
    return <Gone title={t("notFoundTitle")} body={t("notFoundBody")} />;
  // The web keeps one ScrollView: its place restore and "Mehr zeigen"'s focus find the cards in the DOM.
  if (isWeb)
    return (
      <ScrollView style={styles.page}>
        <View ref={place} role="main" style={[styles.column, styles.stack, frame]}>
          {head}
          {cards.length || !browse.data ? <CardGrid cards={cards} menu={cardMenu} skeletons={skeletons} /> : null}
          {more}
          {sheet}
        </View>
      </ScrollView>
    );
  // Native (phone and TV, APP-51): the grid's rows are a virtualised list, so only the rows near the screen mount.
  // Each row's gap is its own top margin, never `gap` on the list (the spacers of unmounted rows would get one too).
  return (
    <FlatList
      style={styles.page}
      contentContainerStyle={[styles.column, frame]}
      {...listWindow("page", isTV, Platform.OS === "android")}
      ListHeaderComponent={
        <View role="main" style={styles.stack}>
          {head}
          {skeletons ? <CardGrid cards={[]} skeletons={skeletons} /> : null}
        </View>
      }
      data={grid.rows}
      keyExtractor={rowKey}
      renderItem={({ item, index }) => (
        <View style={{ marginTop: index ? grid.gap.row : space[6] }}>
          <GridRow cards={item} width={grid.card} gap={grid.gap.column} menu={cardMenu} />
        </View>
      )}
      ListFooterComponent={
        <View style={{ marginTop: space[6] }}>
          {more}
          {sheet}
        </View>
      }
    />
  );
}

// A row's place in the grid: pages only append, so row i stays row i. Never a card's id: the same title on two offset
// pages (the order shifted while paging) would give two rows one key.
const rowKey = (_row: unknown, index: number) => String(index);

/** A select pill (bundle.css `.select`): "Order  Newest added ▾"; it opens a floating menu of radios under itself. */
function Select(props: {
  label: string;
  value: string;
  showLabel: boolean;
  open: boolean;
  onOpen: (at: MenuAt) => void;
}) {
  const box = useRef<ComponentRef<typeof View>>(null);
  return (
    <View ref={box}>
      <Focusable
        role="button"
        aria-label={`${props.label}: ${props.value}`}
        aria-haspopup="menu"
        aria-expanded={props.open}
        onPress={() =>
          box.current?.measureInWindow((x, y, w, h) => props.onOpen({ x: x + w, y: y + h + space[1], from: "button" }))
        }
        style={(s: PressState) => [
          styles.select,
          { backgroundColor: tvLit(s) ? color.amber : stateFill(color.ink2, color.cream, s) },
        ]}
      >
        {(s: PressState) => (
          <>
            {props.showLabel ? (
              <Text style={[type.label, { color: tvLit(s) ? color.onAmber : color.dust }]}>{props.label}</Text>
            ) : null}
            <Text style={[type.label, tvLit(s) && { color: color.onAmber }]}>{props.value}</Text>
            <Icon name="down" size={isTV ? 28 : 16} tint={tvLit(s) ? color.onAmber : color.sand} />
          </>
        )}
      </Focusable>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  column: { width: "100%", maxWidth: MAX, alignSelf: "center" },
  stack: { gap: space[6] },
  head: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: space[6],
  },
  headText: { gap: space[1], flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 200 },
  bigTitle: { fontSize: 40, lineHeight: 44 },
  selects: { flexDirection: "row", flexWrap: "wrap", gap: isTV ? space[6] : space[3], maxWidth: "100%" },
  select: {
    minHeight: isTV ? size.tvButton : 44,
    paddingHorizontal: isTV ? 32 : 14,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: color.line,
  },
});
