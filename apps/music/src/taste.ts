// Favourite on/off for one album, artist or track (music.taste): read once, toggled in place.
import { type QueryClient, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { music } from "./api.ts";
import { putLater, scopeOf } from "./outbox.ts";
import { useSession } from "./session.tsx";

type Kind = "track" | "album" | "artist";
/**
 * After a heart or dislike went out: every other view of it reads again. Home's rows, Now playing and the Favourites
 * page each keep their own copy, so a heart flipped in one stayed stale in the others (AND-20: Home hearted a song
 * that Liked songs and Now playing no longer had).
 */
export const tasteChanged = (qc: QueryClient, kind: Kind) => {
  void qc.invalidateQueries({ queryKey: ["taste"] });
  void qc.invalidateQueries({ queryKey: ["favourites", kind] });
  void qc.invalidateQueries({ queryKey: [`/api/v1/me/favourites/${kind}`] });
};

type Taste = { kind: Kind; id: string; favourite: boolean; disliked: boolean; rating: number | null };

export function useFavourite(kind: Kind, id: string) {
  const qc = useQueryClient();
  const scope = scopeOf(useSession().me);
  const key = ["taste", kind, id];
  const q = useQuery({
    queryKey: key,
    // No ID yet (Now playing before the restored track is back): asking would be refused (400).
    enabled: id !== "",
    queryFn: async () =>
      (await music<{ items: Taste[] }>("POST", "/api/v1/me/taste/lookup", { refs: [{ kind, id }] })).items[0]
        ?.favourite ?? false,
  });
  const on = q.data ?? false;
  const toggle = async () => {
    qc.setQueryData(key, !on);
    // Offline, the change stays shown and goes out later (outbox.ts); only a refusal puts it back.
    const r = await putLater<{ favourite: boolean }>(scope, `taste|${kind}|${id}|favourite`, {
      path: `/api/v1/me/taste/${kind}/${id}`,
      body: { favourite: !on },
      taste: { kind, id },
    });
    if (r.state === "sent") {
      qc.setQueryData(key, r.value.favourite);
      tasteChanged(qc, kind);
    } else if (r.state === "refused") qc.setQueryData(key, on);
  };
  return { on, toggle };
}

type Opinion = { favourite: boolean; disliked: boolean };

/**
 * The heart and the disliked state of a list of tracks, read `batch` at a time (as its pages load, so a longer list
 * asks for the new ones only). `heart` and `dislike` flip one track in place; the server keeps the two exclusive, so
 * its answer is what shows.
 */
export function useTrackTaste(ids: readonly string[], batch = 200) {
  const qc = useQueryClient();
  const scope = scopeOf(useSession().me);
  const parts = Array.from({ length: Math.ceil(ids.length / batch) }, (_, i) => ids.slice(i * batch, (i + 1) * batch));
  const keyOf = (part: readonly string[]) => ["taste", "tracks", part.join(",")];
  const read = useQueries({
    queries: parts.map((part) => ({
      queryKey: keyOf(part),
      queryFn: async (): Promise<Record<string, Opinion>> => {
        const r = await music<{ items: (Taste & Opinion)[] }>("POST", "/api/v1/me/taste/lookup", {
          refs: part.map((id) => ({ kind: "track", id })),
        });
        return Object.fromEntries(r.items.map((i) => [i.id, { favourite: i.favourite, disliked: i.disliked }]));
      },
    })),
  });
  const all: Record<string, Opinion> = Object.assign({}, ...read.map((q) => q.data));
  const get = (id: string): Opinion => all[id] ?? { favourite: false, disliked: false };
  const set = async (id: string, patch: Partial<Opinion>) => {
    const before = get(id);
    const write = (o: Opinion) => {
      for (const part of parts)
        if (part.includes(id)) qc.setQueryData<Record<string, Opinion>>(keyOf(part), (d) => ({ ...d, [id]: o }));
    };
    write({ ...before, ...patch });
    const field = Object.keys(patch)[0] ?? "favourite";
    const r = await putLater<Opinion>(scope, `taste|track|${id}|${field}`, {
      path: `/api/v1/me/taste/track/${id}`,
      body: patch,
      taste: { kind: "track", id },
    });
    if (r.state === "sent") {
      write(r.value);
      tasteChanged(qc, "track");
    } else if (r.state === "refused") write(before);
  };
  return {
    get,
    heart: (id: string) => set(id, { favourite: !get(id).favourite }),
    dislike: (id: string) => set(id, { disliked: !get(id).disliked }),
  };
}

/** Marks one track disliked or not (Now playing's dislike & skip and its undo); the lists read their taste again. */
export function useDislike() {
  const qc = useQueryClient();
  const scope = scopeOf(useSession().me);
  return async (id: string, disliked: boolean) => {
    await putLater(scope, `taste|track|${id}|disliked`, {
      path: `/api/v1/me/taste/track/${id}`,
      body: { disliked },
      taste: { kind: "track", id },
    });
    tasteChanged(qc, "track");
  };
}
