// Browse films or shows (boards DeskBrowse and PhoneBrowse): the heading with the order and genre selects, the
// language chips and a grid that fills the width (3 columns on a phone, 7 at 1440). The grid has its full height from
// the start; only the rows near the screen are drawn and loaded, 60 cards at a time, so by name a letter lands at once
// in any library and scrolling goes on both ways from there. Every card has the card menu; Back from a title lands
// where the person was (src/place-ui.ts). A TV adds 60 cards per "Show more".
import {
  Button,
  CardSkeleton,
  color,
  Empty,
  gutter,
  halfScreens,
  isTV,
  isWeb,
  LETTER_COLUMN,
  LetterColumn,
  LetterRail,
  listWindow,
  type MenuAt,
  MenuPopover,
  maxContent,
  posterHeight,
  rowsNear,
  space,
  type,
} from "@catodi/ui-core";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, type ReactNode, useEffect, useRef, useState } from "react";
import { FlatList, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useTitleMenu } from "../../src/cardmenu";
import { CardGrid, ChipBar, GridRow, TitleCard, useGridRows } from "../../src/cards";
import { activeChips, type Filters, filterCount, filterLine, filterQuery, filtersFrom } from "../../src/discover";
import { ActiveFilters, FilterButton, FilterPanel, filterWords, Select } from "../../src/filter-ui";
import { chunk } from "../../src/home";
import { lang, t } from "../../src/i18n";
import { chipStore } from "../../src/library";
import { usePlace } from "../../src/place-ui";
import { BROWSE_PAGE, type Sort, useBrowse } from "../../src/screens";
import { Failed, Gone } from "../../src/ui";

const SORTS: readonly Sort[] = ["added", "name", "year", "rating"];

/** Cards that stand in while the first page loads. */
const LOADING = 14;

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
  // The cards asked for.
  const [want, setWant] = useState({ from: 0, to: BROWSE_PAGE });
  const browse = useBrowse(kind, genre ?? undefined, sort, filters, want.from, want.to);
  const { width, height, fontScale } = useWindowDimensions();
  const phone = width < 768;
  const first = browse.data;
  const { menu: cardMenu, sheet } = useTitleMenu();
  const place = usePlace(!!first);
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
  const padTop = phone ? space[4] : 40;
  const frame = {
    maxWidth: maxContent + 2 * pad,
    paddingHorizontal: pad,
    paddingTop: padTop,
    paddingBottom: space[16],
  };
  const count = first?.matches ?? (browse.error ? 0 : LOADING);
  // By name a long list has its letters: a column beside it, on a phone and a tablet a rail under the finger.
  const letters = count > BROWSE_PAGE ? first?.letters : undefined;
  const side = letters ? (phone || !isWeb ? space[3] : LETTER_COLUMN) : 0;
  const [measured, setMeasured] = useState(0);
  const grid = useGridRows([], (measured || Math.min(width - 2 * pad, maxContent)) - side);
  const step = posterHeight(grid.card, fontScale) + grid.gap.row;
  const rows = Math.ceil(count / grid.cols);
  // Where the page is, and where the list starts in it.
  const page = useRef<ComponentRef<typeof ScrollView>>(null);
  const [headHeight, setHeadHeight] = useState(0);
  const listTop = padTop + headHeight + space[6];
  const [y, setY] = useState(0);
  const [inside, setInside] = useState(false);
  const near = rowsNear(y - listTop, height, step, rows);
  const from = near.from * grid.cols;
  const to = near.to * grid.cols;
  // At once while scrolling; on the way through the list (the letters, the scroll bar) only where it stops.
  useEffect(() => {
    if (isTV) return;
    const timer = setTimeout(() => setWant({ from, to }), from <= want.to && to >= want.from ? 0 : 80);
    return () => clearTimeout(timer);
  }, [from, to, want]);
  const jump = (index: number) =>
    page.current?.scrollTo({ y: listTop + Math.floor(index / grid.cols) * step - space[4], animated: false });
  const line =
    first && (first.matches !== first.total || genre)
      ? [t("filterOf", { n: first.matches, total: first.total }), filterLine(filters, filterWords, lang())]
          .filter(Boolean)
          .join(" · ")
      : "";
  const head = (
    <>
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text role="heading" aria-level={1} style={[type.t1, !phone && styles.bigTitle]}>
            {t(kind === "series" ? "navShows" : "navMovies")}
          </Text>
          {/* Always there on a wide screen (a space when empty), so the heading's height never changes under an open
              Filter panel; on a phone that panel is a sheet, and a blank line only costs room. */}
          {line || !phone ? (
            <Text style={[phone ? type.caption : type.body, { color: color.sand }]} numberOfLines={phone ? 2 : 1}>
              {line || "\u00a0"}
            </Text>
          ) : null}
        </View>
        <Selects pad={phone ? pad : 0}>
          <FilterButton
            n={filterCount(filters)}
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
        </Selects>
      </View>
      <ActiveFilters chips={activeChips(filters, filterWords)} set={setFilters} />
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
      {first && !count ? (
        Object.values(filters).some((v) => (Array.isArray(v) ? v.length : v)) ? (
          <Empty title={t("filterNone")} body={t("filterNoneBody")} />
        ) : (
          <Empty title={t(kind === "series" ? "browseNoShows" : "browseNoMovies")} body={t("browseEmptyBody")} />
        )
      ) : null}
    </>
  );
  if (params.kind !== "movie" && params.kind !== "series")
    return <Gone title={t("notFoundTitle")} body={t("notFoundBody")} />;
  if (!isTV) {
    const row = (n: number) => {
      const failed = browse.failedAt(n * grid.cols);
      return failed && n % 3 === 0 ? (
        <Failed of={failed} />
      ) : (
        Array.from({ length: Math.min(grid.cols, count - n * grid.cols) }, (_, i) => {
          const card = browse.at(n * grid.cols + i);
          return card ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: while the list changes, two pages can both hold a title, side by side here
            <TitleCard key={`${i} ${card.id}`} card={card} width={grid.card} menu={cardMenu(card)} />
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity
            <CardSkeleton key={i} width={grid.card} />
          );
        })
      );
    };
    return (
      <View style={styles.page}>
        <ScrollView
          ref={page}
          style={styles.page}
          scrollEventThrottle={16}
          onScroll={(e) => {
            const at = e.nativeEvent.contentOffset.y;
            setY(halfScreens(at, height));
            setInside(at > listTop - 120);
          }}
        >
          <View ref={place} role="main" style={[styles.column, styles.stack, frame]}>
            <View style={styles.stack} onLayout={(e) => setHeadHeight(e.nativeEvent.layout.height)}>
              {head}
            </View>
            <View style={styles.withLetters} onLayout={(e) => setMeasured(e.nativeEvent.layout.width)}>
              <View
                style={[styles.grid, { height: Math.max(0, rows * step - grid.gap.row) }]}
                aria-busy={!first || undefined}
                accessibilityLabel={first ? undefined : t("loading")}
              >
                {Array.from({ length: near.to - near.from }, (_, i) => near.from + i).map((n) => (
                  <View key={n} style={[styles.row, { top: n * step, columnGap: grid.gap.column }]}>
                    {row(n)}
                  </View>
                ))}
              </View>
              {letters && !phone && isWeb ? (
                <LetterColumn label={t("musicAZ")} letters={letters} onJump={jump} />
              ) : null}
            </View>
            {sheet}
          </View>
        </ScrollView>
        {letters && (phone || !isWeb) ? (
          <LetterRail label={t("musicAZ")} letters={letters} onJump={jump} shown={inside} />
        ) : null}
      </View>
    );
  }
  // TV (APP-51): the grid's rows are a virtualised list, so only the rows near the screen mount, and "Show more" adds
  // a page. Each row's gap is its own top margin, never `gap` on the list (the spacers of unmounted rows would get one).
  const cards = Array.from({ length: Math.min(want.to, count) }, (_, i) => browse.at(i)).filter((c) => !!c);
  return (
    <FlatList
      style={styles.page}
      contentContainerStyle={[styles.column, frame]}
      {...listWindow("page", isTV, Platform.OS === "android")}
      ListHeaderComponent={
        <View role="main" style={styles.stack}>
          {head}
          {first || browse.error ? null : <CardGrid cards={[]} skeletons={LOADING} />}
        </View>
      }
      data={chunk(cards, grid.cols)}
      keyExtractor={rowKey}
      renderItem={({ item, index }) => (
        <View style={{ marginTop: index ? grid.gap.row : space[6] }}>
          <GridRow cards={item} width={grid.card} gap={grid.gap.column} menu={cardMenu} />
        </View>
      )}
      ListFooterComponent={
        <View style={{ marginTop: space[6] }}>
          {want.to < count ? (
            <Button
              label={t("browseMore")}
              onPress={() => setWant({ from: 0, to: want.to + BROWSE_PAGE })}
              disabled={cards.length < want.to}
            />
          ) : null}
          {sheet}
        </View>
      }
    />
  );
}

/** Filter, order and genre: on a phone (`pad`, the page's side padding) one row that scrolls sideways, edge to edge. */
function Selects({ pad, children }: { pad: number; children: ReactNode }) {
  if (!pad) return <View style={styles.selects}>{children}</View>;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -pad, flexBasis: "100%" }}
      contentContainerStyle={{ gap: space[2], paddingHorizontal: pad }}
    >
      {children}
    </ScrollView>
  );
}

// A row's place in the grid: pages only append, so row i stays row i. Never a card's id: the same title on two offset
// pages (the order shifted while paging) would give two rows one key.
const rowKey = (_row: unknown, index: number) => String(index);

const styles = StyleSheet.create({
  page: { flex: 1 },
  column: { width: "100%", alignSelf: "center" },
  stack: { gap: space[6] },
  withLetters: { flexDirection: "row", justifyContent: "space-between" },
  grid: { flex: 1 },
  row: { position: "absolute", left: 0, right: 0, flexDirection: "row" },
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
});
