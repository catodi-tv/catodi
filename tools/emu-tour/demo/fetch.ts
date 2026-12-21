// Fetches the demo library (sources.ts) into .local/demo-library and writes .artifacts/demo-library/CREDITS.md:
//   media/movies/<Name> (<year>) [tmdbid-<id>]/<Name> (<year>).<ext> PD: silent (excerpts h264, at most 1280 wide); CC: as published
//   media/shows/<Name> (<year>)/Season 01/…            a PD series, silent
//   media/music/<Artist>/<Album>/NN - <Title>.flac     retagged, with the album's cover.jpg
//   art/<slug>-poster.jpg, art/<slug>-backdrop.jpg     what the demo server serves instead of TMDB's images
// Files already there are kept. Media never goes into git.
//   bun tools/emu-tour/demo/fetch.ts
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import {
  ALBUMS,
  commonsPage,
  FILMS,
  type Film,
  LEFT_OUT,
  MUSOPEN_PAGE,
  musopenUrl,
  type Poster,
  SERIES,
} from "./sources.ts";

const root = resolve(import.meta.dir, "../../..");
export const DEMO_DIR = resolve(root, ".local/demo-library");
const PATH = [resolve(root, ".local/tools"), resolve(root, "../../.local/tools"), process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
if (!ffmpeg) throw new Error("no ffmpeg (.local/tools or PATH)");
const UA = { "user-agent": "catodi-demo-library/1 (one-off fetch of public-domain files)" };

/** The folder and file name of a film (no colon: "Sunrise - A Song of Two Humans (1927)"). */
export const filmName = (f: Film) => `${f.name.replaceAll(":", " -")} (${f.year})`;
/** The file's extension: an excerpt or a PD film is .mp4, a CC film keeps its published container. */
export const filmExt = (f: Film) =>
  f.cc ? (f.source.url.replace(/\.zip$/, "").match(/\.\w+$/)?.[0] ?? ".mp4") : ".mp4";
/** The folder carries the TMDB id: a year that differs from TMDB's (Sprite Fright) still finds the film. */
export const filmFile = (f: Film) =>
  join(DEMO_DIR, "media/movies", `${filmName(f)} [tmdbid-${f.tmdb}]`, `${filmName(f)}${filmExt(f)}`);

/** Async: ffmpeg reads through the proxy below, which runs on this process's event loop. */
async function run(args: string[]) {
  const p = Bun.spawn(["taskset", "-c", "16-19", ffmpeg as string, "-nostdin", "-v", "error", "-y", ...args], {
    stderr: "pipe",
  });
  if ((await p.exited) !== 0) throw new Error(`ffmpeg ${args.join(" ")}: ${(await p.stderr.text()).slice(-500)}`);
}
/** Writes `out` through a temp name, so a broken-off run leaves no half file that counts as done. */
function once(out: string, make: (tmp: string) => void | Promise<void>) {
  if (existsSync(out)) return;
  mkdirSync(dirname(out), { recursive: true });
  const tmp = out.replace(/(\.[^.]+)$/, ".part$1");
  return Promise.resolve(make(tmp)).then(() => renameSync(tmp, out));
}
/** Commons rate-limits bursts (429): waits its Retry-After (or 30 s), up to five times. */
async function download(url: string, out: string) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { headers: UA });
    if (r.ok) return void (await Bun.write(out, r));
    if (r.status !== 429 || i === 5) throw new Error(`${r.status} ${url}`);
    await Bun.sleep(1000 * (Number(r.headers.get("retry-after")) || 30));
  }
}

// The static ffmpeg cannot resolve host names (it crashes), so it reads the archive through this local proxy;
// ranges pass through, so an excerpt reads only its part of the film.
const proxy = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const range = req.headers.get("range");
    return fetch(decodeURIComponent(new URL(req.url).pathname.slice(1)), {
      headers: { ...UA, ...(range ? { range } : {}) },
    });
  },
});
const viaProxy = (url: string) => `http://127.0.0.1:${proxy.port}/${encodeURIComponent(url)}`;

/** A published file as is: a `.zip` is unpacked (it holds the one file). */
async function fetchWhole(url: string, out: string) {
  if (!url.endsWith(".zip")) return download(url, out);
  const zip = `${out}.zip`;
  await download(url, zip);
  const p = Bun.spawn(["unzip", "-p", zip], { stdout: Bun.file(out) });
  if ((await p.exited) !== 0) throw new Error(`unzip ${url}`);
  await Bun.file(zip).delete();
}
/** Video only, copied: a whole PD film or episode. */
const silentCopy = (url: string) => (tmp: string) =>
  run(["-i", viaProxy(url), "-map", "0:v:0", "-an", "-c:v", "copy", "-movflags", "+faststart", tmp]);
/** Backdrop (a 16:9 frame at `at` seconds) and poster (Commons, or a 2:3 frame) into art/. */
async function art(slug: string, video: string, at: number, poster: Poster | null, posterAt = at, crop?: string) {
  const dir = join(DEMO_DIR, "art");
  const frame = (at: number, vf: string) => (tmp: string) =>
    run(["-ss", String(at), "-i", video, "-frames:v", "1", "-vf", crop ? `crop=${crop},${vf}` : vf, "-q:v", "3", tmp]);
  await once(
    join(dir, `${slug}-backdrop.jpg`),
    frame(at, "scale=1920:1080:force_original_aspect_ratio=increase:flags=lanczos,crop=1920:1080"),
  );
  await once(join(dir, `${slug}-poster.jpg`), async (tmp) => {
    if (!poster) return frame(posterAt, "crop=ih*2/3:ih,scale=1000:-2:flags=lanczos")(tmp);
    const raw = `${tmp}.src`;
    await download(poster.url, raw);
    await run(["-i", raw, "-vf", "scale=-2:'min(1500,ih)'", "-q:v", "3", tmp]);
    await Bun.file(raw).delete();
  });
}

for (const f of FILMS) {
  const video = filmFile(f);
  await once(video, (tmp) => {
    if (f.cc) return fetchWhole(f.source.url, tmp);
    if (f.start === undefined) return silentCopy(f.source.url)(tmp);
    return run([
      ...["-ss", String(f.start), "-i", viaProxy(f.source.url), "-t", String(f.seconds), "-map", "0:v:0", "-an"],
      ...["-vf", "scale='min(1280,iw)':-2,setsar=1", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20"],
      ...["-pix_fmt", "yuv420p", "-movflags", "+faststart", "-metadata", `title=${f.name}`, tmp],
    ]);
  });
  if (f.uhd) await once(video.replace(/\.\w+$/, " - 2160p.mp4"), (tmp) => download(f.uhd as string, tmp));
  await art(f.slug, video, f.backdropAt, f.poster, f.posterAt, f.crop);
  console.log(`film ${filmName(f)}`);
}

for (const s of SERIES) {
  const name = `${s.name} (${s.year})`;
  const dir = join(DEMO_DIR, "media/shows", name, "Season 01");
  const files = s.episodes.map((e, i) =>
    join(dir, `${name} - S01E${String(i + 1).padStart(2, "0")} - ${e.title.replaceAll(/[:/]/g, " -")}.mp4`),
  );
  for (const [i, e] of s.episodes.entries()) await once(files[i] as string, silentCopy(e.url));
  await art(s.slug, files[0] as string, s.backdropAt, s.poster);
  console.log(`series ${name}`);
}

for (const a of ALBUMS) {
  const dir = join(DEMO_DIR, "media/music", a.folder);
  for (const t of a.tracks) {
    const out = join(dir, `${String(t.n).padStart(2, "0")} - ${t.title.replaceAll(/[:/]/g, " -")}.flac`);
    await once(out, async (tmp) => {
      const raw = `${tmp}.src.flac`;
      await download(musopenUrl(t.file), raw);
      const tags = {
        title: t.title,
        artist: a.artist,
        album_artist: a.artist,
        album: a.title,
        composer: a.artist,
        performer: a.performer,
        track: `${t.n}/${a.tracks.length}`,
        date: String(a.year),
        genre: "Classical",
      };
      await run([
        ...["-i", raw, "-map", "0:a", "-c", "copy", "-map_metadata", "-1"],
        ...Object.entries(tags).flatMap(([k, v]) => ["-metadata", `${k}=${v}`]),
        tmp,
      ]);
      await Bun.file(raw).delete();
    });
  }
  await once(join(dir, "cover.jpg"), async (tmp) => {
    const raw = `${tmp}.src`;
    await download(a.cover.url, raw);
    // A square from the top of the portrait (the face), 1000 px.
    await run([
      "-i",
      raw,
      "-vf",
      "crop=min(iw\\,ih):min(iw\\,ih):(iw-min(iw\\,ih))/2:0,scale=1000:1000",
      "-q:v",
      "3",
      tmp,
    ]);
    await Bun.file(raw).delete();
  });
  console.log(`album ${a.folder}`);
}
proxy.stop(true);

// CREDITS.md from the same data.
function posterCell(p: Poster | null, at: number) {
  return p
    ? `[${p.file.slice(5)}](${commonsPage(p.file)}) by ${p.author}; ${p.licence}`
    : `frame of the film at ${at} s`;
}
const md = [
  "# Demo library credits",
  "",
  "Generated by `bun tools/emu-tour/demo/fetch.ts` from `tools/emu-tour/demo/sources.ts`.",
  "",
  "**Rule for public-domain films.** Public domain in the US (published before 1931) and in Switzerland/EU: every",
  "principal director, screenwriter and composer of music written for the film died before 1956 (EU Term Directive",
  "Art. 2(2), 70 years after the last of them; Swiss law, URG Art. 30 Abs. 3, counts only the director). Underlying",
  "stories are listed too. Their files carry no audio track, so no modern score is used. Death years from Wikidata",
  "(P57, P58, P86, P570). Posters: Wikimedia Commons file pages with a US PD tag and PD in the source country (an",
  "unknown artist: anonymous, 70 years after publication in CH/EU). Faithful reproductions of 2D works carry no new",
  "right in CH (URG Art. 2 Abs. 3bis covers photographs of 3D objects only) or the EU (DSM Directive Art. 14).",
  "",
  "**Rule for Creative Commons films.** CC BY only (no NC, ND or SA on the film), kept whole and unchanged with their",
  "soundtrack, from the licensor's own servers; every place that shows them carries the credit line below.",
  "",
  "## Public-domain films",
  "",
  "| Film | Authors (died) | Source | Poster |",
  "|---|---|---|---|",
  ...FILMS.filter((f) => !f.cc).map((f) => {
    const who = f.authors.map((a) => `${a.name} (${a.role}, ${a.died})`).join("; ");
    const part = f.start === undefined ? "whole film" : `at ${f.start} s, ${f.seconds} s`;
    const src = `[${f.source.page.split("/").pop()}](${f.source.page}) \`${decodeURIComponent(f.source.url.split("/").pop() ?? "")}\` ${part}, video only; ${f.source.licence}`;
    return `| ${f.name} (${f.year}), TMDB ${f.tmdb} | ${who} | ${src} | ${posterCell(f.poster, f.posterAt ?? f.backdropAt)} |`;
  }),
  ...SERIES.map((s) => {
    const who = s.authors.map((a) => `${a.name} (${a.role}, ${a.died})`).join("; ");
    const src = `[${s.page.split("/").pop()}](${s.page}) ${s.episodes.length} episodes, video only; ${s.licence}`;
    return `| ${s.name} (${s.year}), series, TMDB TV ${s.tmdb} | ${who} | ${src} | ${posterCell(s.poster, s.backdropAt)} |`;
  }),
  "",
  "## Creative Commons films",
  "",
  "| Film | Credit line | Licence | Source | Poster |",
  "|---|---|---|---|---|",
  ...FILMS.filter((f) => f.cc).map((f) => {
    const cc = f.cc as NonNullable<Film["cc"]>;
    const who = f.authors.map((a) => `${a.name} (${a.role})`).join("; ");
    const src = `[${f.source.page.replace(/^https:\/\//, "")}](${f.source.page}) \`${f.source.url}\`${f.uhd ? ` and 2160p \`${f.uhd}\`` : ""}; ${f.source.licence}`;
    return `| ${f.name} (${f.year}), TMDB ${f.tmdb}; ${who} | ${cc.credit} | [${cc.licence}](${cc.deed}) | ${src} | ${posterCell(f.poster, f.posterAt ?? f.backdropAt)} |`;
  }),
  "",
  "Backdrops are frames of each file. Notes:",
  "",
  ...[...FILMS, ...SERIES].filter((f) => f.note).map((f) => `- ${f.name}: ${f.note}`),
  "",
  "## Left out",
  "",
  ...LEFT_OUT.map(([t, why]) => `- ${t}: ${why}`),
  "",
  "## Music",
  "",
  `All recordings from [Musopen's public-domain compilation](${MUSOPEN_PAGE}) on the Internet Archive.`,
  "Compositions: Grieg d. 1907, Bach d. 1750, Mozart d. 1791.",
  "",
  "| Album | Performer | Tracks | Licence | Cover |",
  "|---|---|---|---|---|",
  ...ALBUMS.map(
    (a) =>
      `| ${a.artist}: ${a.title} | ${a.performer} | ${a.tracks.map((t) => `${t.n}. ${t.title}`).join("; ")} | ${a.licence} | [${a.cover.file.slice(5)}](${commonsPage(a.cover.file)}) by ${a.cover.author}; ${a.cover.licence} |`,
  ),
  "",
  "## Metadata",
  "",
  "Titles, overviews, genres and cast names come from TMDB through the app (attribution: “This product uses the TMDB",
  "API but is not endorsed or certified by TMDB.”). No TMDB image is shown: the demo server serves only the files",
  "above and answers every other TMDB image with 404.",
  "",
].join("\n");
// The main checkout's .artifacts, also from a worktree.
const credits = resolve(root.replace(/\/\.worktrees\/[^/]+$/, ""), ".artifacts/demo-library/CREDITS.md");
mkdirSync(dirname(credits), { recursive: true });
writeFileSync(credits, md);
console.log(`credits ${credits}`);
