/** Answers kept in memory for a day, at most `max` (the oldest go first); a failed read is asked again. */
export function dayCache<T>(max: number, now: () => number) {
  const kept = new Map<string, { at: number; value: Promise<T> }>();
  return (key: string, read: () => Promise<T>): Promise<T> => {
    const hit = kept.get(key);
    if (hit && hit.at > now() - 24 * 3600_000) return hit.value;
    const entry = { at: now(), value: read() };
    kept.delete(key);
    kept.set(key, entry);
    for (const k of kept.keys()) {
      if (kept.size <= max) break;
      kept.delete(k);
    }
    entry.value.catch(() => {
      if (kept.get(key) === entry) kept.delete(key);
    });
    return entry.value;
  };
}
