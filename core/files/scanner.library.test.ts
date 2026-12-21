// The scanner over the real test library, read-only (roadmap §8): first scan, the no-change rescan time, and the Star
// Wars file in de/ and en/. Skips when the test media is not there (CI uses the generated fixtures).
import { afterAll, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Audit } from "@catodi/audit";
import { createJobs, job, jobState } from "@catodi/jobs";
import { createLogger } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createEvents, event } from "@catodi/kernel/events";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { createFiles } from "./files.ts";
import { createScanner, PROBE, SCAN } from "./scanner.ts";
import * as schema from "./schema.ts";

/** The nearest checkout root above `dir` with `.local/test-media` (a worktree's own `.local` link, else main's). */
const above = (dir: string): string =>
  existsSync(join(dir, ".local/test-media")) || dirname(dir) === dir ? dir : above(dirname(dir));
const library = join(above(import.meta.dir), ".local/test-media/library");
// CATODI_TEST_LIBRARY wins; else `.local/test-media/library` of this checkout or of main's (from a worktree).
const ROOT = process.env.CATODI_TEST_LIBRARY || (existsSync(library) ? library : "");
const here = ROOT !== "";

test.skipIf(!here)(
  "test library: first scan, a no-change rescan in seconds, Star Wars de/en",
  async () => {
    const URL_ = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
    const name = `w2_4_lib_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const pg = postgres(URL_, { max: 1, onnotice: () => {} });
    await pg.unsafe(`CREATE SCHEMA "${name}"`);
    const db = await openDb(URL_, { ...schema, event, job, jobState }, { searchPath: name, max: 4 });
    const log = createLogger("error", () => {});
    const events = createEvents({ db, log });
    const jobs = createJobs({
      db,
      events,
      log,
      kinds: new Map([
        [PROBE, {}],
        [SCAN, {}],
      ]),
    });
    const audit = { record: async () => {} } as unknown as Audit;
    afterAll(async () => {
      await db.close();
      await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
      await pg.end();
    });
    // ponytail: stand-ins until packages/lang and packages/parse-name land; the scan itself does not use them much.
    const scanner = createScanner({
      db,
      events,
      audit,
      jobs,
      mediaRoot: ROOT,
      log,
      baseCode: () => null,
      parseSidecar: () => ({ language: null, forced: false, hearingImpaired: false, default: false }),
    });
    const files = createFiles({ db, events, audit, mediaRoot: ROOT });

    // One library per kind and language, holding that folder on every disk (nas/movies/de + one18T/movies/de).
    const groups = new Map<string, string[]>();
    for (const disk of readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()))
      for (const kind of readdirSync(join(ROOT, disk.name)))
        for (const lang of readdirSync(join(ROOT, disk.name, kind)))
          groups.set(`${kind}-${lang}`, [...(groups.get(`${kind}-${lang}`) ?? []), join(ROOT, disk.name, kind, lang)]);
    const libs = new Map<string, string>();
    for (const [g, paths] of groups)
      libs.set(g, (await files.add({ name: g, language: g.split("-")[1] ?? null, paths }, "system")).id);

    const pass = async () => {
      const t0 = performance.now();
      let total = 0;
      for (const id of libs.values()) total += (await scanner.run(id)).files;
      return { total, ms: Math.round(performance.now() - t0) };
    };
    const first = await pass();
    const again = await pass();
    console.log(`test library: ${first.total} files; first scan ${first.ms} ms, no-change rescan ${again.ms} ms`);
    expect(first.total).toBeGreaterThan(60);
    expect(again.total).toBe(first.total);
    expect(again.ms).toBeLessThan(5000);

    // Star Wars: the same release in de/ and en/, placed on one item by the matcher (stand-in here).
    const sw = (await db.db.select().from(schema.mediaFile)).filter((f) => f.path.includes("/Star Wars (1977)/"));
    expect(sw).toHaveLength(2);
    await db.db.transaction(async (tx) => {
      for (const f of sw) await scanner.setItem(tx, f.id, "it_starwars000000", null);
    });
    const [a, b] = sw;
    const sameBytes = a?.fpQuick === b?.fpQuick && a?.size === b?.size;
    const hardlink = a?.dev === b?.dev && a?.inode === b?.inode;
    for (const lang of ["de", "en"]) {
      const listed = (await scanner.duplicates(libs.get(`movies-${lang}`) ?? "")).filter(
        (d) => d.a.path.includes("Star Wars") || d.b.path.includes("Star Wars"),
      );
      // Two files in two libraries on one item: a copy (never listed), unless they are the same bytes on two inodes.
      expect(listed.map((d) => d.class)).toEqual(sameBytes && !hardlink ? ["true-duplicate"] : []);
    }
    console.log(`Star Wars de/en: ${hardlink ? "hardlink" : sameBytes ? "true-duplicate (same bytes)" : "copy"}`);
    const sidecars = await db.db
      .select()
      .from(schema.mediaStream)
      .where(eq(schema.mediaStream.fileId, a?.id ?? ""));
    expect(sidecars.filter((s) => s.externalPath?.endsWith(".eng.forced.srt"))).toHaveLength(1);
  },
  120_000,
);
