// The app's one way to its server. Core routes (sign-in, me, profiles) are the same on Catodi Music as on Catodi, so
// they go through the shared server session of packages/account-ui (configured here for Catodi Music, the same code
// as the Catodi app); Music's own routes through `music()`, typed from the music contract's schemas (Music has no
// generated client yet). Kept free of UI (native modules required lazily) so plain bun tests can load it.
import { ApiError, asksForCode, call, errorKey, factorOf, needsSecond, timed } from "@catodi/account";
import { configureAccount } from "@catodi/account-ui/config";
import { authHeaders, serverBase, watched } from "@catodi/account-ui/server";
import type { Schemas } from "@catodi/client";
import type { library, personal, playback } from "@catodi/contract/music";
import type { z } from "zod";
import pkg from "../package.json" with { type: "json" };
import { nativeModules } from "./native-modules";

export type Me = Schemas["Me"];
export type SignedIn = Schemas["SignedIn"];
export type Album = z.output<typeof library.Album>;
export type AlbumDetail = z.output<typeof library.AlbumDetail>;
export type Artist = z.output<typeof library.Artist>;
export type ArtistDetail = z.output<typeof library.ArtistDetail>;
export type Track = z.output<typeof library.Track>;
export type Art = z.output<typeof library.Art>;
export type SearchResult = z.output<typeof library.SearchResult>;
export type Mix = z.output<typeof personal.Mix>;
export type DiscoverScreen = z.output<typeof personal.DiscoverScreen>;
/** `GET /api/v1/me/for-you`: what ListenBrainz made for the profile, with the tracks the library has. */
export type ForYou = { connected: boolean; playlists: { id: string; title: string; tracks: Track[] }[] };
export type HistoryEntry = z.output<typeof personal.HistoryEntry>;
export type Stream = z.output<typeof playback.Stream>;
export type PlayEvent = z.input<typeof playback.PlayEvent>;
export type Page<T> = { items: T[]; nextCursor: string | null };

configureAccount({
  product: "catodi-music",
  version: pkg.version,
  profiles: false,
  go: (to) => (require("expo-router") as typeof import("expo-router")).router.replace(to as never),
  locales: () =>
    (require("expo-localization") as typeof import("expo-localization")).getLocales().map((l) => l.languageTag),
  store: () => require("expo-secure-store") as typeof import("expo-secure-store"),
  ...nativeModules,
});

export {
  account,
  api,
  authHeaders,
  deviceInput,
  forgetSignIn,
  isWeb,
  keepSignIn,
  loadSaved,
  serverBase,
  setServer,
} from "@catodi/account-ui/server";
export { ApiError, asksForCode, call, errorKey, factorOf, needsSecond };

/** A Music route: `music<Album>("GET", "/api/v1/albums/al_…")`. JSON in and out; 204 is `undefined`. */
export async function music<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  query?: Record<string, string | number | boolean | undefined>,
): Promise<T> {
  const qs = query
    ? `?${new URLSearchParams(Object.entries(query).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])))}`
    : "";
  // A read that hangs (a server stuck behind a proxy, a dropped Wi-Fi) ends as `timeout`, an error the page can
  // retry, never an endless skeleton (account's `timed`: reads only; a radio over the whole library may take long).
  let res: Response;
  let text: string;
  try {
    res = await watched(timed())(
      new Request(serverBase() + path + qs, {
        method,
        credentials: "include",
        headers: { ...authHeaders(), ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    text = await res.text();
  } catch (e) {
    throw e instanceof ApiError ? e : new ApiError("network", 0);
  }
  const json = text ? (JSON.parse(text) as unknown) : undefined;
  if (!res.ok) {
    const code = (json as { code?: unknown } | undefined)?.code;
    throw new ApiError(typeof code === "string" ? code : "http", res.status);
  }
  return json as T;
}

/** A cover at one of the server's sizes (ART_SIZES), as an absolute URL; null without art. */
export const artUrl = (art: Art | null | undefined, w: 160 | 320 | 640 | 1280) =>
  art ? `${serverBase()}${art.url}${art.url.includes("?") ? "&" : "?"}w=${w}` : null;

/** A signed path from the server (a stream), as an absolute URL. */
export const absolute = (path: string) => (/^https?:/.test(path) ? path : serverBase() + path);
