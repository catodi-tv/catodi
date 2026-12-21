// biome-ignore-all lint/suspicious/noExplicitAny: loose JSON from agent-browser
// The screenshot baseline and axe run (docs/design/ui-rules.md §9): every route of the app's web export at 390, 768,
// 1024, 1440 and TV 1920 px, with agent-browser. 390, 768 and 1920 get a touch browser, 1024 and 1440 a forced
// fine pointer (a headless Chromium reports a coarse one), so the shots show the dense layouts there.
//
//   bun tools/screenshots.ts <out dir> [--compare <baseline dir>]
//   bun tools/screenshots.ts <out dir> --design [Board ...]
//                          each board of docs/design/catodi/screens beside its route, at the board's size (W6.0)
//   DIST=apps/app/dist     the web export to serve (default)
//   CATODI_API=http://127.0.0.1:7787   where /api/* goes (default); a running `bun servers/catodi/main.ts`
//   WIDTHS="390 1440"      other widths
//
//   DESIGN="DeskFilm=/title/ti_1 PhoneFilm=/title/ti_1"   routes for boards that need an id (or other routes)
//
// /gallery (app/gallery.tsx) only renders in an export built with EXPO_PUBLIC_GALLERY=1.
// Exits 1 when axe reports a violation, a page scrolls sideways, or (with --compare) a shot differs from the baseline.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const routes: [name: string, path: string][] = [
  ["hello", "/"],
  ["not-found", "/no-such-page"],
  ["gallery", "/gallery"],
];

const DESIGN_DIR = resolve(import.meta.dir, "../docs/design/catodi");

/** The boards whose route needs no id; DESIGN adds the others. TV boards belong to apps/tv-web, not this app. */
export const boardRoutes: Record<string, string> = {
  Main: "/",
  PhoneHome: "/",
  DeskBrowse: "/browse/movie",
  PhoneBrowse: "/browse/movie",
  SearchDesk: "/search",
  SearchPhone: "/search",
  WishesDesk: "/requests",
  QueueDesk: "/requests/queue",
  ListsDesk: "/lists",
  SettingsDesk: "/settings",
  SettingsPhone: "/settings",
  AdminPeople: "/admin",
  AdminLibraries: "/admin/libraries",
  AdminHealth: "/admin/health",
  AdminPlayback: "/admin/playback",
  SetupDesk: "/setup",
  SignInDesk: "/sign-in",
  ConnectPhone: "/connect",
  JoinPhone: "/join",
  ApprovePhone: "/approve-tv",
  ProfilesDesk: "/profiles",
};

/** `Board=/path` pairs from the DESIGN variable over the default table. */
export function designRoutes(env: string | undefined, base = boardRoutes): Record<string, string> {
  const out = { ...base };
  for (const pair of env?.split(/\s+/).filter(Boolean) ?? []) {
    const [board, path] = pair.split("=");
    if (board && path?.startsWith("/")) out[board] = path;
  }
  return out;
}

/** A board's file for a path under /__board/: the boards load their stylesheets from paths of the design tool. */
export function boardFile(rest: string, design = DESIGN_DIR): string | null {
  const map: Record<string, string> = {
    "ds/catodi/tokens.css": "system/tokens.css",
    "ds/catodi/components/bundle.css": "system/components/bundle.css",
    "placeholder-art.css": "system/components/placeholder-art.css",
  };
  if (rest === "support.js") return join(import.meta.dir, "screenshots-board.js");
  if (map[rest]) return join(design, map[rest]);
  return /^[A-Za-z]+\.dc\.html$/.test(rest) ? join(design, "screens", rest) : null;
}

/** The side-by-side page: the route on the left, its board on the right, both at the board's size. */
export const comparePage = (path: string, board: string, w: number, h: number) =>
  `<!doctype html><html><body style="margin:0;display:flex;gap:24px;background:#3b3128">` +
  `<iframe title="route" src="${path}" width="${w}" height="${h}" style="border:0;background:#0b0908"></iframe>` +
  `<iframe title="board" src="/__board/${board}.dc.html" width="${w}" height="${h}" style="border:0"></iframe>` +
  `</body></html>`;
export const WIDTHS = [390, 768, 1024, 1440, 1920];
/** Widths shot with a mouse: dense layouts start at 1024 with a fine pointer (ui-rules §4); TV 1920 is not one. */
export const finePointer = (width: number) => width >= 1024 && width < 1920;
const fine = "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2";

/** One line per problem in an agent-browser `a11y --json` result plus the sideways overflow in px. */
export function problems(shot: string, a11y: any, sideways: number): string[] {
  const out = (a11y?.data?.violations ?? []).map(
    (v: any) => `${shot}: axe ${v.id} (${v.impact}) on ${v.nodeCount ?? v.nodes?.length ?? "?"} nodes`,
  );
  if (sideways > 0) out.push(`${shot}: scrolls sideways by ${sideways} px`);
  return out;
}

/** A static server for the export: files as they are, every other path gets index.html, /api/* goes to the API. */
export function serve(dist: string, api: string) {
  return Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.startsWith("/__board/")) {
        const file = boardFile(url.pathname.slice("/__board/".length));
        return file && existsSync(file)
          ? new Response(Bun.file(file))
          : new Response("no such board file", { status: 404 });
      }
      if (url.pathname === "/__design") {
        const q = url.searchParams;
        const html = comparePage(q.get("path") ?? "/", q.get("board") ?? "", Number(q.get("w")), Number(q.get("h")));
        return new Response(html, { headers: { "content-type": "text/html" } });
      }
      if (url.pathname.startsWith("/api/")) return fetch(api + url.pathname + url.search, req);
      const file = Bun.file(join(dist, url.pathname));
      return url.pathname !== "/" && (await file.exists())
        ? new Response(file)
        : new Response(Bun.file(join(dist, "index.html")));
    },
  });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const out = args[0];
  const ci = args.indexOf("--compare");
  const baseline = ci >= 0 ? args[ci + 1] : undefined;
  const design = args.includes("--design");
  if (!out || (ci >= 0 && !baseline)) {
    console.error("usage: bun tools/screenshots.ts <out dir> [--compare <baseline dir>] | --design [Board ...]");
    process.exit(2);
  }
  const dist = resolve(process.env.DIST ?? "apps/app/dist");
  if (!existsSync(join(dist, "index.html"))) {
    console.error(`no web export in ${dist}: run \`bun run export:web\` in apps/app first`);
    process.exit(2);
  }
  const widths = process.env.WIDTHS?.split(/\s+/).filter(Boolean).map(Number) ?? WIDTHS;
  const server = serve(dist, (process.env.CATODI_API ?? "http://127.0.0.1:7787").replace(/\/+$/, ""));
  const base = `http://127.0.0.1:${server.port}`;
  // Parallel runs must not share a browser.
  const tag = `shots-${process.pid}`;
  // Async: a spawnSync would block this process's own static server while the browser waits for it.
  const ab = async (session: string, ...cmd: string[]) =>
    new Response(
      Bun.spawn(["agent-browser", "--session", session, ...cmd], { stdout: "pipe", stderr: "ignore" }).stdout,
    ).text();

  mkdirSync(out, { recursive: true });
  if (design) {
    const canvas = JSON.parse(readFileSync(join(DESIGN_DIR, "screens/canvas.json"), "utf8")).boards as Record<
      string,
      { w: number; h: number }
    >;
    const table = designRoutes(process.env.DESIGN);
    const only = args.slice(args.indexOf("--design") + 1).filter((a) => !a.startsWith("--"));
    const boards = Object.keys(table).filter((b) => !only.length || only.includes(b));
    const missing = readdirSync(join(DESIGN_DIR, "screens"))
      .map((f) => f.replace(/\.dc\.html$/, ""))
      .filter((b) => b !== "canvas.json" && !table[b]);
    for (const board of boards) {
      const size = canvas[`${board}.dc.html`];
      if (!size) continue;
      const session = `${tag}-design`;
      await ab(session, "open", `${base}/`);
      await ab(session, "set", "viewport", String(size.w * 2 + 24), String(size.h));
      const q = new URLSearchParams({ path: table[board] as string, board, w: String(size.w), h: String(size.h) });
      await ab(session, "open", `${base}/__design?${q}`);
      await ab(session, "wait", "--load", "networkidle", "--timeout", "10000");
      await ab(session, "wait", "600");
      await ab(session, "screenshot", join(out, `design-${board}.png`));
      console.log(`design-${board}.png  ${table[board]}`);
    }
    await ab(`${tag}-design`, "close");
    server.stop(true);
    if (missing.length) console.log(`no route for: ${missing.join(", ")} (set DESIGN="Board=/path")`);
    process.exit(0);
  }
  const found: string[] = [];
  const changed: string[] = [];
  for (const width of widths) {
    const session = `${tag}-${finePointer(width) ? "mouse" : "touch"}`;
    await ab(session, ...(finePointer(width) ? ["--args", fine] : []), "open", `${base}/`);
    await ab(session, "set", "viewport", String(width), width === 1920 ? "1080" : "900");
    for (const [name, path] of routes) {
      const shot = `${name}-${width}.png`;
      await ab(session, "open", base + path);
      await ab(session, "wait", "--load", "networkidle", "--timeout", "10000");
      await ab(session, "wait", "400");
      await ab(session, "screenshot", "--full", join(out, shot));
      const a11y = JSON.parse((await ab(session, "a11y", "--json")) || "{}");
      const sideways =
        Number((await ab(session, "eval", "document.documentElement.scrollWidth - innerWidth")).trim()) || 0;
      found.push(...problems(shot, a11y, sideways));
      if (baseline) {
        const before = join(baseline, shot);
        if (!existsSync(before) || !readFileSync(before).equals(readFileSync(join(out, shot)))) changed.push(shot);
      }
      console.log(shot);
    }
  }
  for (const s of ["mouse", "touch"]) await ab(`${tag}-${s}`, "close");
  server.stop(true);
  writeFileSync(join(out, "axe.txt"), found.length ? `${found.join("\n")}\n` : "no violations\n");
  if (changed.length) console.error(`differs from the baseline: ${changed.join(", ")}`);
  if (found.length) console.error(found.join("\n"));
  process.exit(found.length || changed.length ? 1 : 0);
}
