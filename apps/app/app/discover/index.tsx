// Discover: what is new, out at home, in cinemas and to come, as rows of posters; with a type in the address the same
// page is a filtered list (`/discover?type=movie&genre=28`, the names of the server's filter; discover.ts), so a
// reload, Back and links from a title's page keep it. With nothing to explore (kids, no request target) only the
// library's own rows show, without filters.
import {
  Button,
  CardSkeleton,
  Edge,
  Empty,
  gutter,
  isTV,
  isWeb,
  listWindow,
  type MenuAt,
  MenuPopover,
  maxContent,
  RowFocus,
  SkeletonRow,
  space,
  stackNow,
  Tabs,
  type,
} from "@catodi/ui-core";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { type ReactElement, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  type NativeScrollEvent,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useGridRows } from "../../src/cards";
import {
  type DiscoverType,
  datedList,
  EXPLORE_SORTS,
  type Explore,
  exploreAll,
  exploreChips,
  exploreCount,
  exploreFrom,
  exploreHref,
  exploreParams,
  GOAL_PAGES,
  type Goal,
  loadsOn,
  nextGoal,
  TYPES,
  tidy,
  withType,
} from "../../src/discover";
import {
  DiscoverCard,
  DiscoverRow,
  ExplorePanel,
  exploreWords,
  MyRequests,
  TYPE,
  useMine,
} from "../../src/discover-ui";
import { ActiveFilters, FilterButton, Select } from "../../src/filter-ui";
import { t } from "../../src/i18n";
import { placeRow, usePlace } from "../../src/place-ui";
import { useDiscover, useExplore } from "../../src/screens";
import { Failed, useRowReveal } from "../../src/ui";

const SORT = { popular: "discoverSortPopular", newest: "discoverSortNewest", score: "discoverSortScore" } as const;

export default function Discover() {
  const screen = useDiscover();
  const types = screen.data?.types;
  const link = exploreFrom(useLocalSearchParams());
  /** The list the address asks for; null: the rows. */
  const list = link && (!types || types.includes(link.type)) ? link : null;
  // Over the rows the panel fills a draft, and leaving it opens the list as a page of its own, so Back finds the rows.
  const [draft, setDraft] = useState<Explore | null>(null);
  const [open, setOpen] = useState<{ which: "filter" | "sort"; at: MenuAt } | null>(null);
  const f = list ?? draft;
  const q = useExplore(f);
  const { items: requests, asked, settled } = useMine();
  const { width, height } = useWindowDimensions();
  const phone = width < 768;
  const pad = isWeb && !isTV ? Math.max(gutter(width), (width - maxContent) / 2) : gutter(width, isTV);
  const place = usePlace(list ? !!q.data : !!screen.data);

  const set = (next: Explore) => (list ? router.setParams(exploreParams(tidy(next))) : setDraft(tidy(next)));
  const show = (type: DiscoverType) =>
    list ? set(withType(list, type)) : router.push(exploreHref(exploreAll(type)) as Href);
  // Back to the rows when they are under the list, so they are never twice in the history.
  const rowsAgain = () =>
    stackNow().paths.at(-2) === "/discover" ? router.back() : router.setParams(exploreParams(null));
  const closePanel = (go: boolean) => {
    setOpen(null);
    setDraft(null);
    if (draft && (go || exploreCount(draft) || draft.type !== types?.[0])) router.push(exploreHref(draft) as Href);
  };

  // --- the list ---
  const [measured, setMeasured] = useState(0);
  // Two pages may hold the same title (the order moved in between).
  const cards = useMemo(
    () => [...new Map((q.data?.pages ?? []).flatMap((p) => p.items).map((c) => [c.titleId ?? c.subject, c])).values()],
    [q.data],
  );
  const grid = useGridRows(cards, measured || width - 2 * pad);
  /** Two screens of cards: what a visit, and each scroll towards the end, loads. */
  const fill = grid.cols * Math.ceil((2 * height) / (grid.card * 1.5 + 60));
  const now: Goal = { items: cards.length, pages: q.data?.pages.length ?? 0 };
  const key = JSON.stringify(list);
  const [raised, setRaised] = useState<Goal & { key: string }>();
  const goal = raised?.key === key ? raised : { items: fill, pages: GOAL_PAGES };
  const idle = !!list && q.hasNextPage && !q.isFetching;
  const loads = idle && !!q.data && !q.error && !q.isPlaceholderData && loadsOn(goal, now);
  const { fetchNextPage } = q;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now.pages` too: a page without cards still goes on
  useEffect(() => {
    if (loads) void fetchNextPage();
  }, [loads, now.pages, fetchNextPage]);
  const more = () => {
    if (!idle) return;
    setRaised({ key, ...nextGoal(now, fill) });
    // Also after a failed page, which stops the loading above.
    void fetchNextPage();
  };
  const y = useRef(0);
  const onScroll = ({ nativeEvent: e }: { nativeEvent: NativeScrollEvent }) => {
    const down = e.contentOffset.y > y.current;
    y.current = e.contentOffset.y;
    if (down && y.current + 2.5 * e.layoutMeasurement.height > e.contentSize.height) more();
  };

  const rowScroller = useRef<FlatList<Item>>(null);
  const reveal = useRowReveal(y, (offset) => rowScroller.current?.scrollToOffset({ offset, animated: true }));

  const genres = q.data?.pages[0]?.genres ?? [];
  const chips = list ? exploreChips(list, exploreWords(genres)) : [];
  const loading = list ? !q.data && !q.error : !settled || (!screen.data && !screen.error);
  // While the list waits for more pages, nothing found is not said yet.
  const none = !!list && !!q.data && !cards.length && !loads && !q.isFetching;
  // The rows wait for my requests above them: they never move under the finger.
  const rows = (settled && screen.data?.rows) || [];
  const head = (
    <View style={{ gap: phone ? space[4] : space[5], paddingHorizontal: pad }}>
      <View style={styles.head}>
        <Text role="heading" aria-level={1} style={[type.t1, styles.title, !phone && styles.bigTitle]}>
          {t("navDiscover")}
        </Text>
        {types?.length ? (
          <View style={styles.selects}>
            <FilterButton
              n={list ? exploreCount(list) : 0}
              open={open?.which === "filter"}
              onOpen={(at) => {
                if (!list) setDraft(exploreAll(types[0] as DiscoverType));
                setOpen({ which: "filter", at });
              }}
            />
            {list ? (
              <Select
                label={t("browseSort")}
                value={t(SORT[list.sort])}
                showLabel={!phone}
                open={open?.which === "sort"}
                onOpen={(at) => setOpen({ which: "sort", at })}
              />
            ) : null}
          </View>
        ) : null}
      </View>
      {types?.length ? (
        <Tabs
          label={t("discoverType")}
          focus
          items={[
            { label: t("filterSeenAll"), current: !list, onPress: () => list && rowsAgain() },
            ...TYPES.filter((x) => types.includes(x)).map((x) => ({
              label: t(TYPE[x]),
              current: list?.type === x,
              onPress: () => show(x),
            })),
          ]}
        />
      ) : null}
      <ActiveFilters chips={chips} set={set} />
      {open?.which === "filter" && f && types ? (
        <ExplorePanel
          at={open.at}
          f={f}
          set={set}
          types={types}
          genres={genres}
          onClose={() => closePanel(false)}
          onShow={() => closePanel(true)}
        />
      ) : null}
      {open?.which === "sort" && list ? (
        <MenuPopover
          label={t("browseSort")}
          at={open.at}
          onClose={() => setOpen(null)}
          sections={[
            {
              items: EXPLORE_SORTS.filter((s) => s !== "score" || list.out !== "soon").map((s) => ({
                label: t(SORT[s]),
                selected: s === list.sort,
                onPress: () => set({ ...list, sort: s }),
              })),
            },
          ]}
        />
      ) : null}
      <Failed of={list ? q : screen} />
      {list ? null : <MyRequests items={requests} />}
      {none ? (
        <Empty
          title={t(q.hasNextPage ? "discoverNoneYet" : "filterNone")}
          body={chips.length ? t("filterNoneBody") : undefined}
          action={
            chips.length ? (
              <Button label={t("discoverClear")} onPress={() => set({ ...exploreAll(list.type), sort: list.sort })} />
            ) : undefined
          }
        />
      ) : null}
      {!list && settled && screen.data && !rows.length ? <Empty title={t("newEmpty")} /> : null}
    </View>
  );
  const gridRow = (children: ReactNode) => (
    <View style={{ flexDirection: "row", columnGap: grid.gap.column, paddingHorizontal: pad }}>{children}</View>
  );
  type Item = { key: string; gap: number; node: ReactNode };
  const gap = phone ? space[8] : space[12];
  const items: Item[] = list
    ? grid.rows.map((r, i) => ({
        // A row's place, not a title: pages only append.
        key: String(i),
        gap: i ? grid.gap.row : space[6],
        node: gridRow(
          r.map((c) => (
            <DiscoverCard key={c.titleId ?? c.subject} c={c} width={grid.card} asked={asked} dated={datedList(list)} />
          )),
        ),
      }))
    : rows.map((r) => ({
        key: r.key,
        gap,
        node: (
          <View style={{ paddingLeft: pad }} {...placeRow(r.key)}>
            <DiscoverRow row={r} types={types ?? []} asked={asked} />
          </View>
        ),
      }));
  const wait = loading ? (
    list ? (
      gridRow(
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders without identity
        Array.from({ length: grid.cols }, (_, i) => <CardSkeleton key={i} width={grid.card} />),
      )
    ) : (
      <View style={{ paddingLeft: pad, gap }}>
        <SkeletonRow />
        <SkeletonRow />
      </View>
    )
  ) : null;
  const foot =
    list && q.hasNextPage && !loading ? (
      <View style={[styles.more, { paddingHorizontal: pad }]}>
        <Button label={t("browseMore")} onPress={more} />
      </View>
    ) : undefined;
  const frame = { paddingTop: phone ? space[4] : 40, paddingBottom: space[16] };
  // The web keeps one ScrollView: its place restore finds the cards in the DOM.
  if (isWeb)
    return (
      <ScrollView style={styles.page} contentContainerStyle={frame} onScroll={onScroll} scrollEventThrottle={100}>
        <Edge.Provider value={pad}>
          <View ref={place} role="main" onLayout={(e) => setMeasured(e.nativeEvent.layout.width - 2 * pad)}>
            {head}
            {wait ? <View style={{ marginTop: gap }}>{wait}</View> : null}
            {items.map((i) => (
              <View key={i.key} style={{ marginTop: i.gap }}>
                {i.node}
              </View>
            ))}
            {foot}
          </View>
        </Edge.Provider>
      </ScrollView>
    );
  // Native (phone and TV): only the rows near the screen mount, as on Home and Browse.
  return (
    <RowFocus.Provider value={isTV ? reveal : null}>
      <FlatList
        ref={rowScroller}
        style={styles.page}
        contentContainerStyle={frame}
        onScroll={onScroll}
        scrollEventThrottle={32}
        {...listWindow("page", isTV, Platform.OS === "android")}
        ListHeaderComponent={
          <View role="main">
            {head}
            {wait ? <View style={{ marginTop: gap }}>{wait}</View> : null}
          </View>
        }
        ListFooterComponent={foot}
        data={items}
        keyExtractor={(i) => i.key}
        renderItem={({ item }) => (<View style={{ marginTop: item.gap }}>{item.node}</View>) as ReactElement}
      />
    </RowFocus.Provider>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  head: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[4],
  },
  title: { flexShrink: 1 },
  bigTitle: { fontSize: 40, lineHeight: 44 },
  selects: { flexDirection: "row", flexWrap: "wrap", gap: isTV ? space[6] : space[3], maxWidth: "100%" },
  more: { marginTop: space[6], flexDirection: "row" },
});
