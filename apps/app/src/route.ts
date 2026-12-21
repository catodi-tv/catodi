// Where a page belongs for the session (pure, so bun test covers it): null to stay, else the path to go to.
import type { Me } from "./api.ts";
import type { Methods, Status } from "./session.tsx";

/** Pages anyone may open; every other page needs a session. */
export const OPEN = ["/setup", "/join", "/recover", "/sign-in", "/connect", "/oauth/consent"];

export function where(
  s: { status: Status; methods: Methods | null; me: Me | null; pick: boolean },
  path: string,
  /** This device holds downloads: without the server the app opens on them (downloads spec "Offline"). */
  downloads = false,
  /** An OAuth consent waits in this tab (src/consent.ts): back to it after a sign-in that went through `/`. */
  consentWaiting = false,
  /** A page opened signed out (src/consent.ts `rememberAfter`): back to it after the sign-in. */
  after: string | null = null,
): string | null {
  // A guest link's page needs no account and no setup: the link is the capability (core/share spec).
  if (path.startsWith("/g/")) return null;
  if (s.status === "offline" && downloads) return path.startsWith("/downloads") ? null : "/downloads";
  if (s.status === "no-server") return path === "/connect" ? null : "/connect";
  if (s.status !== "ready") return null;
  if (s.methods?.setupNeeded) return path === "/setup" ? null : "/setup";
  if (!s.me) return OPEN.includes(path) ? null : "/sign-in";
  // After a sign-in with several profiles, the picker comes first (core/profiles spec).
  if (s.pick) return path === "/profiles" ? null : "/profiles";
  if (consentWaiting && (path === "/" || path === "/sign-in")) return "/oauth/consent";
  if (after && (path === "/" || path === "/sign-in")) return after;
  if (path === "/sign-in" || path === "/setup" || path === "/connect") return "/";
  return null;
}

/**
 * The page to come back to after the sign-in, with its query (native has no `location.search`: the router's params
 * stand in, minus those the path already holds, such as `/approve/[ap]`'s). `/approve-tv?code=X` keeps its code.
 */
export function afterPath(path: string, params: Record<string, string | string[] | undefined>): string {
  const inPath = new Set(path.split("/").map((p) => decodeURIComponent(p)));
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) if (!inPath.has(x)) q.append(k, x);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
