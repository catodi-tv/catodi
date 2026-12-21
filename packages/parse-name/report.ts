// Parses every path of a list (default: the household's 16,394 real paths) and reports how many parse fully: a title
// and a year (movies) or a season with an episode, or an absolute number (episodes). `bun report.ts [list] [--misses]`
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Parsed, parse } from "./index.ts";

/** The nearest `.local/test-media` above `dir`: this checkout's, or main's from a worktree. */
const above = (dir: string): string =>
  existsSync(join(dir, ".local/test-media")) || dirname(dir) === dir
    ? join(dir, ".local/test-media")
    : above(dirname(dir));

/** The real path list: `$CATODI_TEST_MEDIA/library-paths.txt`, by default the nearest `.local/test-media` above. */
export const testMediaPaths = join(process.env.CATODI_TEST_MEDIA ?? above(import.meta.dir), "library-paths.txt");

/** `/data/media/<disk>/movies/de/X/file.mkv` → `X/file.mkv`, relative to its library folder. */
export const libraryRelative = (line: string) =>
  line.replace(/^\/data\/media\/[^/]+\//, "").replace(/^(movies|tv)\/[^/]+\//, "");

export const full = (p: Parsed) =>
  p.title !== null &&
  (p.kind === "episode"
    ? (p.season !== null && p.episodes.length > 0) || p.absolute.length > 0
    : p.kind === "extra" || p.year !== null);

if (import.meta.main) {
  const list = process.argv.find((a, i) => i > 1 && !a.startsWith("--")) ?? testMediaPaths;
  const showMisses = process.argv.includes("--misses");
  const lines = (await Bun.file(list).text()).split("\n").filter(Boolean);
  const counts: Record<Parsed["kind"], [number, number]> = { movie: [0, 0], episode: [0, 0], extra: [0, 0] };
  for (const line of lines) {
    const p = parse(libraryRelative(line));
    const ok = full(p);
    const c = counts[p.kind];
    c[0]++;
    if (ok) c[1]++;
    else if (showMisses) console.log(`${p.kind}\t${line.replace(/^\/data\/media\/[^/]+\//, "")}`);
  }
  const ok = counts.movie[1] + counts.episode[1] + counts.extra[1];
  console.log(`${ok} of ${lines.length} paths parse fully (${((100 * ok) / lines.length).toFixed(2)} %)`);
  for (const [k, [n, f]] of Object.entries(counts)) console.log(`  ${k}: ${f} of ${n}`);
}
