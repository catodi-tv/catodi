// Native-only pieces, the same in both apps, each behind a platform check and using the native modules the app passed
// (config): the quiet sweep of the device's /24 for a server of this product (packages/account find-server) and the
// proxy and OIDC sign-ins through the system browser with a PKCE code exchange (auth spec §6), back to the
// product's own app link (`catodi://auth`, `catodi-music://auth`).
import { ApiError, call, discoverAgain, type Found } from "@catodi/account";
import { config } from "./config.ts";
import { api, deviceInput, isWeb, type SignedIn } from "./server.ts";

export type { Found };

/**
 * Quietly looks for servers of this product on the device's /24 until the returned stop function runs; each one found
 * goes to `onFound`, sweeping again while none is found (`discoverAgain`). Web, mobile data or no private address:
 * nothing.
 */
export function sweepNetwork(onFound: (found: Found) => void): () => void {
  let alive = !isWeb;
  const ctl = new AbortController();
  if (alive)
    config()
      .ownIp()
      .then((ownIp) => {
        if (alive && ownIp)
          return discoverAgain({
            product: config().product,
            ownIp,
            alive: () => alive,
            signal: ctl.signal,
            onFound: (f) => alive && onFound(f),
          });
      })
      .catch(() => {});
  return () => {
    alive = false;
    ctl.abort();
  };
}

/** base64 → base64url without padding (RFC 7636 §4.2). */
export const base64Url = (b64: string) => b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The `code` of the redirect `catodi://auth?code=…`; parsed by hand because React Native's URL is partial. */
export function codeFrom(redirect: string): string | null {
  const m = redirect.match(/[?&]code=([^&#]+)/);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

/** The `error` of a refused browser sign-in (`catodi://auth?error=oidc.no-account`). */
export function errorFrom(redirect: string): string | null {
  const m = redirect.match(/[?&]error=([^&#]+)/);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

/** The app link a browser sign-in comes back to: the product's own scheme (core allows only that one). */
export const redirectUri = (product: "catodi" | "catodi-music" = config().product) => `${product}://auth`;

/** Native: sign in through the household's sign-in proxy in the system browser, then exchange the code. */
export const proxySignInNative = (base: string) => browserSignIn(`${base}/api/v1/auth/proxy/start`);
/** Native: sign in through the household's identity provider (OIDC) in the system browser (auth spec §17). */
export const oidcSignInNative = (base: string) => browserSignIn(`${base}/api/v1/auth/oidc/start`);

async function browserSignIn(start: string): Promise<SignedIn> {
  const c = config();
  const verifier = base64Url(btoa(String.fromCharCode(...c.random(32))));
  const challenge = base64Url(await c.sha256Base64(verifier));
  const redirect = redirectUri();
  const q = new URLSearchParams({ redirectUri: redirect, codeChallenge: challenge });
  const r = await c.authSession(`${start}?${q}`, redirect);
  const code = r.type === "success" && r.url ? codeFrom(r.url) : null;
  const error = r.type === "success" && r.url ? errorFrom(r.url) : null;
  if (!code) throw new ApiError(error ?? "cancelled", 0);
  return call(api().POST("/api/v1/auth/code", { body: { code, codeVerifier: verifier, device: deviceInput() } }));
}
