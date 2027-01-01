import { expect, test } from "bun:test";
import {
  againInput,
  againKey,
  againSubject,
  busyRetry,
  catalogueState,
  hasTarget,
  mayNewAlbums,
  mayRequest,
  newAlbumsNote,
  requestInput,
  requestKinds,
  rowActions,
  showRequests,
  statusKey,
} from "./wishes.ts";

const row = (o: Record<string, unknown> = {}) =>
  ({
    kind: "album",
    scope: { releases: null },
    status: "pending",
    canRetry: false,
    titleId: null,
    requester: { id: "us_a", name: "A" },
    ...o,
  }) as never;
const me = { id: "us_a", manager: false };
const boss = { id: "us_m", manager: true };

test("an artist request carries its scope, every other kind none", () => {
  expect(requestInput("mbid:artist:1", "artist", "new")).toEqual({ subject: "mbid:artist:1", releases: "new" });
  expect(requestInput("mbid:artist:1", "artist")).toEqual({ subject: "mbid:artist:1", releases: "all" });
  expect(requestInput("mbid:release-group:1", "album")).toEqual({ subject: "mbid:release-group:1" });
  expect(statusKey("pending")).toBe("requestPending");
});

test("the person who asked can cancel and sees the approver line; only managers decide", () => {
  expect(rowActions(row(), me)).toMatchObject({ cancel: true, decide: false, approverLine: true });
  expect(rowActions(row(), boss)).toMatchObject({ cancel: true, decide: true, approverLine: false });
  expect(rowActions(row({ requester: { id: "us_z", name: "Z" } }), me)).toMatchObject({ cancel: false });
});

test("a failed request is tried again once a day by its requester, any time by a manager", () => {
  expect(rowActions(row({ status: "failed", canRetry: true }), me)).toMatchObject({ retry: true, wait: false });
  expect(rowActions(row({ status: "failed", canRetry: false }), me)).toMatchObject({ retry: false, wait: true });
  expect(rowActions(row({ status: "failed", canRetry: true }), boss)).toMatchObject({ retry: true });
  expect(rowActions(row({ status: "failed", canRetry: true, requester: { id: "us_z", name: "Z" } }), me)).toMatchObject(
    {
      retry: false,
    },
  );
});

test("an available request opens its album or artist", () => {
  const open = (o: Record<string, unknown>) => rowActions(row({ status: "available", ...o }), me).open;
  expect(open({ titleId: "al_1" })).toBe("/album/al_1");
  expect(open({ titleId: "ar_1", kind: "artist" })).toBe("/artist/ar_1");
  expect(open({ titleId: "tr_1", kind: "track" })).toBeNull();
  expect(open({})).toBeNull();
});

test("an artist's new albums: on once available, switched off by who asked or a manager", () => {
  const on = row({ status: "available", kind: "artist", scope: { releases: "new" } });
  expect(rowActions(on, me)).toMatchObject({ on: true, stop: true, cancel: false });
  expect(rowActions(on, boss)).toMatchObject({ on: true, stop: true });
  expect(rowActions(on, { id: "us_z", manager: false })).toMatchObject({ on: true, stop: false });
  const every = row({ status: "available", kind: "artist", scope: { releases: "all" } });
  expect(rowActions(every, me)).toMatchObject({ on: false, stop: false });

  const state = { request: "rq_1", pending: false, canStop: true };
  expect(newAlbumsNote(null, false)).toBe("musicRequestNewNote");
  expect(newAlbumsNote(state, false)).toBe("musicRequestNewNote");
  expect(newAlbumsNote({ ...state, pending: true }, false)).toBe("musicRequestApprover");
  expect(newAlbumsNote({ ...state, canStop: false }, false)).toBe("musicNewAlbumsAsk");
  expect(newAlbumsNote({ ...state, canStop: false }, true)).toBe("request.cannot-stop");
});

test("the catalogue section: searching, nothing found and unreachable are three different things", async () => {
  const ok = (titleIds: (string | null)[]) => ({
    items: titleIds.map((titleId) => ({ titleId })),
    catalogue: "ok" as const,
  });
  const down = { items: [], catalogue: "unreachable" as const };
  // A new query (or kind) has no answer yet: searching, never "empty" and never the old error.
  expect(catalogueState({ data: undefined, fetching: true, error: null })).toBe("searching");
  expect(catalogueState({ data: undefined, fetching: false, error: null })).toBe("searching");
  // Found nothing (or only what the library has): "no matches", not the error.
  expect(catalogueState({ data: ok([]), fetching: false, error: null })).toBe("none");
  expect(catalogueState({ data: ok(["al_1"]), fetching: false, error: null })).toBe("none");
  expect(catalogueState({ data: ok([null, "al_1"]), fetching: false, error: null })).toBe("items");
  // No catalogue could be asked: the same line through the retries it makes by itself, further and further apart.
  expect(catalogueState({ data: down, fetching: false, error: null })).toBe("busy");
  expect(catalogueState({ data: down, fetching: true, error: null })).toBe("busy");
  expect([1, 2, 3, 20].map((n) => busyRetry("busy", n))).toEqual([3000, 6000, 12_000, 60_000]);
  expect(busyRetry("none", 1)).toBe(false);
  // The request service's own search is as good as MusicBrainz: its new hits show, and none is "no matches".
  expect(catalogueState({ data: { ...ok([null]), catalogue: "target" }, fetching: false, error: null })).toBe("items");
  expect(catalogueState({ data: { ...ok(["al_1"]), catalogue: "target" }, fetching: false, error: null })).toBe("none");
  // A failed call (timeout, 503 of our own server): the quiet line with Try again.
  expect(catalogueState({ data: undefined, fetching: false, error: new Error("x") })).toBe("unreachable");
  expect(catalogueState({ data: undefined, fetching: true, error: new Error("x") })).toBe("retrying");
  // The retry worked.
  expect(catalogueState({ data: ok([null]), fetching: false, error: null })).toBe("items");
});

test("a request again asks for a broken copy, with a trimmed note only when there is one", () => {
  expect(againInput("mbid:recording:1")).toEqual({ subject: "mbid:recording:1", again: { problem: "broken" } });
  expect(againInput("mbid:recording:1", "  skips at 2:10 ")).toEqual({
    subject: "mbid:recording:1",
    again: { problem: "broken", note: "skips at 2:10" },
  });
  expect(againInput("s", "x".repeat(600)).again.note).toHaveLength(500);
  expect(againKey("broken")).toBe("againBroken");
  expect(againKey("better-quality")).toBe("againBetter");
});

test("the subject to ask again is the catalogue hit the library item matched, or none", () => {
  const items = [
    { subject: "mbid:release-group:a", titleId: null },
    { subject: "mbid:release-group:b", titleId: "al_b" },
  ];
  expect(againSubject(items, "al_b")).toBe("mbid:release-group:b");
  expect(againSubject(items, "al_c")).toBeNull();
});

test("request buttons need the right, a grown-up profile and an enabled target of the kind", () => {
  const album = { enabled: true, kind: "album" } as const;
  const asker = { flags: { request: true }, profile: { kidsMaxAge: null } } as never;
  const kid = { flags: { request: true }, profile: { kidsMaxAge: 12 } } as never;
  const plain = { flags: { request: false }, profile: null } as never;
  expect(mayRequest(asker, [album], "album")).toBe(true);
  expect(mayRequest(asker, [album], "track")).toBe(false);
  expect(mayRequest(asker, [{ ...album, enabled: false }], "album")).toBe(false);
  expect(mayRequest(kid, [album], "album")).toBe(false);
  expect(mayRequest(plain, [album], "album")).toBe(false);
  expect(mayRequest(null, [album], "album")).toBe(false);
  // New albums by themselves: only where the artist target can keep looking for them.
  const artists = (scopes: string[]) => [{ enabled: true, kind: "artist", scopes } as never];
  expect(mayNewAlbums(asker, artists(["releases"]))).toBe(true);
  expect(mayNewAlbums(asker, artists([]))).toBe(false);
  expect(mayNewAlbums(kid, artists(["releases"]))).toBe(false);
  // The Requests entry: any music target; a video-only server has none.
  expect(hasTarget([album])).toBe(true);
  expect(
    hasTarget([
      { enabled: true, kind: "movie" },
      { enabled: true, kind: "series" },
    ]),
  ).toBe(false);
  expect(hasTarget([])).toBe(false);
});

test("search offers only kinds with a target; managers always keep the Requests entry", () => {
  const asker = { flags: { request: true }, profile: null, role: "user" } as never;
  const boss = { flags: { request: false }, profile: null, role: "manager" } as never;
  const kidBoss = { flags: { request: false }, profile: { kidsMaxAge: 8 }, role: "admin" } as never;
  const t = (kind: "album" | "artist" | "movie") => ({ enabled: true, kind }) as const;
  expect(requestKinds(asker, [t("artist"), t("album")])).toEqual(["album", "artist"]);
  expect(requestKinds(boss, [t("album")])).toEqual([]);
  expect(showRequests(asker, [t("movie")])).toBe(false);
  expect(showRequests(asker, undefined)).toBe(true);
  expect(showRequests(boss, [])).toBe(true);
  expect(showRequests(kidBoss, [])).toBe(false);
  expect(showRequests(null, [])).toBe(false);
});
