// Quick search and the keyboard shortcuts on desktop web (board DeskQuick, README "Title pages" nice to haves), pure
// so bun test covers them: which key does what, the recent searches kept on this device, and the palette's rows.
import type { Key } from "@catodi/i18n";
import type { IconName } from "@catodi/ui-core";

type Tr = (key: Key, vars?: Record<string, string | number>) => string;

/** A page the palette and `g` + a key jump to. */
export type Jump = { key: string; label: Key; body?: Key; icon: IconName; href: string };

/** `g h` / `g f` / `g s` / `g l` / `g w` (README): Home, Films, Series, My list, Wünsche. */
export const JUMPS: readonly Jump[] = [
  { key: "h", label: "navHome", icon: "home", href: "/" },
  { key: "f", label: "navMovies", body: "quickMoviesBody", icon: "film", href: "/browse/movie" },
  { key: "s", label: "navShows", body: "quickShowsBody", icon: "tv", href: "/browse/series" },
  { key: "l", label: "myList", body: "quickListBody", icon: "list", href: "/lists" },
  { key: "w", label: "requestsTitle", body: "quickWishesBody", icon: "wish", href: "/requests" },
];

/** How long `g` waits for its second key. */
export const G_WAIT_MS = 1500;

export type KeyEvent = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean };
/** The page's own single keys (`m` My list, `p` play). */
export type PageKeys = { m?: () => void; p?: () => void };
let pageKeys: () => PageKeys = () => ({});

/** The focused screen binds a getter, read on every press, so a handler that appears later (data still loading) counts.
 * Returns the unbind; it only clears its own binding. */
export function bindPageKeys(get: () => PageKeys): () => void {
  pageKeys = get;
  return () => {
    if (pageKeys === get) pageKeys = () => ({});
  };
}

/** Runs the page's key; false when the focused page has none right now (the key then stays the browser's). */
export function runPageKey(key: "m" | "p"): boolean {
  const fn = pageKeys()[key];
  fn?.();
  return !!fn;
}

/** What a key press does: open the palette or the sheet, go somewhere, wait for the key after `g`, a page's key. */
export type KeyAct =
  | { quick: true }
  | { sheet: true }
  | { go: string }
  | { wait: true }
  | { page: "m" | "p" }
  | { back: true }
  | null;

/**
 * The action of a key. Cmd/Ctrl + K works everywhere; single keys only when no text field has focus (`typing`) and
 * no menu or dialog is open (`overlay`: its own Esc and arrows win). `waiting`: `g` was pressed just before.
 */
export function keyAction(e: KeyEvent, typing: boolean, overlay: boolean, waiting: boolean): KeyAct {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") return { quick: true };
  if (typing || overlay || e.metaKey || e.ctrlKey || e.altKey) return null;
  if (waiting) {
    const j = JUMPS.find((x) => x.key === e.key);
    return j ? { go: j.href } : null;
  }
  switch (e.key) {
    case "/":
      return { quick: true };
    case "?":
      return { sheet: true };
    case "g":
      return { wait: true };
    case "m":
    case "p":
      return { page: e.key };
    case "Escape":
      return { back: true };
    default:
      return null;
  }
}

/** Recent searches kept per device: newest first, a repeat moves up (case ignored), at most `max`. */
export function addRecent(list: readonly string[], q: string, max = 5): string[] {
  const s = q.trim();
  if (!s) return list.slice(0, max);
  return [s, ...list.filter((x) => x.toLowerCase() !== s.toLowerCase())].slice(0, max);
}

/** Reads the stored list; anything that is not a list of strings is no list. */
export function parseRecent(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Lower case without accents, so "pene" finds "Penélope" and "filme" finds "Filme". */
export const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** One row of the palette: a title, a person or a page. `art` is a small poster or photo; `keys` the jump's keys. */
export type QuickRow = {
  id: string;
  label: string;
  caption: string;
  href: string;
  art?: string | null;
  round?: boolean;
  icon?: IconName;
  keys?: string[];
};
export type QuickSection = { title: Key; rows: QuickRow[] };

/**
 * The palette's sections. Empty query: recently watched, then every jump (recent searches are chips, not rows).
 * With a query: the titles, the people, then the jumps whose name matches and
 * the search page with the query (every hit, and the titles to request). Arrow keys walk `rows` in this order.
 */
export function quickSections(
  q: string,
  found: { recent: QuickRow[]; titles: QuickRow[]; people: QuickRow[] },
  t: Tr,
): QuickSection[] {
  // Home is one click away on every page (the brand): the palette leaves it out (DeskQuick); `g h` still works.
  const jumps: QuickRow[] = JUMPS.filter((j) => j.key !== "h").map((j) => ({
    id: `jump/${j.key}`,
    label: t(j.label),
    caption: j.body ? t(j.body) : "",
    href: j.href,
    icon: j.icon,
    keys: ["g", j.key],
  }));
  const s = fold(q.trim());
  const sections: QuickSection[] = s
    ? [
        { title: "quickTitles", rows: found.titles },
        { title: "quickPeople", rows: found.people },
        {
          title: "quickJump",
          rows: [
            ...jumps.filter((j) => fold(j.label).includes(s)),
            {
              id: "jump/search",
              label: t("navSearch"),
              caption: q.trim(),
              href: `/search?q=${encodeURIComponent(q.trim())}`,
              icon: "search",
            },
          ],
        },
      ]
    : [
        { title: "quickRecent", rows: found.recent },
        { title: "quickJump", rows: jumps },
      ];
  return sections.filter((x) => x.rows.length > 0);
}

/** The next selected row for ↑ (-1) and ↓ (+1), wrapping; -1 when there is none. */
export const moveSel = (at: number, by: number, n: number) => (n === 0 ? -1 : (((at + by) % n) + n) % n);
