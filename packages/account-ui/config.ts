// What each app hands the shared account screens once, at start (its src/api.ts, which stays free of UI so plain
// bun tests can load it): which product it is, its version, its router, and the native modules (passed in and
// required lazily by the app, so this package loads none of its own and never a second copy of a module the app
// already has). Music adds its brand row from its root layout. Everything else is the same code in both apps.
import { type Scope, scopeKey } from "@catodi/account";
import type { Key } from "@catodi/i18n";
import type { ComponentType } from "react";

/** A place to go, as expo-router's `router.replace` takes it. */
export type Go = (to: string | { pathname: string; params: Record<string, string> }) => void;

export type AccountConfig = {
  /**
   * The product: the SecureStore key prefix, which servers a hello may name (packages/account find-server) and the
   * app link the browser sign-ins come back to (`catodi://auth`, `catodi-music://auth`; core allows only its own).
   */
  product: "catodi" | "catodi-music";
  /** The app's version, in the device lists. */
  version: string;
  /** The logo row of the sign-in card, with the household's name; Catodi's (look.tsx CatodiBrand) when unset. */
  Brand?: ComponentType<{ server?: string }>;
  go: Go;
  /** Whether a sign-in checks for the profile picker (Catodi's /profiles). */
  profiles: boolean;
  /** The device's preferred languages (expo-localization). */
  locales: () => string[];
  /** Native: SecureStore (Keychain, Keystore), required lazily by the app. */
  store: () => {
    getItemAsync(key: string): Promise<string | null>;
    setItemAsync(key: string, value: string, options?: { keychainAccessible?: number }): Promise<void>;
    /** iOS Keychain: readable once the device was unlocked after boot, also while locked (ignored on Android). */
    AFTER_FIRST_UNLOCK: number;
    deleteItemAsync(key: string): Promise<void>;
  };
  /** Native: the device's own IPv4 on Wi-Fi or Ethernet (expo-network), for the network sweep; undefined otherwise. */
  ownIp: () => Promise<string | undefined>;
  /** Native: the system browser's auth session (expo-web-browser). */
  authSession: (url: string, redirect: string) => Promise<{ type: string; url?: string }>;
  /** Native: 32 random bytes and the SHA-256 of a string as base64 (expo-crypto), for PKCE. */
  random: (n: number) => Uint8Array;
  sha256Base64: (s: string) => Promise<string>;
};

let current: AccountConfig | null = null;

export function configureAccount(c: AccountConfig): void {
  current = c;
}

export function config(): AccountConfig {
  if (!current) throw new Error("configureAccount() was not called (the app's src/api.ts does it)");
  return current;
}

/** Whether the app has called configureAccount yet (a string looked up while modules load comes before it). */
export const configured = () => current !== null;

/** Catodi or Catodi Music: picks the product's text (an i18n key). */
export const byProduct = <K extends Key>(video: K, music: K): K => (config().product === "catodi" ? video : music);

/** A scope's label; `watch` means listening history, favourites and playlists in Music. */
export const scopeLabel = (s: Scope): Key => (s === "watch" ? byProduct("scopeWatch", "musicScopeWatch") : scopeKey[s]);
