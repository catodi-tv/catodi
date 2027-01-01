import { routePath, tabGo } from "../../../packages/ui-core/rules.ts";

// Where a path belongs for the session: a server without a person to /setup, signed out to /sign-in (the pages that
// carry their own link stay), a native app without a server to /connect, and away from the sign-in pages once signed
// in. An OAuth consent or an approval link waiting in this tab comes back after a sign-in. Null: stay.
// /connect stays too, as in the video app: Connect itself goes on once a server answers, to the pasted
// link's page (an invite's /join) or to / and so to sign-in (MUSIC-7). Sending it to /sign-in here raced Connect and
// dropped an invite: a pasted invite ended on sign-in (APP-53, emulator virtual scene).
export const OPEN = ["/setup", "/join", "/recover", "/sign-in", "/connect", "/oauth/consent"];

/** A shared queue's guest page (`/g/<token>`, MU-6): no sign-in and no app chrome. */
export const isGuest = (path: string) => path.startsWith("/g/");

export function where(
  status: "loading" | "no-server" | "offline" | "ready",
  signedIn: boolean,
  path: string,
  setupNeeded = false,
  consentWaiting = false,
  returnTo: string | null = null,
) {
  // A shared queue's guest page needs no account and no setup: the link is the capability (MU-6).
  if (isGuest(path)) return null;
  if (status === "no-server") return path === "/connect" ? null : "/connect";
  if (status !== "ready") return null;
  if (setupNeeded) return path === "/setup" ? null : "/setup";
  if (!signedIn) return OPEN.includes(path) ? null : "/sign-in";
  if (consentWaiting && (path === "/" || path === "/sign-in")) return "/oauth/consent";
  if (returnTo && (path === "/" || path === "/sign-in")) return returnTo;
  if (path === "/setup") return "/admin"; // setup is done: its link opened by a signed-in person goes to Admin
  return path === "/sign-in" || path === "/connect" ? "/" : null;
}

/**
 * How `/playing` opens: on a phone app a full-screen modal that slides up over the shell, whose Stack keeps its height
 * under it (round 3: the push resized the Stack mid-transition when the dock went away). A tablet app slides it up
 * too, as a plain page (the Stack's default is slide_from_right); on the web a plain page.
 */
export const playingScreen = (phone: boolean, web: boolean) =>
  web
    ? {}
    : phone
      ? ({ presentation: "fullScreenModal", animation: "slide_from_bottom" } as const)
      : ({ animation: "slide_from_bottom" } as const);

/**
 * The phone player's pull down (playing.tsx; Android's fullScreenModal has no swipe to dismiss): a drag claims the
 * pull once it goes clearly down, not sideways or up; on release it closes past a quarter of the screen, or on a
 * downward flick (px/ms) that has moved at least a little. Anything else springs back.
 */
export const pullClaims = (dx: number, dy: number) => dy > 8 && dy > Math.abs(dx);
export const pullDismisses = (dy: number, vy: number, height: number) => dy > height / 4 || (vy > 0.8 && dy > 40);

/**
 * Where a released bottom sheet (sheet.tsx) settles: `points` are its offsets from the top, ascending (expanded,
 * default, closed). A flick (px/s) goes on to the next point in its direction; else the nearest one wins. Never in
 * between. A worklet: it runs on the UI thread in the gesture.
 */
export function sheetSnap(y: number, vy: number, points: [number, number, number]): number {
  "worklet";
  if (vy > 900) return points.find((p) => p > y + 8) ?? points[2];
  if (vy < -900) return [...points].reverse().find((p) => p < y - 8) ?? points[0];
  return points.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a));
}

/** Pages whose shared account-ui screen draws its own back button beside its title: no shell back row (MUSIC-35). */
export const ownBack = (path: string) => path === "/approve-tv" || path.startsWith("/approve/");

/**
 * What a page's own frame holds on a phone (answer 5, MUSIC-7): a back row on every page below a tab's root
 * (`roots`), else the status bar's inset on top; the full player keeps clear of the navigation bar too. The open
 * pages (sign-in and the like) and the queue draw their own. It is read for each page's own path, inside its screen,
 * so the page under a pushed one keeps its layout during the transition (Android jank, 30 Nov). `dock`: the page keeps
 * clear of the mini player and tab bar, which float over the Stack's bottom (the full player, a modal, hides them, and
 * the Stack keeps its height while it slides up; round 3).
 */
export function phoneFrame(
  path: string,
  roots: readonly string[],
): { back: boolean; top: boolean; bottom: boolean; dock: boolean } {
  if (OPEN.includes(path) || isGuest(path)) return { back: false, top: false, bottom: false, dock: false };
  const back = path !== "/playing" && path !== "/queue" && !ownBack(path) && !roots.includes(path);
  const full = path === "/playing";
  return { back, top: !back, bottom: full, dock: !full };
}

/** Whether `href` is the open page at `path`: a tab owns the pages below it (Playlists each playlist), Home only itself. */
export const isCurrent = (path: string, href: string) =>
  href === "/" ? path === "/" : path.startsWith(href) || (href === "/playlists" && path.startsWith("/playlist/"));

/**
 * What a press on the tab `href` does (ui-core `tabGo`, as in the video app), from the Back stack's paths (the open
 * page last): nothing on its own page; back to it when it is in the stack (a tab pressed on a page pushed over it
 * pushed a second Home, round 3); else a replace sliding toward it from the nearest tab in the stack, so a tab further
 * left comes in from the left. A page below a tab (Library's artists) belongs to it.
 */
export const tabPress = (stack: readonly string[], href: string, tabs: readonly string[]) =>
  tabGo(stack, href, (p) => tabs.findIndex((h) => isCurrent(p, h)));

/** The four tabs, left to right (the shell's nav). */
export const TABS = ["/", "/library", "/search", "/playlists"];

/**
 * A tab press as a move on the Back stack (MUSIC-41): `tabPress`, shaped so Back on any tab but Home goes to Home
 * first. Leaving Home pushes, so Home stays below; any other switch replaces the open page (the history does not
 * grow) and drops the pages between Home and it (`drop`: Library → album → Search, then Back, lands on Home).
 */
export function tabMove(
  stack: readonly string[],
  href: string,
  tabs: readonly string[],
): null | { back: true } | { push: true } | { replace: "push" | "pop"; drop: number } {
  const press = tabPress(stack, href, tabs);
  if (!press) return null;
  if (press === "back") return { back: true };
  if (stack.at(-1) === "/") return { push: true };
  return { replace: press, drop: stack[0] === "/" ? Math.max(0, stack.length - 2) : 0 };
}

/**
 * Android's Back on a page with nothing under it to go back to (a deep link, a notification, a stack that lost Home):
 * Home, from every page but Home and the open pages (sign-in and the like); there the system's own, which leaves.
 */
export const backHome = (path: string, canGoBack: boolean) => !canGoBack && path !== "/" && !OPEN.includes(path);

/**
 * Whether a web page opened directly (a typed link, a bookmark; `fresh`: no history entry of the router's yet) gets
 * a Home entry under it, so Back goes Home instead of leaving: a tab other than Home (MUSIC-41).
 */
export const homeUnder = (path: string, fresh: boolean, tabs: readonly string[]) =>
  fresh && path !== "/" && tabs.includes(path);

type Page = { key: string; name: string; params?: object };

/**
 * What the top row's Forward reopens in the native app, where no browser history does it (nearest page last), after the
 * Stack went from `was` to `now`: pages Back closed join it, opening the nearest one again takes it off, and going
 * anywhere else empties it, as in a browser.
 */
export function pagesAhead(ahead: readonly Page[], was: readonly Page[], now: readonly Page[]): readonly Page[] {
  const under = (a: readonly Page[], b: readonly Page[]) => a.every((p, i) => p.key === b[i]?.key);
  if (under(now, was)) return [...ahead, ...was.slice(now.length).reverse()];
  const [next, top] = [ahead.at(-1), now.at(-1)];
  const reopened =
    next && top && now.length === was.length + 1 && under(was, now)
      ? routePath(next.name, next.params) === routePath(top.name, top.params)
      : false;
  return reopened ? ahead.slice(0, -1) : [];
}

/** A Stack page's address for the router: "album/[id]" with its params, "playlists/index" as "/playlists". */
export const pageHref = ({ name, params }: Page) => ({ pathname: `/${name.replace(/\/?index$/, "")}`, params });

/**
 * Whose player and query cache this is (`owner`: outbox.ts `scopeOf`, "" for nobody). `turn` goes up when that person,
 * profile or server is left (a sign-out, another profile), and the app then starts both afresh. A dropped connection
 * keeps the session's `me`, so the same person coming back is no turn, and nor is the first sign-in.
 */
export type Turn = { owner: string; turn: number };
export const nextTurn = (t: Turn, owner: string): Turn =>
  t.owner === owner ? t : { owner, turn: t.owner ? t.turn + 1 : t.turn };
