// The app's one way to its server, the same in both apps (packages/client). Web: the page's own origin with the
// session cookie. Native: the server from an invite link, a typed address or the network sweep, with the session token
// from SecureStore (Keychain, Keystore) as `Authorization: Bearer`. The token never goes into a URL or a log.
import { createAccount, TIMEOUT_MS, timed } from "@catodi/account";
import { createCatodiClient, type Schemas } from "@catodi/client";
import { Platform } from "react-native";
import { config } from "./config.ts";
import { languageHeader } from "./i18n.ts";

export type Me = Schemas["Me"];
export type SignedIn = Schemas["SignedIn"];
export type DeviceInput = Schemas["DeviceInput"];

export const isWeb = Platform.OS === "web";

const state: { base: string; token: string | null } = {
  base: isWeb && typeof location !== "undefined" ? location.origin : "",
  token: null,
};
export const serverBase = () => state.base;

const keys = () => ({ base: `${config().product}.server`, token: `${config().product}.session` });

/**
 * Every write: Keychain items readable after the first unlock since boot, also while the phone is locked (AirPlay or
 * Music playing on, a download finishing in the background). The default, "when unlocked", refused those reads.
 */
const write = (key: string, value: string) => {
  const s = config().store();
  return s.setItemAsync(key, value, { keychainAccessible: s.AFTER_FIRST_UNLOCK });
};

/**
 * Native: read the remembered server and session. Web: nothing to read. A store that cannot be read (a keychain
 * refusing the app) counts as nothing remembered: the app then asks for its server instead of loading forever.
 */
export async function loadSaved(): Promise<void> {
  if (isWeb) return;
  const read = (key: string) =>
    config()
      .store()
      .getItemAsync(key)
      .catch(() => null);
  state.base = (await read(keys().base)) ?? "";
  state.token = await read(keys().token);
  // Items kept before with "when unlocked" (a read matches any access): written again, which moves them over.
  for (const [key, value] of [
    [keys().base, state.base],
    [keys().token, state.token],
  ] as const)
    if (value) await write(key, value).catch(() => {});
}

/** Native: remember the server (a new server forgets the old session). */
export async function setServer(base: string): Promise<void> {
  const next = base.trim().replace(/\/+$/, "");
  if (next !== state.base) await setToken(null);
  state.base = next;
  if (!isWeb) await write(keys().base, next);
}

async function setToken(token: string | null): Promise<void> {
  state.token = token;
  if (isWeb) return;
  if (token) await write(keys().token, token);
  else await config().store().deleteItemAsync(keys().token);
}

/** Keep what a sign-in returned: native gets a token in the body, web a cookie. */
export const keepSignIn = (s: SignedIn) => setToken(s.token ?? null);
export const forgetSignIn = () => setToken(null);

/** Native: the session as a header (background downloads, Music's own routes). Web: none (the cookie). */
export const authHeaders = (): Record<string, string> =>
  state.token ? { authorization: `Bearer ${state.token}` } : {};

let lost = () => {};
/** The session's handler for a session the server no longer knows (SessionProvider sets it). */
export const onSessionLost = (fn: () => void) => {
  lost = fn;
};

/**
 * A fetch that tells the session when the server answers `auth.sign-in-required` (this device signed out from
 * another, an admin revoked it, the person was removed): the app then goes to sign-in instead of every page showing
 * "Sign in first." with a Retry that can never work (night test AND-14).
 */
export const watched =
  (base: (r: Request) => Promise<Response> = (r) => fetch(r)) =>
  async (req: Request): Promise<Response> => {
    const res = await base(req);
    if (res.status === 401) {
      const code = await res
        .clone()
        .json()
        .then(
          (j: { code?: unknown } | null) => j?.code,
          () => null,
        );
      if (code === "auth.sign-in-required") lost();
    }
    return res;
  };

/**
 * The typed client. Reads fail as `timeout` after `limit` ms (0: none, for a request the server holds open on
 * purpose, such as the TV's long poll).
 */
export const api = (limit = TIMEOUT_MS) =>
  createCatodiClient({
    baseUrl: state.base,
    headers: { ...authHeaders(), ...languageHeader() },
    fetch: watched(limit ? timed(limit) : undefined),
  });

/** The shared account flows (packages/account) on this app's server and session. */
export const account = createAccount(api);

/** What this device calls itself in the device lists. Data, not UI text, so not translated. */
export function deviceInput(
  os: string = Platform.OS,
  tv: boolean = !!Platform.isTV,
  ua: string = typeof navigator !== "undefined" ? (navigator.userAgent ?? "") : "",
  model: string = (Platform.constants as { Model?: string } | undefined)?.Model ?? "",
  appVersion: string = config().version,
): DeviceInput {
  if (os === "web") return { name: browserName(ua), platform: "web", appVersion };
  if (os === "android")
    return tv
      ? { name: model || "Android TV", platform: "android-tv", appVersion }
      : { name: model || "Android", platform: "android", appVersion };
  if (os === "ios") return { name: tv ? "Apple TV" : "iPhone · iPad", platform: tv ? "tvos" : "ios", appVersion };
  return { name: os, platform: "other", appVersion };
}

/** "Firefox · Linux" from a user agent; order matters (Edge and Chrome both say Chrome, Chrome says Safari). */
export function browserName(ua: string): string {
  const browser =
    [
      ["Edg/", "Edge"],
      ["Firefox/", "Firefox"],
      ["Chrome/", "Chrome"],
      ["Safari/", "Safari"],
    ].find(([needle]) => ua.includes(needle as string))?.[1] ?? "Browser";
  const os =
    [
      ["Android", "Android"],
      ["iPhone", "iPhone"],
      ["iPad", "iPad"],
      ["Mac OS", "macOS"],
      ["Windows", "Windows"],
      ["Linux", "Linux"],
    ].find(([needle]) => ua.includes(needle as string))?.[1] ?? "";
  // "Chrome · Linux": stored once and read in every language, so no English word in it (VAPP-34).
  return os ? `${browser} · ${os}` : browser;
}
