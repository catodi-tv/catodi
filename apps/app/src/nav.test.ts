import { expect, test } from "bun:test";
import { routePath, tabGo } from "../../../packages/ui-core/rules.ts";
import {
  adminCurrent,
  adminSections,
  backHome,
  barFor,
  barSpace,
  frameTop,
  homeUnder,
  landedMove,
  libraryTabs,
  phoneChrome,
  playOverTitle,
  settingsCurrent,
  settingsSections,
  tabCurrent,
  tabIndex,
  tabsFor,
  topTabs,
  webTab,
} from "./nav.ts";

test("library pages get the top bar from 768 and the tab bar below", () => {
  for (const p of ["/", "/browse/movie", "/lists", "/search", "/requests/queue"]) {
    expect(barFor(p, 1440), p).toBe("top");
    expect(barFor(p, 768), p).toBe("top");
    expect(barFor(p, 390), p).toBe("tabs");
  }
});

test("title and nested library pages: the Back bar on desktop; Settings: tab bar on phone only", () => {
  expect(barFor("/title/ti_1", 1440)).toBe("back");
  expect(barFor("/title/ti_1", 768)).toBe("back");
  expect(barFor("/title/ti_1", 390)).toBeNull();
  expect(barFor("/person/pe_1", 1440)).toBe("back");
  expect(barFor("/person/pe_1", 390)).toBeNull();
  for (const p of ["/collections", "/collections/co_1", "/lists/ls_1", "/discover/tmdb-movie-603", "/downloads"])
    expect(barFor(p, 1440), p).toBe("back");
  // One step down on a phone, like title pages: no bar, so Back sits at the shared place (build default 7).
  for (const p of ["/collections", "/collections/co_1", "/lists/ls_1", "/discover/tmdb-movie-603"])
    expect(barFor(p, 390), p).toBeNull();
  expect(barFor("/downloads", 390)).toBe("tabs");
  // The offline player is full-screen like /play: no bar at any width (landscape phone drew both bars around it).
  for (const w of [390, 900, 1440]) expect(barFor("/downloads/play", w), String(w)).toBeNull();
  // Discover is a library page: the top bar from 768, the tab bar below.
  expect(barFor("/discover", 1440)).toBe("top");
  expect(barFor("/discover", 390)).toBe("tabs");
  expect(barFor("/settings", 390)).toBe("tabs");
  expect(barFor("/settings", 1440)).toBeNull();
});

test("the player, admin, setup, sign-in, guest pages and the gallery have no bar", () => {
  for (const p of ["/play/it_1", "/admin", "/admin/users/us_1", "/setup", "/sign-in", "/g/abc", "/gallery", "/titles"])
    for (const w of [390, 1440]) expect(barFor(p, w), `${p} ${w}`).toBeNull();
});

test("Home is current only on /, Lists also on collections", () => {
  expect(tabCurrent("/", "/")).toBe(true);
  expect(tabCurrent("/lists", "/")).toBe(false);
  expect(tabCurrent("/collections/co_1", "/lists")).toBe(true);
  expect(tabCurrent("/browse/movie", "/browse/series")).toBe(false);
});

test("admin sub-pages light their list in the sidebar", () => {
  expect(adminCurrent("/admin/users/us_1", "/admin")).toBe(true);
  expect(adminCurrent("/admin/devices", "/admin")).toBe(false);
  expect(adminCurrent("/admin/reports/rp_1", "/admin/playback")).toBe(true);
  expect(adminCurrent("/admin/duplicates/lb_1", "/admin/libraries")).toBe(true);
  expect(adminCurrent("/admin/files/ti_1", "/admin/libraries")).toBe(true);
  expect(adminCurrent("/admin/trash", "/admin/trash")).toBe(true);
  expect(adminCurrent("/admin/identify/ti_1", "/admin/identify")).toBe(true);
});

test("the settings sidebar: Verwaltung only for admins, sub-pages light their link", () => {
  const hrefs = (admin: boolean) => settingsSections(admin).flatMap((s) => s.items.map((i) => i.href as string));
  // Startseite and Verlauf are the profile's own pages.
  expect(hrefs(false)).toEqual(expect.arrayContaining(["/settings/home", "/settings/history"]));
  expect(hrefs(true)).toContain("/admin");
  expect(hrefs(false)).not.toContain("/admin");
  expect(settingsCurrent("/settings", "/settings")).toBe(true);
  expect(settingsCurrent("/settings/agents", "/settings")).toBe(false);
  expect(settingsCurrent("/settings/secrets/auth.oidcClientSecret", "/settings/security")).toBe(true);
});

test("a bar's space under the safe area", () => {
  expect(barSpace("tabs")).toBe(56);
  expect(barSpace("back")).toBe(72);
  expect(barSpace("top")).toBe(88);
  expect(barSpace(null)).toBe(0);
});

test("a page frame's top depends only on its own route's bar (no 16 px jump from topnav to Back)", () => {
  // The same Back page under a 47 px safe area, whatever bar the shell showed before.
  expect(frameTop(barFor("/title/t1", 1280), false, 47)).toBe(47 + 72);
  expect(frameTop(barFor("/", 1280), false, 47)).toBe(47 + 88);
  // TV: known before the bar is measured, so the page never starts under it.
  expect(frameTop(barFor("/browse/movie", 1920), false, 0, {}, true)).toBe(146);
  expect(frameTop("tabs", false, 47)).toBe(47 + 56);
  // A hero under the bar, or no bar: from the very top.
  expect(frameTop("top", true, 47)).toBe(0);
  expect(frameTop(null, false, 47)).toBe(0);
});

test("a wrapped or taller bar of the same kind pushes the frame down; another kind's height never does", () => {
  const heights = { top: 47 + 140, back: 47 + 100 };
  // The top bar wrapped to two rows (German, 768-1000 px): the larger measured height wins, per kind.
  expect(frameTop("top", false, 47, heights)).toBe(47 + 140);
  expect(frameTop("back", false, 47, heights)).toBe(47 + 100);
  // A kind not measured yet falls back to its own space, never another kind's height (top → Back: no jump).
  expect(frameTop("back", false, 47, { top: 47 + 140 })).toBe(47 + 72);
  expect(frameTop("tabs", false, 47, heights)).toBe(47 + 56);
  // Shorter than the bar's own space (a frame before the fonts loaded): ignored.
  expect(frameTop("top", false, 47, { top: 60 })).toBe(47 + 88);
  // A hero under the bar keeps the page at the very top whatever was measured.
  expect(frameTop("top", true, 47, heights)).toBe(0);
});

test("a page's frame reads the same bar from its own route as the shell from the path (no shift in a transition)", () => {
  const pages: [string, object | undefined, string][] = [
    ["index", undefined, "/"],
    ["browse/[kind]", { kind: "movie" }, "/browse/movie"],
    ["browse/[kind]", { kind: "series" }, "/browse/series"],
    ["lists/index", undefined, "/lists"],
    ["discover/index", { type: "movie" }, "/discover"],
    ["discover/[subject]", { subject: "tmdb-movie-603" }, "/discover/tmdb-movie-603"],
    ["lists/[ls]", { ls: "ls_1" }, "/lists/ls_1"],
    ["search", undefined, "/search"],
    ["title/[ti]", { ti: "ti_1" }, "/title/ti_1"],
    ["settings", undefined, "/settings"],
  ];
  for (const [name, params, path] of pages)
    for (const w of [390, 1440]) expect(barFor(routePath(name, params), w), name).toBe(barFor(path, w));
});

test("the shell keeps a phone's chrome fixed between tabs pages; a tabs page draws its own otherwise", () => {
  // Tab switches and Settings from a tab: the header and tab bar stay put, only the content slides.
  expect(phoneChrome("tabs", "tabs", true)).toBe("shell");
  expect(phoneChrome("tabs", "tabs", false)).toBe("shell");
  expect(phoneChrome(null, "tabs", false)).toBe("shell");
  // Movies → a title and Back: the tabs page carries its own copy until the move has ended.
  expect(phoneChrome("tabs", null, true)).toBe("page");
  expect(phoneChrome(null, "tabs", true)).toBe("page");
  // On a title page the shell draws nothing; a tabs page underneath (an iOS swipe-back, the path still on the title
  // until the gesture ends) shows its own header and tab bar.
  expect(phoneChrome("tabs", null, false)).toBe("page");
  expect(phoneChrome(null, null, false)).toBe("page");
  // From 768 no page is a tabs page, so nobody draws phone chrome.
  expect(barFor("/browse/movie", 1024)).not.toBe("tabs");
  expect(phoneChrome(barFor("/browse/movie", 390), barFor("/title/ti_1", 390), true)).toBe("page");
});

test("a move ends on its incoming page's transitionEnd or the timer, never on a stale one", () => {
  const move = { from: "/browse/movie", to: "/title/ti_1", moving: true };
  expect(landedMove(move, "/title/ti_1").moving).toBe(false);
  expect(landedMove(move).moving).toBe(false);
  // Movies' own transitionEnd from the move before arrives late: the title's move keeps running.
  expect(landedMove(move, "/browse/movie")).toBe(move);
  const still = { ...move, moving: false };
  expect(landedMove(still, "/title/ti_1")).toBe(still);
});

test("Discover is in the phone's bar and Lists in the top bar only; both have Discover last before search", () => {
  expect(libraryTabs.map((x) => x.href)).toEqual(["/", "/browse/movie", "/browse/series", "/discover", "/search"]);
  expect(topTabs.map((x) => x.href)).toEqual(["/", "/browse/movie", "/browse/series", "/lists", "/discover"]);
  // With nothing to request it would only repeat Home.
  expect(tabsFor(libraryTabs, false).map((x) => x.href)).toEqual(["/", "/browse/movie", "/browse/series", "/search"]);
  expect(tabsFor(topTabs, true)).toBe(topTabs);
  // Lists opened from a phone's profile menu lights no tab.
  expect(
    tabIndex(
      "/lists",
      libraryTabs.map((x) => x.href),
    ),
  ).toBe(-1);
});

test("a path's place among the tabs: Lists owns collections and lists, Discover its details pages", () => {
  const hrefs = topTabs.map((x) => x.href);
  expect(tabIndex("/", hrefs)).toBe(0);
  expect(tabIndex("/browse/series", hrefs)).toBe(2);
  expect(tabIndex("/collections/co_1", hrefs)).toBe(3);
  expect(tabIndex("/lists/li_1", hrefs)).toBe(3);
  expect(tabIndex("/discover", hrefs)).toBe(4);
  expect(tabIndex("/discover/tmdb-movie-603", hrefs)).toBe(4);
  expect(tabIndex("/title/ti_1", hrefs)).toBe(-1);
  // The stack decides with it (ui-core tabGo): a list's Lists press goes back to Lists, Home from a pushed Discover too.
  const tabOf = (p: string) => tabIndex(p, hrefs);
  expect(tabGo(["/lists", "/lists/li_1"], "/lists", tabOf)).toBe("back");
  expect(tabGo(["/", "/discover"], "/", tabOf)).toBe("back");
  expect(tabGo(["/lists"], "/browse/series", tabOf)).toBe("pop");
});

test("Android's Back or the TV remote's Menu goes Home from any page with nothing under it, and leaves on Home", () => {
  const pages = [
    "/browse/movie",
    "/lists",
    "/search",
    "/discover",
    "/downloads",
    "/title/ti_1",
    "/person/pe_1",
    "/play/it_1",
  ];
  for (const p of [
    ...pages,
    "/collections/co_1",
    "/lists/li_1",
    "/settings",
    "/settings/playback",
    "/admin",
    "/requests",
  ]) {
    expect(backHome(p, false), p).toBe(true); // a deep link, a notification, a tab after a switch
    expect(backHome(p, true), p).toBe(false); // a page under it: plain Back
  }
  for (const p of ["/", "/sign-in", "/setup", "/join", "/connect", "/recover", "/oauth/consent", "/g/tok"])
    expect(backHome(p, false), p).toBe(false);
});

test("the web's tab switch pushes only when leaving or entering Home; a directly opened tab gets Home under it", () => {
  expect(webTab("/", "/library")).toBe("push");
  // A directly opened tab to Home: a push, so Back lands on the tab (a replace left two Home entries, 15c).
  expect(webTab("/library", "/")).toBe("push");
  expect(webTab("/browse/movie", "/search")).toBe("replace");
  expect(webTab("/search", "/library")).toBe("replace");
  expect(homeUnder("/browse/movie", true)).toBe(true);
  expect(homeUnder("/discover", true)).toBe(true);
  expect(homeUnder("/lists", true)).toBe(true);
  expect(homeUnder("/browse/movie", false)).toBe(false); // a reload keeps the router's own entries
  expect(homeUnder("/", true)).toBe(false);
  expect(homeUnder("/title/ti_1", true)).toBe(false);
});

test("playOverTitle: the title page (an episode's season) goes under the player", () => {
  expect(playOverTitle({ id: "it_e", titleId: "ti_s", season: 2 }, { start: "0" })).toEqual([
    { pathname: "/title/[ti]", params: { ti: "ti_s", season: "2" } },
    { pathname: "/play/[it]", params: { it: "it_e", from: "title", start: "0" } },
  ]);
  expect(playOverTitle({ id: "it_m", titleId: "ti_m", season: null })).toEqual([
    { pathname: "/title/[ti]", params: { ti: "ti_m" } },
    { pathname: "/play/[it]", params: { it: "it_m", from: "title" } },
  ]);
});
