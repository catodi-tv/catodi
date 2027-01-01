// The navigation shell's rules (components/Navigation), pure so bun test covers them: which bar a page gets at a
// width, the library's tabs and the grouped admin sidebar.

import type { Key } from "@catodi/i18n";
import type { IconName } from "@catodi/ui-core";
import { OPEN } from "./route.ts";

export type Bar = "top" | "back" | "tabs" | null;

const LIBRARY = ["/", "/browse", "/lists", "/collections", "/search", "/discover", "/requests", "/downloads"];
const under = (path: string, base: string) =>
  base === "/" ? path === "/" : path === base || path.startsWith(`${base}/`);

/** Pages one step below a library page: from 768 their top bar has Back instead of the brand and tabs. */
const NESTED = ["/title", "/person", "/collections", "/downloads"];
/** One list, and the details of a title the library lacks: a step below the page of the same first word. */
const oneDown = (path: string) => path.startsWith("/lists/") || path.startsWith("/discover/");

/**
 * The bar of a page: from 768 the top bar over the library pages, and over title, details and person pages,
 * collections, a list and downloads the same bar with Back in place of the brand and tabs (DeskFilm: never tabs and
 * Back together); below 768 the tab bar over the library pages and Settings (title pages, collections, a list, the player, admin, sign-in and
 * setup have none).
 */
export function barFor(path: string, width: number): Bar {
  // The offline player is full-screen, as the online one (/play), but lives under /downloads to stay reachable offline.
  if (path === "/downloads/play") return null;
  if (width >= 768) {
    if (NESTED.some((b) => under(path, b)) || oneDown(path)) return "back";
    return LIBRARY.some((b) => under(path, b)) ? "top" : null;
  }
  // Collections, a list and a discovery's details are one step down like title pages: no bar, Back 16px under the safe
  // area (build default 7).
  if (under(path, "/collections") || oneDown(path)) return null;
  return [...LIBRARY, "/settings"].some((b) => under(path, b)) ? "tabs" : null;
}

/**
 * Android's Back (phone, tablet, TV) or the Apple TV remote's Menu on a page with nothing under it to go back to: Home,
 * from every page of the app but Home (a tab switch leaves only the new tab in the stack; a deep link or notification
 * opens its page alone). On Home, on the pages anyone may open (sign-in and the like) and on a guest link: the
 * system's own, which leaves the app.
 */
export const backHome = (path: string, canGoBack: boolean) =>
  !canGoBack && path !== "/" && !OPEN.includes(path) && !path.startsWith("/g/");

/**
 * A tab switch on the web, where the browser's Back is the history: leaving Home pushes, so Back comes Home as on
 * Android (`backHome`), and so does going Home (from a tab opened directly, with no Home in the router's stack), so
 * Back goes to the tab left; any other switch replaces, so the history does not grow (as in Catodi Music, MUSIC-41).
 */
export const webTab = (from: string, to: string): "push" | "replace" =>
  from === "/" || to === "/" ? "push" : "replace";

/**
 * Whether a web page opened directly (a typed link, a bookmark; `fresh`: no history entry of the router's yet) gets a
 * Home entry under it (src/home-boot.ts), so Back goes Home instead of leaving: a library tab other than Home.
 */
export const homeUnder = (path: string, fresh: boolean) =>
  fresh && path !== "/" && [...libraryTabs, listsTab].some((t) => t.href === path);

/**
 * Play started past the title page (Home's Continue and hero, a list's Play): the title page goes under the player,
 * an episode's show on that episode's season, so closing the player lands there and the next Back where Play was
 * pressed (native stack and browser history alike). The title page itself pushes the player alone.
 */
export const playOverTitle = (
  item: { id: string; titleId: string; season: number | null },
  extra: Record<string, string> = {},
) =>
  [
    {
      pathname: "/title/[ti]",
      params: item.season === null ? { ti: item.titleId } : { ti: item.titleId, season: String(item.season) },
    },
    // from=title: closing the player goes back to the page under it (`titleBack`).
    { pathname: "/play/[it]", params: { it: item.id, from: "title", ...extra } as Record<string, string> },
  ] as const;

/**
 * Who draws a phone's header and tab bar (ui.tsx `Shell`, `PageFrame`), from the bar of the page being left, the bar
 * of the page coming in and whether the move still runs: the shell keeps them fixed on a settled tabs page and between
 * two tabs pages (tab switches, Settings from Home: only the content slides); otherwise every tabs page draws its own
 * copy, so it slides with that page and never shows over the other one. That covers an iOS swipe-back too: the path
 * stays on the title page until the gesture ends, and the tabs page showing underneath keeps its header and tab bar.
 */
export const phoneChrome = (from: Bar, to: Bar, moving: boolean): "shell" | "page" =>
  to === "tabs" && (!moving || from === "tabs") ? "shell" : "page";

/** A page move in the shell: the path left, the path coming in, and whether the move still runs. */
export type Move = { from: string; to: string; moving: boolean };

/**
 * A move ends on its incoming page's transitionEnd (`at`, that page's path) or on the shell's timer (no `at`); a late
 * transitionEnd from an earlier page is ignored, so it never ends the next move early.
 */
export const landedMove = (m: Move, at?: string): Move =>
  m.moving && (at === undefined || at === m.to) ? { ...m, moving: false } : m;

/** A path's place among the tabs `hrefs` (-1: none), for ui-core's `tabGo`: Lists also owns collections and lists. */
export const tabIndex = (path: string, hrefs: readonly string[]) => hrefs.findIndex((h) => tabCurrent(path, h));

/**
 * The height a bar takes under the safe area: the phone header 56, the Back bar 72, the top bar 88. TV: an 84 button
 * 54 from the screen's edge and the bar's foot (nav.tsx `topnav`, `backRow`).
 */
export const barSpace = (bar: Bar, tv = false) =>
  !bar ? 0 : tv ? (bar === "back" ? 154 : 146) : bar === "tabs" ? 56 : bar === "back" ? 72 : 88;

/** The floating bar's measured height (safe area included) per kind of bar, each kind measured while it showed. */
export type BarHeights = Partial<Record<NonNullable<Bar>, number>>;

/**
 * A page frame's top padding (ui.tsx `PageFrame`): its own route's bar, or the height measured for that kind of bar
 * when it is taller (a top bar wrapped to two rows). Each kind keeps its own height: another kind's never counts (the
 * previous route's bar jumped the page by 16 px), and a kind seen before needs no new measure (no 88 → wrapped jump).
 */
export const frameTop = (bar: Bar, overlaid: boolean, insetTop: number, heights: BarHeights = {}, tv = false) =>
  overlaid || !bar ? 0 : Math.max(insetTop + barSpace(bar, tv), heights[bar] ?? 0);

export type Tab = {
  key: Key;
  href: "/" | "/browse/movie" | "/browse/series" | "/lists" | "/discover" | "/search";
  icon: IconName;
};

/** Lists has no room in a phone's tab bar: it sits in the profile menu there (ui.tsx `ProfileMenu`). */
export const listsTab: Tab = { key: "navLists", href: "/lists", icon: "list" };

/** The phone's tab bar: Home · Movies · Shows · Discover · Search. */
export const libraryTabs: readonly Tab[] = [
  { key: "navHome", href: "/", icon: "home" },
  { key: "navMovies", href: "/browse/movie", icon: "film" },
  { key: "navShows", href: "/browse/series", icon: "tv" },
  { key: "navDiscover", href: "/discover", icon: "compass" },
  { key: "navSearch", href: "/search", icon: "search" },
];

/** The tabs without Discover while it would only repeat Home's rows (`useExplores`); its address still works. */
export const tabsFor = (tabs: readonly Tab[], explores: boolean) =>
  explores ? tabs : tabs.filter((x) => x.href !== "/discover");

/** The top bar from 768 and on a TV: Home · Movies · Shows · Lists · Discover; search is an icon at its end. */
export const topTabs: readonly Tab[] = [...libraryTabs.slice(0, 3), listsTab, ...libraryTabs.slice(3, 4)];

/** Whether a tab is the current page: Lists also covers collections. */
export const tabCurrent = (path: string, href: string) =>
  href === "/lists" ? under(path, "/lists") || under(path, "/collections") : under(path, href);

export type AdminHref =
  | "/admin"
  | "/admin/devices"
  | "/admin/agents"
  | "/admin/sign-in"
  | "/admin/libraries"
  | "/admin/identify"
  | "/admin/health"
  | "/admin/trash"
  | "/admin/content-reports"
  | "/admin/playback"
  | "/admin/workers"
  | "/admin/requests"
  | "/admin/jobs"
  | "/admin/backups"
  | "/admin/about";

/** The admin sidebar of the boards: Haushalt, Mediathek, Wiedergabe. */
export const adminSections: readonly { title: Key; items: readonly { key: Key; href: AdminHref; icon: IconName }[] }[] =
  [
    {
      title: "adminGroupHousehold",
      items: [
        { key: "adminUsers", href: "/admin", icon: "user" },
        { key: "adminDevices", href: "/admin/devices", icon: "device" },
        { key: "adminAgents", href: "/admin/agents", icon: "bot" },
        { key: "adminSignIn", href: "/admin/sign-in", icon: "lock" },
      ],
    },
    {
      title: "adminGroupLibrary",
      items: [
        { key: "adminLibraries", href: "/admin/libraries", icon: "folder" },
        { key: "identifyListTitle", href: "/admin/identify", icon: "search" },
        { key: "adminHealth", href: "/admin/health", icon: "pulse" },
        { key: "adminTrash", href: "/admin/trash", icon: "trash" },
        { key: "adminContentReports", href: "/admin/content-reports", icon: "flag" },
      ],
    },
    {
      title: "adminGroupPlayback",
      items: [
        { key: "adminPlayback", href: "/admin/playback", icon: "play" },
        { key: "adminWorkers", href: "/admin/workers", icon: "cpu" },
        { key: "adminRequests", href: "/admin/requests", icon: "wish" },
      ],
    },
    {
      title: "adminGroupSystem",
      items: [
        { key: "adminJobs", href: "/admin/jobs", icon: "history" },
        { key: "adminBackups", href: "/admin/backups", icon: "download" },
        { key: "adminAbout", href: "/admin/about", icon: "info" },
      ],
    },
  ];

/** Whether an admin link is the current page; people, reports, duplicates and a title's files sit under their list. */
export function adminCurrent(path: string, href: AdminHref): boolean {
  if (href === "/admin") return path === "/admin" || under(path, "/admin/users");
  if (href === "/admin/playback") return under(path, href) || under(path, "/admin/reports");
  if (href === "/admin/libraries")
    return under(path, href) || under(path, "/admin/duplicates") || under(path, "/admin/files");
  return under(path, href);
}

export type SettingsHref =
  | "/settings"
  | "/settings/profiles"
  | "/settings/playback"
  | "/settings/home"
  | "/settings/history"
  | "/settings/security"
  | "/settings/shares"
  | "/settings/agents"
  | "/admin";

/** The Settings sidebar (SettingsDesk): your own pages, then Haushalt → Verwaltung for admins only. */
export function settingsSections(
  admin: boolean,
): readonly { title?: Key; items: readonly { key: Key; href: SettingsHref; icon: IconName }[] }[] {
  const own = {
    items: [
      { key: "settingsYou", href: "/settings", icon: "user" },
      { key: "profilesManage", href: "/settings/profiles", icon: "user" },
      { key: "playbackTitle", href: "/settings/playback", icon: "play" },
      { key: "settingsHomeNav", href: "/settings/home", icon: "home" },
      { key: "settingsHistoryNav", href: "/settings/history", icon: "history" },
      { key: "securityTitle", href: "/settings/security", icon: "lock" },
      { key: "sharesTitle", href: "/settings/shares", icon: "link" },
      { key: "agentsTitle", href: "/settings/agents", icon: "bot" },
    ],
  } as const;
  return admin
    ? [own, { title: "adminGroupHousehold", items: [{ key: "adminTitle", href: "/admin", icon: "gear" }] }]
    : [own];
}

/** Whether a settings link is the current page; secrets sit under Security. */
export function settingsCurrent(path: string, href: SettingsHref): boolean {
  if (href === "/settings") return path === "/settings";
  if (href === "/settings/security") return under(path, href) || under(path, "/settings/secrets");
  return under(path, href);
}
