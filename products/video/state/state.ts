// video.state (spec.md): one watch state per profile and item across copies, versions and editions (D5), mark
// watched, next up, track memory per title, the copy and subtitle defaults, and the player screen.
import type { playback as contract } from "@catodi/contract";
import { mediaFile, type Version } from "@catodi/files";
import { defineError, kernelErrors, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events, Tx } from "@catodi/kernel/events";
import * as lang from "@catodi/lang";
import { type Profiles, profile } from "@catodi/profiles";
import { and, desc, eq, gt, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { z } from "zod";
import { type Catalog, catalogErrors, type Viewer } from "../catalog/index.ts";
import { item, season } from "../catalog/schema.ts";
import { playEvent, playState, trackMemory, versionPick } from "./schema.ts";

export type SubtitleChoice = z.infer<typeof contract.SubtitleChoice>;
export type PlayState = z.infer<typeof contract.PlayState>;
export type NextUp = z.infer<typeof contract.NextUp>;
export type PlayerScreen = z.infer<typeof contract.PlayerScreen>;
type Marker = z.infer<typeof contract.Marker>;
type Chapter = z.infer<typeof contract.Chapter>;
type Row = typeof playState.$inferSelect;
type CopyLike = { id: string; audioLanguage: string | null; edition: string | null; versions: Version[] };

/** D5: runtimes further apart than this resume by fraction and offer start over. */
export const SAME_CUT_MS = 3 * 60_000;
/** A position under this is not a resume. */
export const STARTED_MS = 60_000;
/** Reaching this share of the duration counts as watched. */
export const WATCHED_AT = 0.9;
/** A session's write past `watchedAt` counts only when the one before stood this close (PLAY-7: a scrub there is a peek). */
export const REACHED_MS = 5 * 60_000;
/** Series watched this recently offer their next episode. */
export const NEXT_DAYS = 60;
const EVENTS_KEPT_MS = 2 * 365 * 24 * 3600_000;

export const stateErrors = {
  versionMismatch: defineError({
    code: "state.version-mismatch",
    status: 422,
    title: "That version is not a file of this item.",
  }),
};

export type Progress = {
  positionMs: number;
  durationMs: number | null;
  versionId: string;
  edition: string | null;
  audioLang: string | null;
  subtitle: SubtitleChoice | null;
  /** When it happened (offline queue); absent: now. */
  at?: number;
};

/**
 * How a progress write came: a session heartbeat is throttled; `session` is a session's end (with `heartbeat`, both
 * come from a player: a jump past the end there is a peek, PLAY-7); `origin` is the device (session) that played.
 */
export type Via = { heartbeat?: boolean; session?: boolean; origin?: string };

/** A heartbeat emits `play-state.updated` at most this often per profile and item; every other write at once. */
export const EMIT_EVERY_MS = 30_000;

// --- Pure rules ----------------------------------------------------------------------------------------------------

/** Where to start in `v` for a stored state (D5); null when not started or watched. */
export function resumeOf(
  s: Pick<Row, "positionMs" | "durationMs" | "lastEdition" | "watched"> | undefined,
  v: Pick<Version, "durationMs" | "edition">,
): { positionMs: number; startOver: boolean; durationMs: number | null } | null {
  if (!s || s.watched || s.positionMs <= 0) return null;
  const from = s.durationMs;
  const to = v.durationMs;
  if (!from || !to)
    return { positionMs: to ? Math.min(s.positionMs, to) : s.positionMs, startOver: false, durationMs: to ?? from };
  // The same cut: the stored position and duration, so the time left matches Continue watching's (TV-N3).
  if (s.lastEdition === v.edition && Math.abs(from - to) <= SAME_CUT_MS)
    return { positionMs: Math.min(s.positionMs, to), startOver: false, durationMs: from };
  return { positionMs: Math.round((s.positionMs / from) * to), startOver: true, durationMs: to };
}

/**
 * Where a version counts as watched: the start of its first credits marker in the second half (an earlier one is a
 * misplaced marker, not the end), else 90 % of the duration. Null: no duration.
 */
export function watchedAt(durationMs: number | null, markers: Pick<Marker, "kind" | "startMs">[] = []): number | null {
  if (!durationMs || durationMs <= 0) return null;
  const credits = markers.filter((m) => m.kind === "credits" && m.startMs >= durationMs / 2).map((m) => m.startMs);
  return Math.min(durationMs * WATCHED_AT, ...credits);
}

/**
 * The row after a progress write: watched past the credits start or at 90 % (`watchedAt`), no resume under 60 s.
 * From a session (a heartbeat or its end) it counts only when played into it (`REACHED_MS`); the offline queue always does.
 * Null: nothing to change.
 */
export function nextRow(
  old: Row | undefined,
  p: Progress,
  at: number,
  markers: Pick<Marker, "kind" | "startMs">[] = [],
  played = false,
): { row: Omit<Row, "profileId" | "itemId">; finished: boolean } | null {
  if (old && old.updatedAt.getTime() > at) return null;
  const base = {
    durationMs: p.durationMs,
    lastFileId: p.versionId,
    lastEdition: p.edition,
    audioLang: p.audioLang,
    subtitle: p.subtitle,
    updatedAt: new Date(at),
  };
  const end = watchedAt(p.durationMs, markers);
  const ended = end !== null && p.positionMs >= end;
  // Already counted (later heartbeats of the same ending): keep it.
  if (ended && old?.watched && old.positionMs === 0)
    return { row: { ...old, ...base, positionMs: 0, hidden: false }, finished: false };
  if (ended && (!played || (old && old.positionMs >= end - REACHED_MS))) {
    return {
      row: {
        ...base,
        positionMs: 0,
        hidden: false,
        watched: true,
        playCount: (old?.playCount ?? 0) + 1,
        finishedAt: new Date(at),
      },
      finished: true,
    };
  }
  // Under 60 s is no resume, and it wipes none either (W8b.1): a player that reported 0 before its seek to "Resume at
  // 1:24" landed lost the 1:24. The kept position stays with the file and cut it was measured on.
  const keep = p.positionMs < STARTED_MS && !!old && old.positionMs > 0;
  return {
    row: {
      ...base,
      ...(keep && old ? { durationMs: old.durationMs, lastFileId: old.lastFileId, lastEdition: old.lastEdition } : {}),
      positionMs: keep && old ? old.positionMs : p.positionMs < STARTED_MS ? 0 : p.positionMs,
      watched: old?.watched ?? false,
      playCount: old?.playCount ?? 0,
      finishedAt: old?.finishedAt ?? null,
      // A play brings a hidden item back into Continue watching.
      hidden: false,
    },
    finished: false,
  };
}

const subsOf = (c: CopyLike) => c.versions.flatMap((v) => v.streams.filter((s) => s.kind === "subtitle"));
const sameLang = (a: string | null, b: string | null) => (lang.baseCode(a) ?? null) === (lang.baseCode(b) ?? null);
const choiceOf = (s: { language: string | null; forced: boolean; hearingImpaired: boolean }): SubtitleChoice => ({
  lang: s.language,
  forced: s.forced,
  hearingImpaired: s.hearingImpaired,
});

/** A forced track in the audio's language, else an untagged forced one: it plays whenever nothing else does. */
export function forcedOf(c: CopyLike, audio = c.audioLanguage): SubtitleChoice | null {
  const forced = subsOf(c).filter((s) => s.forced);
  const hit =
    forced.find((s) => audio && sameLang(s.language, audio)) ?? forced.find((s) => lang.isUntagged(s.language));
  return hit ? choiceOf(hit) : null;
}

/**
 * The copy, sound and subtitle to start with (spec "Track memory and defaults"): track memory first, then the
 * catalogue's copy order and the profile's subtitle rule; forced subtitles always play. `audioLang` is the
 * remembered language when the copy has a track in it (its own spelling), else null: the copy's language.
 */
export function pickDefaults(
  copies: CopyLike[],
  memory: { audioLang: string | null; subtitle: SubtitleChoice | null } | undefined,
  prefs: {
    audioLanguages: string[];
    subtitleLanguages: string[];
    subtitleMode: "off" | "forced" | "always" | "foreign";
  },
  copyId?: string,
): { copy: CopyLike; version: Version | undefined; subtitle: SubtitleChoice | null; audioLang: string | null } | null {
  const copy =
    (copyId ? copies.find((c) => c.id === copyId) : undefined) ??
    (memory?.audioLang ? copies.find((c) => sameLang(c.audioLanguage, memory.audioLang)) : undefined) ??
    copies[0];
  if (!copy) return null;
  const subs = subsOf(copy);
  // The remembered sound when a present file of this copy has it (English on a German episode), else the copy's own.
  // The language beats the resolution: the best file that has it is the one the start plays (video.playback
  // "Sessions" 2.), a 720p with English over a 4K without; never a missing file.
  const present = copy.versions.filter((v) => !v.missingSince);
  const inLang = (v: Version) =>
    v.streams.find((s) => s.kind === "audio" && s.language && sameLang(s.language, memory?.audioLang ?? null));
  const version = (memory?.audioLang ? present.find(inLang) : undefined) ?? present[0];
  const track = memory?.audioLang && version ? inLang(version) : undefined;
  const audioLang = track && !sameLang(track.language, copy.audioLanguage) ? track.language : null;
  const heard = audioLang ?? copy.audioLanguage;
  // Memory's subtitle belongs to its audio: German subtitles chosen over Italian audio say nothing about a German copy.
  if (memory && sameLang(memory.audioLang, heard)) {
    const m = memory.subtitle;
    const has = m && subs.find((s) => sameLang(s.language, m.lang) && s.forced === m.forced);
    if (!m || has) return { copy, version, subtitle: has ? m : forcedOf(copy, heard), audioLang };
  }
  const picked = lang.pickSubtitle(subs, heard, {
    mode: prefs.subtitleMode,
    subtitleLanguages: prefs.subtitleLanguages,
    audioLanguages: prefs.audioLanguages,
  });
  return { copy, version, subtitle: picked ? choiceOf(picked) : forcedOf(copy, heard), audioLang };
}

// --- The handle ----------------------------------------------------------------------------------------------------

export type StateDeps = {
  db: Db;
  events: Pick<Events, "emit">;
  catalog: Pick<Catalog, "items" | "copies">;
  profiles: Pick<Profiles, "languages">;
  version(id: string): Promise<Version | undefined>;
  /** A version's intro and credits (video.markers); absent: none. */
  markers?: (versionId: string) => Promise<Marker[]>;
  /** A version's own chapters (video.markers); absent: none. */
  chapters?: (versionId: string) => Promise<Chapter[]>;
  now?: () => number;
};

const ZERO = new Date(0);

function out(itemId: string, r: Row | undefined): PlayState {
  return {
    itemId,
    positionMs: r?.positionMs ?? 0,
    durationMs: r?.durationMs ?? null,
    versionId: r?.lastFileId ?? null,
    edition: r?.lastEdition ?? null,
    audioLang: r?.audioLang ?? null,
    subtitle: r?.subtitle ?? null,
    watched: r?.watched ?? false,
    playCount: r?.playCount ?? 0,
    finishedAt: r?.finishedAt?.toISOString() ?? null,
    updatedAt: (r?.updatedAt ?? ZERO).toISOString(),
  };
}

export function createState(deps: StateDeps) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;

  async function row(profileId: string, itemId: string, tx: Tx | typeof d = d) {
    const [r] = await tx
      .select()
      .from(playState)
      .where(and(eq(playState.profileId, profileId), eq(playState.itemId, itemId)));
    return r;
  }

  /** Serialises the read-then-write of one row (the row may not exist yet): two finishes count one play. */
  const lock = (tx: Tx, profileId: string, itemId: string) =>
    tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${profileId} ${itemId}`}))`);

  /** When each profile and item last emitted. ponytail: in memory, a restart emits the next heartbeat at once. */
  const emitted = new Map<string, number>();

  async function write(tx: Tx, profileId: string, itemId: string, r: Omit<Row, "profileId" | "itemId">, via: Via = {}) {
    await tx
      .insert(playState)
      .values({ profileId, itemId, ...r })
      .onConflictDoUpdate({ target: [playState.profileId, playState.itemId], set: r });
    const t = now();
    const key = `${profileId} ${itemId}`;
    if (via.heartbeat && t - (emitted.get(key) ?? Number.NEGATIVE_INFINITY) < EMIT_EVERY_MS) return;
    emitted.set(key, t);
    if (emitted.size > 1000) for (const [k, at] of emitted) if (t - at >= EMIT_EVERY_MS) emitted.delete(k);
    const [p] = await tx.select({ personId: profile.personId }).from(profile).where(eq(profile.id, profileId));
    const data = via.origin ? { origin: via.origin } : {};
    if (p) await deps.events.emit(tx, { type: "play-state.updated", subject: itemId, audience: p.personId, data });
  }

  async function itemOf(itemId: string) {
    const [i] = await d.select({ titleId: item.titleId, kind: item.kind }).from(item).where(eq(item.id, itemId));
    return i;
  }

  /** The next episode after this one (by season and number, specials and joined parts left out), with a file. */
  /** The item (or the episode whose file also holds it) has a file on disk (catalog spec.md "Missing"). */
  const onDisk = (itemId: typeof item.id | typeof playState.itemId) =>
    sql`exists (select 1 from ${item} h join ${mediaFile} f on f.item_id = coalesce(h.joined_to, h.id)
      where h.id = ${itemId} and f.missing_since is null and f.trashed_at is null)`;

  async function nextEpisode(itemId: string): Promise<string | null> {
    const [cur] = await d
      .select({ titleId: item.titleId, kind: item.kind, season: season.number, number: item.number })
      .from(item)
      .leftJoin(season, eq(season.id, item.seasonId))
      .where(eq(item.id, itemId));
    if (cur?.kind !== "episode" || cur.season === null || cur.number === null) return null;
    const eps = await d
      .select({ id: item.id, season: season.number, number: item.number })
      .from(item)
      .innerJoin(season, eq(season.id, item.seasonId))
      .where(
        and(
          eq(item.titleId, cur.titleId),
          eq(item.kind, "episode"),
          ne(season.number, 0),
          isNull(item.virtual),
          isNull(item.joinedTo),
          onDisk(item.id),
        ),
      );
    const key = (s: number, n: number) => s * 100_000 + n;
    const at = key(cur.season, cur.number);
    const after = eps
      .filter((e) => e.number !== null && key(e.season, e.number) > at)
      .sort((a, b) => key(a.season, a.number ?? 0) - key(b.season, b.number ?? 0));
    return after[0]?.id ?? null;
  }

  async function mark(profileId: string, itemIds: string[], watched: boolean): Promise<number> {
    if (!itemIds.length) return 0;
    const at = new Date(now());
    return d.transaction(async (tx) => {
      // Sorted, so two marks over the same items cannot deadlock.
      for (const id of [...itemIds].sort()) await lock(tx, profileId, id);
      const old = new Map(
        (
          await tx
            .select()
            .from(playState)
            .where(and(eq(playState.profileId, profileId), inArray(playState.itemId, itemIds)))
        ).map((r) => [r.itemId, r]),
      );
      let changed = 0;
      for (const id of itemIds) {
        const o = old.get(id);
        if ((o?.watched ?? false) === watched && (o?.positionMs ?? 0) === 0) continue;
        changed++;
        await write(tx, profileId, id, {
          durationMs: o?.durationMs ?? null,
          lastFileId: o?.lastFileId ?? null,
          lastEdition: o?.lastEdition ?? null,
          audioLang: o?.audioLang ?? null,
          subtitle: o?.subtitle ?? null,
          positionMs: 0,
          watched,
          playCount: (o?.playCount ?? 0) + (watched && !o?.watched ? 1 : 0),
          finishedAt: watched ? (o?.watched ? (o.finishedAt ?? at) : at) : null,
          hidden: o?.hidden ?? false,
          updatedAt: at,
        });
      }
      return changed;
    });
  }

  const handle = {
    /** The row, or a zero state. */
    get: async (profileId: string, itemId: string) => out(itemId, await row(profileId, itemId)),

    /** A position from a heartbeat, the end of a session or the offline queue. */
    async progress(profileId: string, itemId: string, p: Progress, via: Via = {}): Promise<PlayState> {
      // A client clock ahead of ours must not freeze the row: later writes older than updatedAt are dropped.
      const at = Math.min(p.at ?? Number.POSITIVE_INFINITY, now());
      // Credits start in the second half only (watchedAt), so the first half asks video.markers nothing.
      // A failed lookup must not lose the position: the 90 % rule then decides.
      const markers =
        p.durationMs && p.positionMs >= p.durationMs / 2 ? await handle.markers(p.versionId).catch(() => []) : [];
      return d.transaction(async (tx) => {
        await lock(tx, profileId, itemId);
        const old = await row(profileId, itemId, tx);
        const next = nextRow(old, p, at, markers, via.heartbeat || via.session);
        if (!next) return out(itemId, old);
        // Finishing (watched) is news at once, also from a heartbeat.
        await write(tx, profileId, itemId, next.row, next.finished ? { origin: via.origin } : via);
        if (next.finished) {
          await tx.insert(playEvent).values({ profileId, itemId, versionId: p.versionId, at: new Date(at) });
          await tx.delete(playEvent).where(lt(playEvent.at, new Date(at - EVENTS_KEPT_MS)));
        }
        return out(itemId, { profileId, itemId, ...next.row });
      });
    },

    /** `PUT …/play-states/{it}`: the version must belong to the item. */
    async put(
      profileId: string,
      itemId: string,
      input: {
        positionMs: number;
        versionId: string;
        audioLang?: string | null;
        subtitle?: SubtitleChoice | null;
        at?: string;
      },
    ): Promise<PlayState> {
      const v = await deps.version(input.versionId);
      if (!v || v.itemId !== itemId) throw new Problem(stateErrors.versionMismatch);
      const old = await row(profileId, itemId);
      return handle.progress(profileId, itemId, {
        positionMs: input.positionMs,
        durationMs: v.durationMs,
        versionId: v.id,
        edition: v.edition,
        audioLang: input.audioLang === undefined ? (old?.audioLang ?? null) : input.audioLang,
        subtitle: input.subtitle === undefined ? (old?.subtitle ?? null) : input.subtitle,
        ...(input.at ? { at: Date.parse(input.at) } : {}),
      });
    },

    /**
     * "Aus Weiterschauen entfernen": the item leaves next up (a resume entry or a next episode) and stays out until
     * it plays again; its position and watched flag stay. No event: nothing a player shows changes.
     */
    async hide(profileId: string, itemId: string) {
      await d
        .insert(playState)
        // A new row is a zero state (updatedAt as never played), so the offline queue's older writes still land.
        .values({ profileId, itemId, hidden: true, updatedAt: ZERO })
        .onConflictDoUpdate({ target: [playState.profileId, playState.itemId], set: { hidden: true } });
    },

    async markItem(profileId: string, itemId: string, watched: boolean) {
      await mark(profileId, [itemId], watched);
      return handle.get(profileId, itemId);
    },

    /**
     * Every item of a title (or one season of it, or that season up to episode `upTo`: "Staffel bis hier") that has
     * a file; extras left out. Returns how many changed.
     */
    async markTitle(profileId: string, titleId: string, watched: boolean, seasonNumber?: number, upTo?: number) {
      if (upTo !== undefined && seasonNumber === undefined)
        throw new Problem(kernelErrors.invalidInput, { field: "season" });
      const rows = await d
        .select({ id: item.id, season: season.number, number: item.number })
        .from(item)
        .leftJoin(season, eq(season.id, item.seasonId))
        .where(and(eq(item.titleId, titleId), ne(item.kind, "extra"), isNull(item.virtual)));
      const ids = rows
        .filter((r) => seasonNumber === undefined || r.season === seasonNumber)
        .filter((r) => upTo === undefined || (r.number !== null && r.number <= upTo))
        .map((r) => r.id);
      return mark(profileId, ids, watched);
    },

    /**
     * Started and not watched, newest first; then the next episode of series watched in the last 60 days. Hidden
     * items are left out. `titleId`: only that title's entry (the title screen's play button).
     */
    async nextUp(v: Viewer, profileId: string, limit: number, titleId?: string): Promise<NextUp[]> {
      const ofTitle = titleId
        ? inArray(playState.itemId, d.select({ id: item.id }).from(item).where(eq(item.titleId, titleId)))
        : undefined;
      const started = await d
        .select()
        .from(playState)
        .where(
          and(
            eq(playState.profileId, profileId),
            gt(playState.positionMs, 0),
            eq(playState.watched, false),
            eq(playState.hidden, false),
            // Continue watching leaves out what has no file on disk; the title's own entry keeps it.
            ofTitle ?? onDisk(playState.itemId),
          ),
        )
        .orderBy(desc(playState.updatedAt))
        .limit(limit);
      const finished = await d
        .select({ itemId: playState.itemId, finishedAt: playState.finishedAt, titleId: item.titleId })
        .from(playState)
        .innerJoin(item, eq(item.id, playState.itemId))
        .leftJoin(season, eq(season.id, item.seasonId))
        .where(
          and(
            eq(playState.profileId, profileId),
            eq(item.kind, "episode"),
            gt(playState.finishedAt, new Date(now() - NEXT_DAYS * 24 * 3600_000)),
            titleId ? eq(item.titleId, titleId) : undefined,
          ),
        )
        // A season marked in one go shares one moment: its last episode counts, not any of them.
        .orderBy(desc(playState.finishedAt), sql`${season.number} desc nulls last, ${item.number} desc nulls last`);
      const startedTitles = new Set(
        (started.length
          ? await d
              .select({ titleId: item.titleId })
              .from(item)
              .where(
                inArray(
                  item.id,
                  started.map((s) => s.itemId),
                ),
              )
          : []
        ).map((r) => r.titleId),
      );
      const nexts: { itemId: string; at: Date }[] = [];
      const seen = new Set<string>();
      for (const f of finished) {
        if (seen.has(f.titleId) || startedTitles.has(f.titleId)) continue;
        seen.add(f.titleId);
        const n = await nextEpisode(f.itemId);
        const r = n ? await row(profileId, n) : undefined;
        if (n && !r?.watched && !r?.hidden) nexts.push({ itemId: n, at: f.finishedAt ?? ZERO });
      }
      const entries = [
        ...started.map((s) => ({ itemId: s.itemId, at: s.updatedAt, resume: s })),
        ...nexts.map((x) => ({ ...x, resume: undefined })),
      ].slice(0, limit);
      const cards = new Map(
        (
          await deps.catalog.items(
            v,
            entries.map((e) => e.itemId),
          )
        ).map((c) => [c.item.id, c]),
      );
      return entries.flatMap((e) => {
        const c = cards.get(e.itemId);
        if (!c) return [];
        return [
          {
            item: c.item,
            titleName: c.titleName,
            poster: c.poster,
            reason: e.resume ? ("resume" as const) : ("next" as const),
            positionMs: e.resume?.positionMs ?? null,
            durationMs: e.resume?.durationMs ?? null,
            at: e.at.toISOString(),
          },
        ];
      });
    },

    /** video.playback's handle (playback/spec.md "Handles used"). */
    /** `chosen`: the person picked `copyId` (video.playback `copyPick`), so the memory has no say in it. */
    async defaults(profileId: string, itemId: string, copies: CopyLike[], copyId?: string, chosen = false) {
      const titleId = chosen ? undefined : (await itemOf(itemId))?.titleId;
      const [memory] = titleId
        ? await d
            .select()
            .from(trackMemory)
            .where(and(eq(trackMemory.profileId, profileId), eq(trackMemory.titleId, titleId)))
        : [];
      const picked = pickDefaults(copies, memory, await deps.profiles.languages(profileId), copyId);
      return {
        copyId: picked?.copy.id ?? "",
        subtitle: picked?.subtitle ?? null,
        audioLang: picked?.audioLang ?? null,
        versionId: picked?.version?.id ?? null,
      };
    },

    /**
     * Stores the pick. `soundPicked: false` (only the subtitle changed): a remembered sound the file lacked stays, so
     * a subtitle change on a German-only episode does not drop English for the episodes that have it. An extra or a
     * trailer never writes it: a pick there is for that playback only.
     */
    async remember(
      profileId: string,
      itemId: string,
      {
        soundPicked = true,
        ...p
      }: { audioLang: string | null; subtitle: SubtitleChoice | null; soundPicked?: boolean },
    ) {
      const it = await itemOf(itemId);
      if (!it || it.kind === "extra") return;
      const titleId = it.titleId;
      if (!soundPicked) {
        const [old] = await d
          .select({ audioLang: trackMemory.audioLang })
          .from(trackMemory)
          .where(and(eq(trackMemory.profileId, profileId), eq(trackMemory.titleId, titleId)));
        if (old?.audioLang && !sameLang(old.audioLang, p.audioLang)) return;
      }
      await d
        .insert(trackMemory)
        .values({ profileId, titleId, ...p })
        .onConflictDoUpdate({ target: [trackMemory.profileId, trackMemory.titleId], set: p });
    },

    /** The title's remembered sound for the profile (the title page's default row, video.screens), else null. */
    async remembered(profileId: string, titleId: string): Promise<string | null> {
      const [m] = await d
        .select({ audioLang: trackMemory.audioLang })
        .from(trackMemory)
        .where(and(eq(trackMemory.profileId, profileId), eq(trackMemory.titleId, titleId)));
      return m?.audioLang ?? null;
    },

    /** The version picked for a title on its page (`pickTitleVersion`); null goes back to Automatic. */
    async pickVersion(profileId: string, titleId: string, versionId: string | null) {
      const own = and(eq(versionPick.profileId, profileId), eq(versionPick.titleId, titleId));
      if (!versionId) return void (await d.delete(versionPick).where(own));
      await d
        .insert(versionPick)
        .values({ profileId, titleId, versionId })
        .onConflictDoUpdate({ target: [versionPick.profileId, versionPick.titleId], set: { versionId } });
    },

    /** The title's picked version for the profile (the title page's `defaults.versionId`), else null. */
    async pickedVersion(profileId: string, titleId: string): Promise<string | null> {
      const [m] = await d
        .select({ versionId: versionPick.versionId })
        .from(versionPick)
        .where(and(eq(versionPick.profileId, profileId), eq(versionPick.titleId, titleId)));
      return m?.versionId ?? null;
    },

    /** A version's intro and credits from video.markers (fingerprints, W6.11). */
    markers: async (versionId: string): Promise<Marker[]> => (deps.markers ? deps.markers(versionId) : []),

    /** The next episode after this one, for video.playback's analysis ahead of Play (W10.1). */
    next: nextEpisode,
    /** A version's own chapters from video.markers (W10.5). */
    chapters: async (versionId: string): Promise<Chapter[]> => (deps.chapters ? deps.chapters(versionId) : []),

    /** `GET /api/v1/screens/player/{it}`, for the start with the same `copyId` and `copyPick` (video.playback). */
    async player(
      v: Viewer,
      profileId: string,
      itemId: string,
      copyId?: string,
      copyPick?: "chosen" | "once",
    ): Promise<PlayerScreen> {
      const [card] = await deps.catalog.items(v, [itemId]);
      if (!card) throw new Problem(catalogErrors.notFound);
      const copies = await deps.catalog.copies(v, itemId);
      const [defaults, state, nextId] = await Promise.all([
        // A picked copy plays in its own language, as the session start does: the memory has no say in its file.
        handle.defaults(profileId, itemId, copies, copyId, !!copyId && !!copyPick),
        row(profileId, itemId),
        nextEpisode(itemId),
      ]);
      const copy = copies.find((c) => c.id === defaults.copyId);
      // The file the start plays (the remembered sound's, video.playback "Sessions" 2.), so the resume fits it.
      const version =
        copy?.versions.find((x) => x.id === defaults.versionId) ??
        copy?.versions.find((x) => !x.missingSince) ??
        copy?.versions[0];
      const markers = version ? await handle.markers(version.id) : [];
      const next = nextId ? (await deps.catalog.items(v, [nextId]))[0]?.item : undefined;
      return {
        item: card.item,
        titleName: card.titleName,
        copies: copies.map((c) => {
          const subs = new Map(subsOf(c).map((s) => [`${s.language}|${s.forced}|${s.hearingImpaired}`, choiceOf(s)]));
          return { id: c.id, audioLanguage: c.audioLanguage, edition: c.edition, subtitles: [...subs.values()] };
        }),
        defaults: { copyId: defaults.copyId, subtitle: defaults.subtitle },
        resume: version ? resumeOf(state, version) : null,
        markers,
        next: next ?? null,
      };
    },
  };
  return handle;
}

export type State = ReturnType<typeof createState>;
