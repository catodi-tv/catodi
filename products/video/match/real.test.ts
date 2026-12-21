// Opt-in: matches the read-only test library against the real TMDB and AniList and prints the match rate.
//   CATODI_REAL_TMDB=1 bun test products/video/match/real.test.ts
// The token is read from the secrets file (or CATODI_TMDB_TOKEN) and never printed. The scan only reads the media.
import { afterAll, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { and, eq } from "drizzle-orm";
import { externalId, item, season, title } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";

/** The nearest checkout root above `dir` with `.local/test-media` (a worktree's own `.local` link, else main's). */
const above = (dir: string): string =>
  existsSync(join(dir, ".local/test-media")) || dirname(dir) === dir ? dir : above(dirname(dir));
const ROOT = above(import.meta.dir);
const MEDIA = process.env.CATODI_TEST_LIBRARY || join(ROOT, ".local/test-media/library");
const SECRET = join(ROOT, ".local/secrets/tmdb");
const on = process.env.CATODI_REAL_TMDB === "1" && existsSync(MEDIA);
const token = () => process.env.CATODI_TMDB_TOKEN || readFileSync(SECRET, "utf8").trim();

const k = on ? await videoKit({ real: { token: token(), media: MEDIA } }) : null;
afterAll(() => k?.close());

test.skipIf(!on)(
  "the test library matches, and the long anime's episode 0576 lands on TMDB's episode",
  async () => {
    if (!k) return;
    // One library per <disk>/<kind>/<lang> folder, like the household.
    for (const disk of readdirSync(MEDIA).filter((d) => !d.endsWith(".json")))
      for (const kind of readdirSync(join(MEDIA, disk)))
        for (const l of readdirSync(join(MEDIA, disk, kind))) {
          const lb = await k.library(join(disk, kind, l), l);
          await k.scan(lb.id);
        }
    await k.refreshAll();
    const titles = await k.db.db.select({ id: title.id, kind: title.kind }).from(title);
    const matched = new Set(
      (await k.db.db.select({ o: externalId.owner }).from(externalId).where(eq(externalId.source, "tmdb"))).map(
        (r) => r.o,
      ),
    );
    const files = await k.files.versionsOf((await k.db.db.select({ id: item.id }).from(item)).map((r) => r.id));
    const placed = files.filter((f) => f.itemId);
    const titlesMatched = titles.filter((t) => matched.has(t.id)).length;
    const misses = await k.catalog.cardsOf(
      (await import("./match.ts")).systemViewer(),
      titles.filter((t) => !matched.has(t.id)).map((t) => t.id),
    );
    console.log(
      `real TMDB: ${titlesMatched}/${titles.length} titles matched (${Math.round((100 * titlesMatched) / Math.max(1, titles.length))} %), ${placed.length} files placed`,
    );
    if (misses.length) console.log(`unmatched: ${misses.map((c) => `${c.name} (${c.year ?? "?"})`).join("; ")}`);
    const op = files.find((f) => f.path.includes(" - 0576 - "));
    const [ep] = await k.db.db
      .select({ s: season.number, n: item.number, tmdb: externalId.value })
      .from(item)
      .innerJoin(season, eq(season.id, item.seasonId))
      .innerJoin(externalId, and(eq(externalId.owner, item.id), eq(externalId.source, "tmdb")))
      .where(eq(item.id, op?.itemId ?? ""));
    console.log(`episode 0576 → TMDB S${ep?.s}E${ep?.n} (episode ${ep?.tmdb})`);
    expect(ep).toEqual({ s: 14, n: 576, tmdb: "1192402" });
    expect(titlesMatched / titles.length).toBeGreaterThan(0.8);
  },
  600_000,
);
