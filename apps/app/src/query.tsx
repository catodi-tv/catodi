// The query cache (architecture §13): TanStack Query, persisted so the home paints from the last visit before the
// network answers, refreshed when the app comes back to the foreground. Only screen and search answers are kept
// (no admin data), at most a day: their art URLs expire after 24-48 h (core/share).
import { retryOnce } from "@catodi/account";
import { useEvents } from "@catodi/account-ui/events";
import { focusManager, QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { type ReactNode, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { isWeb, serverBase } from "./api.ts";
import { persistable, type Store, slotPersister } from "./cache.ts";
import { chipStore, usePickedLanguage } from "./library.ts";
import { batcher, LIVE_TYPES, staleFor } from "./live.ts";
import { useSession } from "./session.tsx";

export const MAX_AGE = 24 * 3600_000;
const KEY = "catodi.query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: MAX_AGE,
      retry: retryOnce,
      // Without a network a request fails at once, as on a phone: the browser's "offline" only paused it, so the page kept
      // its placeholders and never said why. Back online everything stale loads again.
      networkMode: "always",
      refetchOnReconnect: true,
      // Signed-in data waits for the session: a key scoped to nobody (useScope while it loads, or signed out) would
      // only answer 401 (APP-56). Guest links have their own key; a query's own `enabled` still decides for it.
      enabled: (q) => q.queryKey[0] === "guest" || q.queryKey[1] !== "",
    },
    mutations: { networkMode: "always" },
  },
});

/** The scope every key starts with: server, person and profile, so nobody sees another profile's cache. */
export function useScope(): readonly string[] {
  const { me } = useSession();
  return [serverBase(), me?.person.id ?? "", me?.profile?.id ?? ""];
}

// Web: localStorage. Native: one file in the cache folder (the OS may clear it; then the app simply loads again).
const store: Store = isWeb
  ? {
      get: async () => globalThis.localStorage?.getItem(KEY) ?? null,
      set: async (v) => globalThis.localStorage?.setItem(KEY, v),
      del: async () => globalThis.localStorage?.removeItem(KEY),
    }
  : (() => {
      const fs = require("expo-file-system") as typeof import("expo-file-system");
      const file = () => new fs.File(fs.Paths.cache, `${KEY}.json`);
      return {
        get: async () => (file().exists ? await file().text() : null),
        set: async (v) => file().write(v),
        del: async () => {
          if (file().exists) file().delete();
        },
      };
    })();

export const persister = slotPersister(store);

/** Forget everything cached on this device (sign-out). */
export async function forgetCache() {
  // A guest link's page runs signed out: clearing its query mid-flight left it on "Loading…" for good (W4.10).
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== "guest" });
  await persister.removeClient();
}

// Native: foreground means focused, so every screen refetches what went stale meanwhile. The web uses visibility.
if (!isWeb)
  focusManager.setEventListener((focus) => {
    const sub = AppState.addEventListener("change", (s) => focus(s === "active"));
    return () => sub.remove();
  });

export function QueryProvider({ children }: { children: ReactNode }) {
  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{ persister, maxAge: MAX_AGE, dehydrateOptions: { shouldDehydrateQuery: persistable } }}
    >
      <Forget />
      <Live />
      {children}
    </PersistQueryClientProvider>
  );
}

/**
 * Signed out: the cache goes too, so the next person on this browser sees nothing of the last one. Another profile
 * starts from its own chips.
 */
function Forget() {
  const { status, me } = useSession();
  const out = status === "ready" && !me;
  const profile = me?.profile?.id;
  useEffect(() => {
    if (out) forgetCache();
  }, [out]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resets when the profile changes
  useEffect(() => chipStore.set(null), [profile]);
  // Another app language: the names and texts kept are in the old one.
  const shown = usePickedLanguage() ?? me?.person.language;
  const before = useRef(shown);
  useEffect(() => {
    if (before.current && shown && before.current !== shown) void queryClient.invalidateQueries();
    before.current = shown;
  }, [shown]);
  return null;
}

function Live() {
  useLiveRefresh();
  return null;
}

/** Live refresh (src/live.ts), while someone is signed in: events → stale queries of this scope, in batches of 3 s. */
export function useLiveRefresh() {
  const { me } = useSession();
  const scope = useScope();
  const key = scope.join("\u0000");
  const batch = useRef<ReturnType<typeof batcher> | null>(null);
  useEffect(() => {
    const parts = key.split("\u0000");
    const b = batcher((families) => {
      if (families.includes("*")) void queryClient.invalidateQueries({ queryKey: parts });
      else for (const f of families) void queryClient.invalidateQueries({ queryKey: [...parts, f] });
    }, 3000);
    batch.current = b;
    return () => b.stop();
  }, [key]);
  useEvents(LIVE_TYPES, (e) => batch.current?.add(staleFor(e.type)), !!me);
}
