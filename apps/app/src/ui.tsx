// Small app-level pieces shared by several screens, and the navigation shell (components/Navigation): the top bar
// or tab bar of the library (src/nav.ts says which) and the profile menu. Admin and Settings frames: src/admin-ui.tsx.
import { loadAgain, oidcNotice } from "@catodi/account";
import { Landed } from "@catodi/account-ui";
import {
  Avatar,
  BackButton,
  Badge,
  Banner,
  BarScroll,
  Button,
  barGlass,
  buttonRows,
  color,
  duration,
  Empty,
  gutter,
  isTV,
  isWeb,
  MenuPopover,
  Notice,
  offStage,
  PageGuard,
  PhoneHeader,
  radius,
  routePath,
  Screen,
  seatStack,
  shadow,
  size,
  space,
  stackNow,
  TabBar,
  Toast,
  TopBar,
  tabGo,
  tvSafe,
  type,
} from "@catodi/ui-core";
import { useQuery } from "@tanstack/react-query";
import { type Href, router, useIsFocused, usePathname } from "expo-router";
import {
  type ComponentRef,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { BackHandler, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { account, api, errorKey, passing } from "./api.ts";
import { droppedOut, isPage } from "./cache.ts";
import { ChipBar } from "./cards.tsx";
import { t } from "./i18n.ts";
import { type Chips, chipStore } from "./library.ts";
import {
  type BarHeights,
  backHome,
  barFor,
  barSpace,
  frameTop,
  landedMove,
  libraryTabs,
  listsTab,
  phoneChrome,
  playOverTitle,
  type Tab,
  tabCurrent,
  tabIndex,
  tabsFor,
  topTabs,
  webTab,
} from "./nav.ts";
import { queryClient } from "./query.tsx";
import { canManage, canRequest, showRequests } from "./requests.ts";
import { useExplores, useRequestCounts, useTargets } from "./requests-ui.tsx";
import { useSession } from "./session.tsx";
import { toasts } from "./toast.ts";

export { OnceLink, takeFragment } from "@catodi/account-ui";

/**
 * Back in the history, or to a fixed place on a freshly opened link, at the shared place: pass it as a Page's `back`.
 */
export function Back({ to }: { to: Href }) {
  const { width } = useWindowDimensions();
  return <BackButton label={t("back")} width={width} onPress={backOr(to)} />;
}

/** A page whose thing is not there (VAPP-35): the cat, what is gone, and one way home, centred on the page. */
export function Gone({ title, body }: { title: string; body?: string }) {
  return (
    <Screen>
      <Empty
        level={1}
        title={title}
        body={body}
        action={<Button label={t("goHome")} onPress={() => router.replace("/")} variant="outline" autoFocus />}
      />
    </Screen>
  );
}

/**
 * TV: for `RowFocus`. Scrolls (`to`, from the offset `y`) until the row that took the focus is whole on screen: out from
 * under the floating bar, and its words above the bottom safe edge (native scrolling only shows the focused view).
 */
export function useRowReveal(y: { current: number }, to: (y: number) => void) {
  const bar = useTopBarHeight();
  const { height: screen } = useWindowDimensions();
  return (top: number, height: number) => {
    const under = Math.min(top - bar, top + height - (screen - tvSafe.y));
    const by = top < bar ? top - bar : Math.max(0, under);
    if (by) to(Math.max(0, y.current + by));
  };
}

/**
 * For a screen with its own ScrollView: spread the result on it, so the top bar turns glass once the hero's bottom
 * (`heroBottom`, in the scroll content) passes under it, or after 24px without a hero (README build default 2). On
 * focus it reports its last position again, so coming back to a scrolled screen shows the right bar.
 */
export function useBarScroll(heroBottom?: number) {
  const report = useContext(BarScroll);
  const focused = useIsFocused();
  const y = useRef(0);
  useLayoutEffect(() => {
    if (focused) report(y.current, heroBottom);
  }, [focused, heroBottom, report]);
  return {
    onScroll: (e: { nativeEvent: { contentOffset: { y: number } } }) => {
      y.current = e.nativeEvent.contentOffset.y;
      report(y.current, heroBottom);
    },
    scrollEventThrottle: 32,
  };
}

/**
 * The top bar's height, also over a page under it (TV Home keeps a focused row below it, ATV-4): at least the bar as
 * drawn now, Home's language chips included (they are left out of the measured heights on purpose).
 */
export function useTopBarHeight() {
  const heights = useContext(BarNow);
  return Math.max(frameTop("top", false, useSafeAreaInsets().top, heights, isTV), heights.drawn);
}

/** Screens with a hero ask their frame (`PageFrame`) to drop the bar's space (the boards' backdrop runs under the bar). */
const Overlay = createContext<(on: boolean) => void>(() => {});

/**
 * Call in a screen whose hero should sit under the top bar or phone header while it is shown, from its first render
 * on (`on` while its hero or the hero's skeleton shows, not once its data is in), so the bar never moves the page
 * after it painted. It belongs to the screen, not to focus: a screen sliding out keeps its layout (a focus-tied
 * switch moved both pages by the bar's height during the Android transition, 30 Nov). A layout effect, so the hero
 * is under the bar in the first paint.
 */
export function useBarOverHero(on = true) {
  const set = useContext(Overlay);
  useLayoutEffect(() => {
    if (!on) return;
    set(true);
    return () => set(false);
  }, [on, set]);
}

/** The shell's floating bar as measured, per kind of bar (nav.ts `frameTop`), and its height as drawn now (0: none). */
const BarNow = createContext<BarHeights & { drawn: number }>({ drawn: 0 });

/**
 * The phone header's content and the tab bar for a page's own path, from the shell (it owns the menu and tab moves),
 * who draws them now (nav.ts `phoneChrome`), `landed` for a page's transitionEnd (with the page's path), and the tab
 * bar's measured height for a page's empty placeholder.
 */
const PhoneChrome = createContext<{
  header: () => ReactNode;
  tabBar: (path: string) => ReactNode;
  owner: "shell" | "page";
  landed: (path: string) => void;
  tabBarHeight: number;
  measureTabBar: (height: number) => void;
}>({
  header: () => null,
  tabBar: () => null,
  owner: "page",
  landed: () => {},
  tabBarHeight: 0,
  measureTabBar: () => {},
});

/** A screen's navigation, for its transitions (the Stack's `screenLayout` hands it to PageFrame). */
type Transitions = {
  addListener(type: "transitionEnd", fn: (e: { data?: { closing?: boolean } }) => void): () => void;
  addListener(type: "focus", fn: () => void): () => void;
  getState(): { index: number; routes: readonly { key: string; name: string; params?: object }[] };
  dispatch(action: object): void;
};

/**
 * Every Stack page's frame (the Stack's `screenLayout`), inside the animated screen: it keeps the page clear of the
 * floating bar, for the page's own path (`routePath`), unless the page's hero runs under it (`useBarOverHero`). The
 * bar's space moves with its page, so neither page shifts while one slides over the other. On a phone a tabs page
 * draws its own header and tab bar while it moves next to a page without them (nav.ts `phoneChrome`), so they slide
 * with it; otherwise the shell draws them fixed and the page keeps an empty space of the tab bar's height (nothing in
 * it to focus by keyboard or D-pad).
 */
export function PageFrame({
  route,
  navigation,
  children,
}: {
  route: { key: string; name: string; params?: object };
  navigation: Transitions;
  children: ReactNode;
}) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { me, status } = useSession();
  const [overlays, setOverlays] = useState(0);
  const setOverlay = useCallback((on: boolean) => setOverlays((n) => Math.max(0, n + (on ? 1 : -1))), []);
  const path = routePath(route.name, route.params);
  const bar = me || status === "loading" ? barFor(path, width) : null;
  const top = frameTop(bar, overlays > 0, insets.top, useContext(BarNow), isTV);
  const chrome = useContext(PhoneChrome);
  const tabs = bar === "tabs";
  const own = tabs && chrome.owner === "page";
  const { landed } = chrome;
  // Whether this page has slid in (`Landed`, account-ui `useHeld`): the first page of the stack and the web at once,
  // a pushed page on its transitionEnd, `duration.landed` at most.
  const [here, setHere] = useState(() => isWeb || navigation.getState().routes[0]?.key === route.key);
  useEffect(() => {
    if (here) return;
    const timer = setTimeout(() => setHere(true), duration.landed);
    return () => clearTimeout(timer);
  }, [here]);
  useEffect(() => navigation.addListener("focus", () => seatStack(navigation)), [navigation]);
  useEffect(
    () =>
      navigation.addListener("transitionEnd", (e) => {
        landed(path);
        if (e.data?.closing) return;
        setHere(true);
        dropLeft(navigation, route.key);
      }),
    [navigation, landed, path, route.key],
  );
  const shellReport = useContext(BarScroll);
  const [glassy, setGlassy] = useState(false);
  const barHeight = insets.top + barSpace(bar, isTV);
  // A tabs page keeps its own glass for its copy and tells the shell too, so a hand-over never flips the glass.
  const ownReport = useCallback(
    (y: number, heroBottom?: number) => {
      setGlassy(barGlass(y, barHeight, heroBottom));
      shellReport(y, heroBottom);
    },
    [barHeight, shellReport],
  );
  // One tree whatever the bar, so a page never remounts when its bar changes (session loaded, rotated).
  return (
    <Landed.Provider value={here}>
      <Overlay.Provider value={setOverlay}>
        <BarScroll.Provider value={tabs ? ownReport : shellReport}>
          <View style={styles.fill}>
            {own ? (
              <View style={styles.float}>
                <Banner glassy={glassy} style={{ paddingTop: insets.top }}>
                  {chrome.header()}
                </Banner>
              </View>
            ) : null}
            <View style={[styles.fill, { paddingTop: top }]}>
              <PageGuard failed={<PageMissing />}>{children}</PageGuard>
            </View>
            {own ? (
              <View onLayout={(e) => chrome.measureTabBar(e.nativeEvent.layout.height)}>{chrome.tabBar(path)}</View>
            ) : tabs ? (
              <View style={{ height: chrome.tabBarHeight }} />
            ) : null}
          </View>
        </BarScroll.Provider>
      </Overlay.Provider>
    </Landed.Provider>
  );
}

/**
 * How each route slides in (its key → the Stack's `animation`), fixed when it first shows: pushes from the right, a tab
 * switch toward its tab (`goTab` sets `nextIn`, the shell resets it on the next path).
 * ponytail: one entry per route ever shown, dropped with a left tab page only; a few bytes per page visited.
 */
const cameIn = new Map<string, "slide_from_right" | "slide_from_left">();
let nextIn: "slide_from_right" | "slide_from_left" = "slide_from_right";
/** The routes a tab switch left, still under the new page while it slides in (`goTab`, `dropLeft`). */
const left = new Set<string>();

/**
 * Once the page `key` has landed, the tab pages it was switched over leave the stack, unseen under it. A tab switch is
 * a push and this drop, not a replace: a replace took the old page out of the native stack while it slid away, and on
 * Android it went black at the tap or jumped (its clipped rows lost their window), round 3.
 */
function dropLeft(navigation: Transitions, key: string) {
  left.delete(key);
  if (!left.size) return;
  const s = navigation.getState();
  const routes = s.routes.filter((r) => !left.has(r.key));
  for (const k of left) cameIn.delete(k);
  left.clear();
  if (routes.length === s.routes.length) return;
  navigation.dispatch({ type: "RESET", payload: { ...s, routes, index: routes.findIndex((r) => r.key === key) } });
}

/**
 * The root Stack's options: no native header, ink behind the pages, each page sliding in as it came (`cameIn`). Pushes
 * slide the whole width in step (`slide_from_right`, as in Catodi Music): Android's default moved the old page only 10%
 * and faded it, leaving a strip of it at the left edge.
 */
export const stackOptions = ({ route }: { route: { key?: string } }) => {
  if (route.key && !cameIn.has(route.key)) cameIn.set(route.key, nextIn);
  return {
    headerShown: false,
    // The one ground under every page (over the window's own). The shell, the frames and the pages paint none: each
    // was one more full screen of ink per frame, nine in all, more than an old TV's GPU fills in time.
    contentStyle: { backgroundColor: color.ink0 },
    animation: (route.key && cameIn.get(route.key)) || nextIn,
  };
};

/** Screens whose board puts the language chips in the top bar (Home, board Main) hand them to the shell. */
const BarChips = createContext<(chips: Chips | null) => void>(() => {});

/**
 * Call in a screen that shows its language chips in the top bar from 1024 (pass null below, where the screen shows
 * them itself). Tied to focus like `useBarOverHero`; a layout effect, so the chips are there in the first paint.
 */
export function useBarChips(chips: Chips | null | undefined) {
  const set = useContext(BarChips);
  const focused = useIsFocused();
  useLayoutEffect(() => {
    if (!focused || !chips) return;
    set(chips);
    return () => set(null);
  }, [focused, chips, set]);
}

/** A screen's own content for the top bar (the title pages' sticky title bar, board DeskFilmSticky). */
const BarCover = createContext<(cover: ReactNode) => void>(() => {});

/**
 * Call in a screen that puts its own row in the top bar's place once scrolled (README build default 2: "on title
 * pages the sticky title bar takes its place"); null gives the bar back. The bar floats over the page, so swapping
 * its content moves nothing. Tied to focus like `useBarOverHero`.
 */
export function useBarCover(cover: ReactNode) {
  const set = useContext(BarCover);
  const focused = useIsFocused();
  useLayoutEffect(() => {
    if (!focused || !cover) return;
    set(cover);
    return () => set(null);
  }, [focused, cover, set]);
}

/**
 * The library shell around the screens: the top bar from 768 floating over the Stack, or nothing (src/nav.ts `barFor`);
 * each page's `PageFrame` keeps clear of it, so the Stack's size never changes between pages and a transition moves
 * nothing but the pages. Below 768 the shell draws the phone header and tab bar over tabs pages, and hands them to the
 * pages while a move to or from a page without them runs (nav.ts `phoneChrome`, `PageFrame`).
 */
export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { width } = useWindowDimensions();
  const { me, status } = useSession();
  const explores = useExplores();
  const phoneTabs = tabsFor(libraryTabs, explores);
  const barTabs = tabsFor(topTabs, explores);
  const [menu, setMenu] = useState(false);
  const [chips, setChips] = useState<Chips | null>(null);
  const [glassy, setGlassy] = useState(false);
  const [cover, setCover] = useState<ReactNode>(null);
  const [measured, setMeasured] = useState<BarHeights>({});
  const [drawn, setDrawn] = useState(0);
  const floatRef = useRef<ComponentRef<typeof View>>(null);
  const insets = useSafeAreaInsets();
  // biome-ignore lint/correctness/useExhaustiveDependencies: close the menu and clear the glass on every navigation
  useEffect(() => {
    setMenu(false);
    nextIn = "slide_from_right";
  }, [path]);
  // The path changes when a move starts; it runs until a page's transitionEnd (`duration.landed` at most, web has
  // none). The glass is cleared here, in render, so the incoming page's own report (a layout effect) comes after it.
  const [move, setMove] = useState({ from: path, to: path, moving: false });
  if (move.to !== path) {
    setMove({ from: move.to, to: path, moving: true });
    setGlassy(false);
  }
  const landed = useCallback((at?: string) => setMove((m) => landedMove(m, at)), []);
  useEffect(() => {
    if (!move.moving) return;
    const timer = setTimeout(() => landed(), duration.landed);
    return () => clearTimeout(timer);
  }, [move, landed]);
  const [tabBarHeight, setTabBarHeight] = useState(0);
  const measureTabBar = useCallback((h: number) => setTabBarHeight(Math.round(h)), []);
  // While the session loads, a library page keeps its bar's place, so the page does not move down when it lands
  // (a signed-out visitor is sent to sign-in anyway).
  const bar = me || status === "loading" ? barFor(path, width) : null;
  const barHeight = insets.top + barSpace(bar, isTV);
  const owner = phoneChrome(me || status === "loading" ? barFor(move.from, width) : null, bar, move.moving);
  const report = useCallback(
    (y: number, heroBottom?: number) => setGlassy(barGlass(y, barHeight, heroBottom)),
    [barHeight],
  );
  /**
   * To the tab `href` of `order` (ui-core `tabGo`): back to it when it is in the stack, else a switch sliding toward it
   * (Lists → Shows comes in from the left). Native: a push, and the page left leaves the stack once the new one landed
   * (`dropLeft`); the web has no slide and replaces.
   */
  const goTab = (order: readonly { href: string }[], href: Href & string) => {
    const now = stackNow();
    const stack = now.paths.at(-1) === path ? now.paths : [path];
    const hrefs = order.map((o) => o.href);
    const go = tabGo(stack, href, (p) => tabIndex(p, hrefs));
    if (!go) return;
    if (go === "back") return router.dismissTo(href);
    if (isWeb) return webTab(path, href) === "push" ? router.push(href) : router.replace(href);
    nextIn = go === "pop" ? "slide_from_left" : "slide_from_right";
    if (now.top && now.paths.at(-1) === path) left.add(now.top);
    router.push(href);
  };
  /** The tabs `order` as seen from `at` (a phone page's own path, or the current one for the top bar). */
  const tabsAt = (order: readonly Tab[], at: string) =>
    order.map((tb) => ({
      label: t(tb.key),
      icon: tb.icon,
      current: tabCurrent(at, tb.href),
      onPress: () => goTab(order, tb.href),
    }));
  // Android's Back (phone, tablet, TV) on a page with nothing under it goes Home (`backHome`); on Home it leaves the
  // app. Added once, so it is the oldest listener and runs last: a page's own (the player's open menu) comes first.
  const goHome = useRef((): boolean => false);
  goHome.current = () => {
    if (!backHome(path, router.canGoBack())) return false;
    goTab(phoneTabs, "/");
    return true;
  };
  useEffect(() => {
    // The web has no hardware Back (react-native-web logs an error for the listener).
    if (isWeb) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => goHome.current());
    return () => sub.remove();
  }, []);
  const home = (order: readonly { href: string }[]) => ({
    label: `${t("appName")}, ${t("navHome")}`,
    onPress: () => goTab(order, "/"),
  });
  const phone = {
    header: () => (
      <PhoneHeader home={home(phoneTabs)} end={<BarEnd open={() => setMenu((m) => !m)} opened={menu} phone />} />
    ),
    tabBar: (at: string) => (
      <TabBar label={t("libraryNav")} items={tabsAt(phoneTabs, at)} bottomInset={insets.bottom} />
    ),
    owner,
    landed,
    tabBarHeight,
    measureTabBar,
  };
  const top =
    bar === "top" || bar === "back" ? (
      <TopBar
        width={width}
        home={home(barTabs)}
        label={t("libraryNav")}
        tabs={tabsAt(barTabs, path)}
        back={bar === "back" ? { label: t("back"), onPress: goBack } : undefined}
        end={
          <>
            {chips ? <ChipBar chips={chips} onChange={chipStore.set} /> : null}
            <BarEnd open={() => setMenu(!menu)} opened={menu} phone={false} slim={bar === "back"} />
          </>
        }
      />
    ) : null;
  // Not measured: a title page's sticky row (it would move the page while it scrolls) and Home's language chips (Home
  // is overlaid; their height would land Movies, Lists or Discover too low).
  const skip = !!cover || !!chips;
  const store = (h: number) => {
    if (skip || !bar) return;
    const r = Math.round(h);
    setMeasured((m) => (m[bar] === r ? m : { ...m, [bar]: r }));
  };
  // onLayout skips a size equal to the previous kind's, so a new kind (or the bar after chips or a cover) measures here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `store` reads the current bar and skip
  useLayoutEffect(() => floatRef.current?.measure((_x, _y, _w, h) => store(h)), [bar, skip]);
  const shown = top ? drawn : 0;
  const heights = useMemo(() => ({ ...measured, drawn: shown }), [measured, shown]);
  return (
    <BarNow.Provider value={heights}>
      <PhoneChrome.Provider value={phone}>
        <BarChips.Provider value={setChips}>
          <BarScroll.Provider value={report}>
            <BarCover.Provider value={setCover}>
              <View style={styles.fill}>
                {/* First in the tree (reading and tab order), drawn over the pages by its zIndex. */}
                {top ? (
                  <View
                    ref={floatRef}
                    style={styles.float}
                    onLayout={(e) => (store(e.nativeEvent.layout.height), setDrawn(e.nativeEvent.layout.height))}
                  >
                    <Banner glassy={glassy || !!cover} style={{ paddingTop: insets.top }}>
                      {cover ?? top}
                    </Banner>
                  </View>
                ) : null}
                {owner === "shell" ? (
                  <View style={styles.float}>
                    <Banner glassy={glassy} style={{ paddingTop: insets.top }}>
                      {phone.header()}
                    </Banner>
                  </View>
                ) : null}
                <View style={styles.fill}>{children}</View>
                {owner === "shell" ? (
                  <View style={styles.dock} onLayout={(e) => measureTabBar(e.nativeEvent.layout.height)}>
                    {phone.tabBar(path)}
                  </View>
                ) : null}
                {menu && bar ? (
                  <ProfileMenu
                    close={() => setMenu(false)}
                    top={insets.top + barSpace(bar, isTV) + (isTV ? space[2] : 0)}
                  />
                ) : null}
              </View>
            </BarCover.Provider>
          </BarScroll.Provider>
        </BarChips.Provider>
      </PhoneChrome.Provider>
    </BarNow.Provider>
  );
}

/**
 * Back in the app's history, or to `to` on a freshly opened link: never a replace while there is a page under it, which
 * left the same page twice in the history (Settings → Playback → Back, then Android's Back showed Settings again).
 */
export const backOr = (to: Href) => () => (router.canGoBack() ? router.back() : router.replace(to));

/** `playOverTitle`'s two pages, pushed one after the other. */
export const playOver = (...a: Parameters<typeof playOverTitle>) => {
  for (const h of playOverTitle(...a)) router.push(h);
};

/** Back in the app's history, or Home on a freshly opened link. */
export const goBack = backOr("/");

/**
 * The bar's right end: search (desktop), Wünsche with the managers' count, the profile avatar. `slim` (the title
 * pages' Back bar, DeskFilm): search and the avatar only.
 */
function BarEnd({
  open,
  opened,
  phone,
  slim = false,
}: {
  open: () => void;
  /** The profile menu is open. */
  opened: boolean;
  phone: boolean;
  slim?: boolean;
}) {
  const { me } = useSession();
  const { width } = useWindowDimensions();
  const path = usePathname();
  const manage = canManage(me);
  const counts = useRequestCounts(manage && !slim);
  const targets = useTargets(canRequest(me) && !slim);
  if (!me) return null;
  const n = counts.data?.pending ?? 0;
  const wishes = !slim && showRequests(me, targets.data?.items);
  // Below 1024 (a tablet) the labelled button pushed the bar onto two rows over the hero (VAPP-31): an icon, as on a phone.
  const icon = phone || width < 1024;
  return (
    <>
      {phone ? null : (
        <Button
          label={t("navSearch")}
          icon="search"
          iconOnly
          variant="glass"
          pressed={(isTV && path === "/search") || undefined}
          onPress={() => router.navigate("/search")}
        />
      )}
      {wishes ? (
        <View>
          <Button
            label={n > 0 ? t("requestsBadge", { n }) : t("requestsTitle")}
            icon={icon ? "wish" : undefined}
            iconOnly={icon}
            variant="glass"
            pressed={(isTV && path.startsWith("/requests")) || undefined}
            onPress={() => router.navigate("/requests")}
          />
          {n > 0 ? (
            <View style={icon ? styles.badgeOnIcon : styles.badgeBeside} pointerEvents="none" aria-hidden>
              <Badge label={String(n)} kind="count" />
            </View>
          ) : null}
        </View>
      ) : null}
      <Avatar name={me.person.name} label={t("profileMenu", { name: me.person.name })} open={opened} onPress={open} />
    </>
  );
}

/**
 * The avatar's menu (a MenuPopover under the bar's right end): requests, lists (on a phone), profiles, sign in a TV, downloads, settings, admin,
 * sign out. Esc or a click outside closes it and the focus goes back to the avatar.
 */
function ProfileMenu({ close, top }: { close: () => void; top: number }) {
  const { me, signOut } = useSession();
  const { width } = useWindowDimensions();
  const go = (href: Href) => () => router.push(href);
  const n = useRequestCounts(canManage(me)).data?.pending ?? 0;
  const targets = useTargets(canRequest(me));
  const wishes = { label: n > 0 ? t("requestsBadge", { n }) : t("requestsTitle"), icon: "wish" as const };
  return (
    <MenuPopover
      label={t("profileMenu", { name: me?.person.name ?? "" })}
      at={{ x: offStage(width - (isTV ? tvSafe.x : space[4])), y: offStage(top), from: "button" }}
      onClose={close}
      sections={[
        {
          items: [
            ...(showRequests(me, targets.data?.items) ? [{ ...wishes, onPress: go("/requests") }] : []),
            // From 768 the top bar has it.
            ...(width < 768 ? [{ label: t(listsTab.key), icon: listsTab.icon, onPress: go(listsTab.href) }] : []),
            { label: t("profilesTitle"), icon: "user", onPress: go("/profiles") },
            { label: t("approveTvTitle"), icon: "tv", onPress: go("/approve-tv") },
            { label: t("dlList"), icon: "download", onPress: go("/downloads") },
            { label: t("settingsTitle"), icon: "gear", onPress: go("/settings") },
            ...(me?.role === "admin" ? [{ label: t("adminTitle"), icon: "lock" as const, onPress: go("/admin") }] : []),
            { label: t("signOut"), icon: "close", onPress: signOut },
          ],
        },
      ]}
    />
  );
}

/** A page whose code did not load (`PageGuard`): says so like any failed load, and loads the app again. */
function PageMissing() {
  const again = useQuery({
    queryKey: ["page code"],
    queryFn: () => loadAgain(api().GET("/api/v1/health")).then(() => null),
    enabled: true,
    gcTime: 0,
    staleTime: 0,
  });
  return (
    <Screen>
      <Failed of={again} />
    </Screen>
  );
}

/** How often a load that failed because nothing (or nothing in time) answered tries again by itself. */
export const AUTO_RETRY_MS = 10_000;

/** A query (TanStack) or a `useLoad`: what `Failed` reads. */
type Loadable = {
  error?: unknown;
  failure?: unknown;
  /** A query's answer still shown: a drop-out then is the offline banner's (`Toasts`), not this one's. */
  data?: unknown;
  refetch?: () => unknown;
  reload?: () => void;
  isFetching?: boolean;
  loading?: boolean;
};

/**
 * A failed load (`of`: the query or the `useLoad`): its translated message and an outline "Try again" (states
 * board). When the server did not answer (or too slowly) it also tries again on its own every 10 s and when the
 * browser is back online, and says so. A query that still shows its last answer leaves a drop-out to the offline
 * banner. Draws the live region even without an error, so a screen reader hears the
 * message when it comes.
 */
export function Failed({ of }: { of: Loadable }) {
  const failed = of.reload ? of.failure : of.error;
  const error = !of.reload && of.data !== undefined && passing(failed) ? null : failed;
  const retry = of.reload ?? (of.refetch ? () => void of.refetch?.() : undefined);
  const auto = !!retry && passing(error);
  const again = useRef(retry);
  again.current = retry;
  useEffect(() => {
    if (!auto) return;
    const go = () => again.current?.();
    // A browser that knows it is offline waits for `online`: each try would swap the message for placeholders.
    const timer = setInterval(() => globalThis.navigator?.onLine !== false && go(), AUTO_RETRY_MS);
    globalThis.addEventListener?.("online", go);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener?.("online", go);
    };
  }, [auto]);
  const text = error ? t(errorKey(error)) : null;
  return (
    <View style={text ? styles.failed : styles.silent}>
      <Notice text={text} danger />
      {text && auto ? <Text style={[type.meta, { color: color.sand }]}>{t("retryingSoon")}</Text> : null}
      {text && retry ? (
        <View style={styles.failedRow}>
          <Button label={t("retry")} variant="outline" onPress={retry} disabled={!!(of.isFetching ?? of.loading)} />
        </View>
      ) : null}
    </View>
  );
}

/** A destructive button that asks once more before it acts. */
export function Confirm({ label, ask, onConfirm }: { label: string; ask: string; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return buttonRows(<Button label={label} onPress={() => setAsking(true)} danger />);
  return (
    <View style={styles.confirm}>
      <Notice text={ask} />
      {buttonRows([
        <Button
          key="yes"
          label={t("confirmYes")}
          onPress={() => {
            setAsking(false);
            onConfirm();
          }}
          danger
          autoFocus
        />,
        <Button key="no" label={t("cancel")} onPress={() => setAsking(false)} />,
      ])}
    </View>
  );
}

/** The toast showing now, for a Modal to draw again over itself (ui-core `ToastShown`). */
export function useShownToast() {
  const shown = useSyncExternalStore(toasts.subscribe, toasts.get, toasts.get);
  return useMemo(
    () =>
      shown ? (
        <Toast key={shown.id} text={shown.text} icon={shown.danger ? "info" : "check"} danger={shown.danger} />
      ) : null,
    [shown],
  );
}

/**
 * The toast host: the current toast floats over every screen and never pushes content: bottom left on desktop
 * (README "Menus, tooltips, feedback"), centred above the tab bar on a phone.
 */
export function Toasts() {
  const shown = useSyncExternalStore(toasts.subscribe, toasts.get, toasts.get);
  // Not on Downloads (the offline place, its Play button and player at the bottom) nor over a player (AND-16).
  const path = usePathname();
  const out = useDroppedOut() && !/^\/(downloads|play)(\/|$)/.test(path);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  if (!shown && !out) return null;
  const phone = width < 768;
  return (
    <View
      pointerEvents="none"
      style={[
        styles.toasts,
        phone
          ? { bottom: insets.bottom + 88, alignItems: "center" }
          : { bottom: insets.bottom + space[6], left: gutter(width), alignItems: "flex-start" },
      ]}
    >
      {/* The offline banner sits over the toast, so a toast never hides it. */}
      {out ? <Toast text={t("offlineShown")} icon="info" /> : null}
      {shown ? (
        <Toast key={shown.id} text={shown.text} icon={shown.danger ? "info" : "check"} danger={shown.danger} />
      ) : null}
    </View>
  );
}

const cache = queryClient.getQueryCache();
const droppedNow = () =>
  droppedOut(cache.getAll().map((q) => ({ ...q.state, page: q.isActive() && isPage(q.queryKey) })));

/**
 * The server dropped out while the screens show what they loaded (src/cache.ts `droppedOut`): true until it answers
 * again. Meanwhile the screens on show try again every 10 s and when the browser is back online, as `Failed` does.
 */
function useDroppedOut() {
  const out = useSyncExternalStore(cache.subscribe, droppedNow, droppedNow);
  useEffect(() => {
    const go = () => void queryClient.refetchQueries({ type: "active" });
    // The browser lost its network: ask at once, so the banner comes now and not with the next page.
    if (!out) {
      globalThis.addEventListener?.("offline", go);
      return () => globalThis.removeEventListener?.("offline", go);
    }
    const timer = setInterval(go, AUTO_RETRY_MS);
    globalThis.addEventListener?.("online", go);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener?.("online", go);
    };
  }, [out]);
  return out;
}

/**
 * "<provider> account <e-mail> was connected" (auth spec §17): after every new link, over every screen until the
 * person says it was them (or unlinks it in Settings → Security, where Review goes). The same in Catodi Music.
 */
export function LinkNotice() {
  const { me, methods, refresh } = useSession();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const path = usePathname();
  const notice = oidcNotice(methods, me);
  // Security shows it in its own section (where the account and Unlink are), so nothing floats over that page.
  if (!notice || path === "/settings/security") return null;
  const ok = () => account.oidc.dismissNotice().then(refresh, () => {});
  return (
    // Low, like the toasts, so it never covers the top bar: above the tab bar on a phone, bottom right on a desktop.
    <View
      role="alert"
      style={[
        styles.linkNotice,
        width < 768
          ? { bottom: insets.bottom + 88, left: space[4], right: space[4] }
          : { bottom: insets.bottom + space[6], right: gutter(width) },
      ]}
    >
      <Text style={[type.body, { color: color.cream }]}>{t(notice.key, notice)}</Text>
      <View style={styles.linkNoticeRow}>
        <Button label={t("securityOidcNoticeReview")} onPress={() => router.push("/settings/security")} primary />
        <Button label={t("securityOidcNoticeOk")} onPress={ok} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  failed: { gap: space[2] },
  silent: { position: "absolute" },
  failedRow: { flexDirection: "row" },
  linkNotice: {
    position: "absolute",
    maxWidth: 560,
    gap: space[3],
    padding: space[4],
    borderRadius: radius.md,
    backgroundColor: color.ink3,
    boxShadow: shadow.float,
  },
  linkNoticeRow: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  toasts: { position: "absolute", left: space[4], right: space[4], gap: space[2] },
  confirm: { gap: space[2] },
  fill: { flex: 1 },
  float: { position: "absolute", left: 0, right: 0, top: 0, zIndex: 1 },
  dock: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 1 },
  badgeOnIcon: { position: "absolute", top: -2, right: -4 },
  badgeBeside: { position: "absolute", top: -6, right: -6 },
});

export const roleKey = { viewer: "roleViewer", manager: "roleManager", admin: "roleAdmin" } as const;
