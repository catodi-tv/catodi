// The pure parts of browsing, for the tests: the track menu's order (answer 23), the shuffle start, a playlist's
// 2x2 cover albums, an artist's initials and a moved playlist row.
import type { Album, Track } from "./api.ts";
import { isEpisode } from "./podcasts.ts";
import type { Context, Queue } from "./queue.ts";

export type TrackAction =
  | "next"
  | "queue"
  | "playlist"
  | "radio"
  | "album"
  | "artist"
  | "credits"
  | "share"
  | "again"
  | "dislike"
  | "trash";

/**
 * The track menu's groups in the designer's order: play next, queue · playlist · radio · album, artist, credits ·
 * share · dislike. No "Zum Album" on the album's own page, no "Zum Künstler" for a song without a main artist.
 * "Request again" (`again`: the person may request) sits after share, "Move to trash" (`trash`: an admin) last. A
 * podcast episode only goes in the queue, to its show and out as a link: the rest is for songs.
 */
export function trackActions(
  tr: Pick<Track, "id" | "albumId" | "artists">,
  ownAlbum?: string,
  again = false,
  trash = false,
): TrackAction[][] {
  if (isEpisode(tr.id)) return [["next", "queue"], ["album"], ["share"]];
  const hasArtist = tr.artists.some((a) => a.role === "main");
  return [
    ["next", "queue"],
    ["playlist"],
    ["radio"],
    [...(ownAlbum === tr.albumId ? [] : (["album"] as const)), ...(hasArtist ? (["artist"] as const) : []), "credits"],
    ["share"],
    ...(again ? [["again"] as TrackAction[]] : []),
    ["dislike"],
    ...(trash ? [["trash"] as TrackAction[]] : []),
  ];
}

/** The page a queue item comes from: a song's album, an episode's show. */
export const homeOf = (tr: Pick<Track, "id" | "albumId">) =>
  isEpisode(tr.id) ? `/podcast/${tr.albumId}` : `/album/${tr.albumId}`;

/** Where a shared song or episode leads: its album with the song marked, its show. */
export const sharePath = (tr: Pick<Track, "id" | "albumId">) =>
  isEpisode(tr.id) ? homeOf(tr) : `${homeOf(tr)}?song=${encodeURIComponent(tr.id)}`;

/** The album a row or the player links to: none on its own page or for a podcast episode (its "album" is the show). */
export const albumLinkOf = (
  tr: Pick<Track, "id" | "albumId" | "albumTitle">,
  ownAlbum?: string,
): { id: string; title: string } | null =>
  !tr.albumTitle || tr.albumId === ownAlbum || isEpisode(tr.id) ? null : { id: tr.albumId, title: tr.albumTitle };

/** An artist's releases by the type the server has, in the page's order; one without a type counts as an album. */
export function releaseGroups<A extends Pick<Album, "type">>(albums: readonly A[]) {
  const of = (...types: (Album["type"] | null)[]) => albums.filter((a) => types.includes(a.type ?? "album"));
  return {
    albums: of("album"),
    singles: of("single", "ep"),
    live: of("live"),
    more: of("compilation", "soundtrack", "other"),
  };
}

/** Shuffle starts at a random track of the list (never always the first). */
export const shuffleStart = (length: number, random: () => number = Math.random) =>
  length > 0 ? Math.min(length - 1, Math.floor(random() * length)) : 0;

/** The smallest of the server's sizes that holds `px` device pixels (layout size times the pixel ratio). */
export const artBucket = (px: number): 160 | 320 | 640 | 1280 =>
  px <= 160 ? 160 : px <= 320 ? 320 : px <= 640 ? 640 : 1280;

/** The ground of a missing cover, the same for a title every time (amber stays the mixes'). */
export const COVER_GROUNDS = ["teal", "plum", "ink", "rust"] as const;
export function groundOf(title: string): (typeof COVER_GROUNDS)[number] {
  let h = 0;
  for (const c of title) h = (h * 31 + (c.codePointAt(0) ?? 0)) >>> 0;
  return COVER_GROUNDS[h % COVER_GROUNDS.length] ?? "ink";
}

/** "Halden Vey" gives "HV"; one word gives one letter. */
export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]?.toUpperCase())
    .join("");

/**
 * What a press on a track row does (one rule for every list, like desktop music apps): with a mouse one click only
 * selects the row and a double-click plays it; a tap, Enter, Space or a screen reader's activation (a click with
 * `detail` 0) plays at once. The row's play button (over its number or cover) plays on one click.
 */
export function rowPress(fine: boolean, detail: number | undefined): "play" | "select" {
  if (!fine || !detail) return "play";
  return detail === 2 ? "play" : "select";
}

/**
 * A playlist row moved from `from` to `to` (indexes in the shown order), as the server's op: it names entries, never
 * tracks or positions, so a copy of a track moves alone and an edit from another device at the same time still holds.
 */
export function moveOp(ids: readonly string[], from: number, to: number) {
  const rest = ids.filter((_, i) => i !== from);
  return { type: "move" as const, id: ids[from] as string, afterId: to > 0 ? (rest[to - 1] ?? null) : null };
}

/** Loaded pages with one row moved (the shown order until the server answers), each page keeping its length. */
export function movePages<P extends { items: readonly unknown[] }>(pages: P[], from: number, to: number): P[] {
  const all = pages.flatMap((p) => p.items);
  const [row] = all.splice(from, 1);
  if (row === undefined) return pages;
  all.splice(to, 0, row);
  let at = 0;
  return pages.map((p) => {
    at += p.items.length;
    return { ...p, items: all.slice(at - p.items.length, at) } as P;
  });
}

/**
 * The row of a list that plays now, by entry: a song twice in a playlist lights only the copy that plays (both lit
 * up). The entry is found by the current item's place among the queue's context items (the order before shuffle);
 * when the queue is not from this list, the first row with the song. -1: none.
 */
export function playingRow(
  rows: readonly { track: { id: string } }[],
  q: Queue<{ id: string }>,
  ctx: Pick<Context, "kind" | "id">,
): number {
  const cur = q.items[q.at];
  if (!cur) return -1;
  const first = rows.findIndex((r) => r.track.id === cur.track.id);
  if (first < 0 || cur.origin !== "context" || q.context?.kind !== ctx.kind || q.context.id !== ctx.id) return first;
  const order = (q.shuffle && q.plain ? q.plain : q.items).filter((i) => i.origin === "context");
  const pos = order.findIndex((i) => i.key === cur.key);
  return rows[pos]?.track.id === cur.track.id ? pos : first;
}

/**
 * `fn` one run at a time: a press while a run is on its way does nothing (no double submit), and `busy` hears when a
 * run starts and ends (the screen greys its buttons). The run's own errors are the caller's (its toast).
 */
export function oneAtATime<A extends unknown[]>(
  fn: (...a: A) => Promise<unknown>,
  running: { current: boolean },
  busy: (on: boolean) => void,
) {
  return async (...a: A) => {
    if (running.current) return;
    running.current = true;
    busy(true);
    try {
      await fn(...a);
    } finally {
      running.current = false;
      busy(false);
    }
  };
}
