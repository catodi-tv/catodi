// The play queue of this device, as plain data (the player in player.tsx keeps one and plays it). Items are in play
// order; `at` is the one playing. What the person queued themselves ("von dir") sits right after the current item,
// before the rest of the album, mix or list it was started from (the context). Similar songs that keep the music going
// ("autoplay") come last; the server keeps the three in this order (products/music/queue/ops.ts).

export type Origin = "user" | "context" | "autoplay";
export type Repeat = "off" | "all" | "one";
export type Context = {
  kind: "album" | "artist" | "mix" | "search" | "tracks" | "radio" | "playlist" | "chart";
  id: string | null;
  title: string;
};
/** `heard`: counted as a listen in this play session (`isListen`); shuffle leaves it out. */
export type Item<T> = { key: string; track: T; origin: Origin; heard?: boolean };
export type Queue<T> = {
  items: Item<T>[];
  at: number;
  shuffle: boolean;
  repeat: Repeat;
  context: Context | null;
  /** The context's order before shuffle was turned on, to go back to. */
  plain: Item<T>[] | null;
};

/** The longest queue the server keeps (contract `MAX_QUEUE_ITEMS`; the test compares the two). */
export const MAX_QUEUE = 5000;

export const EMPTY: Queue<never> = { items: [], at: -1, shuffle: false, repeat: "off", context: null, plain: null };

/** A short random key for queue items and listens (the server's id pattern: 8–40 of A–Z, a–z, 0–9, _ and -). */
export function key(random: () => number = Math.random): string {
  const abc = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let out = "";
  for (let i = 0; i < 16; i++) out += abc[Math.floor(random() * abc.length)];
  return out;
}

const shuffled = <X>(xs: X[], random: () => number) => {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as X, out[i] as X];
  }
  return out;
};

/** Plays `tracks` from `start` (a context); with shuffle on, `start` plays first and the rest is shuffled. */
export function start<T>(
  tracks: readonly T[],
  first: number,
  context: Context | null,
  opts: { shuffle?: boolean; repeat?: Repeat; random?: () => number } = {},
): Queue<T> {
  const random = opts.random ?? Math.random;
  const items = contextItems(tracks, random);
  const at = Math.max(0, Math.min(first, items.length - 1));
  if (!opts.shuffle) return { items, at, shuffle: false, repeat: opts.repeat ?? "off", context, plain: null };
  const head = items[at] as Item<T>;
  const rest = shuffled(
    items.filter((_, i) => i !== at),
    random,
  );
  return { items: [head, ...rest], at: 0, shuffle: true, repeat: opts.repeat ?? "off", context, plain: items };
}

/** Tracks as items of a list, for `grow`. */
export const contextItems = <T>(tracks: readonly T[], random?: () => number): Item<T>[] =>
  tracks.map((track) => ({ key: key(random), track, origin: "context" }));

/** What goes before and after the loaded songs that play already: `shown[first]` is the song at `at` in the list. */
export function around(
  { ids, at }: { ids: readonly string[]; at: number },
  shown: readonly { id: string }[],
  first: number,
) {
  // The list may have moved since it was loaded (the history grew): that song's nearest place counts.
  const places = ids.flatMap((id, i) => (id === shown[first]?.id ? [i] : []));
  const here = places.reduce((a, b) => (Math.abs(b - at) < Math.abs(a - at) ? b : a), places[0] ?? at);
  return { before: ids.slice(0, Math.max(0, here - first)), after: ids.slice(here - first + shown.length) };
}

/** At most `MAX_QUEUE` items: what has played goes first, then the end. */
function capped<T>(q: Queue<T>): Queue<T> {
  const over = q.items.length - MAX_QUEUE;
  if (over <= 0) return q;
  const played = Math.min(over, Math.max(0, q.at));
  return { ...q, items: q.items.slice(played, played + MAX_QUEUE), at: q.at - played };
}

/**
 * The rest of a list whose loaded part already plays (lists.ts): the songs before that part and after it. With
 * shuffle turned on meanwhile they come mixed at the end (by their random keys, so the same way every time).
 */
export function grow<T>(q: Queue<T>, before: Item<T>[], after: Item<T>[]): Queue<T> {
  if (!q.shuffle) return capped({ ...q, items: [...before, ...q.items, ...after], at: q.at + before.length });
  const rest = [...before, ...after].sort((a, b) => (a.key < b.key ? -1 : 1));
  return capped({ ...q, items: [...q.items, ...rest], plain: q.plain && [...before, ...q.plain, ...after] });
}

/**
 * Tracks looked up for items that only had an ID (`isBare`): `asked` are the IDs, `tracks` the answer. What is gone
 * leaves the queue, except the current item (its stream says what is wrong).
 */
export function fill<T extends { id: string }>(
  q: Queue<T>,
  tracks: ReadonlyMap<string, T>,
  asked: ReadonlySet<string>,
) {
  const current = q.items[q.at]?.key;
  const filled = (items: Item<T>[]) =>
    items.flatMap((i) => {
      if (!asked.has(i.track.id)) return i;
      const track = tracks.get(i.track.id);
      return track ? { ...i, track } : i.key === current ? i : [];
    });
  const items = filled(q.items);
  // Nothing to change (only the current song, and it is gone): a new queue here would ask for it again, for ever.
  if (!tracks.size && items.length === q.items.length) return q;
  return { ...q, items, at: items.findIndex((i) => i.key === current), plain: q.plain && filled(q.plain) };
}

/** Where `next` goes: after an ended track `repeat: one` plays it again; at the end, `all` starts over, else null. */
export function nextIndex(q: Queue<unknown>, ended: boolean): number | null {
  if (q.items.length === 0) return null;
  if (ended && q.repeat === "one") return q.at;
  if (q.at + 1 < q.items.length) return q.at + 1;
  return q.repeat === "all" ? 0 : null;
}

/**
 * What "next" (a tap, or dislike's skip) does: the next item, or at the queue's end (nothing follows, repeat off)
 * "end", the same as when the last track ends by itself: paused, back at its start. An empty queue: nothing.
 */
export const skipTarget = (q: Queue<unknown>): number | "end" | null =>
  q.items.length === 0 ? null : (nextIndex(q, false) ?? "end");

/**
 * After an item failed to play (`streak`: how many in a row), whether the player goes on to the next one by itself.
 * Not while the server is out of reach (every item would fail: the queue would run through), and not past the third
 * failure in a row (a fault on the server's side, not one bad file).
 */
export const skipsFailed = (code: string, streak: number) => code !== "network" && code !== "timeout" && streak < 3;

/**
 * What a jump does: another item starts; the current one with a place (dislike's Undo after the queue ended on it)
 * goes back to that place and plays; the current one without a place stays as it is.
 */
export const jumpKind = (q: Queue<unknown>, index: number, fromMs?: number): "load" | "seek" | "none" =>
  index !== q.at ? "load" : fromMs === undefined ? "none" : "seek";

/**
 * Makes `index` current. Jumping ahead past items the person queued keeps them queued, right after the new current
 * item; only skipped context items count as passed.
 */
export function jumpTo<T>(q: Queue<T>, index: number): Queue<T> {
  const skipped = index > q.at + 1 ? q.items.slice(q.at + 1, index) : [];
  const kept = skipped.filter((i) => i.origin === "user");
  if (!kept.length) return { ...q, at: index };
  const items = [
    ...q.items.slice(0, q.at + 1),
    ...skipped.filter((i) => i.origin !== "user"),
    q.items[index] as Item<T>,
    ...kept,
    ...q.items.slice(index + 1),
  ];
  return { ...q, items, at: index - kept.length };
}

/** Back: after 3 s the same track from the start, else the one before (or the start of the first). */
export const prevIndex = (q: Queue<unknown>, positionMs: number): number =>
  positionMs > 3000 || q.at <= 0 ? Math.max(q.at, 0) : q.at - 1;

/** The end of what the person queued after the current item. */
const userEnd = (q: Queue<unknown>) => {
  let i = q.at + 1;
  while (i < q.items.length && q.items[i]?.origin === "user") i++;
  return i;
};

const insert = <T>(q: Queue<T>, at: number, tracks: readonly T[], random?: () => number): Queue<T> => {
  const mine = tracks.map((track): Item<T> => ({ key: key(random), track, origin: "user" }));
  return capped({ ...q, items: [...q.items.slice(0, at), ...mine, ...q.items.slice(at)], at: Math.max(q.at, 0) });
};

/** "Als Nächstes spielen": right after the current item, before what was queued earlier. */
export const playNext = <T>(q: Queue<T>, tracks: readonly T[], random?: () => number) =>
  insert(q, q.at + 1, tracks, random);
/** "Zur Warteschlange": after what the person queued so far, before the rest of the context. */
export const addToQueue = <T>(q: Queue<T>, tracks: readonly T[], random?: () => number) =>
  insert(q, userEnd(q), tracks, random);

/** Removes one item; removing the current one makes the next current (the player then plays it). */
export function remove<T>(q: Queue<T>, index: number): Queue<T> {
  if (index < 0 || index >= q.items.length) return q;
  const items = q.items.filter((_, i) => i !== index);
  const at = index < q.at ? q.at - 1 : Math.min(q.at, items.length - 1);
  return { ...q, items, at };
}

/**
 * One item (a podcast episode) now, with the queue kept: it goes right after the current item and becomes current, the
 * rest follows it. Waiting further down already, it moves up instead of coming twice.
 */
export function playNow<T extends { id: string }>(q: Queue<T>, track: T, random?: () => number): Queue<T> {
  if (q.at < 0) return start([track], 0, null, { repeat: q.repeat, random });
  const waiting = q.items.findIndex((i, n) => n > q.at && i.track.id === track.id);
  const next = playNext(waiting < 0 ? q : remove(q, waiting), [track], random);
  return jumpTo(next, next.at + 1); // not q.at: a full queue drops songs at its start
}

/**
 * Undo of a removed upcoming item: back at `index`, never at or above the current one (the queue may have moved on
 * meanwhile); once it is there again (a second undo) nothing changes.
 */
export function reinsert<T>(q: Queue<T>, item: Item<T>, index: number): Queue<T> {
  if (q.items.some((i) => i.key === item.key)) return q;
  const items = [...q.items];
  items.splice(Math.max(q.at + 1, Math.min(index, items.length)), 0, item);
  return similarLast({ ...q, items });
}

/**
 * Moves one item to `to` (an index in the queue after the move); the current item stays current. Dropped on the other
 * side of the similar songs' heading, it belongs to that side from then on.
 */
export function move<T>(q: Queue<T>, from: number, to: number): Queue<T> {
  if (from === to || from < 0 || from >= q.items.length) return q;
  const current = q.items[q.at]?.key;
  const items = [...q.items];
  const [it] = items.splice(from, 1) as [Item<T>];
  const i = Math.max(0, Math.min(to, items.length));
  items.splice(i, 0, it);
  const at = items.findIndex((x) => x.key === current);
  const [before, after] = [i - 1 > at ? items[i - 1] : undefined, items[i + 1]];
  if (i > at && it.origin === "autoplay" && after) items[i] = { ...it, origin: after.origin };
  else if (before?.origin === "autoplay") items[i] = { ...it, origin: "autoplay" };
  return { ...q, items, at };
}

/** Alt+Up / Alt+Down on an upcoming row: where it moves to (never above the current item), or null for no move. */
export function keyMove(key: string, index: number, at: number, total: number): number | null {
  const to = key === "ArrowUp" ? index - 1 : key === "ArrowDown" ? index + 1 : index;
  return to === index || to <= at || to >= total ? null : to;
}

/** Everything after the current item goes away; the current item keeps playing. */
export const clearUpcoming = <T>(q: Queue<T>): Queue<T> => ({ ...q, items: q.items.slice(0, q.at + 1), plain: null });

/**
 * Undo of a Clear (MUS-18): what `before` had after its current item comes back right after the current one, ahead of
 * anything queued since; the unshuffled order too when nothing changed meanwhile.
 */
export function unclear<T>(q: Queue<T>, before: Queue<T>): Queue<T> {
  const keys = new Set(q.items.map((i) => i.key));
  const back = before.items.slice(before.at + 1).filter((i) => !keys.has(i.key));
  const untouched = q.items.length === q.at + 1 && q.items[q.at]?.key === before.items[before.at]?.key;
  return similarLast({
    ...q,
    items: [...q.items.slice(0, q.at + 1), ...back, ...q.items.slice(q.at + 1)],
    plain: untouched ? before.plain : null,
  });
}

// --- Similar songs once the queue ends (spec.md, "Keep playing") ------------------------------------------------------

/** The similar songs still to come. */
const similarAhead = <T>(q: Queue<T>) => q.items.filter((i, x) => x > q.at && i.origin === "autoplay");

/** Without the similar songs still to come: the switch was turned off, or repeat on (it repeats the person's own queue). */
export function dropSimilar<T>(q: Queue<T>): Queue<T> {
  const gone = new Set(similarAhead(q));
  return gone.size ? { ...q, items: q.items.filter((i) => !gone.has(i)) } : q;
}

const similarLast = <T>(q: Queue<T>): Queue<T> => ({ ...q, items: [...dropSimilar(q).items, ...similarAhead(q)] });

/** `items` behind everything else, without the songs this queue has (or had) already; a radio's are its own next ones. */
export function addSimilar<T extends { id: string }>(q: Queue<T>, items: readonly Item<T>[]): Queue<T> {
  const held = new Set(q.items.map((i) => i.track.id));
  const origin = q.context?.kind === "radio" ? "context" : "autoplay";
  const fresh = items.filter((i) => !held.has(i.track.id)).map((i) => ({ ...i, origin }) satisfies Item<T>);
  return fresh.length ? capped({ ...q, items: [...q.items, ...fresh] }) : q;
}

/** `now` is `was` with everything after the same current item gone: a Clear, here or on another device. */
export const cleared = (was: Queue<unknown>, now: Queue<unknown>) =>
  now.at >= 0 &&
  now.at === now.items.length - 1 &&
  was.at < was.items.length - 1 &&
  now.items[now.at]?.key === was.items[was.at]?.key;

/** The item counted as a listen (`isListen`): shuffle leaves it out for the rest of this play session. */
export const markHeard = <T>(q: Queue<T>, key: string): Queue<T> =>
  q.items.some((i) => i.key === key && !i.heard)
    ? { ...q, items: q.items.map((i) => (i.key === key ? { ...i, heard: true } : i)) }
    : q;

/**
 * Shuffle on: the current item stays, what the person queued stays right after it, then a random order of every
 * context item not heard yet, also the ones before the current (skipped by starting mid-list). Heard items move
 * behind the current one (back still reaches them). Off: the context's order from the current item to its end,
 * heard items too; nothing before the current one comes back (spec.md, Player). Similar songs still to come stay last,
 * in their order.
 */
export function setShuffle<T>(all: Queue<T>, on: boolean, random: () => number = Math.random): Queue<T> {
  if (on === all.shuffle) return all;
  const q = dropSimilar(all);
  const ahead = similarAhead(all);
  const current = q.items[q.at];
  if (!current) return { ...q, shuffle: on, plain: on ? q.items : null };
  // Upcoming items the person queued, in their order (the server keeps them first after the current, too).
  const mine = q.items.filter((i, x) => x > q.at && i.origin === "user");
  const mineKeys = new Set(mine.map((i) => i.key));
  if (on) {
    const fresh = (i: Item<T>, x: number) => x !== q.at && i.origin === "context" && !i.heard;
    const pool = q.items.filter(fresh);
    const before = q.items.filter((i, x) => x !== q.at && !fresh(i, x) && !mineKeys.has(i.key));
    const items = [...before, current, ...mine, ...shuffled(pool, random)];
    const plain = q.items.filter((i) => i.origin !== "autoplay");
    return { ...q, shuffle: true, plain, items: [...items, ...ahead], at: before.length };
  }
  if (!q.plain) return { ...all, shuffle: false };
  // Back to the context's plain order from the current item to its end (heard ones too), without what was removed
  // meanwhile. A current item the context never had (queued during shuffle) goes on after the last one before it.
  const rank = new Map(q.plain.map((i, x) => [i.key, x]));
  const pivot = rank.get(current.key) ?? Math.max(-1, ...q.items.slice(0, q.at).map((i) => rank.get(i.key) ?? -1));
  const live = new Map(q.items.map((i) => [i.key, i]));
  const order = q.plain.flatMap((i) => (i.key === current.key || mineKeys.has(i.key) ? [] : (live.get(i.key) ?? [])));
  const extra = (from: number, to: number) =>
    q.items.slice(from, to).filter((i) => !rank.has(i.key) && !mineKeys.has(i.key));
  const after = [...order.filter((i) => (rank.get(i.key) ?? 0) > pivot), ...extra(q.at + 1, q.items.length)];
  const before = [...order.filter((i) => (rank.get(i.key) ?? 0) <= pivot), ...extra(0, q.at)];
  const items = [
    ...before,
    current,
    ...mine,
    ...after.filter((i) => i.origin === "user"),
    ...after.filter((i) => i.origin !== "user"),
    ...ahead,
  ];
  return { ...q, shuffle: false, plain: null, items, at: before.length };
}

/** The upcoming items as the queue screen groups them: queued by the person, the rest of the context, similar songs. */
export function upcoming<T>(q: Queue<T>) {
  const ahead = q.items.map((item, index) => ({ item, index })).slice(q.at + 1);
  const end = userEnd(q) - q.at - 1;
  const own = ahead.length - similarAhead(q).length;
  return { mine: ahead.slice(0, end), rest: ahead.slice(end, own), similar: ahead.slice(own) };
}

/** Time really heard: the player adds each step of the clock while it plays; a seek or a stall is not listening. */
export const heard = (soFar: number, fromMs: number, toMs: number) => {
  const step = toMs - fromMs;
  return step > 0 && step < 2000 ? soFar + step : soFar;
};

/** A listen is sent when a track ends or is left after at least 10 s (contract `putMusicPlay`). */
export const isListen = (playedMs: number, completed: boolean) => completed || playedMs >= 10_000;

/** "1:38", "1:02:05". */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** The synced lyric line sung at `ms` (the last one that started), or -1 before the first. */
export function lineAt(lines: readonly { ms: number }[], ms: number) {
  let at = -1;
  for (let i = 0; i < lines.length && (lines[i]?.ms ?? 0) <= ms; i++) at = i;
  return at;
}
