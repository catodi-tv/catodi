// AND-20: a heart flipped in one view (a row, Now playing) makes every other view of it read again.
import { expect, mock, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";

mock.module("./api.ts", () => ({ music: async () => ({}) }));
mock.module("./outbox.ts", () => ({ putLater: async () => ({ state: "sent" }), scopeOf: () => "" }));
mock.module("./session.tsx", () => ({ useSession: () => ({ me: null }) }));
const { tasteChanged } = await import("./taste.ts");

test("a track's heart marks rows, Now playing and Liked songs stale; albums stay", () => {
  const qc = new QueryClient();
  const keys = [
    ["taste", "tracks", "tr_1,tr_2"],
    ["taste", "track", "tr_1"],
    ["/api/v1/me/favourites/track"],
    ["favourites", "track"],
    ["/api/v1/me/favourites/album"],
  ];
  for (const k of keys) qc.setQueryData(k, 1);
  tasteChanged(qc, "track");
  expect(keys.map((k) => qc.getQueryState(k)?.isInvalidated)).toEqual([true, true, true, true, false]);
});
