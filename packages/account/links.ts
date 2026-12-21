// The links Catodi hands out (auth spec §§8-11) and what the apps read from them.
import { addressUrls, type Product, privatePrefix } from "./find-server.ts";

export type Link =
  | { kind: "invite" | "recover"; origin: string; token: string }
  | { kind: "setup"; origin: string; code: string }
  | { kind: "tv"; origin: string; code: string };

/** An invite, recovery, setup or TV link (pasted or scanned); null for anything else. */
export function parseLink(text: string): Link | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const hash = new URLSearchParams(url.hash.slice(1));
  const path = url.pathname.replace(/\/+$/, "");
  const origin = url.origin;
  if (path === "/join" && hash.get("t")) return { kind: "invite", origin, token: hash.get("t") as string };
  if (path === "/recover" && hash.get("t")) return { kind: "recover", origin, token: hash.get("t") as string };
  if (path === "/setup" && hash.get("code")) return { kind: "setup", origin, code: hash.get("code") as string };
  const code = tvCode(url.searchParams.get("code") ?? "");
  if ((path === "/link" || path === "/approve-tv") && code) return { kind: "tv", origin, code };
  return null;
}

/**
 * A server link handed over by the app's own deep link (`catodi://connect?link=…`): an absolute http or https URL
 * without a user or password, trimmed; null for anything else (a bare host, another scheme, credentials). Anyone can
 * send a deep link, so it never takes the typed-address fallback a person's own pasting gets.
 */
export function handedLink(text: string): string | null {
  const s = text.trim();
  if (!/^https?:\/\//i.test(s)) return null;
  try {
    const url = new URL(s);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && url.hostname
      ? s
      : null;
  } catch {
    return null;
  }
}

/** The 8 digits of a TV code as typed ("1234 5678", "1234-5678"); null when it is not 8 digits. */
export function tvCode(text: string): string | null {
  const digits = text.replace(/[\s-]/g, "");
  return /^\d{8}$/.test(digits) ? digits : null;
}

/** "1234 5678", as the TV shows it. */
export const showCode = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`;

/** The value after `key=` in a URL fragment (`#code=…`, `#t=…`), read once by the setup, join and recover pages. */
export function fragment(hash: string, key: string): string {
  return new URLSearchParams(hash.replace(/^#/, "")).get(key) ?? "";
}

/**
 * The 8 digits of a waiting device's code in what was typed or scanned (code sign-in, auth spec §10): the code
 * itself, or the approve link its QR carries (`/approve-tv?code=`, `/link?code=`); null otherwise.
 */
export function codeIn(text: string): string | null {
  const link = parseLink(text);
  return tvCode(text) ?? (link?.kind === "tv" ? link.code : null);
}

/**
 * What a person put into the connect screen's one field (D28): an invite, recovery, setup or TV link, pasted with or
 * without its scheme, or a server address typed like a website. `urls`: the base URLs to try, best first (a link with
 * its scheme: its origin only; a link without one: https only, as its token must not travel in the clear, except on a
 * private IPv4 or localhost, where home servers speak plain http); `link`: the page to go on to. Null when it is
 * neither.
 */
export function readField(text: string, product: Product): { urls: string[]; link: Link | null } | null {
  const s = text.trim();
  const schemed = /^https?:\/\//i.test(s);
  const link = parseLink(s) ?? (schemed ? null : parseLink(`https://${s}`));
  if (link && schemed) return { urls: [link.origin], link };
  if (!link) {
    const urls = addressUrls(s, product);
    return urls.length ? { urls, link } : null;
  }
  const { host, hostname } = new URL(`https://${s}`);
  const lan = !!privatePrefix(hostname) || hostname === "localhost" || /^127\.\d+\.\d+\.\d+$/.test(hostname);
  const urls = addressUrls(host, product).filter((u) => lan || u.startsWith("https://"));
  return urls.length ? { urls, link } : null;
}
