// video.guest (spec.md, core/share/spec.md "Guest page"): the guest's calls. Each one checks the link through
// core.share; sessions run in video.playback as the sharer with no profile, the link as device and the link's
// expiry as the cap of every capability URL. A revoked or expired link stops playback at the next heartbeat.
import type { guest as contract, playback as pb } from "@catodi/contract";
import type { Me } from "@catodi/identity";
import { Problem } from "@catodi/kernel";
import { type LinkRow, type Links, type ShareInfo, shareErrors } from "@catodi/share";
import type { z } from "zod";
import type { Catalog, Viewer } from "../catalog/index.ts";
import type { Playback } from "../playback/index.ts";

type StartBody = z.infer<
  (typeof contract.startGuestPlayback)["request"]["body"]["content"]["application/json"]["schema"]
>;
type GuestView = z.infer<typeof contract.GuestView>;

/** Guest calls per link and minute. */
export const PER_MINUTE = 60;

export type GuestDeps = {
  links: Pick<Links, "check" | "use" | "id">;
  playback: Pick<Playback, "create" | "heartbeat" | "switchTracks" | "end">;
  catalog: Pick<Catalog, "viewer" | "copies" | "items" | "title">;
  /** The sharer as a grown-up viewer of their libraries (a guest has no profile). */
  viewerOf(personId: string): Promise<Viewer>;
  now?: () => number;
};

const episode = (s: number | null, n: number | null) =>
  n === null ? "" : ` S${String(s ?? 0).padStart(2, "0")}E${String(n).padStart(2, "0")}`;

/** A copy link's copy; any other link (a queue link has none) is not found here. */
function copyLink(l: LinkRow) {
  if (!l.itemId || !l.copyId || !l.titleId) throw new Problem(shareErrors.notFound);
  return { ...l, itemId: l.itemId, copyId: l.copyId, titleId: l.titleId };
}

export function createGuest(deps: GuestDeps) {
  const now = deps.now ?? Date.now;
  // shortcut: counts live in this process, lost on restart; move them to the db for several processes.
  const calls = new Map<string, { minute: number; n: number }>();

  /** PER_MINUTE calls a minute per link. Only a token we made (its MAC holds) is counted: random tokens are refused
   * before the map, so they can neither fill it nor clear a real link's count. */
  function throttle(token: string) {
    const id = deps.links.id(token);
    if (!id) throw new Problem(shareErrors.notFound);
    const minute = Math.floor(now() / 60_000);
    const c = calls.get(id);
    if (c?.minute !== minute) {
      // ponytail: the map is cleared each new minute that sees a call; fine for a household's few links.
      if (c === undefined && calls.size > 1000) calls.clear();
      calls.set(id, { minute, n: 1 });
      return;
    }
    if (++c.n > PER_MINUTE) throw new Problem(shareErrors.slowDown);
  }

  async function copyOf(viewer: Viewer, itemId: string, copyId: string) {
    const copy = (await deps.catalog.copies(viewer, itemId)).find((c) => c.id === copyId);
    return copy?.versions.some((v) => !v.missingSince) ? copy : undefined;
  }

  return {
    /** core.share's hook (index.ts): a copy as a person (or a caller with their profile) may play it. */
    async copy(who: Me | string, itemId: string, copyId: string): Promise<ShareInfo | undefined> {
      const viewer = typeof who === "string" ? await deps.viewerOf(who) : await deps.catalog.viewer(who);
      const copy = await copyOf(viewer, itemId, copyId);
      const [it] = copy ? await deps.catalog.items(viewer, [itemId]) : [];
      if (!copy || !it) return undefined;
      const name =
        it.item.kind === "episode" ? `${it.titleName}${episode(it.item.season, it.item.number)}` : it.titleName;
      return { titleId: it.item.titleId, name, lang: copy.audioLanguage };
    },

    async view(token: string): Promise<GuestView> {
      throttle(token);
      const { link: row, sharedBy } = await deps.links.check(token);
      const link = copyLink(row);
      const viewer = await deps.viewerOf(link.personId);
      const [t, [it], copy] = await Promise.all([
        deps.catalog.title(viewer, link.titleId),
        deps.catalog.items(viewer, [link.itemId]),
        copyOf(viewer, link.itemId, link.copyId),
      ]);
      if (!t || !it || !copy) throw new Problem(shareErrors.notFound);
      return {
        name: link.name,
        year: t.year,
        overview: (it.item.kind === "episode" ? it.item.overview : null) ?? t.overview,
        poster: t.poster,
        backdrop: it.item.still ?? t.backdrop,
        lang: link.lang,
        durationMs: copy.versions[0]?.durationMs ?? null,
        expiresAt: link.expiresAt.toISOString(),
        sharedBy,
      };
    },

    async start(token: string, body: StartBody, deviceName: string) {
      throttle(token);
      const { link: row, sharedBy } = await deps.links.check(token);
      const link = copyLink(row);
      const session = await deps.playback.create(
        {
          personId: link.personId,
          personName: `Guest of ${sharedBy}`,
          profile: null,
          deviceId: link.id,
          viewer: await deps.viewerOf(link.personId),
          until: link.expiresAt.getTime(),
        },
        {
          itemId: link.itemId,
          copyId: link.copyId,
          deviceProfile: body.deviceProfile,
          ...(body.subtitle !== undefined ? { subtitle: body.subtitle } : {}),
          ...(body.startMs !== undefined ? { startMs: body.startMs } : {}),
        },
        deviceName,
      );
      // Used up only once a session runs; a second start racing this one loses here and is closed again.
      if (!(await deps.links.use(link))) {
        await deps.playback.end(link.id, session.id).catch(() => {});
        throw new Problem(shareErrors.used);
      }
      return session;
    },

    async heartbeat(token: string, ps: string, hb: z.infer<typeof pb.Heartbeat>) {
      throttle(token);
      const id = deps.links.id(token);
      if (!id) throw new Problem(shareErrors.notFound);
      try {
        await deps.links.check(token, { allowUsed: true });
      } catch (err) {
        if (!(err instanceof Problem)) throw err;
        await deps.playback.end(id, ps).catch(() => {});
        return { stop: err.def.code === shareErrors.expired.code ? ("expired" as const) : ("revoked" as const) };
      }
      return deps.playback.heartbeat(id, ps, hb);
    },

    async switchTracks(token: string, ps: string, body: z.infer<typeof pb.TrackSwitch>) {
      throttle(token);
      const { link } = await deps.links.check(token, { allowUsed: true });
      return deps.playback.switchTracks(link.id, ps, body);
    },

    /** Ending needs only a genuine token: a guest closing the tab after the link ran out still ends the session. */
    async end(token: string, ps: string) {
      throttle(token);
      const id = deps.links.id(token);
      if (!id) throw new Problem(shareErrors.notFound);
      await deps.playback.end(id, ps);
    },
  };
}

export type Guest = ReturnType<typeof createGuest>;
