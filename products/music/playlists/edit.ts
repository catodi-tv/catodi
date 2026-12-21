// Playlist edits as pure list operations: ops name items by id, so two people editing at once both end up with the
// same list, and an op sent twice changes nothing the second time.
export type Item = { id: string; trackId: string; addedBy: string | null; addedAt: Date };
export type Edit =
  | { type: "add"; items: { id: string; trackId: string }[]; afterId?: string | null }
  | { type: "remove"; ids: string[] }
  | { type: "move"; id: string; afterId: string | null };

/** Index to insert at: after `afterId`; null = at the start; undefined or an id that is gone = at the end. */
const insertAt = (items: Item[], afterId: string | null | undefined) => {
  if (afterId === null) return 0;
  const i = afterId === undefined ? -1 : items.findIndex((x) => x.id === afterId);
  return i < 0 ? items.length : i + 1;
};

/** `added` are the new items already checked (track visible to the editor, id unused). */
export function applyEdit(items: Item[], op: Edit, added: Item[] = []): Item[] {
  switch (op.type) {
    case "add": {
      const have = new Set(items.map((x) => x.id));
      const fresh = added.filter((x) => !have.has(x.id));
      const at = insertAt(items, op.afterId);
      return [...items.slice(0, at), ...fresh, ...items.slice(at)];
    }
    case "remove": {
      const gone = new Set(op.ids);
      return items.filter((x) => !gone.has(x.id));
    }
    case "move": {
      const item = items.find((x) => x.id === op.id);
      if (!item || op.afterId === op.id) return items;
      const rest = items.filter((x) => x.id !== op.id);
      const at = insertAt(rest, op.afterId);
      return [...rest.slice(0, at), item, ...rest.slice(at)];
    }
  }
}
