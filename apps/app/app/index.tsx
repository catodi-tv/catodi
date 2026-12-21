// Home (boards Main, PhoneHome, PhoneHomeMore; README "Home rhythm"): the picked hero under the floating bar (the
// bar turns glass once the hero has scrolled under it), the language chips, then the home route's sections, every
// kind of row in its own shape: Für dich (Continue watching as 16:9 cards from the screen's `continue`, the arrivals
// as ONE panel), Neu in der Mediathek (posters split by day marks), Für heute Abend (the spotlight), Entdecken (genre tiles in their fixed colours, the top 10 with outlined ranks, one or two genres in depth
// with their panel), Sammlungen (one row of box sets) and Mehr (the ways on). No Filme or Serien rows: the tabs are
// one click away. A phone has no "Für dich" head (the hero names the screen). The cat when the library is empty.
// Each title shows once, as the server sends it (it fills the slots in order); nothing here dedupes or reorders.
// The hero never moves by itself (D20): swipe on a phone, dots, arrows on hover and ←/→ on desktop.
import type { Schemas } from "@catodi/client";
import {
  ArrivalsPanel,
  BoxSet,
  Button,
  ContentRow,
  color,
  DayMark,
  Edge,
  Empty,
  GenrePanel,
  GenreTile,
  gutter,
  isTV,
  isWeb,
  listWindow,
  maxContent,
  posterWidth,
  RankCard,
  RowFocus,
  rowGap,
  SectionHead,
  Skeleton,
  SkeletonRow,
  space,
  type,
  wideWidth,
} from "@catodi/ui-core";
import { type Href, router, useFocusEffect } from "expo-router";
import { Fragment, type ReactElement, type ReactNode, useCallback, useRef, useState } from "react";
import {
  BackHandler,
  FlatList,
  Platform,
  ScrollView,
  type StyleProp,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { useTitleMenu } from "../src/cardmenu";
import { ChipBar, cardFace, cardLabel, TitleCard } from "../src/cards";
import { arrivalsText, boxLines, dayGroups, genreHref, homeEmpty, panelHref } from "../src/home";
import { art, ContinueCard, HomeHero, homeHero, openTitle as open, Spotlight } from "../src/home-ui";
import { t } from "../src/i18n";
import { chipStore } from "../src/library";
import { TrendingRow } from "../src/new-ui";
import { placeRow, usePlace } from "../src/place-ui";
import { canManage, canRequest, showRequests } from "../src/requests";
import { useRequestCounts, useTargets } from "../src/requests-ui";
import { useHome } from "../src/screens";
import { useSession } from "../src/session";
import { Failed, useBarChips, useBarOverHero, useBarScroll, useTopBarHeight } from "../src/ui";

type HomeScreen = Schemas["HomeScreen"];
/** On a phone the rows rise into the hero's faded end, and the chips take the empty band under the dots. */
const PHONE_RISE = 40;
/**
 * From here the chips sit in the top bar (board Main); below, under the hero (board PhoneHome). At 1024 the bar's
 * one row has no room for them next to the tabs, search, Wünsche and the avatar (it wrapped to 140px, W9.7).
 */
const BAR_CHIPS = 1280;

export default function Home() {
  const { me, methods, status } = useSession();
  const home = useHome();
  const { width } = useWindowDimensions();
  const phone = width < 768;
  // The bar floats over the hero and over its skeleton alike, so it never moves once the data is in. Without a
  // hero (build default 10) it sits in the flow, solid, and turns glass after 24px.
  const hero = home.data ? home.data.hero.length > 0 : !home.error;
  useBarOverHero(hero);
  // TV (APP-16): a D-pad step down leaves the hero's title under the bar, so the bar turns glass as soon as the page
  // moves, not only once the hero's end passes under it.
  const scroll = useBarScroll(hero && !isTV ? homeHero(width) - (phone ? PHONE_RISE : 0) : undefined);
  useBarChips(width >= BAR_CHIPS ? home.data?.chips : null);
  // Back from a title or the player: the page, each row's sideways position and the focused card come back.
  const place = usePlace(!!home.data && !!me);
  const data = home.data;
  const ready = !!data;
  const empty = !!data && homeEmpty(data);
  const sections = useSections(ready && !empty ? data : undefined);
  const tv = useTvHome();
  // While the session loads, the skeleton already shows (the first load's page under the shell).
  if (!me && status !== "loading") return null;
  const pad = columnPad(width);
  const rise = phone ? { marginBottom: -PHONE_RISE } : null;
  // Until the data is in, ChipBar holds the chips' row (a household has several languages as a rule).
  const chipsHere = width < BAR_CHIPS && !home.error && (!data || data.chips.langs.length > 1);
  const gap = phone ? space[6] : rowGap(width);
  // Home has no centred column (V5): the hero's backdrop and every row run to the window's edges at any width.
  const top = (
    <>
      {data?.hero.length ? (
        <View style={rise}>
          <HomeHero heroes={data.hero} focusKey={tv.focusKey} />
        </View>
      ) : !data && !home.error ? (
        <Skeleton style={{ height: homeHero(width) - (phone ? PHONE_RISE : 0), borderRadius: 0 }} />
      ) : (
        <Text role="heading" aria-level={1} style={[type.t1, { paddingHorizontal: pad, paddingTop: space[8] }]}>
          {methods?.serverName || t("appName")}
        </Text>
      )}
      {/* Only when it holds something: an empty block would add a second gap above the sections. */}
      {chipsHere || home.error || !ready || empty ? (
        <View style={{ paddingHorizontal: pad, gap: space[4], marginTop: isWeb ? 0 : gap }}>
          {chipsHere ? <ChipBar chips={data?.chips} onChange={chipStore.set} /> : null}
          <Failed of={home} />
          {!ready && !home.error ? <SkeletonRow /> : null}
          {empty ? (
            <Empty
              title={t("homeWelcome", { name: me?.person.name ?? "" })}
              body={data.chips.selected.length < data.chips.langs.length ? t("homeEmptyChips") : t("homeEmpty")}
              action={
                me?.role === "admin" ? (
                  <Button label={t("adminLibraries")} onPress={() => router.push("/admin/libraries")} />
                ) : null
              }
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
  // The web keeps one ScrollView (its place restore and Tab stops need every row in the DOM).
  if (isWeb)
    return (
      <ScrollView style={styles.page} contentContainerStyle={{ paddingBottom: space[16] }} {...scroll}>
        <Edge.Provider value={pad}>
          <View role="main" ref={place} style={{ gap }}>
            {top}
            {sections.items.length ? (
              <View style={{ paddingLeft: pad, gap: sections.gap }}>
                {sections.items.map((i) => (
                  <Fragment key={i.key}>{i.node()}</Fragment>
                ))}
                {sections.sheet}
              </View>
            ) : null}
          </View>
        </Edge.Provider>
      </ScrollView>
    );
  // Native (phone and TV): one virtualised list (Home mounted every row and card at once). Each section is an item; its gap is its
  // own top margin, never `gap` on the list (the spacers of unmounted items would get one too and shift the rows).
  return (
    <RowFocus.Provider value={isTV ? tv.reveal : null}>
      <FlatList
        ref={tv.list}
        style={styles.page}
        contentContainerStyle={{ paddingBottom: space[16] }}
        {...scroll}
        onScroll={(e) => {
          tv.y.current = e.nativeEvent.contentOffset.y;
          scroll.onScroll(e);
        }}
        {...listWindow("page", isTV, Platform.OS === "android")}
        ListHeaderComponent={top}
        ListFooterComponent={<>{sections.sheet}</>}
        data={sections.items}
        keyExtractor={sectionKey}
        renderItem={({ item, index }) =>
          item.node({ paddingLeft: pad, marginTop: index ? sections.gap : gap }) as ReactElement
        }
      />
    </RowFocus.Provider>
  );
}

/**
 * TV Home (ATV-4, ATV-5): a row that takes the focus scrolls fully out from under the floating bar (native focus only
 * keeps it inside the list, which runs under the bar), and Back deep in the page goes back to the top with the hero's
 * Play focused; Back at the top leaves the app (the shell's).
 */
function useTvHome() {
  const list = useRef<FlatList<SectionItem>>(null);
  const y = useRef(0);
  const bar = useTopBarHeight();
  const [focusKey, setFocusKey] = useState(0);
  useFocusEffect(
    useCallback(() => {
      if (!isTV) return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        if (y.current < 1) return false;
        list.current?.scrollToOffset({ offset: 0, animated: true });
        setFocusKey((k) => k + 1);
        return true;
      });
      return () => sub.remove();
    }, []),
  );
  const reveal = (top: number) => {
    if (top < bar) list.current?.scrollToOffset({ offset: Math.max(0, y.current - (bar - top)), animated: true });
  };
  return { list, y, focusKey, reveal };
}

/** Wider than the column (maxContent) the content's edge moves in so it stays centred; backdrops and scrollers stay full width. */
const columnPad = (width: number) =>
  isWeb && !isTV ? Math.max(gutter(width), (width - maxContent) / 2) : gutter(width, isTV);

type SectionItem = { key: string; node: (style?: StyleProp<ViewStyle>) => ReactNode };
const sectionKey = (i: SectionItem) => i.key;
/** A block that is always there: on native it gets its gap and gutter from the list (`style`). */
const block =
  (el: ReactNode) =>
  (style?: StyleProp<ViewStyle>): ReactNode =>
    style ? <View style={style}>{el}</View> : el;

/** A section: its head (`secthead`) and its rows, each row starting at the gutter and running to the edge. */
function Section({ title, children }: { title: string | null; children: ReactNode }) {
  const { width } = useWindowDimensions();
  return (
    <View style={{ gap: width < 768 ? space[4] : space[8] }}>
      {title ? (
        <View style={{ paddingRight: columnPad(width) }}>
          <SectionHead title={title} />
        </View>
      ) : null}
      {children}
    </View>
  );
}

/** Home's sections in order (the list's items) and the card menu's sheet; none until the screen has content. */
function useSections(home: HomeScreen | undefined): { items: SectionItem[]; gap: number; sheet: ReactNode } {
  const { me } = useSession();
  const { width } = useWindowDimensions();
  const { menu, upNext: upNextMenu, sheet } = useTitleMenu();
  const manage = canManage(me);
  const counts = useRequestCounts(manage);
  const targets = useTargets(canRequest(me));
  const phone = width < 768;
  const gap = phone ? 40 : space[16];
  if (!home) return { items: [], gap, sheet };
  const pad = columnPad(width);
  const arrows = { back: t("rowBack"), next: t("rowNext") };
  const poster = posterWidth(width);
  const go = (href: Href) => router.push(href);
  const card = (c: Schemas["Card"]) => <TitleCard key={c.id} card={c} width={poster} menu={menu(c)} />;
  const arrived = home.arrivals;
  const pending = counts.data?.pending ?? 0;
  const upNext = home.continue;
  /** The rows a profile arranges, each in its own block (SettingsHome); the screen lists the ones that are on. */
  const blocks: Record<HomeScreen["rows"][number], ReactNode> = {
    arrivals: arrived.length ? (
      <View key="arrivals" style={{ paddingRight: pad }}>
        <ArrivalsPanel
          posters={arrived.slice(0, 3).map((c) => art(c.poster))}
          title={t("homeArrivals")}
          body={arrivalsText(
            arrived.map((c) => c.name),
            t,
          )}
          short={arrived.length === 1 ? arrived[0]?.name : t("homeArrivalsCount", { n: arrived.length })}
          action={
            arrived.length === 1
              ? { label: t("requestWatch"), onPress: () => open((arrived[0] as Schemas["Card"]).id) }
              : { label: t("homeArrivalsAll", { n: arrived.length }), onPress: () => go("/requests") }
          }
        />
      </View>
    ) : null,
    recent: home.recent.length ? (
      <Section key="recent" title={t("homeNewInLibrary")}>
        <View {...placeRow("recent")}>
          <ContentRow
            title={t("rowRecent")}
            arrows={arrows}
            level={3}
            more={{ label: t("homeSeeAll"), onPress: () => go("/new") }}
          >
            {dayGroups(home.recent, Date.now()).flatMap((g) => [
              <DayMark key={g.key} label={t(g.key)} />,
              ...g.cards.map(card),
            ])}
          </ContentRow>
        </View>
      </Section>
    ) : null,
    because: home.because ? (
      <View key="because" {...placeRow("because")}>
        <ContentRow title={t("homeBecause", { name: home.because.of.name })} arrows={arrows} level={3}>
          {home.because.cards.map(card)}
        </ContentRow>
      </View>
    ) : null,
    genres: home.genres.length ? (
      <View key="genres" {...placeRow("genres")}>
        <ContentRow title={t("homeGenres")} arrows={arrows} level={3}>
          {home.genres.map((g) => (
            <GenreTile
              key={g.id}
              id={g.id}
              name={g.name}
              count={t("collectionTitles", { n: g.titles })}
              peek={art(g.poster)}
              href={genreHref(g.id)}
              onPress={() => go(genreHref(g.id) as Href)}
            />
          ))}
        </ContentRow>
      </View>
    ) : null,
    collections: home.collections.length ? (
      <Section key="collections" title={t("collectionsTitle")}>
        <View {...placeRow("collections")}>
          <ContentRow title={t("collectionsTitle")} arrows={arrows} head={false}>
            {home.collections.map((b) => {
              const lines = boxLines(b, t);
              return (
                <BoxSet
                  key={b.id}
                  title={b.name}
                  meta={lines.meta}
                  watched={lines.watched}
                  posters={b.posters.map(art)}
                  href={`/collections/${b.id}`}
                  onPress={() => router.push({ pathname: "/collections/[co]", params: { co: b.id } })}
                />
              );
            })}
          </ContentRow>
        </View>
      </Section>
    ) : null,
    // TV: the stage already shows a backdrop, so Für heute Abend is a plain row of its one card (never lost).
    tonight: !home.tonight ? null : isTV ? (
      <View key="tonight" {...placeRow("tonight")}>
        <ContentRow title={t("homeTonight")} arrows={arrows} level={3}>
          {[card(home.tonight)]}
        </ContentRow>
      </View>
    ) : (
      <Spotlight key="tonight" pick={home.tonight} />
    ),
    top: home.top.length ? (
      <View key="top" {...placeRow("top")}>
        <ContentRow
          title={t(`homeTop.${home.topMode?.mode ?? "all"}`, { year: home.topMode?.year ?? "" })}
          caption={phone ? undefined : t("homeTopCaption")}
          arrows={arrows}
          level={3}
        >
          {home.top.map((c, i) => (
            <RankCard
              key={c.id}
              rank={i + 1}
              {...cardFace(c)}
              label={`${i + 1}. ${cardLabel(c)}`}
              width={isTV ? poster : phone ? 112 : 150}
              href={`/title/${c.id}`}
              menu={menu(c)}
              onPress={() => open(c.id)}
            />
          ))}
        </ContentRow>
      </View>
    ) : null,
    trending: null,
  };
  const items: SectionItem[] = [];
  const add = (key: string, el: ReactNode) => {
    if (el) items.push({ key, node: block(el) });
  };
  add(
    "continue",
    upNext.length ? (
      <Section title={phone || isTV ? null : t("homeForYou")}>
        <View {...placeRow("continue")}>
          <ContentRow
            title={t("rowContinue")}
            caption={phone ? undefined : t("rowContinueCaption")}
            arrows={arrows}
            level={phone || isTV ? 2 : 3}
          >
            {upNext.map((n) => (
              <ContinueCard key={n.item.id} c={n} width={wideWidth(width)} menu={upNextMenu(n)} />
            ))}
          </ContentRow>
        </View>
      </Section>
    ) : null,
  );
  for (const k of home.rows) {
    // Trending may turn out empty: it draws its own wrapper (gap and gutter) only when it has entries.
    if (k === "trending") items.push({ key: k, node: (style) => <TrendingRow key={k} style={style} /> });
    else add(k, blocks[k]);
  }
  add(
    "discover",
    home.genrePanels.length ? (
      <Section title={t("homeDiscover")}>
        {home.genrePanels.map((g) => (
          <View key={g.id} style={phone ? styles.panelPhone : styles.panelRow}>
            <View style={phone ? { paddingRight: pad } : styles.panelBox}>
              <GenrePanel
                id={g.id}
                overline={t("browseGenre")}
                name={g.name}
                detail={
                  g.unwatched >= g.titles
                    ? t("homeGenreTotal", { n: g.titles })
                    : t("homeGenreDetail", { n: g.titles, u: g.unwatched })
                }
                more={t("homeSeeAll")}
                href={panelHref(g)}
                onPress={() => go(panelHref(g) as Href)}
              />
            </View>
            <View style={styles.grow}>
              <View {...placeRow(`genre-${g.id}`)}>
                <ContentRow title={g.name} arrows={arrows} head={false} bleed={phone}>
                  {g.cards.map(card)}
                </ContentRow>
              </View>
            </View>
          </View>
        ))}
      </Section>
    ) : null,
  );
  add(
    "more",
    isTV ? null : (
      <View role="navigation" aria-label={t("homeMore")} style={[styles.more, { paddingRight: pad }]}>
        {showRequests(me, targets.data?.items) ? (
          <Button
            label={pending > 0 ? t("requestsBadge", { n: pending }) : t("requestsTitle")}
            variant="outline"
            onPress={() => go("/requests")}
          />
        ) : null}
        <Button label={t("approveTvTitle")} variant="outline" onPress={() => go("/approve-tv")} />
        <Button label={t("profilesTitle")} variant="outline" onPress={() => go("/profiles")} />
        <Button label={t("settingsTitle")} variant="outline" onPress={() => go("/settings")} />
      </View>
    ),
  );
  return { items, gap, sheet };
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.ink0 },
  grow: { flex: 1, minWidth: 0 },
  // The panel spans the posters' art: the track's 8px inset above, the name and meta lines below.
  panelRow: { flexDirection: "row", gap: space[5] },
  panelBox: { flexDirection: "row", paddingTop: space[2], paddingBottom: 62 },
  panelPhone: { gap: space[3] },
  more: { flexDirection: "row", flexWrap: "wrap", gap: space[3] },
});
