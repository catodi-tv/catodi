// What both apps share about talking to the server's account routes: the refusal type, the call wrapper, the
// translated error key, and the second-factor rules (auth spec §7, §13). No React, no storage.
import { type Key, strings } from "@catodi/i18n";

/** A refused call: the server's stable `code` (translated by the screen), or `network` when nothing answered. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    /** The error's `params` (e.g. `reasons` of `playback.unsupported`). */
    readonly params: Record<string, unknown> = {},
    /** The error's `detail`: words for an admin, untranslated (a request service's refusal). */
    readonly detail?: string,
  ) {
    super(code);
  }
}

/**
 * The i18n key for an error: its code (packages/i18n has a message for every code a person can meet). Nothing
 * answering, or an answer without a code (a proxy's or gateway's page), is `network`; the generic message is left
 * for a code only a newer server knows. A file the worker cannot find or with
 * its end missing says so (`playback.unreadable` names why).
 */
export function errorKey(e: unknown): Key {
  const why = e instanceof ApiError && e.params.code;
  if (why === "probe.file-not-found" || why === "probe.incomplete") return why;
  const code = e instanceof ApiError && e.code !== "http" ? e.code : "network";
  return code in strings.en ? (code as Key) : "errorGeneric";
}

/** The data of an openapi-fetch call, or an ApiError with the server's code. */
export async function call<T>(p: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  let r: { data?: T; error?: unknown; response: Response };
  try {
    r = await p;
  } catch (e) {
    throw e instanceof ApiError ? e : new ApiError("network", 0);
  }
  if (!r.response.ok) {
    const err = r.error as { code?: unknown; params?: Record<string, unknown>; detail?: unknown } | undefined;
    throw new ApiError(
      typeof err?.code === "string" ? err.code : "http",
      r.response.status,
      err?.params ?? {},
      typeof err?.detail === "string" ? err.detail : undefined,
    );
  }
  return r.data as T;
}

/** How long a read may take before the screen says the server is too slow (with Retry) instead of loading on. */
export const TIMEOUT_MS = 20_000;

/**
 * The client's `fetch` with a time limit for reads: a GET that has not answered after `ms` fails as `timeout`.
 * Writes are never cut short (the server may still finish them; a retry could do it twice).
 * ponytail: the late request is not aborted (React Native's fetch has no AbortSignal.timeout); it just ends unheard.
 */
export const timed =
  (ms = TIMEOUT_MS, base: (r: Request) => Promise<Response> = (r) => fetch(r)) =>
  (req: Request): Promise<Response> =>
    req.method !== "GET"
      ? base(req)
      : new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new ApiError("timeout", 0)), ms);
          base(req)
            .then(resolve, reject)
            .finally(() => clearTimeout(timer));
        });

/**
 * A failure that may pass by itself: nothing answered, too slowly, or a gateway's 502-504 while the server restarts.
 * Worth trying again without a tap.
 */
export const passing = (e: unknown) =>
  e instanceof ApiError && (e.code === "network" || e.code === "timeout" || (e.status >= 502 && e.status <= 504));

/**
 * A web page whose code did not load (ui-core `PageGuard`): once `health` answers, the app loads again, with the
 * code the server has now. Not in its first seconds, so a file that never comes cannot reload it in a loop.
 */
export async function loadAgain(health: Promise<{ data?: unknown; error?: unknown; response: Response }>) {
  await call(health);
  if (performance.now() < 5_000) throw new ApiError("network", 0);
  (globalThis as { location?: { reload(): void } }).location?.reload();
}

/**
 * The query cache's `retry` for both apps: one more try after a network or server failure, none after a refusal
 * (a 404 or 401 answers the same the second time; the tour saw a missing title fetched three times) or a timeout
 * (another 20 s of skeleton; the screen offers Retry instead).
 */
export const retryOnce = (failures: number, e: unknown) =>
  failures < 1 && !(e instanceof ApiError && ((e.status >= 400 && e.status < 500) || e.code === "timeout"));

/**
 * What a step-up asks for (auth spec §7, §17): the authenticator code, the sign-in form over the page (link
 * step-up only, rule 3's named exception), or the linked provider. Never a password field of its own (rule 3).
 */
export type Need = "totp" | "sign-in" | "oidc";

/** What a refusal asks for, or null: a step-up's `need` (totp when unsaid), or the agent second factor (§13). */
export function stepUpNeed(e: unknown, totpOn: boolean): Need | null {
  if (!(e instanceof ApiError)) return null;
  if (e.code === "auth.step-up-required") {
    const need = e.params.need;
    return need === "sign-in" || need === "oidc" ? need : "totp";
  }
  return e.code === "auth.second-factor-required" && totpOn ? "totp" : null;
}

/** Whether a refusal asks for the authenticator code (and the person has one to give): auth spec §7, §13. */
export const asksForCode = (e: unknown, totpOn: boolean) => stepUpNeed(e, totpOn) === "totp";

/** A sign-in or a recovery link that needs the second field (the authenticator or a recovery code). */
export const needsSecond = (e: unknown) => e instanceof ApiError && e.code === "auth.totp-required";

/** What a sign-in's second field holds: six digits are an authenticator code, anything else a recovery code. */
export function factorOf(raw: string): { totpCode: string } | { recoveryCode: string } {
  const digits = raw.replace(/\s/g, "");
  return /^\d{6}$/.test(digits) ? { totpCode: digits } : { recoveryCode: raw.trim().toLowerCase() };
}

/**
 * Run an action once; when the server asks for the authenticator code or the sign-in form, say which instead of
 * failing, so the screen can show the code field (or the sign-in form over the page) and call the same action again
 * with the code and what was asked ("Confirm it's you"). "oidc" is not asked here: oidcStep turns it into the provider.
 */
export async function attempt(
  action: (code?: string, need?: Need) => Promise<unknown>,
  totpOn: boolean,
): Promise<"done" | "totp" | "sign-in"> {
  try {
    await action();
    return "done";
  } catch (e) {
    const need = stepUpNeed(e, totpOn);
    if (need === "totp" || need === "sign-in") return need;
    throw e;
  }
}
