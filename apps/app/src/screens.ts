// The viewer queries: the screen routes (video.screens) and search, keyed by server, person and profile (query.tsx)
// plus their parameters. Admin pages use plain queries keyed under "admin".
import { useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call, errorKey } from "./api.ts";
import { type Explore, exploreQuery, type Filters, filterQuery, type HomeRow } from "./discover.ts";
import { useHeld } from "./hooks.ts";
import { t } from "./i18n.ts";
import { useChipParam } from "./library.ts";
import { useScope } from "./query.tsx";

export function useHome() {
  const scope = useScope();
  const lang = useChipParam();
  return useQuery({
    queryKey: [...scope, "screen", "home", lang ?? ""],
    queryFn: () => call(api().GET("/api/v1/screens/home", { params: { query: { lang } } })),
    placeholderData: (prev) => prev,
  });
}

export type Sort = "added" | "name" | "year" | "rating";

/** Cards per page of Browse (products/video/screens `PAGE`). */
export const BROWSE_PAGE = 60;

/**
 * Browse by place in the whole list: `data` is the first page with the head (chips, genres, counts, letters), and
 * `at(i)` the card at `i` once its page is in. Loads the pages that hold `from` to before `to`.
 */
export function useBrowse(
  kind: "movie" | "series",
  genre: string | undefined,
  sort: Sort,
  filters: Filters,
  from: number,
  to: number,
) {
  const scope = useScope();
  const lang = useChipParam();
  const f = filterQuery(filters);
  const page = (n: number) => ({
    queryKey: [...scope, "screen", "browse", kind, lang ?? "", genre ?? "", sort, f, n],
    queryFn: () =>
      call(
        api().GET("/api/v1/screens/browse", {
          params: { query: { kind, lang, genre, sort, ...f, cursor: n ? String(n * BROWSE_PAGE) : undefined } },
        }),
      ),
  });
  const first = useQuery({ ...page(0), placeholderData: (prev) => prev });
  const data = useHeld(first.data);
  const start = Math.max(1, Math.floor(from / BROWSE_PAGE));
  const end = first.isPlaceholderData ? 0 : Math.ceil(Math.min(to, data?.matches ?? 0) / BROWSE_PAGE);
  const more = useQueries({
    // Not for a day like the rest: a walk through a big library would fill the device's cache.
    queries: Array.from({ length: Math.max(0, end - start) }, (_, i) => ({ ...page(start + i), gcTime: 5 * 60_000 })),
  });
  const of = (i: number) => (i < BROWSE_PAGE ? undefined : more[Math.floor(i / BROWSE_PAGE) - start]);
  return {
    ...first,
    data,
    at: (i: number) => (i < BROWSE_PAGE ? data : of(i)?.data)?.items[i % BROWSE_PAGE],
    /** The page of card `i` when it failed. */
    failedAt: (i: number) => (of(i)?.error ? of(i) : undefined),
  };
}

export function useTitleScreen(ti: string, season: number | undefined) {
  const scope = useScope();
  const q = useQuery({
    queryKey: [...scope, "screen", "title", ti, season ?? -1],
    queryFn: () => call(api().GET("/api/v1/screens/title/{ti}", { params: { path: { ti }, query: { season } } })),
    placeholderData: (prev) => prev,
  });
  return { ...q, data: useHeld(q.data) };
}

/** The details page of a title the library may lack. */
export function useSubjectScreen(subject: string) {
  const scope = useScope();
  return useQuery({
    queryKey: [...scope, "screen", "subject", subject],
    queryFn: () => call(api().GET("/api/v1/screens/subject", { params: { query: { subject } } })),
  });
}

/** Every episode of a long season (the title screen carries the first 60). */
export function useSeasonItems(ti: string, n: number, enabled: boolean) {
  const scope = useScope();
  return useQuery({
    queryKey: [...scope, "season", ti, n],
    queryFn: () => call(api().GET("/api/v1/titles/{ti}/seasons/{n}/items", { params: { path: { ti, n } } })),
    enabled,
  });
}

/** The most hits one search shows. */
export const SEARCH_MAX = 50;

/** `everywhere`: no language filter, for "N results in other languages". */
export function useSearch(q: string, everywhere: boolean, chipLang: string | undefined) {
  const scope = useScope();
  const lang = everywhere ? undefined : chipLang;
  return useQuery({
    queryKey: [...scope, "search", q, lang ?? ""],
    queryFn: () => call(api().GET("/api/v1/search", { params: { query: { q, lang, limit: SEARCH_MAX } } })),
    enabled: q.trim().length > 0,
    placeholderData: (prev) => prev,
  });
}

/**
 * The search screen before typing, in one answer: well-rated titles of the library and the chips (the profile's, or
 * the picked chip's languages), so search borrows nothing from Home.
 */
export function useSuggestions(chipLang: string | undefined) {
  const scope = useScope();
  return useQuery({
    queryKey: [...scope, "search", "suggestions", chipLang ?? ""],
    queryFn: () => call(api().GET("/api/v1/search/suggestions", { params: { query: { lang: chipLang } } })),
    staleTime: 5 * 60_000,
  });
}

/** Discover's rows, and the kinds that can be explored. */
export function useDiscover() {
  const scope = useScope();
  const q = useQuery({
    queryKey: [...scope, "screen", "discover"],
    queryFn: () => call(api().GET("/api/v1/screens/discover")),
    placeholderData: (prev) => prev,
  });
  return { ...q, data: useHeld(q.data) };
}

/** Discover's filtered list; null: none asked. Not under "screen": a library change would load every page again. */
export function useExplore(f: Explore | null) {
  const scope = useScope();
  const query = f && exploreQuery(f);
  const q = useInfiniteQuery({
    queryKey: [...scope, "discover", query],
    queryFn: ({ pageParam }) =>
      call(
        api().GET("/api/v1/discover", {
          params: { query: { ...exploreQuery(f as Explore), cursor: pageParam || undefined } },
        }),
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: (prev) => prev,
    staleTime: 5 * 60_000,
    ...(f ? {} : { enabled: false }),
  });
  return { ...q, data: useHeld(q.data) };
}

/** Tags by name for the filter panel. */
export function useTags(q: string) {
  const scope = useScope();
  return useQuery({
    queryKey: [...scope, "discover-tags", q],
    queryFn: () => call(api().GET("/api/v1/discover/tags", { params: { query: { q } } })),
    staleTime: 60 * 60_000,
    placeholderData: (prev) => prev,
    ...(q ? {} : { enabled: false }),
  });
}

/** The active profile's Home rows (SettingsHome); saving replaces the cache and drops the cached Home. */
export function useHomeRows() {
  const scope = useScope();
  const qc = useQueryClient();
  const key = [...scope, "home-rows"];
  const rows = useQuery({ queryKey: key, queryFn: () => call(api().GET("/api/v1/me/home-rows")) });
  const save = useMutation({
    mutationFn: (list: HomeRow[]) => call(api().PUT("/api/v1/me/home-rows", { body: { rows: list } })),
    onSuccess: (saved) => {
      qc.setQueryData(key, saved);
      qc.invalidateQueries({ queryKey: [...scope, "screen", "home"] });
    },
  });
  return { rows, save };
}

/** The finished plays of the active profile, 50 at a time. */
export function useHistory() {
  const scope = useScope();
  return useInfiniteQuery({
    queryKey: [...scope, "history"],
    queryFn: ({ pageParam }) =>
      call(api().GET("/api/v1/me/history", { params: { query: { cursor: pageParam || undefined } } })),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

/** A list's entries, 200 at a time (the server's page); smart lists can match thousands of titles. */
export function useListEntries(ls: string) {
  const scope = useScope();
  return useInfiniteQuery({
    queryKey: [...scope, "list-entries", ls],
    queryFn: ({ pageParam }) =>
      call(
        api().GET("/api/v1/me/lists/{ls}/entries", {
          params: { path: { ls }, query: { limit: 200, cursor: pageParam || undefined } },
        }),
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Titles are added from other screens: fresh on every visit, the cached pages shown meanwhile.
    staleTime: 0,
  });
}

/** The translated error of a failed query, or null. */
export const queryError = (q: { error: unknown }) => (q.error ? t(errorKey(q.error)) : null);
