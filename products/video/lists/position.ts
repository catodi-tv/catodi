// Ordering with gaps (spec.md "Rules"): positions are integers 1024 apart; a move takes the midpoint of its new
// neighbours, and when no integer is left between them the whole list is renumbered. Shared with video.collections.

export const GAP = 1024;

export type Placed = { key: string; position: number };

/** The position after the last one. */
export const endOf = (positions: number[]) => Math.max(0, ...positions) + GAP;

/**
 * The writes that move `key` before `before` (null: to the end) in `order` (sorted by position). Null when `key` or
 * `before` is not in the list. One write normally; every entry when the gap ran out.
 */
export function reposition(order: Placed[], key: string, before: string | null): Placed[] | null {
  if (!order.some((p) => p.key === key) || key === before) return before === key ? [] : null;
  const rest = order.filter((p) => p.key !== key);
  const at = before === null ? rest.length : rest.findIndex((p) => p.key === before);
  if (at < 0) return null;
  const prev = rest[at - 1]?.position;
  const next = rest[at]?.position;
  if (next === undefined) return [{ key, position: (prev ?? 0) + GAP }];
  const lo = prev ?? next - 2 * GAP;
  const mid = Math.floor((lo + next) / 2);
  if (mid > lo && mid < next) return [{ key, position: mid }];
  const keys = [...rest.slice(0, at).map((p) => p.key), key, ...rest.slice(at).map((p) => p.key)];
  return keys.map((k, i) => ({ key: k, position: (i + 1) * GAP }));
}
