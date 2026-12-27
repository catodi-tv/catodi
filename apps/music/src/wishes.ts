// What a Wunsch (request) shows and offers, pure for the test: the status word, the body of a request, and which
// actions a row has for whom (boards DeskRequests; answers 26-29 of the designer).
import type { Schemas } from "@catodi/client";

type Status = Schemas["RequestStatus"];
export type MusicKind = "album" | "track" | "artist";
type Target = Pick<Schemas["RequestTarget"], "enabled" | "kind">;
type Asker = Pick<Schemas["Me"], "flags" | "profile"> | null | undefined;

/** An enabled request target takes this kind (any music kind when absent); without one a request fails with
 *  request.no-target, so nothing offers it. */
export const hasTarget = (targets: readonly Target[], kind?: MusicKind) =>
  targets.some((x) => x.enabled && (kind ? x.kind === kind : x.kind !== "movie" && x.kind !== "series"));

/** Request buttons and missing lists: the request right, not a kids profile, and a target of the kind. */
export const mayRequest = (me: Asker, targets: readonly Target[], kind: MusicKind) =>
  !!me?.flags.request && me.profile?.kidsMaxAge == null && hasTarget(targets, kind);

/** The kinds search offers to request, in its order (album, song, artist). */
export const requestKinds = (me: Asker, targets: readonly Target[]) =>
  (["album", "track", "artist"] as const).filter((k) => mayRequest(me, targets, k));

/**
 * The Requests entry: always for a manager or admin off a kids profile (they approve and decline, core's `manages`);
 * for anyone else it hides once the loaded targets name no music kind (undefined: still loading, so it stays).
 */
export const showRequests = (me: (Asker & { role?: string }) | null, targets: readonly Target[] | undefined) =>
  (!!me && (me.role === "manager" || me.role === "admin") && me.profile?.kidsMaxAge == null) ||
  !targets ||
  hasTarget(targets);

/** The body of a request: an artist asks for every missing album or new releases only, nothing else has a scope. */
export const requestInput = (subject: string, kind: MusicKind, releases: "all" | "new" = "all") =>
  kind === "artist" ? { subject, releases } : { subject };

export const statusKey = (s: Status) =>
  (
    ({
      pending: "requestPending",
      approved: "requestApproved",
      processing: "requestProcessing",
      available: "requestAvailable",
      declined: "requestDeclined",
      failed: "requestFailed",
      cancelled: "requestCancelled",
    }) as const
  )[s];

type Row = Pick<Schemas["Request"], "status" | "canRetry" | "titleId" | "requester">;

/**
 * The actions of one row. Managers decide pending ones and send failed ones again whenever; the requester tries a
 * failed one again only when the server says so (`canRetry`: once a day) and otherwise sees that it must wait.
 */
export function rowActions(x: Row, me: { id: string; manager: boolean }) {
  const own = x.requester.id === me.id;
  const failed = x.status === "failed";
  return {
    decide: me.manager && x.status === "pending",
    cancel: x.status === "pending" && (own || me.manager),
    retry: failed && x.canRetry && (own || me.manager),
    wait: failed && own && !x.canRetry && !me.manager,
    open: x.status === "available" && !!x.titleId,
    /** "A manager approves this." for the person who asked and has no auto-approve. */
    approverLine: x.status === "pending" && own && !me.manager,
  };
}

/**
 * What search's "Not in the library" section says. `data` is the answer for the current query and kind (a new query
 * has none yet); `fetching` is a call on its way, the first one or a "Try again". A failed call and an unreachable
 * catalogue (down, late, rate-limited) read the same: one quiet line and a manual "Try again", disabled while it runs.
 */
export function catalogueState(r: {
  data: { items: { titleId: string | null }[]; catalogue: "ok" | "target" | "unreachable" } | undefined;
  fetching: boolean;
  error: unknown;
}): "searching" | "unreachable" | "retrying" | "none" | "items" {
  const down = !!r.error || r.data?.catalogue === "unreachable";
  if (down) return r.fetching ? "retrying" : "unreachable";
  if (!r.data) return "searching";
  return r.data.items.some((i) => !i.titleId) ? "items" : "none";
}

/**
 * "Request again" for an album or track the library has (it is broken or will not play): music asks only for that
 * one problem, since better quality means 4K, which no music target has. An artist cannot be asked again.
 */
export const againInput = (subject: string, note = "") => {
  const n = note.trim().slice(0, 500);
  return { subject, again: { problem: "broken" as const, ...(n ? { note: n } : {}) } };
};

/** The catalogue hit that is this library album or track (the server's own match), or null when none is. */
export const againSubject = (items: readonly { subject: string; titleId: string | null }[], id: string) =>
  items.find((i) => i.titleId === id)?.subject ?? null;

/** The requests list's label of why one was asked again. */
export const againKey = (p: "better-quality" | "broken") => (p === "broken" ? "againBroken" : "againBetter");
