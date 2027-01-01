// The one rule of how an op changes a queue (spec.md). The server applies ops in the order they arrive and numbers
// the result; the app (wave 8) calls the same function to show an op before the server's answer.
import { playback } from "@catodi/contract/music";

type QueueItem = playback.QueueItem;
type QueueOp = playback.QueueOp;
type QueueOrigin = playback.QueueOrigin;
type QueueState = playback.QueueState;

export const EMPTY_QUEUE: QueueState = {
  version: 0,
  items: [],
  currentId: null,
  shuffle: false,
  repeat: "off",
  context: null,
};

const RANK: Record<QueueOrigin, number> = { user: 0, context: 1, autoplay: 2 };

/**
 * Returns null when the op is refused (unknown current item, over the cap). `version` is left alone: the server
 * numbers, clients take its number. After the current item the order is always user, context, autoplay.
 */
export function applyQueueOp(q: QueueState, op: QueueOp): QueueState | null {
  let list = q.items;
  let currentId = q.currentId;
  let { shuffle, repeat, context } = q;
  const at = (id: string | null) => (id === null ? -1 : list.findIndex((i) => i.id === id));
  /** After `afterId`; when that is null or gone, after the current item (the end when there is none). */
  const insertAfter = (add: QueueItem[], afterId: string | null) => {
    const i = [at(afterId), at(currentId), list.length - 1].find((x) => x >= 0) ?? -1;
    list = [...list.slice(0, i + 1), ...add, ...list.slice(i + 1)];
  };

  switch (op.type) {
    case "replace":
      if (op.currentId !== null && !op.items.some((i) => i.id === op.currentId)) return null;
      list = op.items;
      currentId = op.currentId;
      context = op.context;
      shuffle = op.shuffle ?? shuffle;
      break;
    case "insert": {
      const known = new Set(list.map((i) => i.id));
      const add: QueueItem[] = [];
      for (const i of op.items) {
        if (known.has(i.id)) continue;
        known.add(i.id);
        add.push(i);
      }
      insertAfter(add, op.afterId);
      break;
    }
    case "remove": {
      const gone = new Set(op.ids);
      if (currentId !== null && gone.has(currentId))
        currentId = list.slice(at(currentId) + 1).find((i) => !gone.has(i.id))?.id ?? null;
      list = list.filter((i) => !gone.has(i.id));
      break;
    }
    case "move": {
      const moving = new Set(op.ids);
      if (op.afterId !== null && moving.has(op.afterId)) return null;
      const moved = list.filter((i) => moving.has(i.id)).map((i) => (op.origin ? { ...i, origin: op.origin } : i));
      list = list.filter((i) => !moving.has(i.id));
      if (op.afterId === null) list = [...moved, ...list];
      else insertAfter(moved, op.afterId);
      break;
    }
    case "order": {
      const cut = at(currentId) + 1;
      const place = new Map(op.ids.map((id, i) => [id, i]));
      const rest = [...list.slice(cut)].sort(
        (a, b) => (place.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (place.get(b.id) ?? Number.MAX_SAFE_INTEGER),
      );
      list = [...list.slice(0, cut), ...rest];
      break;
    }
    case "setCurrent":
      if (at(op.id) < 0) return null;
      currentId = op.id;
      if (op.heard) {
        const heard = new Set(op.heard);
        list = list.map((i) => (heard.has(i.id) ? { ...i, heard: true } : i));
      }
      break;
    case "setModes":
      shuffle = op.shuffle ?? shuffle;
      repeat = op.repeat ?? repeat;
      break;
  }
  if (list.length > playback.MAX_QUEUE_ITEMS) return null;
  const cut = at(currentId) + 1;
  const rest = [...list.slice(cut)].sort((a, b) => RANK[a.origin] - RANK[b.origin]);
  return { version: q.version, items: [...list.slice(0, cut), ...rest], currentId, shuffle, repeat, context };
}
