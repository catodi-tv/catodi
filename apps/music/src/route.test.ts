import { expect, test } from "bun:test";
import { routePath } from "../../../packages/ui-core/rules.ts";
import {
  backHome,
  homeUnder,
  nextTurn,
  ownBack,
  pageHref,
  pagesAhead,
  phoneFrame,
  playingScreen,
  pullClaims,
  pullDismisses,
  sheetSnap,
  tabMove,
  tabPress,
  where,
} from "./route.ts";

test("signed out goes to sign-in, signed in leaves it, no server goes to connect", () => {
  expect(where("ready", false, "/album/al_x")).toBe("/sign-in");
  expect(where("ready", false, "/sign-in")).toBeNull();
  expect(where("ready", true, "/sign-in")).toBe("/");
  expect(where("ready", true, "/search")).toBeNull();
  expect(where("no-server", false, "/")).toBe("/connect");
  // A server was just connected: Connect itself goes on (to an invite's /join, or / and so to sign-in); the guard
  // must not race it to /sign-in (a scanned invite was lost). Setup and a signed-in person still leave Connect.
  expect(where("ready", false, "/connect")).toBeNull();
  expect(where("ready", false, "/join")).toBeNull();
  expect(where("ready", false, "/connect", true)).toBe("/setup");
  expect(where("ready", true, "/connect")).toBe("/");
  expect(where("loading", false, "/")).toBeNull();
  expect(where("offline", true, "/")).toBeNull();
  // A shared queue's guest page needs no account, no server setup and no session (MU-6).
  expect(where("ready", false, "/g/sh_x.y")).toBeNull();
  expect(where("ready", false, "/g/sh_x.y", true)).toBeNull();
});

test("account pages: setup first, link pages open signed out, consent returns after sign-in", () => {
  expect(where("ready", false, "/", true)).toBe("/setup");
  expect(where("ready", false, "/setup", true)).toBeNull();
  for (const p of ["/join", "/recover", "/oauth/consent"]) expect(where("ready", false, p)).toBeNull();
  expect(where("ready", false, "/approve-tv")).toBe("/sign-in");
  expect(where("ready", true, "/setup")).toBe("/admin");
  expect(where("ready", true, "/setup", true)).toBeNull(); // still being set up: stay
  expect(where("ready", true, "/", false, true)).toBe("/oauth/consent");
  expect(where("ready", true, "/oauth/consent", false, true)).toBeNull();
});

test("an approval link opened signed out comes back after the sign-in", () => {
  expect(where("ready", false, "/approve/ap_1")).toBe("/sign-in");
  expect(where("ready", true, "/", false, false, "/approve/ap_1")).toBe("/approve/ap_1");
  expect(where("ready", true, "/approve/ap_1", false, false, "/approve/ap_1")).toBeNull();
});

test("the second factor", () => {});

test("the approval screens keep their own back button, so the shell adds no second header (MUSIC-35)", () => {
  expect(ownBack("/approve-tv")).toBe(true);
  expect(ownBack("/approve/ap_x")).toBe(true);
  expect(ownBack("/album/al_x")).toBe(false);
  expect(ownBack("/approved")).toBe(false);
});

test("each page's phone frame: back row below a tab's root, the status bar's inset on a root (Android jank)", () => {
  const roots = ["/", "/library", "/search", "/playlists"];
  const no = { back: false, top: false, bottom: false, dock: false };
  expect(phoneFrame("/", roots)).toEqual({ back: false, top: true, bottom: false, dock: true });
  expect(phoneFrame("/library", roots)).toEqual({ back: false, top: true, bottom: false, dock: true });
  expect(phoneFrame("/album/al_1", roots)).toEqual({ back: true, top: false, bottom: false, dock: true });
  // Settings is opened from the account picture, so it has a way back.
  expect(phoneFrame("/settings", roots)).toEqual({ back: true, top: false, bottom: false, dock: true });
  expect(phoneFrame("/playlists", roots)).toEqual({ back: false, top: true, bottom: false, dock: true });
  expect(phoneFrame("/playing", roots)).toEqual({ back: false, top: true, bottom: true, dock: false });
  expect(phoneFrame("/queue", roots)).toEqual({ back: false, top: true, bottom: false, dock: true });
  expect(phoneFrame("/approve-tv", roots)).toEqual({ back: false, top: true, bottom: false, dock: true });
  expect(phoneFrame("/sign-in", roots)).toEqual(no);
  // The frame reads its own route, so the album under a pushed artist keeps its back row while the artist slides in.
  expect(phoneFrame(routePath("album/[al]", { al: "al_1" }), roots).back).toBe(true);
  expect(phoneFrame(routePath("index"), roots).back).toBe(false);
  expect(phoneFrame(routePath("settings/index"), roots).back).toBe(true);
});

test("the phone app opens the full player as a modal over the shell; web and wide layouts as a page (round 3)", () => {
  expect(playingScreen(true, false)).toEqual({ presentation: "fullScreenModal", animation: "slide_from_bottom" });
  expect(playingScreen(true, true)).toEqual({});
  expect(playingScreen(false, false)).toEqual({ animation: "slide_from_bottom" });
  expect(playingScreen(false, true)).toEqual({});
  // The page under it keeps clear of the dock all along; the full player itself has no dock to clear.
  expect(phoneFrame("/", ["/"]).dock).toBe(true);
  expect(phoneFrame("/playing", ["/"])).toEqual({ back: false, top: true, bottom: true, dock: false });
});

test("the phone player's pull down: claims a downward drag only, closes past a quarter or on a flick", () => {
  expect(pullClaims(0, 4)).toBe(false); // a tap's jitter
  expect(pullClaims(30, 20)).toBe(false); // sideways
  expect(pullClaims(0, -30)).toBe(false); // up
  expect(pullClaims(5, 20)).toBe(true);
  expect(pullDismisses(150, 0.1, 800)).toBe(false); // a slow, short pull springs back
  expect(pullDismisses(201, 0, 800)).toBe(true); // past a quarter
  expect(pullDismisses(60, 1.2, 800)).toBe(true); // a flick
  expect(pullDismisses(20, 2, 800)).toBe(false); // a flick that barely moved
  expect(pullDismisses(60, -1.2, 800)).toBe(false); // flicked back up
});

test("a released sheet settles on the nearest point, or the next one in a flick's direction", () => {
  const p: [number, number, number] = [0, 300, 700]; // expanded, default, closed
  expect(sheetSnap(140, 0, p)).toBe(0); // slow, released above the middle
  expect(sheetSnap(160, 200, p)).toBe(300);
  expect(sheetSnap(480, 0, p)).toBe(300); // half way down from default: back up
  expect(sheetSnap(520, 0, p)).toBe(700);
  expect(sheetSnap(320, 1500, p)).toBe(700); // a fling down from default closes
  expect(sheetSnap(300, 1500, p)).toBe(700);
  expect(sheetSnap(305, -1500, p)).toBe(0); // a fling up expands
  expect(sheetSnap(100, 1500, p)).toBe(300); // a fling down from expanded stops at default
  expect(sheetSnap(0, -1500, p)).toBe(0);
  expect(sheetSnap(700, 1500, p)).toBe(700);
});

test("a Music tab press slides toward the tab: further right from the right, further left from the left", () => {
  const tabs = ["/", "/library", "/search", "/playlists"];
  expect(tabPress(["/"], "/search", tabs)).toBe("push");
  expect(tabPress(["/search"], "/library", tabs)).toBe("pop");
  expect(tabPress(["/playlists"], "/", tabs)).toBe("pop");
  expect(tabPress(["/library/artists"], "/search", tabs)).toBe("push"); // a page below Library belongs to it
  expect(tabPress(["/library/artists"], "/", tabs)).toBe("pop");
  expect(tabPress(["/album/al_x"], "/", tabs)).toBe("push"); // from a page of no tab
  expect(tabPress(["/search"], "/charts", tabs)).toBe("push"); // to a page that is no tab
  expect(tabPress(["/search"], "/search", tabs)).toBeNull();
  expect(tabPress(["/"], "/", tabs)).toBeNull();
});

test("a tab press from a pushed page goes back to the tab in the stack, never a second copy", () => {
  const tabs = ["/", "/library", "/search", "/playlists"];
  expect(tabPress(["/", "/album/al_x"], "/", tabs)).toBe("back");
  expect(tabPress(["/", "/album/al_x", "/artist/ar_x"], "/", tabs)).toBe("back");
  expect(tabPress(["/library", "/library/artists"], "/library", tabs)).toBe("back");
  expect(tabPress(["/playlists", "/playlist/ls_x"], "/playlists", tabs)).toBe("back");
  expect(tabPress(["/playlist/ls_x"], "/search", tabs)).toBe("pop"); // a playlist belongs to the Playlists tab
  // Not in the stack: a replace sliding by the tab order from the nearest tab below (Search, then Home: from the left).
  expect(tabPress(["/search", "/album/al_x"], "/", tabs)).toBe("pop");
  expect(tabPress(["/", "/album/al_x"], "/search", tabs)).toBe("push");
});

test("Back on a tab other than Home goes Home first: leaving Home pushes, other switches replace (MUSIC-41)", () => {
  const tabs = ["/", "/library", "/search", "/playlists"];
  expect(tabMove(["/"], "/library", tabs)).toEqual({ push: true });
  expect(tabMove(["/", "/library"], "/search", tabs)).toEqual({ replace: "push", drop: 0 });
  expect(tabMove(["/", "/search"], "/library", tabs)).toEqual({ replace: "pop", drop: 0 });
  expect(tabMove(["/", "/library"], "/", tabs)).toEqual({ back: true });
  expect(tabMove(["/", "/library"], "/library", tabs)).toBeNull();
  // From a page pushed over a tab: the pages between Home and it go, so Back from Search lands on Home.
  expect(tabMove(["/", "/library", "/album/al_x"], "/search", tabs)).toEqual({ replace: "push", drop: 1 });
  expect(tabMove(["/", "/album/al_x"], "/search", tabs)).toEqual({ replace: "push", drop: 0 });
  // Pushed pages keep their own Back: a press on their tab goes back to it.
  expect(tabMove(["/", "/library", "/album/al_x"], "/library", tabs)).toEqual({ back: true });
  // A stack without Home at the bottom (a directly opened page on a native app) keeps the plain replace.
  expect(tabMove(["/library", "/album/al_x"], "/search", tabs)).toEqual({ replace: "push", drop: 0 });
});

test("a tab other than Home opened directly on the web gets a Home entry under it; a reload does not (MUSIC-41)", () => {
  const tabs = ["/", "/library", "/search", "/playlists"];
  expect(homeUnder("/library", true, tabs)).toBe(true);
  expect(homeUnder("/playlists", true, tabs)).toBe(true);
  expect(homeUnder("/library", false, tabs)).toBe(false);
  expect(homeUnder("/", true, tabs)).toBe(false);
  expect(homeUnder("/album/al_x", true, tabs)).toBe(false);
});

test("Android's Back goes Home from any page with nothing under it, and leaves on Home and the open pages", () => {
  for (const p of ["/library", "/search", "/settings", "/album/al_x", "/artist/ar_x", "/playing", "/playlist/pl_x"]) {
    expect(backHome(p, false), p).toBe(true); // a deep link or notification opened it alone
    expect(backHome(p, true), p).toBe(false); // a page under it: plain Back
  }
  for (const p of ["/", "/sign-in", "/connect", "/setup", "/join", "/recover", "/oauth/consent"])
    expect(backHome(p, false), p).toBe(false);
});

test("Forward in the native app: reopens what Back closed, until another page is opened", () => {
  const home = { key: "a", name: "index" };
  const album = { key: "b", name: "album/[id]", params: { id: "al_1" } };
  const artist = { key: "c", name: "artist/[id]", params: { id: "ar_1" } };
  // Back twice: the album is nearest, the artist behind it.
  let ahead = pagesAhead([], [home, album, artist], [home, album]);
  ahead = pagesAhead(ahead, [home, album], [home]);
  expect(ahead).toEqual([artist, album]);
  // The same Stack again (a page's own focus) changes nothing.
  expect(pagesAhead(ahead, [home], [home])).toEqual([artist, album]);
  // Forward opens the album as a new route; the artist stays ahead.
  const again = { ...album, key: "d" };
  expect(pagesAhead(ahead, [home], [home, again])).toEqual([artist]);
  // Another page, or a tab that replaced the open one, empties it.
  expect(pagesAhead(ahead, [home], [home, { ...album, key: "e", params: { id: "al_2" } }])).toEqual([]);
  expect(pagesAhead(ahead, [home, again], [home, { key: "f", name: "library/index" }])).toEqual([]);
  // Back over several pages at once keeps their order.
  expect(pagesAhead([], [home, album, artist], [home])).toEqual([artist, album]);
});

test("a Stack page's address for the router", () => {
  expect(pageHref({ key: "a", name: "index" }).pathname).toBe("/");
  expect(pageHref({ key: "a", name: "playlists/index" }).pathname).toBe("/playlists");
  expect(pageHref({ key: "a", name: "album/[id]", params: { id: "al_1" } })).toEqual({
    pathname: "/album/[id]",
    params: { id: "al_1" },
  });
});

test("the player starts afresh when a person or profile is left, never when the same one comes back", () => {
  const seen = (...owners: string[]) => owners.reduce(nextTurn, { owner: "", turn: 0 }).turn;
  const anna = "https://s|us_anna|first";
  // The app starts (nobody known yet), then Anna; the server goes away and comes back, her token is renewed: `me`
  // stays or comes again with the same IDs.
  expect(seen("", anna, anna, anna)).toBe(0);
  const t = { owner: anna, turn: 0 };
  expect(nextTurn(t, anna)).toBe(t);
  // She signs out: afresh at once, and not once more when Ben signs in.
  expect(seen(anna, "")).toBe(1);
  expect(seen(anna, "", "https://s|us_ben|first")).toBe(1);
  // Another profile, person or server without a sign-out between.
  expect(seen(anna, "https://s|us_anna|pr_kid")).toBe(1);
  expect(seen(anna, "https://s|us_ben|first")).toBe(1);
  expect(seen(anna, "https://other|us_anna|first")).toBe(1);
});
