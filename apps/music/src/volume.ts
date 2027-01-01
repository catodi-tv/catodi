// The player's volume (bar slider from 1200): 0..1, remembered on this device. Pure over a Storage-like store so the
// numbers are tested; the player owns the audio element. A bad or missing value means full volume.
export const VOLUME_KEY = "catodi.music.volume";

export const clampVolume = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1);

type Store = Pick<Storage, "getItem" | "setItem">;
/** This device's memory (localStorage), or null where there is none. */
export const here = (): Store | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function loadVolume(store: Store | null = here()): number {
  try {
    const raw = store?.getItem(VOLUME_KEY);
    return raw == null ? 1 : clampVolume(Number(raw));
  } catch {
    return 1;
  }
}

export function saveVolume(v: number, store: Store | null = here()) {
  try {
    store?.setItem(VOLUME_KEY, String(clampVolume(v)));
  } catch {}
}
