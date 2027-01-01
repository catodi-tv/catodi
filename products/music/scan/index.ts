// music.scan (spec.md): music tags, MusicBrainz IDs, credits and loudness on top of core.files' scan. core.files walks
// the library (audio extensions) and keeps the file identity; after each scan or probe this module reads the new and
// changed files' tags and writes the music tables, then measures loudness. It also runs core.files' probe in the
// server (D21: no workers).
import { AUDIO, filesModule } from "@catodi/files";
import { jobsModule } from "@catodi/jobs";
import { defineModule } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule } from "@catodi/kernel/events";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { fillGenres } from "./genres.ts";
import { createLoudness, LOUDNESS } from "./loudness.ts";
import { createPlacer, type Placer } from "./place.ts";
import { PROBE, probeAudio } from "./probe.ts";
import * as schema from "./schema.ts";

export { albumLufs, createLoudness, LOUDNESS, parseEbur128 } from "./loudness.ts";
export { bestType, makeRules, type PersonRole, type ReleaseType } from "./mapping.ts";
export { isVarious, norm, sortKey } from "./names.ts";
export { createPlacer, mintId, type Placer } from "./place.ts";
export { PROBE, probeAudio } from "./probe.ts";
export * from "./schema.ts";

export const PLACE = "music.place";

let placer: Placer | undefined;
let loudness: ReturnType<typeof createLoudness> | undefined;
let fill: (() => Promise<number>) | undefined;
let enqueue: ((kind: string, payload: unknown, key: string) => Promise<unknown>) | undefined;
/** Tells every app that albums came or changed (`music-library.changed`): Home and the Library refetch. */
let announce: ((libraryId: string) => Promise<void>) | undefined;
/** After each place run (music.playlists imports the library's playlist files then). */
const placed: ((libraryId: string) => Promise<void>)[] = [];
/** Right after a place run or filled-in genres changed tracks, before anyone is told (music.taste drops the facts it keeps). */
const changed: (() => void)[] = [];
const started = () => {
  if (!placer || !loudness || !fill || !enqueue) throw new Error("music.scan has not started");
  return { placer, loudness, fill, enqueue };
};

export const scanModule = defineModule<
  OpenAPIHono,
  {
    onPlaced(fn: (libraryId: string) => Promise<void>): void;
    onChanged(fn: () => void): void;
    /** Brings the filled-in genres up to date (music.enrich, after a run that learned some). */
    fillGenres(): Promise<void>;
  }
>({
  id: "music.scan",
  needs: ["core.db", "core.events", "core.files", "core.jobs"],
  schema,
  jobs: {
    // Reading headers is cheap; a few at once keep a NAS busy without starving requests.
    [PROBE]: { concurrency: 4, run: (payload) => probeAudio((payload as { source: { path: string } }).source.path) },
    [PLACE]: {
      run: async (payload, ctx) => {
        const s = started();
        const r = await s.placer.run((payload as { libraryId: string }).libraryId, ctx.signal);
        if (r.added || r.updated) {
          await s.fill();
          for (const fn of changed) fn();
        }
        await s.placer.sweep();
        await s.placer.covers();
        await s.placer.artistImages();
        ctx.log("info", "music.place", r);
        if (r.added || r.updated) await announce?.((payload as { libraryId: string }).libraryId);
        for (const fn of placed) await fn((payload as { libraryId: string }).libraryId);
        await s.enqueue(LOUDNESS, {}, "after-place");
        return r;
      },
    },
    [LOUDNESS]: {
      run: async (_p, ctx) => {
        const s = started();
        const r = await s.loudness.run(ctx.signal, ctx.progress);
        // The running job holds its own key, so the rest goes under one of its own.
        if (r.more) await s.enqueue(LOUDNESS, {}, `after-${ctx.id}`);
        return r;
      },
    },
  },
  start: (ctx) => {
    // A second server in one process (tests): the closed one's handlers would fail each place run.
    placed.length = 0;
    changed.length = 0;
    const db = ctx.need(dbModule);
    const files = ctx.need(filesModule);
    const jobs = ctx.need(jobsModule);
    files.useExtensions(AUDIO);
    placer = createPlacer({ db, setItem: files.setItem, log: ctx.log });
    loudness = createLoudness({ db });
    fill = () => fillGenres(db);
    enqueue = (kind, payload, key) => jobs.enqueue(kind, payload, { dedupeKey: key });
    const events = ctx.need(eventsModule);
    announce = (libraryId) =>
      db.db.transaction((tx) =>
        events.emit(tx, { type: "music-library.changed", subject: libraryId, audience: "everyone" }),
      );
    files.onScanned(async (libraryId) => {
      // A removed library has its own key: a run still busy with it started before the removal and would swallow this one.
      const dedupeKey = (await files.library(libraryId)) ? libraryId : `${libraryId}:removed`;
      await jobs.enqueue(PLACE, { libraryId }, { dedupeKey });
    });
    return {
      onPlaced: (fn) => void placed.push(fn),
      onChanged: (fn) => void changed.push(fn),
      fillGenres: async () => {
        if (await started().fill()) for (const fn of changed) fn();
      },
    };
  },
});
