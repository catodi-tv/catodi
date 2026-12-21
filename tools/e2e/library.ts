// The M2 real-library run (roadmap W2.11): the real server (servers/catodi/main.ts on :7787) and a CPU worker for the
// probes, on a throwaway schema, scan the read-only test library, match it against the real TMDB, and the script
// prints what docs/reports/m2-library.md reports: match rate overall and per manifest class, misses, scan, match and
// rescan times, probe results, and the screen routes' sizes. A second run on hardlinked copies in a temp folder
// renames and moves files and checks that their IDs hold.
//
//   CATODI_REAL_TMDB=1 bun tools/e2e/library.ts [--json out.json]
//   TEST_DATABASE_URL=…   another Postgres (default: the shared test one)
//   CATODI_FFMPEG=…       ffmpeg for the worker (default: .local/tools/ffmpeg beside the checkout, else PATH)
//
// The token comes from CATODI_TMDB_TOKEN or `.local/secrets/tmdb` (this checkout's, else main's) and is never printed. Nothing
// is written under the test library: the scanner only reads, and the copies live in their own temp folder.
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
/** The checkout whose `.local` holds `test-media` and `secrets/` (this one, or main's from a worktree). */
const above = (dir: string): string =>
  existsSync(join(dir, ".local/test-media")) || dirname(dir) === dir ? dir : above(dirname(dir));
export const HOME = join(above(root), ".local");
export const MEDIA = process.env.CATODI_TEST_LIBRARY || join(HOME, "test-media/library");
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
export const BASE = "http://127.0.0.1:7787";
const FFMPEG =
  process.env.CATODI_FFMPEG ||
  (existsSync(join(root, ".local/tools/ffmpeg")) ? join(root, ".local/tools/ffmpeg") : "ffmpeg");
const device = { name: "W2.11 run", platform: "ios", appVersion: "0.1.0" } as const;

export type Manifest = { class: string; path: string; size: number }[];
export type Lib = { name: string; language: string | null; paths: string[] };
const secs = (ms: number) => Math.round(ms / 100) / 10;

type Proc = { kill(): void; exited: Promise<unknown> };
type BootOptions = {
  /** Where the data and cache folders go (default the OS temp folder); a worker container needs a host path. */
  dataIn?: string;
  /** Starts the worker (default: the worker from source with `CATODI_FFMPEG`); gets the shared environment. */
  worker?: (env: Record<string, string>) => Proc;
};

/** One server and worker on a fresh schema with `media` as the media root; resolves once set up with `libraries`. */
export async function boot(tag: string, media: string, libraries: Lib[], opts: BootOptions = {}) {
  if (
    await fetch(`${BASE}/api/v1/health`).then(
      () => true,
      () => false,
    )
  )
    throw new Error("port 7787 is in use: stop the other server first");
  const schema = `e2e_${tag}_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const sql = new Bun.SQL(`${DB}?search_path=${schema}`, { max: 2 });
  await sql.unsafe(`CREATE SCHEMA "${schema}"`);
  const data = mkdtempSync(join(opts.dataIn ?? tmpdir(), "catodi-e2e-"));
  const cache = join(data, "cache");
  mkdirSync(cache);
  const token = process.env.CATODI_TMDB_TOKEN || readFileSync(join(HOME, "secrets/tmdb"), "utf8").trim();
  const env = { CATODI_DATA: data, CATODI_CACHE: cache, CATODI_MEDIA: media, CATODI_TMDB_TOKEN: token };
  const log: string[] = [];
  const server = Bun.spawn(["bun", "main.ts"], {
    cwd: join(root, "servers/catodi"),
    env: { ...process.env, ...env, DATABASE_URL: `${DB}?search_path=${schema}` },
    stdout: "pipe",
    stderr: "pipe",
  });
  let worker: Proc | undefined;
  const stop = async () => {
    worker?.kill();
    server.kill();
    await Promise.all([server.exited, worker?.exited]);
    await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await sql.close();
    rmSync(data, { recursive: true, force: true });
  };
  try {
    const reader = (server.stdout as ReadableStream<Uint8Array>).getReader();
    const text = new TextDecoder();
    let out = "";
    let code = "";
    for (const end = Date.now() + 60_000; !(code && out.includes('"listening"')) && Date.now() < end; ) {
      const { value, done } = await reader.read();
      if (done) break;
      out += text.decode(value);
      code = /setup#code=([0-9a-z]{8})/.exec(out)?.[1] ?? "";
    }
    if (!code) throw new Error(`no setup link in the server log:\n${out}`);
    void (async () => {
      for (let r = await reader.read(); !r.done; r = await reader.read()) log.push(text.decode(r.value));
    })();
    void new Response(server.stderr as ReadableStream).text().then((t) => log.push(t));
    const res = await fetch(`${BASE}/api/v1/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, name: "Anna", password: "a good password", language: "en", libraries, device }),
    });
    if (res.status !== 200) throw new Error(`setup: ${res.status} ${await res.text()}`);
    const session = ((await res.json()) as { token: string }).token;
    // The worker joins with the server's join token from the shared cache folder (same host).
    const wenv = { ...env, CATODI_SERVER: BASE };
    worker = opts.worker
      ? opts.worker(wenv)
      : Bun.spawn(["bun", "main.ts"], {
          cwd: join(root, "workers/transcode"),
          env: { ...process.env, ...wenv, CATODI_FFMPEG: FFMPEG },
          stdout: "ignore",
          stderr: "ignore",
        });
    const api = async (path: string, init: RequestInit = {}) =>
      fetch(`${BASE}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${session}`, "content-type": "application/json", ...init.headers },
      });
    return { sql, api, log, stop, session, data, cache };
  } catch (e) {
    console.error(log.join(""));
    await stop();
    throw e;
  }
}
export type Stack = Awaited<ReturnType<typeof boot>>;

/** Scans every library and waits for the scans; then waits until no scan, place, probe or refresh job is due. */
export async function scanAll(s: Stack) {
  const libs = ((await (await s.api("/api/v1/libraries")).json()) as { items: { id: string }[] }).items;
  const t0 = Date.now();
  for (const l of libs) {
    const r = await s.api(`/api/v1/libraries/${l.id}/scans`, { method: "POST" });
    if (r.status !== 202) throw new Error(`scan ${l.id}: ${r.status} ${await r.text()}`);
  }
  type Summary = { state: string; files: number; added: number; changed: number; moved: number; missing: number };
  let summaries: Summary[] = [];
  for (;;) {
    summaries = await Promise.all(
      libs.map(async (l) => (await (await s.api(`/api/v1/libraries/${l.id}/scan`)).json()) as Summary),
    );
    if (summaries.every((x) => x.state === "done" || x.state === "failed")) break;
    if (Date.now() - t0 > 600_000) throw new Error("scans did not finish in 10 minutes");
    await Bun.sleep(100);
  }
  const scanned = Date.now() - t0;
  await idle(s, t0);
  const sum = (k: keyof Summary) => summaries.reduce((n, x) => n + Number(x[k]), 0);
  return {
    scanMs: scanned,
    settledMs: Date.now() - t0,
    failed: summaries.filter((x) => x.state === "failed").length,
    files: sum("files"),
    added: sum("added"),
    changed: sum("changed"),
    moved: sum("moved"),
    missing: sum("missing"),
  };
}

async function idle(s: Stack, t0: number) {
  for (;;) {
    const [{ n }] = await s.sql`select count(*)::int as n from job
      where state in ('queued', 'running') and run_at <= now() + interval '5 seconds'`;
    if (n === 0) return;
    if (Date.now() - t0 > 1_800_000) throw new Error("jobs did not settle in 30 minutes");
    await Bun.sleep(250);
  }
}

/** Per file: where it landed. Joined through SQL on the run's schema (the report needs more than one route holds). */
async function placements(s: Stack) {
  return (await s.sql`
    select f.id, f.path, f.item_id, f.probe_error, f.probed_at is not null as probed,
      i.kind as item_kind, i.number, se.number as season, t.id as title_id, t.kind, t.year,
      (select value from external_id where owner = t.id and source = 'tmdb') as tmdb,
      (select value from external_id where owner = i.id and source = 'tmdb') as item_tmdb,
      (select name from text_i18n where owner = t.id and lang = 'en') as name,
      t.original_name,
      (select string_agg(distinct coalesce(ms.hdr::text, ''), ',') from media_stream ms
        where ms.file_id = f.id and ms.kind = 'video') as hdr
    from media_file f
    left join item i on i.id = f.item_id
    left join season se on se.id = i.season_id
    left join title t on t.id = i.title_id
    order by f.path`) as {
    id: string;
    path: string;
    item_id: string | null;
    probe_error: string | null;
    probed: boolean;
    item_kind: string | null;
    number: number | null;
    season: number | null;
    title_id: string | null;
    kind: string | null;
    year: number | null;
    tmdb: string | null;
    item_tmdb: string | null;
    name: string | null;
    original_name: string | null;
    hdr: string | null;
  }[];
}

const fold = (t: string) =>
  t
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** `nas/movies/en/Title (Year)/…` or `…/tv/en/Show (Year) [tvdbid-…]/…` → the folder's title and year. */
export function folderTitle(path: string): { name: string; year: number | null } {
  const folder = path.split("/")[3] ?? "";
  const m = /^(.*?)\s*(?:\((\d{4})\))?\s*(?:\[[^\]]*\])*$/.exec(folder);
  return { name: (m?.[1] ?? folder).trim(), year: m?.[2] ? Number(m[2]) : null };
}

/**
 * The matched title agrees with the household's folder name (the arrs named it): same words, and for movies the year
 * ±1. Show folders carry TheTVDB's year, which can differ from TMDB's first air date by years (Pingu: 1989 vs 1986).
 */
export function agrees(
  folder: { name: string; year: number | null },
  name: string | null,
  year: number | null,
  series = false,
) {
  if (!name) return false;
  const a = fold(folder.name);
  const b = fold(name);
  const sameName = a === b || a.includes(b) || b.includes(a);
  return sameName && (series || folder.year === null || year === null || Math.abs(folder.year - year) <= 1);
}

async function screens(s: Stack) {
  const size = async (path: string, ua?: string) => {
    const r = await s.api(path, ua ? { headers: { "user-agent": ua } } : {});
    const body = new Uint8Array(await r.arrayBuffer());
    const again = await s.api(path, {
      headers: { "if-none-match": r.headers.get("etag") ?? "-", ...(ua ? { "user-agent": ua } : {}) },
    });
    return { path, status: r.status, raw: body.length, gz: Bun.gzipSync(body).length, etag304: again.status === 304 };
  };
  const tv = "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/79.0 Safari/537.36";
  const out = [
    await size("/api/v1/screens/home"),
    await size("/api/v1/screens/home", tv),
    await size("/api/v1/screens/browse?kind=movie"),
    await size("/api/v1/screens/browse?kind=series"),
  ];
  const titles = (await s.sql`select id from title order by id`) as { id: string }[];
  const each = [];
  for (const t of titles) each.push(await size(`/api/v1/screens/title/${t.id}`));
  each.sort((a, b) => b.gz - a.gz);
  return { fixed: out, titles: each.length, biggest: each.slice(0, 3), over30k: each.filter((x) => x.gz > 30_720) };
}

/** One library per <disk>/<kind>/<lang> folder of the test library, like the household. */
export function householdLibraries(): Lib[] {
  const libs: Lib[] = [];
  for (const disk of readdirSync(MEDIA)
    .filter((d) => !d.endsWith(".json"))
    .sort())
    for (const kind of readdirSync(join(MEDIA, disk)).sort())
      for (const lang of readdirSync(join(MEDIA, disk, kind)).sort())
        libs.push({ name: `${disk} ${kind} ${lang}`, language: lang, paths: [join(MEDIA, disk, kind, lang)] });
  return libs;
}

/** Phase 1: the read-only test library. */
async function realRun() {
  const manifest = JSON.parse(readFileSync(join(MEDIA, "manifest.json"), "utf8")) as Manifest;
  const libs = householdLibraries();
  const s = await boot("real", MEDIA, libs);
  try {
    const first = await scanAll(s);
    const files = await placements(s);
    const rescan = await scanAll(s);
    const again = await placements(s);
    const stable = files.every((f, i) => again[i]?.id === f.id && again[i]?.item_id === f.item_id);
    const titles = (await s.sql`select t.id, t.kind, t.year,
        (select value from external_id where owner = t.id and source = 'tmdb') as tmdb,
        (select name from text_i18n where owner = t.id and lang = 'en') as name, t.original_name
      from title t order by t.id`) as {
      id: string;
      kind: string;
      year: number | null;
      tmdb: string | null;
      name: string | null;
      original_name: string | null;
    }[];
    const byPath = new Map(files.map((f) => [f.path, f]));
    const classes = manifest.map((m) => {
      const f = byPath.get(join(MEDIA, m.path));
      const folder = folderTitle(m.path);
      const name = f?.name ?? f?.original_name ?? null;
      return {
        class: m.class,
        path: m.path,
        scanned: Boolean(f),
        placed: Boolean(f?.item_id),
        tmdb: Boolean(f?.tmdb),
        episode: f?.kind === "series" ? (f.item_tmdb ? `S${f.season}E${f.number}` : "no episode") : null,
        // Right: the title its folder names, and for an episode a TMDB episode too.
        right:
          Boolean(f?.tmdb) &&
          agrees(folder, name, f?.year ?? null, f?.kind === "series") &&
          (f?.kind !== "series" || Boolean(f.item_tmdb)),
        matched: f?.tmdb ? `${name} (${f.year ?? "?"})` : null,
        probed: f?.probed ?? false,
        probeError: f?.probe_error ?? null,
        hdr: f?.hdr ?? null,
      };
    });
    const sc = await screens(s);
    return {
      libraries: libs.length,
      first,
      rescan,
      stable,
      files: files.length,
      placed: files.filter((f) => f.item_id).length,
      filesTmdb: files.filter((f) => f.tmdb).length,
      titles: titles.length,
      titlesTmdb: titles.filter((t) => t.tmdb).length,
      unmatched: titles.filter((t) => !t.tmdb).map((t) => `${t.kind} ${t.name ?? t.original_name} (${t.year ?? "?"})`),
      unplaced: files.filter((f) => !f.item_id).map((f) => f.path.slice(MEDIA.length + 1)),
      episodesWithoutTmdb: files
        .filter((f) => f.kind === "series" && f.tmdb && !f.item_tmdb)
        .map((f) => f.path.slice(MEDIA.length + 1)),
      classes,
      screens: sc,
    };
  } catch (e) {
    console.error(s.log.join("").slice(-4000));
    throw e;
  } finally {
    await s.stop();
  }
}

/** Phase 2: hardlinked copies (a plain copy when the temp folder is on another disk), renamed and moved. */
async function moveRun() {
  // Two movies, so the first folder is not left empty (an emptied known folder reads as an unmounted disk).
  const pick = [
    "nas/movies/en/Groundhog Day (1993)",
    "nas/movies/en/The Truman Show (1998)",
    "nas/tv/it/Pingu (1989) [tvdbid-75669]/Season 6",
  ];
  const tmp = mkdtempSync(join(root, ".w2-11-copies-"));
  const media = join(tmp, "media");
  const place = (from: string, to: string) => {
    mkdirSync(dirname(to), { recursive: true });
    try {
      linkSync(from, to);
    } catch {
      Bun.spawnSync(["cp", from, to]);
    }
  };
  for (const p of pick) {
    const dir = join(MEDIA, p);
    const files = readdirSync(dir)
      .filter((f) => /\.(mkv|mp4|avi|m4v)$/.test(f))
      .slice(0, 2);
    const into = p.includes("/tv/") ? join(media, "tv", ...p.split("/").slice(3)) : join(media, "movies", basename(p));
    for (const f of files) place(join(dir, f), join(into, f));
  }
  mkdirSync(join(media, "movies-b"), { recursive: true });
  const libs: Lib[] = [
    { name: "Movies", language: "en", paths: [join(media, "movies"), join(media, "movies-b")] },
    { name: "Shows", language: "it", paths: [join(media, "tv")] },
  ];
  const s = await boot("move", media, libs);
  try {
    await scanAll(s);
    const before = await placements(s);
    // A movie folder moves to the library's second folder and its file is renamed; an episode is renamed in place.
    const movie = "Groundhog Day (1993)";
    renameSync(join(media, "movies", movie), join(media, "movies-b", movie));
    const mf = readdirSync(join(media, "movies-b", movie))[0] as string;
    renameSync(join(media, "movies-b", movie, mf), join(media, "movies-b", movie, `Renamed ${mf}`));
    const season = join(media, "tv", readdirSync(join(media, "tv"))[0] as string, "Season 6");
    const ep = readdirSync(season)[0] as string;
    renameSync(join(season, ep), join(season, ep.replace(/^aaf-/, "renamed-")));
    const rescan = await scanAll(s);
    const after = await placements(s);
    const pairs = before.map((b) => {
      const a = after.find((x) => x.id === b.id);
      return {
        from: b.path.slice(media.length + 1),
        to: a?.path.slice(media.length + 1) ?? null,
        sameId: Boolean(a),
        sameItem: a?.item_id === b.item_id,
        itemId: b.item_id,
      };
    });
    return {
      files: before.length,
      rescan,
      pairs,
      newRows: after.filter((a) => !before.some((b) => b.id === a.id)).length,
    };
  } finally {
    await s.stop();
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (process.env.CATODI_REAL_TMDB !== "1" || !existsSync(MEDIA)) {
    console.log("skipped: set CATODI_REAL_TMDB=1 and have the test library beside the checkout");
    process.exit(0);
  }
  const real = await realRun();
  const moves = await moveRun();
  const result = { at: new Date().toISOString(), real, moves };
  const out = process.argv.indexOf("--json");
  if (out > 0 && process.argv[out + 1])
    await Bun.write(process.argv[out + 1] as string, JSON.stringify(result, null, 1));
  const r = real;
  console.log(`files ${r.files}, placed ${r.placed}, with a TMDB title ${r.filesTmdb}`);
  console.log(
    `titles ${r.titlesTmdb}/${r.titles} matched (${Math.round((100 * r.titlesTmdb) / Math.max(1, r.titles))} %)`,
  );
  console.log(`first scan ${secs(r.first.scanMs)} s, settled (probe + match) ${secs(r.first.settledMs)} s`);
  console.log(`rescan ${secs(r.rescan.scanMs)} s, settled ${secs(r.rescan.settledMs)} s, IDs stable: ${r.stable}`);
  const right = r.classes.filter((c) => c.right).length;
  console.log(`manifest: ${right}/${r.classes.length} files on the title their folder names`);
  for (const c of r.classes.filter((x) => !x.right))
    console.log(
      `  miss ${c.class}: ${c.path} → ${c.matched ?? (c.placed ? "placed, no TMDB" : "not placed")} ${c.episode ?? ""}`,
    );
  for (const c of r.classes.filter((x) => x.probeError)) console.log(`  probe ${c.class}: ${c.probeError}`);
  console.log(
    `screens: ${r.screens.fixed.map((x) => `${x.path} ${x.raw} B, ${x.gz} B gz, 304 ${x.etag304}`).join("; ")}`,
  );
  console.log(`title screens: ${r.screens.titles}, biggest ${r.screens.biggest.map((x) => `${x.gz} B gz`).join(", ")}`);
  console.log(
    `moves: ${moves.pairs.filter((p) => p.sameId && p.sameItem).length}/${moves.files} kept ID and item, ${moves.newRows} new rows`,
  );
}
