// The shared wiring both apps run (no screens: those need a renderer): per-product storage keys, typed addresses on
// the product's published port, the device name with the app's version, the browser sign-in's return address, and
// the language before and after the app's configureAccount.
import { expect, mock, test } from "bun:test";
import type { AccountConfig } from "./config.ts";

mock.module("react-native", () => ({ Platform: { OS: "android", isTV: false, constants: { Model: "Pixel 9" } } }));
const { configureAccount, config, configured } = await import("./config.ts");
const { t, tIn } = await import("./i18n.ts");
const { deviceInput, loadSaved, onSessionLost, serverBase, setServer, watched } = await import("./server.ts");
const { codeFrom, oidcSignInNative, proxySignInNative, redirectUri } = await import("./native.ts");

const store = new Map<string, string>();
/** The keychain access of each key's last write. */
const access = new Map<string, number | undefined>();
const opened: { url: string; redirect: string }[] = [];
let answer: { type: string; url?: string } = { type: "cancel" };

const music = (over: Partial<AccountConfig> = {}): AccountConfig => ({
  product: "catodi-music",
  version: "9.9.9",
  profiles: false,
  go: () => {},
  locales: () => ["de-CH"],
  store: () => ({
    getItemAsync: async (k) => store.get(k) ?? null,
    setItemAsync: async (k, v, o) => {
      store.set(k, v);
      access.set(k, o?.keychainAccessible);
    },
    deleteItemAsync: async (k) => void store.delete(k),
    AFTER_FIRST_UNLOCK: 0,
  }),
  ownIp: async () => undefined,
  authSession: async (url, redirect) => {
    opened.push({ url, redirect });
    return answer;
  },
  random: (n) => new Uint8Array(n).fill(7),
  sha256Base64: async () => "abc+/def==",
  ...over,
});

test("before configureAccount a string still reads (English), and the language is not kept", () => {
  expect(configured()).toBe(false);
  expect(t("signIn")).toBe("Sign in");
  expect(() => config()).toThrow();
});

test("after it the device's language is used", () => {
  configureAccount(music());
  expect(t("signIn")).toBe("Anmelden");
});

test("each product keeps its own server and session; a server address loses its trailing slash", async () => {
  configureAccount(music());
  await setServer("http://music.home:8097/ ");
  expect(store.get("catodi-music.server")).toBe("http://music.home:8097");
  expect(store.has("catodi.server")).toBe(false);
  store.set("catodi.server", "http://video.home:7787");
  configureAccount(music({ product: "catodi" }));
  await loadSaved();
  expect(serverBase()).toBe("http://video.home:7787");
  configureAccount(music());
  await loadSaved();
  expect(serverBase()).toBe("http://music.home:8097");
});

test("keychain items are kept readable after the first unlock; older ones move over on the next launch", async () => {
  configureAccount(music());
  await setServer("http://music.home:8097");
  expect(access.get("catodi-music.server")).toBe(0);
  // Kept by an older build without an access ("when unlocked"): the launch's read writes it again.
  store.set("catodi-music.session", "tok");
  access.set("catodi-music.session", undefined);
  await loadSaved();
  expect(access.get("catodi-music.session")).toBe(0);
  expect(store.get("catodi-music.session")).toBe("tok");
  store.delete("catodi-music.session");
});

test("a store that cannot be read counts as no server (the app asks for one instead of loading forever)", async () => {
  const refusing = music();
  configureAccount(
    music({ store: () => ({ ...refusing.store(), getItemAsync: () => Promise.reject(new Error("-34018")) }) }),
  );
  await loadSaved();
  expect(serverBase()).toBe("");
});

test("the device names itself with the configured app's version", () => {
  configureAccount(music());
  expect(deviceInput()).toEqual({ name: "Pixel 9", platform: "android", appVersion: "9.9.9" });
});

test("a browser sign-in comes back to the product's own app link, never the other product's", async () => {
  expect(redirectUri("catodi")).toBe("catodi://auth");
  expect(redirectUri("catodi-music")).toBe("catodi-music://auth");
  configureAccount(music());
  await setServer("http://music.home:8097");
  opened.length = 0;
  answer = { type: "cancel" };
  await expect(oidcSignInNative(serverBase())).rejects.toMatchObject({ code: "cancelled" });
  await expect(proxySignInNative(serverBase())).rejects.toMatchObject({ code: "cancelled" });
  for (const o of opened) {
    expect(o.redirect).toBe("catodi-music://auth");
    const q = new URL(o.url).searchParams;
    expect(q.get("redirectUri")).toBe("catodi-music://auth");
    // base64url of the fake digest, no padding (RFC 7636 §4.2).
    expect(q.get("codeChallenge")).toBe("abc-_def");
  }
  expect(opened.map((o) => new URL(o.url).pathname)).toEqual(["/api/v1/auth/oidc/start", "/api/v1/auth/proxy/start"]);
  // A refusal on the way back is the server's code, for the sign-in form to translate.
  answer = { type: "success", url: "catodi-music://auth?error=oidc.no-account" };
  await expect(oidcSignInNative(serverBase())).rejects.toMatchObject({ code: "oidc.no-account" });
  configureAccount(music({ product: "catodi" }));
  opened.length = 0;
  answer = { type: "dismiss" };
  await expect(proxySignInNative("http://video.home:7787")).rejects.toMatchObject({ code: "cancelled" });
  expect(opened[0]?.redirect).toBe("catodi://auth");
});

test("the code on the way back is read by hand (React Native's URL is partial)", () => {
  expect(codeFrom("catodi-music://auth?code=a%2Bb&state=x")).toBe("a+b");
  expect(codeFrom("catodi-music://auth?error=denied")).toBeNull();
});

test("Music names its own scopes: the watch scope is listening, not watching", async () => {
  const { scopeLabel } = await import("./config.ts");
  configureAccount(music());
  expect([scopeLabel("watch"), scopeLabel("read")]).toEqual(["musicScopeWatch", "scopeRead"]);
  configureAccount(music({ product: "catodi" }));
  expect(scopeLabel("watch")).toBe("scopeWatch");
  configureAccount(music());
});

test("the confirmation of a language switch speaks the language just picked (V29)", () => {
  expect(tIn("de")("saved")).toBe("Gespeichert.");
  expect(tIn("xx")("saved")).toBe(t("saved"));
  expect(tIn(undefined)("saved")).toBe(t("saved"));
});

test("a revoked session (401 auth.sign-in-required) tells the session; a wrong password does not (AND-14)", async () => {
  let lost = 0;
  onSessionLost(() => lost++);
  const answering = (status: number, code: string) =>
    watched(async () => Response.json({ code }, { status }))(new Request("http://x/api/v1/me"));
  const res = await answering(401, "auth.sign-in-required");
  expect(await res.json()).toEqual({ code: "auth.sign-in-required" });
  expect(lost).toBe(1);
  await answering(401, "auth.sign-in-failed");
  await answering(403, "auth.sign-in-required");
  await answering(200, "ok");
  expect(lost).toBe(1);
  onSessionLost(() => {});
});
