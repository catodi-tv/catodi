// What a browser tab keeps while a person signs in on the way: the OAuth consent waiting (auth spec §19; its `cs`
// comes in the URL fragment) and the page they were going to (a TV's QR code, an approval link).
import { ApiError } from "./api.ts";

const KEY = "catodi.consent";
/** Set when this tab answered a consent: a reload or Back then says done instead of "expired". */
const ANSWERED = "catodi.consent.answered";
const ANSWERED_MS = 5 * 60_000;
const AFTER = "catodi.after";
/** As long as the server keeps a consent (core/mcp CONSENT_MS): a tab never returns to one older than that. */
const CONSENT_MS = 10 * 60_000;
const CS = /^[A-Za-z0-9_-]{43}$/;
const tab = () => {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
};

/** The waiting `cs` this tab kept, while it can still be live. */
function kept(now: number): string | null {
  const [cs, until] = (tab()?.getItem(KEY) ?? "").split(" ");
  if (cs && CS.test(cs) && Number(until) > now) return cs;
  tab()?.removeItem(KEY);
  return null;
}

/**
 * The `cs` from `#cs=…`, else the one this tab kept. A new one is kept for 10 minutes and taken out of the address
 * bar, so a reload, Back or a restored tab never shows a consent that was answered long ago (staging, 28 Nov).
 */
export function takeConsent(hash: string, now = Date.now()): string | null {
  const fresh = /(?:^#|&)cs=([A-Za-z0-9_-]{43})(?:&|$)/.exec(hash)?.[1];
  if (!fresh) return kept(now);
  tab()?.setItem(KEY, `${fresh} ${now + CONSENT_MS}`);
  tab()?.removeItem(ANSWERED);
  const web = globalThis as {
    history?: { state: unknown; replaceState(state: unknown, unused: string, url: string): void };
    location?: { pathname: string; search: string };
  };
  // After the router has written its first URL, or it puts the fragment back.
  setTimeout(() =>
    web.history?.replaceState(web.history.state, "", `${web.location?.pathname}${web.location?.search}`),
  );
  return fresh;
}
export const consentWaiting = (now = Date.now()) => kept(now) !== null;
export const consentDone = () => tab()?.removeItem(KEY);
/** Allowed or denied in this tab: forgotten, and a reload or Back in the next minutes says so. */
export const consentAnswered = (now = Date.now()) => {
  consentDone();
  tab()?.setItem(ANSWERED, String(now + ANSWERED_MS));
};
export const consentAnsweredLately = (now = Date.now()) => Number(tab()?.getItem(ANSWERED)) > now;
/** A failed load that means the request is gone, so the tab forgets it; a network error, 5xx or 401 does not. */
export const consentGone = (e: unknown) =>
  e instanceof ApiError && (e.code === "oauth.consent-not-found" || e.status === 404);

/**
 * A page opened signed out: the first page after the sign-in is that one again instead of Home. Without a tab
 * (native: a deep link such as an approval) the app's memory keeps it; a sign-in there never leaves the app.
 */
let after: string | null = null;
export const rememberAfter = (to: string) => {
  after = to;
  tab()?.setItem(AFTER, to);
};
export const afterWaiting = (): string | null => {
  const t = tab();
  return t ? t.getItem(AFTER) : after;
};
export const afterDone = () => {
  after = null;
  tab()?.removeItem(AFTER);
};
