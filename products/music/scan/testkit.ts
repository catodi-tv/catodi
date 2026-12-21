// Test wiring for the music modules (tests only): a Postgres schema, core.files on a temp media root scanning audio,
// the generated fixture library in `<media>/music`, and the placer.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Audit } from "@catodi/audit";
import * as filesSchema from "@catodi/files";
import { AUDIO, createFiles, createScanner } from "@catodi/files";
import { createJobs, job, jobState } from "@catodi/jobs";
import { createLogger } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { testDb } from "@catodi/testdb";
import { copyFixtures } from "./fixtures.ts";
import { LOUDNESS } from "./loudness.ts";
import { createPlacer } from "./place.ts";
import { PROBE } from "./probe.ts";
import * as schema from "./schema.ts";

export async function musicKit(opts: { schema?: Record<string, unknown>; fixtures?: boolean } = {}) {
  const {
    createFiles: _a,
    createScanner: _b,
    fpQuick: _c,
    matchSidecars: _d,
    guessLanguage: _e,
    ...tables
  } = filesSchema as Record<string, unknown>;
  const db = await testDb({ ...tables, ...schema, event, job, jobState, ...opts.schema });
  let clock = Date.parse("2026-11-25T10:00:00Z");
  const now = () => clock;
  const log = createLogger("error", () => {});
  const events = createEvents({ db, log, now });
  const jobs = createJobs({
    db,
    events,
    log,
    kinds: new Map(["files.scan", PROBE, "music.place", LOUDNESS].map((k) => [k, {}])),
    now,
  });
  const audit = { record: async () => {} } as unknown as Audit;
  const tmp = mkdtempSync(join(tmpdir(), "catodi-music-"));
  const media = join(tmp, "media");
  const root = join(media, "music");
  mkdirSync(root, { recursive: true });
  if (opts.fixtures !== false) copyFixtures(root);
  const lib = createFiles({ db, events, audit, mediaRoot: media, now });
  const sc = createScanner({ db, events, audit, jobs, mediaRoot: media, now, log });
  sc.useExtensions(AUDIO);
  const placer = createPlacer({ db, setItem: sc.setItem, log, now });
  const library = await lib.add({ name: "Music", language: null, paths: ["music"] }, "system");
  return {
    db,
    jobs,
    media,
    root,
    library,
    scanner: sc,
    placer,
    at: (rel: string) => join(root, rel),
    tick: (ms: number) => {
      clock += ms;
    },
    /** A core.files scan of the library, then the placer, as music.scan runs them. */
    async scan() {
      await sc.run(library.id);
      const r = await placer.run(library.id);
      await placer.sweep();
      await placer.covers();
      await placer.artistImages();
      return r;
    },
    async close() {
      await db.drop();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}
export type MusicKit = Awaited<ReturnType<typeof musicKit>>;
