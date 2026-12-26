// The design run: every board of docs/design/catodi/screens beside its route at the board's size,
// axe at four widths, and the design checks (design-checks.ts) on every route at 390, 1440 and 1920 (the TV boards
// in the TV app at 1920), the desktop heroes also at 110% and 125% browser zoom. A throwaway server
// (apps/app/e2e/serve.ts) with a same-host CPU worker, the fake TMDB behind a patched fetch with generated artwork
// (tools/fake-tmdb/art.ts: bright, busy, saturated and dark pictures), and generated fixtures (never real media):
// three films in a German library, one of them also in an Italian one, and a series in English and Italian. The web
// clients come from DIST and TV_DIST: point them at the built image's /app/web and /app/tv (`docker cp`).
//
//   bun tools/e2e/design.ts <out dir> [--strict] [Board or route ...]     (bun run e2e:design in tools/e2e)
//   DIST=apps/app/dist  TV_DIST=apps/tv-web/dist/web   the clients (defaults)
//   TOUR_SHOTS=<dir>   the local TV tour's shots (SHOTS of tools/tv-tour/tour.ts): a TV board the fixture cannot
//                      show here (a playback error, the screensaver) is paired with the tour's shot of it instead
// Names after the out dir limit the run to those boards and extra routes (e.g. `Main Gallery`). The Gallery route
// needs a client exported with EXPO_PUBLIC_GALLERY=1 (else /gallery sends people home).
//
// Writes `pair-<Board>.png` (route left, board right), `route-<Board>.png`, `board-<Board>.png`, `axe.txt`,
// `findings.json` and `findings.md` (a table per route, linking `check-<route>.jpg`, then the list of every shot).
// Each checked route is shot in every state the run opens: loaded (or after its step's dialog or menu), scrolled by a
// screen, the profile menu and the avatar's focus after Esc (`check-<route>-<state>.png`); the top bar's geometry is
// measured at 390, 768, 1024, 1440 and 1920, at the top and scrolled (header-geometry). Exits 1 when a board's route
// could not be reached or axe reports a violation; design findings fail the run only with --strict (report mode by
// default). Needs agent-browser with Chromium and ffmpeg 7 (.local/tools or PATH).
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { strings } from "@catodi/i18n";
import { browser } from "../../apps/app/e2e/browser.ts";
import { start } from "../../apps/app/e2e/serve.ts";
import { createArt } from "../fake-tmdb/art.ts";
import { boardFile } from "../screenshots.ts";
import {
  BAR_JS,
  type BarScan,
  backdropsOnly,
  backFindings,
  barFindings,
  boardFindings,
  CLICK_TRAP_JS,
  CLS_LIMIT,
  CONTENT_HEIGHT_JS,
  clickedJs,
  clsSum,
  contrastNeeded,
  controlsJs,
  countByCheck,
  EDGE_STEP,
  edgeBands,
  edgeTail,
  type Finding,
  findingsTable,
  type Geo,
  geoChange,
  geoJs,
  glassFindings,
  HAIRLINE,
  HEADER_JS,
  type HeaderScan,
  headerFindings,
  isBack,
  navFindings,
  type Picture,
  parseColor,
  repeatedTitle,
  SCROLL_SCREEN_JS,
  SCROLL_TOP_JS,
  SHIFTS_JS,
  SURVEY_JS,
  type Survey,
  scrollTextToJs,
  TAIL,
  TAIL_PX,
  textContrast,
  textTopJs,
  titleTwice,
  transparentText,
} from "./design-checks.ts";

const root = resolve(import.meta.dir, "../..");
const de = strings.de;
const DESIGN = join(root, "docs/design/catodi/screens");
export const AXE_WIDTHS = [390, 768, 1440, 1920];
/** The design checks' widths (with the height a window of that width has), and the zooms for the desktop heroes. */
export const CHECK_SIZES: [number, number][] = [
  [390, 844],
  [1440, 900],
  [1920, 1080],
];
/** The top bar's geometry also at the tablet widths (the bar alone, README breakpoints 768 and 1024). */
export const BAR_SIZES: [number, number][] = [
  [768, 1024],
  [1024, 768],
];
export const ZOOMS = [1.1, 1.25];
export const ZOOMED = ["Main", "DeskFilm", "DeskSeries"];
/** Hover and a fine pointer, so 1024 px and up show the dense layouts (ui-rules §4); a phone width stays a phone. */
const FINE = "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2";

export type Board = { w: number; h: number; page: string; title: string };
export const boards = (): Record<string, Board> =>
  Object.fromEntries(
    Object.entries(JSON.parse(readFileSync(join(DESIGN, "canvas.json"), "utf8")).boards as Record<string, Board>).map(
      ([file, b]) => [file.replace(/\.dc\.html$/, ""), b],
    ),
  );

/**
 * Where each board is shot. `who`: Anna signed in (desktop shell), a browser with no account, or the TV. `checked:
 * false`: the board shows another part of a route another board's plan already checks (no second check run).
 */
export type Plan = { who: "anna" | "guest" | "tv"; path: string; step?: string; checked?: false };
/**
 * Every board with its route; `:film`, `:series`, `:episode`, `:person`, `:invite` and `:share` are filled in by the run. `step`
 * names a step after the page loads (see `steps`). Boards the run cannot reach are in `notDriven` with the reason.
 */
export const plans: Record<string, Plan> = {
  SetupDesk: { who: "guest", path: "/setup#code=:code", step: "setup2" },
  Main: { who: "anna", path: "/" },
  PhoneHome: { who: "anna", path: "/" },
  // The lower half of the phone's Home, scrolled to where the board has its first section head.
  PhoneHomeMore: { who: "anna", path: "/", step: "homeMore", checked: false },
  DeskBrowse: { who: "anna", path: "/browse/movie" },
  // The Filter panel open with unwatched, two decades and 4K on (W14.5).
  DeskFilters: { who: "anna", path: "/browse/movie", step: "filters" },
  DeskNew: { who: "anna", path: "/discover" },
  SettingsHome: { who: "anna", path: "/settings/home" },
  PhoneBrowse: { who: "anna", path: "/browse/movie" },
  DeskFilm: { who: "anna", path: "/title/:film" },
  // The film's page scrolled past its hero: the sticky title bar.
  DeskFilmSticky: { who: "anna", path: "/title/:film", step: "sticky" },
  PhoneFilm: { who: "anna", path: "/title/:film" },
  DeskSeries: { who: "anna", path: "/title/:series" },
  // A TMDB collection of two films with a third the library lacks, the film page at 1024 and a season that is not out.
  DeskCollection: { who: "anna", path: "/collections/:godfather" },
  DeskFilm1024: { who: "anna", path: "/title/:film" },
  DeskSeasonEmpty: { who: "anna", path: "/title/:series", step: "emptySeason" },
  PhoneSeries: { who: "anna", path: "/title/:series" },
  DeskPlayer: { who: "anna", path: "/play/:episode", step: "sound" },
  PhonePlayer: { who: "anna", path: "/play/:episode" },
  // W14.1: the Mehr menu open, the keyboard peek on the bar (→ on the focused scrubber), the card at the credits.
  DeskPlayerMore: { who: "anna", path: "/play/:episode", step: "more" },
  DeskPlayerScrub: { who: "anna", path: "/play/:episode", step: "scrub" },
  DeskPlayerEnd: { who: "anna", path: "/play/:episode", step: "end" },
  PhonePlayerTall: { who: "anna", path: "/play/:episode" },
  SearchDesk: { who: "anna", path: "/search", step: "search" },
  // The film's first cast member; the quick search opened with `/` over Home.
  DeskPerson: { who: "anna", path: "/person/:person" },
  PhonePerson: { who: "anna", path: "/person/:person" },
  DeskQuick: { who: "anna", path: "/", step: "quick" },
  SearchPhone: { who: "anna", path: "/search" },
  WishesDesk: { who: "anna", path: "/requests" },
  QueueDesk: { who: "anna", path: "/requests/queue" },
  ListsDesk: { who: "anna", path: "/lists" },
  SharePhone: { who: "anna", path: "/title/:film", step: "share" },
  GuestDesk: { who: "guest", path: ":share" },
  SettingsDesk: { who: "anna", path: "/settings" },
  SettingsPhone: { who: "anna", path: "/settings", step: "menu" },
  // W14.2 builds the skip, next-episode and still-watching rows; the board's subtitle-style rows were left out.
  SettingsPlayback: { who: "anna", path: "/settings/playback" },
  AdminPeople: { who: "anna", path: "/admin" },
  AdminLibraries: { who: "anna", path: "/admin/libraries" },
  AdminHealth: { who: "anna", path: "/admin/health" },
  AdminPlayback: { who: "anna", path: "/admin/playback" },
  StatesDesk: { who: "anna", path: "/no-such-page" },
  SignInDesk: { who: "guest", path: "/sign-in" },
  JoinPhone: { who: "guest", path: ":invite", step: "join" },
  ApprovePhone: { who: "anna", path: "/approve-tv" },
  ProfilesDesk: { who: "anna", path: "/profiles", step: "pin" },
  TvSignIn: { who: "tv", path: "code" },
  TvProfiles: { who: "tv", path: "profiles" },
  TvPin: { who: "tv", path: "profiles", step: "pin" },
  TvHome: { who: "tv", path: "home" },
  TvHomeRows: { who: "tv", path: "home", step: "rows" },
  TvHomeGenre: { who: "tv", path: "home", step: "genre" },
  TvHomeBox: { who: "tv", path: "home", step: "box" },
  TvBrowse: { who: "tv", path: "movies" },
  TvFilm: { who: "tv", path: ":film" },
  // One Down press below the film's first screen: cast and the collection.
  TvFilmMore: { who: "tv", path: ":film", step: "more" },
  TvPerson: { who: "tv", path: ":film", step: "cast" },
  TvSeries: { who: "tv", path: ":series" },
  TvPlayerBar: { who: "tv", path: ":matrix", step: "bar" },
  // The bar's scrubber with a preview moved right, and the hidden bar after one Left press.
  TvSeek: { who: "tv", path: ":matrix", step: "seek" },
  TvSeekHint: { who: "tv", path: ":matrix", step: "seekHint" },
  TvAudio: { who: "tv", path: ":matrix", step: "audio" },
  TvSubs: { who: "tv", path: ":matrix", step: "subtitles" },
  TvError: { who: "tv", path: "tour", step: "play-error" },
  TvMyList: { who: "tv", path: "mylist", step: "options" },
  TvCollections: { who: "tv", path: "collections" },
  TvCollection: { who: "tv", path: "collections", step: "open" },
  TvSearch: { who: "tv", path: "search" },
  TvSettings: { who: "tv", path: "avatar", step: "settings" },
  TvSignOut: { who: "tv", path: "avatar", step: "signout" },
  TvLeave: { who: "tv", path: "home", step: "back" },
  TvStates: { who: "tv", path: "tour", step: "screensaver" },
};
/**
 * The local TV tour's step (tools/tv-tour/tour.ts) that shows each TV board: its shot stands in, beside the board,
 * where the run cannot show the screen with its fixture (a playback error, the screensaver after 3 idle minutes).
 */
export const TOUR_STEPS: Record<string, string> = {
  TvSignIn: "sign-in",
  TvProfiles: "profiles",
  TvPin: "pin",
  TvHome: "home",
  TvHomeRows: "home-rows",
  TvHomeGenre: "home-genre",
  TvHomeBox: "home-box",
  TvBrowse: "movies",
  TvFilm: "film",
  TvFilmMore: "film-more",
  TvPerson: "person",
  TvSeries: "series-page",
  TvPlayerBar: "player",
  TvSeek: "player",
  TvSeekHint: "player",
  TvAudio: "audio-menu",
  TvSubs: "subtitle-menu",
  TvError: "play-error",
  TvMyList: "options",
  TvCollections: "collections",
  TvCollection: "collection",
  TvSearch: "search",
  TvSettings: "settings",
  TvSignOut: "sign-out",
  TvLeave: "exit",
  TvStates: "screensaver",
};
/** Routes with no board of their own that the checks also walk: the other fixture titles, each with its own art. */
export const extraRoutes: Record<string, Plan> = {
  // Every ui-core component and state with sample bright and busy artwork (apps/app/app/gallery.tsx).
  Gallery: { who: "anna", path: "/gallery" },
  "Film (busy backdrop)": { who: "anna", path: "/title/:matrix" },
  "Film (dark backdrop)": { who: "anna", path: "/title/:intouchables" },
  Collections: { who: "anna", path: "/collections" },
  Collection: { who: "anna", path: "/collections/:collection" },
  "My list": { who: "anna", path: "/lists/:watchlist" },
  "Admin workers": { who: "anna", path: "/admin/workers" },
};
export const notDriven: Record<string, string> = {
  PhoneResume: "no longer built: playback starts at the resume point without asking (owner, 26 Dec 2026)",
  TvResume: "no longer built: playback starts at the resume point without asking (owner, 26 Dec 2026)",
  TvStillWatching:
    "built in W14.3, but it asks only after the account's number of episodes ended without a key (default 3): tv-web's e2e fake shows it (apps/tv-web/e2e-screens.ts, shot 5e-still)",
  ConnectPhone: "native only: the web app is served by its server and renders nothing at /connect",
  AccountConsentDesk: "account screen board of the designer, not built yet: the design run has no plan for it",
  AccountConsentPhone: "account screen board of the designer, not built yet: the design run has no plan for it",
  AgentApprovalDesk: "account screen board of the designer, not built yet: the design run has no plan for it",
  AgentApprovalPhone: "account screen board of the designer, not built yet: the design run has no plan for it",
  AccountRecoverPhone: "account screen board of the designer, not built yet: the design run has no plan for it",
  TvPlayer: "the next-episode card needs an episode played to its end on the TV; the app's player.ts covers the card",
};

/** Scrolls the page's scrolling box (or the document) 760px down. */
export const STICKY_JS = `(() => { const sc = [...document.querySelectorAll("body *")].find((e) => e.scrollHeight > e.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) || document.scrollingElement; sc.scrollTop = 760; return sc.scrollTop; })()`;

/** The page that shows two shots side by side, each at the board's size. */
export const pairPage = (route: string, board: string, w: number, h: number) =>
  `<!doctype html><html><body style="margin:0;display:flex;gap:24px;background:#3b3128">` +
  `<img alt="route" src="${route}" width="${w}" height="${h}"><img alt="board" src="${board}" width="${w}" height="${h}">` +
  `</body></html>`;

if (import.meta.main) {
  const out = resolve(process.argv[2] ?? ".shots/design");
  const strict = process.argv.includes("--strict");
  const only = process.argv.slice(3).filter((a) => a !== "--strict");
  const PATH = [resolve(root, ".local/tools"), resolve(root, "../../.local/tools"), process.env.PATH].join(delimiter);
  const ffmpeg = Bun.which("ffmpeg", { PATH });
  if (!ffmpeg) {
    console.log("skipped: no ffmpeg");
    process.exit(0);
  }
  const dist = resolve(process.env.DIST ?? join(root, "apps/app/dist"));
  const tvDist = resolve(process.env.TV_DIST ?? join(root, "apps/tv-web/dist/web"));
  for (const d of [dist, tvDist])
    if (!existsSync(join(d, "index.html"))) throw new Error(`no client build in ${d}: export the app, build tv-web`);
  mkdirSync(out, { recursive: true });

  // --- Fakes: TMDB through fetch (the server runs in this process) -----------------------------------------------
  const { createFakeTmdb, FAKE_TMDB_TOKEN, MOVIES } = await import(join(root, "tools/fake-tmdb/index.ts"));
  // A hard case on purpose: a German name that only repeats the original title with its year, as catalogue data
  // sometimes has; the page must not show the title twice (the repeated-title check).
  const matrixText = (MOVIES as { id: number; text: Record<string, { name: string }> }[]).find(
    (m) => m.id === 603,
  )?.text;
  if (matrixText) matrixText.de = { name: "The Matrix (1999)" };
  // The Godfather's cast as a real title page has it: 14 people, every other one with a photo (the cast row, its
  // initials and "Alle 14 zeigen").
  const godfather = (
    MOVIES as { id: number; cast: { id: number; name: string; character: string; photo?: string }[] }[]
  ).find((m) => m.id === 238);
  if (godfather)
    godfather.cast = [
      "Marlon Brando",
      "Al Pacino",
      "James Caan",
      "Richard Castellano",
      "Robert Duvall",
      "Sterling Hayden",
      "John Marley",
      "Richard Conte",
      "Al Lettieri",
      "Diane Keaton",
      "Abe Vigoda",
      "Talia Shire",
      "Gianni Russo",
      "John Cazale",
    ].map((name, i) => ({
      id: 9000 + i,
      name,
      character: `Rolle ${i + 1}`,
      ...(i % 2 ? {} : { photo: `/face-${i}.jpg` }),
    }));
  // The Godfather's sequel in the same TMDB collection: a box set of two on Home and the film's page.
  (MOVIES as unknown[]).push({
    id: 240,
    title: "The Godfather Part II",
    original: "The Godfather Part II",
    originalLanguage: "en",
    date: "1974-12-20",
    runtime: 202,
    genres: [18, 80],
    popularity: 80,
    imdb: "tt0071562",
    text: {
      en: { name: "The Godfather Part II" },
      de: { name: "Der Pate – Teil II", overview: "Michael führt die Familie." },
    },
    ratings: { DE: "16" },
    posters: [{ path: "/gf2.jpg", lang: null, w: 1000, h: 1500 }],
    backdrops: [{ path: "/gf2-bd.jpg", lang: null, w: 1920, h: 1080 }],
    cast: [],
    collection: { id: 230, name: "The Godfather Collection" },
  });
  // Generated films with a backdrop, an age rating and an IMDb rating (seeded below): enough that every Home slot past
  // the hero and Weiterschauen fills, since each title shows once (Neu hinzugefügt takes 20, then Für heute Abend,
  // then the top 10). Names no board uses, so the board checks do not pair them with the boards' own cards.
  const EXTRA = [
    "Aster",
    "Birkenweg",
    "Coldwater",
    "Drift",
    "Eisvogel",
    "Fjordlicht",
    "Granit",
    "Holunder",
    "Inselzeit",
    "Jade",
    "Kranich",
    "Lichtung",
    "Mistral",
    "Nordwand",
    "Ostwind",
    "Pappelallee",
    "Quarz",
    "Regenpfeifer",
    "Sandbank",
    "Tiefsee",
    "Uferweg",
    "Vogelzug",
    "Wellenbrecher",
    "Xenon",
    "Yarrow",
    "Zinnober",
    "Achat",
    "Basalt",
  ].map((title, i) => ({
    id: 90_000 + i,
    title,
    year: 2000 + i,
    imdb: `tt90${String(i).padStart(5, "0")}`,
    rating: 6 + (i % 25) / 10,
  }));
  for (const f of EXTRA)
    (MOVIES as unknown[]).push({
      id: f.id,
      title: f.title,
      original: f.title,
      originalLanguage: "de",
      date: `${f.year}-05-01`,
      runtime: 90 + (f.id % 40),
      genres: [[18], [53], [35], [28, 12]][f.id % 4],
      popularity: 40,
      imdb: f.imdb,
      text: { en: { name: f.title }, de: { name: f.title, overview: `${f.title}: ein Film aus ${f.year}.` } },
      ratings: { DE: ["0", "6", "12", "16"][f.id % 4] },
      posters: [{ path: `/p${f.id}.jpg`, lang: null, w: 1000, h: 1500 }],
      backdrops: [{ path: `/b${f.id}.jpg`, lang: null, w: 1920, h: 1080 }],
      cast: [],
    });
  const tmdb = createFakeTmdb();
  const art = createArt(ffmpeg);
  const realFetch = globalThis.fetch;
  globalThis.fetch = Object.assign((input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const host = new URL(req.url).hostname;
    if (host === "image.tmdb.org") return Promise.resolve(art.handle(req));
    return host === "api.themoviedb.org" ? tmdb.handle(req) : realFetch(req);
  }, realFetch) as typeof fetch;
  process.env.CATODI_TMDB_TOKEN = FAKE_TMDB_TOKEN;

  // --- Fixtures ----------------------------------------------------------------------------------------------------
  type Fixture = {
    path: string;
    video: "h264";
    seconds: number;
    audio: { lang?: string; codec: "aac"; channels: 2; hz: number }[];
    subs: { lang: string; kind: "srt" | "pgs"; forced?: boolean }[];
  };
  const { fixtureArgs } = (await import(join(root, "tools/fixtures/generate.ts"))) as {
    fixtureArgs: (f: Fixture, out: string, work: string) => string[];
  };
  const fx = (path: string, lang: string, seconds = 4): Fixture => ({
    path,
    video: "h264",
    seconds,
    audio: [{ lang, codec: "aac", channels: 2, hz: 440 }],
    subs: lang === "ger" && path.endsWith(".mkv") ? [{ lang: "eng", kind: "srt" }] : [],
  });
  const FIXTURES = [
    fx("filme-de/The Godfather (1972)/The Godfather (1972).mkv", "ger", 30),
    fx("filme-de/The Godfather Part II (1974)/The Godfather Part II (1974).mp4", "ger"),
    // Long enough for a real resume point (60 s or more, under the 90 % that counts as watched).
    fx("filme-de/The Matrix (1999)/The Matrix (1999).mp4", "ger", 120),
    fx("filme-de/The Intouchables (2011)/The Intouchables (2011).mp4", "ger"),
    ...EXTRA.map((f) => fx(`filme-de/${f.title} (${f.year})/${f.title} (${f.year}).mp4`, "ger")),
    fx("film-it/The Godfather (1972)/The Godfather (1972).mp4", "ita"),
    // S01E02 long enough for a started episode (the series' next-up with its progress line).
    ...[1, 2, 3].map((e) => fx(`shows-en/Friends/Season 01/Friends - S01E0${e}.mp4`, "eng", e === 2 ? 120 : 30)),
    fx("serie-it/Friends/Season 01/Friends - S01E01.mp4", "ita"),
  ];
  const media = mkdtempSync(join(tmpdir(), "catodi-design-media-"));
  for (const f of FIXTURES) {
    const work = mkdtempSync(join(tmpdir(), "catodi-design-work-"));
    mkdirSync(dirname(join(media, f.path)), { recursive: true });
    const run = Bun.spawnSync(
      [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...fixtureArgs(f, media, work)],
      {
        env: { ...process.env, PATH },
      },
    );
    rmSync(work, { recursive: true, force: true });
    if (run.exitCode !== 0) throw new Error(`ffmpeg failed for ${f.path}: ${run.stderr.toString()}`);
  }

  // --- The run -----------------------------------------------------------------------------------------------------
  const server = await start({ dist, media, worker: true });
  const app = server.url;
  // The design origin: the boards, the pair pages, the shots and tv-web (which finds the server by its stored address).
  const design = Bun.serve({
    port: 0,
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname.startsWith("/__board/")) {
        const file = boardFile(u.pathname.slice("/__board/".length));
        return file && existsSync(file) ? new Response(Bun.file(file)) : new Response("", { status: 404 });
      }
      if (u.pathname.startsWith("/__shot/")) return new Response(Bun.file(join(out, u.pathname.slice(8))));
      if (u.pathname === "/__pair") {
        const q = u.searchParams;
        const html = pairPage(`/__shot/${q.get("a")}`, `/__shot/${q.get("b")}`, Number(q.get("w")), Number(q.get("h")));
        return new Response(html, { headers: { "content-type": "text/html" } });
      }
      if (u.pathname.startsWith("/tv/")) {
        const file = Bun.file(join(tvDist, u.pathname.slice(4) || "index.html"));
        return (await file.exists()) ? new Response(file) : new Response(Bun.file(join(tvDist, "index.html")));
      }
      return new Response("", { status: 404 });
    },
  });
  const here = `http://127.0.0.1:${design.port}`;
  const tag = `w613-design-${process.pid}`;
  const { ab, see, press, menu, type, js, fetchJson, problems } = browser(tag, out);
  const findings: Finding[] = [];
  const work = mkdtempSync(join(tmpdir(), "catodi-design-checks-"));

  const sizeName = (w: number, zoom: number) => `@${w}${zoom === 1 ? "" : ` ${Math.round(zoom * 100)}%`}`;
  const failed: string[] = [];
  const all = boards();
  // The steps after a page has loaded, by name (filled in once the run knows its names and ids).
  const steps: Record<string, (who: string) => Promise<unknown>> = {
    setup2: (who) => press(who, de.continue).then(() => see(who, de.yourName)),
  };
  const want = (b: string) => !only.length || only.includes(b);
  const opened = new Set<string>();
  const open = async (who: string, url: string) => {
    if (!opened.has(who) && who !== "tv") {
      opened.add(who);
      // The signed-out pages follow the browser's language: German, as the boards are.
      return ab(who, "--args", who === "guest" ? `${FINE},--lang=de-DE,--accept-lang=de-DE` : FINE, "open", url);
    }
    return ab(who, "open", url);
  };
  const settle = async (who: string) => {
    await ab(who, "wait", "--load", "networkidle", "--timeout", "10000").catch(() => "");
    await ab(who, "wait", "800");
  };
  const { audit, visit, barVisit, shots } = checker({ tag, out, work, ffmpeg, findings, ab, js, open, settle, steps });

  /** The route as it is now, the board, and the pair, at the board's size. */
  async function shoot(who: string, board: string) {
    const b = all[board] as Board;
    await ab(who, "set", "viewport", String(b.w), String(b.h));
    await ab(who, "wait", "600");
    await ab(who, "screenshot", join(out, `route-${board}.png`));
    const route = (await js(who, SURVEY_JS)) as Survey;
    await pair(board, `route-${board}.png`, route);
    console.log(`✓ ${board}`);
  }

  /** The board beside a route shot in `out`; with the route's survey, its labels against the board's. */
  async function pair(board: string, routeFile: string, route?: Survey) {
    const b = all[board] as Board;
    await ab("boards", "set", "viewport", String(b.w), String(b.h));
    await ab("boards", "open", `${here}/__board/${board}.dc.html`);
    await settle("boards");
    await ab("boards", "screenshot", join(out, `board-${board}.png`));
    // The route against its board, both at the board's size: its labels there, in the same place and size.
    if (route) findings.push(...boardFindings(board, route.texts, ((await js("boards", SURVEY_JS)) as Survey).texts));
    await ab("boards", "set", "viewport", String(b.w * 2 + 24), String(b.h));
    const q = new URLSearchParams({ a: routeFile, b: `board-${board}.png`, w: `${b.w}`, h: `${b.h}` });
    await ab("boards", "open", `${here}/__pair?${q}`);
    await settle("boards");
    await ab("boards", "screenshot", join(out, `pair-${board}.png`));
  }

  try {
    await ab("boards", "open", `${here}/__board/Main.dc.html`);
    // 1. Before anyone exists: setup, as the setup link opens it.
    if (want("SetupDesk")) {
      await open("guest", `${app}/setup#code=${server.setupCode}`);
      await see("guest", de.setupCode);
      await steps.setup2?.("guest");
      await shoot("guest", "SetupDesk");
      for (const [w, h] of CHECK_SIZES) {
        const route = `SetupDesk ${sizeName(w, 1)}`;
        await visit("guest", route, `${app}/setup#code=${server.setupCode}`, "setup2", w, h).catch((e) => {
          failed.push(`${route}: ${(e as Error).message}`);
          console.error(`✗ ${route}: ${(e as Error).message}`);
        });
      }
    }

    // 2. Anna sets up the server; the libraries are scanned and probed.
    await open("anna", `${app}/setup`);
    const setup = await fetchJson("anna", "POST", "/api/v1/setup", {
      code: server.setupCode,
      name: "Anna",
      password: "a good password",
      language: "de",
      libraries: [
        { name: "Filme", language: "de", paths: ["filme-de"] },
        { name: "Film", language: "it", paths: ["film-it"] },
        { name: "Shows", language: "en", paths: ["shows-en"] },
        { name: "Serie", language: "it", paths: ["serie-it"] },
      ],
      device: { name: "Design run", platform: "web", appVersion: "0.0.1" },
    });
    if (!setup?.me) throw new Error(`setup failed: ${JSON.stringify(setup)}`);
    for (const end = Date.now() + 180_000; ; await Bun.sleep(1000)) {
      const libs: { items: { id: string }[] } = await fetchJson("anna", "GET", "/api/v1/libraries");
      const scans: { state: string }[] = await Promise.all(
        libs.items.map((l) => fetchJson("anna", "GET", `/api/v1/libraries/${l.id}/scan`)),
      );
      const jobs: { items: { kind: string; state: string }[] } = await fetchJson(
        "anna",
        "GET",
        "/api/v1/jobs?limit=200",
      );
      const busy = jobs.items.some(
        (j) =>
          ["files.scan", "video.place", "catalog.refresh", "transcode.probe"].includes(j.kind) &&
          ["queued", "running"].includes(j.state),
      );
      const titles: { items: unknown[] } = await fetchJson("anna", "GET", "/api/v1/titles");
      if (titles.items.length >= 5 && scans.every((s) => s.state === "done") && !busy) break;
      if (Date.now() > end) throw new Error("the scans did not finish");
    }
    type Card = { id: string; name: string };
    const cards = async (kind: string) =>
      ((await fetchJson("anna", "GET", `/api/v1/screens/browse?kind=${kind}&lang=de,it,en`)) as { items: Card[] })
        .items;
    const titleOf = (list: Card[], name: string) => {
      const c = list.find((x) => x.name === name) ?? list.find((x) => x.name.includes(name));
      if (!c) throw new Error(`no ${name} in ${JSON.stringify(list.map((x) => x.name))}`);
      return c.id;
    };
    const movies = await cards("movie");
    const film = titleOf(movies, "Der Pate");
    const matrix = titleOf(movies, "Matrix");
    const series = titleOf(await cards("series"), "Friends");
    type Copy = { id: string; itemId: string; versions: { id: string }[] };
    const filmScreen = (await fetchJson("anna", "GET", `/api/v1/screens/title/${film}`)) as {
      copies: Copy[];
      title: { cast: { id: string }[] };
    };
    const person = filmScreen.title.cast[0]?.id ?? "pe_none";
    const seriesScreen = (await fetchJson("anna", "GET", `/api/v1/screens/title/${series}`)) as {
      season: { items: { id: string; number: number | null }[] };
    };
    const episode = seriesScreen.season.items[0]?.id as string;
    // A started episode: the series pages show next-up with its progress line under the three-line overview, the TV's
    // tallest first screen.
    const started = seriesScreen.season.items.find((it) => it.number === 2)?.id as string;
    const startedCopy = ((await fetchJson("anna", "GET", `/api/v1/items/${started}/copies`)) as { items: Copy[] })
      .items[0] as Copy;
    const startedState = (await fetchJson("anna", "PUT", `/api/v1/me/play-states/${started}`, {
      positionMs: 70_000,
      versionId: startedCopy?.versions[0]?.id,
    })) as { positionMs?: number };
    if (!startedState?.positionMs) throw new Error(`no started episode: ${JSON.stringify(startedState)}`);
    // A resume point on The Matrix: Continue watching on Home, where its player starts.
    const matrixCopy = ((await fetchJson("anna", "GET", `/api/v1/screens/title/${matrix}`)) as { copies: Copy[] })
      .copies[0] as Copy;
    const resume = matrixCopy.itemId;
    await fetchJson("anna", "PUT", `/api/v1/me/play-states/${resume}`, {
      positionMs: 70_000,
      versionId: matrixCopy.versions[0]?.id,
    });
    const copy = filmScreen.copies[0] as Copy;
    const share = (await fetchJson("anna", "POST", "/api/v1/share-links", {
      itemId: copy.itemId,
      copyId: copy.id,
      days: 7,
      singleUse: false,
    })) as { url: string };
    const invite = ((await fetchJson("anna", "POST", "/api/v1/invites", {})) as { link: { url: string } }).link;
    await fetchJson("anna", "POST", "/api/v1/profiles", { name: "Kinder", kidsMaxAge: 10 });
    await fetchJson("anna", "POST", "/api/v1/profiles", { name: "Giulia", pin: "2468" });
    const intouchables = titleOf(movies, "Freunde");
    // The TMDB collection of the two Godfather films (the fake TMDB also lists a third the library lacks).
    const godfather = (
      (await fetchJson("anna", "GET", "/api/v1/collections")) as { items: { id: string; source: string }[] }
    ).items.find((c) => c.source === "tmdb")?.id as string;
    // A collection of two, so the film's page shows its collection link and box set.
    const col = (await fetchJson("anna", "POST", "/api/v1/collections", { name: "Abendkino" })) as { id: string };
    for (const ti of [film, matrix])
      await fetchJson("anna", "POST", `/api/v1/collections/${col.id}/titles`, { titleId: ti });
    // What no route writes here: IMDb ratings (Home's top 10) and one of Anna's requests that arrived today (the
    // arrivals panel), seeded into this run's schema as household.ts seeds its ratings.
    const pg = new Bun.SQL(server.database, { max: 1 });
    for (const [imdb, value, votes] of [
      ["tt0068646", 9.2, 2_100_000],
      ["tt0071562", 9.0, 1_400_000],
      ["tt0133093", 8.7, 2_200_000],
      ["tt1675434", 8.5, 950_000],
      ["tt0108778", 8.9, 1_100_000],
      ...EXTRA.map((f) => [f.imdb, f.rating, 10_000] as const),
    ] as const)
      await pg`INSERT INTO rating (imdb_id, value, votes, updated_at) VALUES (${imdb}, ${value}, ${votes}, now())
        ON CONFLICT (imdb_id) DO UPDATE SET value = excluded.value, votes = excluded.votes`;
    await pg`INSERT INTO request (id, person_id, subject, alt, kind, language, name, year, title_id, status, created_at, updated_at, available_at)
      VALUES ('rq_design01', ${setup.me.person.id}, 'tmdb:movie:77338', '[]'::jsonb, 'movie', 'de', 'Ziemlich beste Freunde', 2011, ${intouchables}, 'available', now(), now(), now())`;
    await pg.close();
    // My list with two titles: ListsDesk and the list's own page show cards.
    const watchlist = (
      (await fetchJson("anna", "GET", "/api/v1/me/lists")) as { items: { id: string; kind: string }[] }
    ).items.find((l) => l.kind === "watchlist")?.id as string;
    for (const ref of [matrix, series])
      await fetchJson("anna", "POST", `/api/v1/me/lists/${watchlist}/entries`, { ref });
    console.log(`✓ set up: film ${film}, series ${series}, a resume point, a share link and an invite`);
    const fill = (path: string) =>
      path
        .replace(":film", film)
        .replace(":matrix", matrix)
        .replace(":intouchables", intouchables)
        .replace(":series", series)
        .replace(":episode", episode)
        .replace(":person", person)
        .replace(":share", share.url ?? "")
        .replace(":godfather", godfather)
        .replace(":collection", col.id)
        .replace(":watchlist", watchlist)
        .replace(":invite", invite.url ?? "");

    // HOLD=<file>: write where the set-up server and its pages are and wait, so another browser (the GPU one of the
    // look rule) can look at them; stop with Ctrl-C.
    if (process.env.HOLD) {
      const urls = Object.fromEntries(
        Object.entries(plans)
          .filter(([, p]) => p.who === "anna")
          .map(([b, p]) => [b, fill(p.path)]),
      );
      writeFileSync(process.env.HOLD, JSON.stringify({ app, urls }, null, 2));
      console.log(`holding: ${process.env.HOLD}`);
      await new Promise(() => {});
    }

    Object.assign(steps, {
      sound: (who: string) => ab(who, "find", "role", "button", "click", "--name", de.playerAudio).catch(() => ""),
      more: (who: string) => ab(who, "find", "role", "button", "click", "--name", de.playerMoreMenu).catch(() => ""),
      scrub: async (who: string) => {
        await ab(who, "find", "role", "slider", "focus", "--name", de.playerPosition).catch(() => "");
        await ab(who, "press", "ArrowRight").catch(() => "");
      },
      // The last seconds of the episode: the up-next card when the series has a next one.
      end: async (who: string) => {
        await js(
          who,
          `(() => { const v = document.querySelector("video"); if (v) v.currentTime = Math.max(0, v.duration - 20); return true; })()`,
        );
        await ab(who, "wait", "1500");
      },
      search: (who: string) =>
        ab(who, "fill", `input[aria-label="${de.searchLabel}"]`, "Matrix").then(() => ab(who, "wait", "1500")),
      share: (who: string) => press(who, de.shareTitle),
      // DeskFilters: the panel at its button, then unwatched, the 2010er and 2000er and 4K.
      filters: async (who: string) => {
        await press(who, de.browseFilter);
        for (const name of [de.filterSeenUnwatched, "2010er", "2000er", de.filterPicture4k])
          await ab(who, "find", "role", "button", "click", "--name", name).catch(() => "");
        await ab(who, "wait", "600");
      },
      // DeskFilmSticky: the page's scroller 760px down, where the board's sticky bar shows.
      sticky: async (who: string) => {
        await js(who, STICKY_JS);
        await ab(who, "wait", "600");
      },
      // DeskQuick: `/` opens the palette over Home (desktop web only: below 768 there is none to open).
      quick: async (who: string) => {
        if (Number(await js(who, "innerWidth")) < 768) return;
        await ab(who, "press", "/");
        await ab(who, "wait", `[role="dialog"][aria-label="${de.quickTitle}"]`);
      },
      // PhoneHomeMore: the board's first section head at the board's height on the page.
      homeMore: async (who: string) => {
        const b = all.PhoneHomeMore as Board;
        await ab("boards", "set", "viewport", String(b.w), String(b.h));
        await ab("boards", "open", `${here}/__board/PhoneHomeMore.dc.html`);
        await settle("boards");
        const y = Number(await js("boards", textTopJs(de.homeNewInLibrary)));
        if (!(await js(who, scrollTextToJs(de.homeNewInLibrary, y)))) throw new Error("Home has no new titles");
      },
      menu: (who: string) => menu(who, de.profileMenu.replace("{{name}}", "Anna"), de.settingsTitle).catch(() => ""),
      // Who is watching, then the PIN of the profile that has one (board ProfilesDesk).
      pin: (who: string) =>
        js(
          who,
          `([...document.querySelectorAll("button, [role=button]")].find((b) => b.textContent.includes("Giulia")).click(), true)`,
        ).then(() => see(who, de.profilePin)),
      // Invite join filled in as the board shows it: a name and Italian (from the language select's menu).
      join: (who: string) =>
        type(who, de.yourName, "Nonna Ada")
          .then(() => press(who, `${de.language}:`))
          .then(() => ab(who, "wait", "[role=menuitemradio]"))
          .then(() => ab(who, "find", "role", "menuitemradio", "click", "--name", "Italiano")),
    });

    // 3. The app's boards: Anna's and the no-account ones.
    for (const [board, plan] of Object.entries(plans)) {
      if (plan.who === "tv" || board === "SetupDesk" || !want(board)) continue;
      try {
        const url = fill(plan.path);
        await open(plan.who, url.startsWith("http") ? url : app + url);
        const b = all[board] as Board;
        await ab(plan.who, "set", "viewport", String(b.w), String(b.h));
        await settle(plan.who);
        if (plan.step) await steps[plan.step]?.(plan.who);
        await shoot(plan.who, board);
      } catch (e) {
        failed.push(`${board}: ${(e as Error).message}`);
        console.error(`✗ ${board}: ${(e as Error).message}`);
      }
    }

    // 4. The TV: tv-web from the design origin, signed in by code as a TV is, then each screen with the remote's keys
    // (Escape is Back). A board the fixture cannot show here is paired from the local TV tour's shot (TOUR_SHOTS).
    const live = new Set<string>();
    if (Object.entries(plans).some(([b, p]) => p.who === "tv" && want(b))) {
      const tvJs = (expr: string) => js("tv", `!!(${expr})`) as Promise<boolean>;
      const until = async (expr: string, ms = 15_000) => {
        for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(250)) if (await tvJs(expr)) return true;
        return false;
      };
      const need = async (what: string, expr: string, ms?: number) => {
        if (!(await until(expr, ms))) throw new Error(`the TV shows no ${what}`);
      };
      const key = async (k: string, times = 1) => {
        for (let i = 0; i < times; i++) await ab("tv", "press", k);
        await ab("tv", "wait", "400");
      };
      const focus = (sel: string) =>
        tvJs(`(function(e){if(!e)return false;e.focus();return document.activeElement===e})(${sel})`);
      const focused = (sel: string) =>
        `document.activeElement && document.activeElement.closest(${JSON.stringify(sel)})`;
      const tvAudit = (board: string) => audit("tv", `${board} @1920`, 1920, 1080, 1, false);
      const tvShot = async (board: string) => {
        if (!want(board)) return;
        await settle("tv");
        // The audit's passes (viewport, transparent text) can leave the page without focus: the remote needs it back.
        await js("tv", "(window.dcFocus = document.activeElement, true)");
        await shoot("tv", board);
        await tvAudit(board);
        await js("tv", "(window.dcFocus && window.dcFocus.focus(), true)");
        live.add(board);
      };
      /** One TV board, its failure noted, so the run goes on with the next (the tour's shot can stand in). */
      const tvStep = async (board: string, run: () => Promise<unknown>) => {
        try {
          await run();
        } catch (e) {
          await ab("tv", "screenshot", join(out, `failed-tv-${board}.png`)).catch(() => "");
          console.error(`– ${board}: ${(e as Error).message} (the tour's shot stands in, if given)`);
        }
      };
      const home = async () => {
        for (let i = 0; i < 8; i++) {
          if (
            await tvJs(`document.querySelector(".tvhome") && !document.querySelector(".exit,.tvpanel,.title,.player")`)
          )
            return;
          await key("Escape");
        }
        throw new Error("Back did not lead home");
      };
      const menu = async (entry: string) => {
        await home();
        await tvJs(`(document.querySelector('.tvmenu [data-key="menu/${entry}"]').click(), true)`);
        await ab("tv", "wait", "1200");
      };
      const face = (name: string) =>
        `[].filter.call(document.querySelectorAll(".face"),function(f){return f.querySelector(".name").textContent===${JSON.stringify(name)}})[0]`;
      /** A held OK (long OK opens a card's options): keydown, most of a second, keyup. */
      const hold = async () => {
        const ev = (t: string) =>
          `(function(){var e=new KeyboardEvent("${t}",{key:"Enter",bubbles:true,cancelable:true});document.activeElement.dispatchEvent(e);return true})()`;
        await js("tv", ev("keydown"));
        await Bun.sleep(800);
        await js("tv", ev("keyup"));
        await ab("tv", "wait", "500");
      };

      await ab("tv", "open", `${here}/tv/`);
      await ab("tv", "set", "viewport", "1920", "1080");
      await ab("tv", "eval", `localStorage.clear(); localStorage.setItem("catodi.server", ${JSON.stringify(app)})`);
      await ab("tv", "reload");
      let code = "";
      for (const end = Date.now() + 15_000; !/^\d{8}$/.test(code); await Bun.sleep(250)) {
        if (Date.now() > end) throw new Error("the TV shows no code");
        code = String(await js("tv", `(document.querySelector("[data-code]") || {}).textContent || ""`)).replace(
          /\D/g,
          "",
        );
      }
      await settle("tv");
      await tvShot("TvSignIn");
      await fetchJson("anna", "POST", `/api/v1/device-codes/${code}/approve`, {});
      // Three profiles: "Wer schaut?" first, Giulia's PIN pad, then Anna's profile.
      await need("profile picker", `document.querySelector(".who .face")`);
      await tvShot("TvProfiles");
      await tvStep("TvPin", async () => {
        if (!(await focus(face("Giulia")))) throw new Error("no Giulia on Wer schaut?");
        await key("Enter");
        await need("PIN pad", focused(".pinpad"));
        await tvShot("TvPin");
        await key("Escape");
        await need("profile picker again", `document.querySelector(".who .face")`);
      });
      await focus(face("Anna"));
      await key("Enter");
      await need("card on Home", focused(".tvhome"), 20_000);
      await ab("tv", "wait", "800"); // the stage's backdrop
      await tvShot("TvHome");
      await tvStep("TvHomeRows", async () => {
        await key("ArrowDown", 2);
        await tvShot("TvHomeRows");
      });
      // A box set and a genre tile on the stage: from the menu down until one has the focus.
      for (const [board, k, stage] of [
        ["TvHomeBox", "box/", "box"],
        ["TvHomeGenre", "tile/", "genre"],
      ] as const)
        await tvStep(board, async () => {
          if (!want(board)) return;
          await key("ArrowUp", 10);
          for (let i = 0; i < 14 && !(await tvJs(focused(`[data-key^="${k}"]`))); i++) await key("ArrowDown");
          await need(
            `${stage} stage`,
            `${focused(`[data-key^="${k}"]`)} && document.querySelector(".tvhome .hero.${stage}")`,
            2000,
          );
          await ab("tv", "wait", "800");
          await tvShot(board);
        });
      await tvStep("TvBrowse", async () => {
        await menu("movies");
        await need("movie grid", focused(".lgrid"));
        await tvShot("TvBrowse");
      });
      // The title pages from the Movies and Series grids (Friends is in English and Italian only: the menu's language
      // toggles let it in), the film's second screen and its first cast member.
      for (const [board, ti, entry] of [
        ["TvFilm", film, "movies"],
        ["TvSeries", series, "series"],
      ] as const) {
        const more = board === "TvFilm" ? ["TvFilmMore", "TvPerson"].filter(want) : [];
        if (!want(board) && !more.length) continue;
        await tvStep(board, async () => {
          await menu(entry);
          const card = `document.querySelector('.lgrid [data-ti="${ti}"]')`;
          for (const l of ["en", "it"])
            if (!(await until(card, 1500)))
              await tvJs(`(document.querySelector('[data-key="chip/${l}"]').click(), true)`);
          await need(`card ${ti}`, card);
          await focus(card);
          await key("Enter");
          await need("title screen", `document.querySelector(".title h1")`);
          await tvShot(board);
          if (!more.length) return;
          for (let i = 0; i < 4 && !(await tvJs(focused(".tmore"))); i++) await key("ArrowDown");
          await need("cast row", focused(".tmore"), 2000);
          await tvShot("TvFilmMore");
          if (!(await focus(`document.querySelector('[data-key^="cast/"]')`))) throw new Error("no cast");
          await key("Enter");
          await need("person", `document.querySelector(".person h1")`);
          await tvShot("TvPerson");
        });
      }
      // The Matrix has a resume point: it plays from there; then the player's bar and the sound and subtitle panel.
      if (["TvPlayerBar", "TvSeek", "TvSeekHint", "TvAudio", "TvSubs"].some(want))
        await tvStep("TvPlayerBar", async () => {
          await menu("movies");
          const card = `document.querySelector('.lgrid [data-ti="${matrix}"]')`;
          await need("The Matrix", card);
          await focus(card);
          await key("Enter");
          await need("title screen", focused(".title"));
          await focus(`document.querySelector('[data-key="play"]')`);
          await key("Enter");
          const playing = `(function(v){return v && !v.paused && v.currentTime > 0})(document.querySelector(".player video"))`;
          await need("picture", playing, 30_000);
          const at = Number(await tvJs(`document.querySelector(".player video").currentTime`));
          if (at < 68) throw new Error(`plays at ${at} s, not at the resume point (70 s)`);
          await key("ArrowUp");
          await need("player bar", `document.querySelector(".osd .controls")`);
          await tvShot("TvPlayerBar");
          // W14.3: Left and Right on the focused bar move a preview only; Up hides the bar, Left then jumps 10 s with a hint.
          if (want("TvSeek") || want("TvSeekHint")) {
            if (!(await focus(`document.querySelector('.osd [data-key="scrub"]')`))) throw new Error("no scrubber");
            await key("ArrowLeft");
            await need("the preview", `document.querySelector(".osd .preview")`);
            await tvShot("TvSeek");
            await key("Escape");
            await key("ArrowUp");
            await need("the bar hidden", `!document.querySelector(".osd")`);
            await key("ArrowLeft");
            await need("the hint", `document.querySelector(".seekhint")`);
            await tvShot("TvSeekHint");
          }
          for (const [board, word] of [
            ["TvAudio", de.tvAudio],
            ["TvSubs", de.tvSubtitles],
          ] as const) {
            if (!(await tvJs(`document.querySelector(".osd .controls")`))) await key("ArrowUp");
            const button = `[].filter.call(document.querySelectorAll(".osd .controls button"),function(b){return b.textContent.trim()===${JSON.stringify(word)}})[0]`;
            if (!(await focus(button))) throw new Error(`no ${word} button`);
            await key("Enter");
            await need(`${word} panel`, focused(".player .tvpanel"));
            await tvShot(board);
            await key("Escape");
          }
        });
      await tvStep("TvMyList", async () => {
        if (!want("TvMyList")) return;
        await menu("mylist");
        await need("My list", `document.querySelector(".lpage h1")`);
        await focus(`document.querySelector(".lgrid [data-ti]")`);
        await hold();
        await need("options panel", focused(".tvpanel"));
        await tvShot("TvMyList");
      });
      await tvStep("TvCollections", async () => {
        if (!want("TvCollections") && !want("TvCollection")) return;
        await menu("collections");
        await need("collection", focused(".lgrid"));
        await tvShot("TvCollections");
        await key("Enter");
        await need("collection's titles", `document.activeElement.getAttribute("data-key") === "co/play"`);
        await tvShot("TvCollection");
      });
      await tvStep("TvSearch", async () => {
        if (!want("TvSearch")) return;
        await menu("search");
        await need("keyboard", focused(".tvsearch"));
        await tvShot("TvSearch");
      });
      await tvStep("TvSettings", async () => {
        if (!want("TvSettings") && !want("TvSignOut")) return;
        for (const [board, entry, done] of [
          ["TvSettings", "me/settings", focused(".tvsettings")],
          ["TvSignOut", "me/signout", `document.activeElement.getAttribute("data-key") === "signout/cancel"`],
        ] as const) {
          await menu("avatar");
          await need("profile panel", focused(".tvpanel"));
          await focus(`document.querySelector('[data-key="${entry}"]')`);
          await key("Enter");
          await need(board, done);
          await tvShot(board);
        }
      });
      await tvStep("TvLeave", async () => {
        if (!want("TvLeave")) return;
        await home();
        for (let i = 0; i < 3 && !(await tvJs(`document.querySelector(".exit")`)); i++) await key("Escape");
        await need("leave question", focused(".exit"));
        await tvShot("TvLeave");
        await key("Escape");
      });

      // What the fixture cannot show here (a playback error, the screensaver, a step that failed above): the local TV
      // tour's shot of the same screen beside the board (`bun tools/tv-tour/tour.ts` with SHOTS=<dir>).
      const tour = process.env.TOUR_SHOTS;
      for (const [board, step] of Object.entries(TOUR_STEPS)) {
        if (live.has(board) || !want(board)) continue;
        const shot = tour && readdirSync(tour).find((f) => f.endsWith(`-${step}.jpg`));
        if (!tour || !shot) {
          failed.push(`${board}: not shown on the TV here and no tour shot (TOUR_SHOTS)`);
          continue;
        }
        copyFileSync(join(tour, shot), join(out, `route-${board}.jpg`));
        await pair(board, `route-${board}.jpg`);
        console.log(`✓ ${board} (tour shot ${shot})`);
      }
    }

    // 5. The design checks on every app route (a route shared by a desk and a phone board once), fresh loads at three
    // widths, the desktop heroes also zoomed.
    const groups = new Map<string, { names: string[]; plan: Plan }>();
    for (const [board, plan] of [...Object.entries(plans), ...Object.entries(extraRoutes)]) {
      if (plan.who === "tv" || board === "SetupDesk" || plan.checked === false || !want(board)) continue;
      const key = `${plan.who} ${plan.path} ${plan.step ?? ""}`;
      groups.set(key, { names: [...(groups.get(key)?.names ?? []), board], plan });
    }
    for (const { names, plan } of groups.values()) {
      const url = fill(plan.path);
      const sizes: [number, number, number][] = CHECK_SIZES.map(([w, h]) => [w, h, 1]);
      if (names.some((n) => ZOOMED.includes(n))) for (const z of ZOOMS) sizes.push([1440, 900, z]);
      for (const [w, h, z] of sizes) {
        const route = `${names.join(" / ")} ${sizeName(w, z)}`;
        try {
          await visit(plan.who, route, url.startsWith("http") ? url : app + url, plan.step, w, h, z);
        } catch (e) {
          failed.push(`${route}: ${(e as Error).message}`);
          console.error(`✗ ${route}: ${(e as Error).message}`);
        }
      }
      // The top bar alone at the tablet widths (a step's route shows the bar of its plain route).
      if (!plan.step)
        for (const [w, h] of BAR_SIZES) {
          const route = `${names.join(" / ")} ${sizeName(w, 1)}`;
          try {
            await barVisit(plan.who, route, url.startsWith("http") ? url : app + url, w, h);
          } catch (e) {
            failed.push(`${route}: ${(e as Error).message}`);
            console.error(`✗ ${route}: ${(e as Error).message}`);
          }
        }
      console.log(`✓ checks: ${names.join(" / ")}`);
    }
    await ab("anna", "set", "viewport", "1440", "900", "1");
    await ab("guest", "set", "viewport", "1440", "900", "1").catch(() => "");

    // 6. Axe and sideways scrolling at four widths, on every app route of the run.
    const routes = [
      ...new Set(
        Object.values(plans)
          .filter((p) => p.who === "anna")
          .map((p) => fill(p.path)),
      ),
    ];
    for (const width of AXE_WIDTHS) {
      await ab("anna", "set", "viewport", String(width), width === 1920 ? "1080" : "900");
      for (const path of routes) {
        await ab("anna", "open", app + path);
        await settle("anna");
        const a11y = JSON.parse((await ab("anna", "a11y", "--json")) || "{}");
        for (const v of a11y?.data?.violations ?? [])
          problems.push(
            `${path} @${width}: axe ${v.id} (${v.impact}) on ${v.nodeCount ?? v.nodes?.length ?? "?"} nodes`,
          );
        const sideways = Number(await ab("anna", "eval", "document.documentElement.scrollWidth - innerWidth")) || 0;
        if (sideways > 0) problems.push(`${path} @${width}: scrolls sideways by ${sideways} px`);
      }
      console.log(`✓ axe at ${width} px on ${routes.length} routes`);
    }
  } catch (e) {
    for (const who of ["anna", "guest", "tv"])
      await ab(who, "screenshot", join(out, `failed-${who}.png`)).catch(() => "");
    failed.push((e as Error).message);
    console.error(`✗ ${(e as Error).message}`);
  } finally {
    for (const who of ["anna", "guest", "tv", "boards"]) await ab(who, "close").catch(() => "");
    design.stop(true);
    await server.stop();
    rmSync(media, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
    art.dispose();
  }
  writeFileSync(join(out, "findings.json"), `${JSON.stringify(findings, null, 2)}\n`);
  writeFileSync(join(out, "findings.md"), findingsReport(findings, ffmpeg, out, "m5b-design", shots));
  writeFileSync(join(out, "axe.txt"), problems.length ? `${problems.join("\n")}\n` : "no violations\n");
  for (const b of Object.keys(all)) if (!plans[b] && !notDriven[b]) failed.push(`${b}: neither planned nor listed`);
  if (problems.length) console.error(problems.join("\n"));
  if (failed.length) console.error(`✗ design run: ${failed.length} failed\n${failed.join("\n")}`);
  else console.log(`design run: ${Object.keys(plans).length} boards shot, ${Object.keys(notDriven).length} not driven`);
  const counts = Object.entries(countByCheck(findings)).filter(([, n]) => n);
  console.log(
    `design checks: ${findings.length} findings (${counts.map(([c, n]) => `${c} ${n}`).join(", ") || "none"})`,
  );
  process.exit(failed.length || problems.length || (strict && findings.length) ? 1 : 0);
}

/** The page checks, for the fixture run here and the real-library run (design-real.ts). */
export type CheckerDeps = {
  tag: string;
  out: string;
  work: string;
  ffmpeg: string;
  findings: Finding[];
  ab: (who: string, ...cmd: string[]) => Promise<string>;
  js: (who: string, code: string) => Promise<unknown>;
  open: (who: string, url: string) => Promise<unknown>;
  settle: (who: string) => Promise<unknown>;
  steps: Record<string, (who: string) => Promise<unknown>>;
};

/** A shot the run took of a state it opened, for the report's list. */
export type Shot = { route: string; state: string; file: string };

/**
 * `audit` checks the page as it is now; `visit` loads a route fresh (layout shift from navigation to settled), runs
 * its step, the top bar's states (`barStates`), then `audit`; `barVisit` the bar's states alone. Findings go to
 * `findings`, shots to `out` as `check-<route>[-<state>].png`, each listed in `shots`.
 */
export function checker({ tag, out, work, ffmpeg, findings, ab, js, open, settle, steps }: CheckerDeps) {
  const shots: Shot[] = [];
  /** Several agent-browser commands in one call; the results in order (an eval's value, else null). */
  async function batch(who: string, cmds: string[][]): Promise<unknown[]> {
    const p = Bun.spawn(["agent-browser", "--session", `${tag}-${who}`, "--json", "batch", "--bail"], {
      stdin: new Blob([JSON.stringify(cmds)]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [text, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    const res = JSON.parse(text || "[]") as { success: boolean; error: unknown; result?: { result?: unknown } }[];
    if (code !== 0 || res.some((r) => !r.success)) throw new Error(`${who}: batch failed: ${text.slice(0, 300)}`);
    return res.map((r) => r.result?.result ?? null);
  }
  /** A PNG as RGB pixels (ffmpeg decodes it; the size comes from the PNG header). */
  function decode(png: string): Picture {
    const head = readFileSync(png).subarray(16, 24);
    const w = head.readUInt32BE(0);
    const h = head.readUInt32BE(4);
    const run = Bun.spawnSync([ffmpeg, "-v", "error", "-i", png, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], {
      stdout: "pipe",
    });
    return { w, h, data: new Uint8Array(run.stdout) };
  }
  const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
  async function snap(who: string, route: string, state: string) {
    const file = `check-${slug(route)}${state === "loaded" ? "" : `-${state}`}.png`;
    await ab(who, "screenshot", join(out, file));
    shots.push({ route, state, file });
  }

  /**
   * The top bar's geometry at the top of the page and scrolled by a screen (glass), with a shot of each; then the
   * profile menu opened from the avatar by keyboard, and Esc back to the avatar's focus ring, shot too. Leaves the
   * page at the top with nothing open.
   */
  async function barStates(who: string, route: string) {
    const top = (await js(who, BAR_JS)) as BarScan;
    findings.push(...barFindings(route, top));
    if (await js(who, SCROLL_SCREEN_JS)) {
      await ab(who, "wait", "400");
      findings.push(...barFindings(`${route} scrolled`, (await js(who, BAR_JS)) as BarScan, top));
      await snap(who, route, "scrolled");
      await js(who, SCROLL_TOP_JS);
      await ab(who, "wait", "300");
    }
    // The avatar is the bar's last control (BarEnd); measured again, as scrolling back drew the bar anew.
    const now = (await js(who, BAR_JS)) as BarScan;
    if (!now?.items.length) return;
    const avatar = `document.querySelector('[data-dc-bi="${now.items.length - 1}"]')`;
    if (!(await js(who, `!!${avatar} && (${avatar}.focus(), true)`))) return;
    await ab(who, "press", "Enter");
    await ab(who, "wait", "400");
    if (!(await js(who, `!!document.querySelector("[role=menu]")`))) return;
    await snap(who, route, "menu");
    await ab(who, "press", "Escape");
    await ab(who, "wait", "300");
    await snap(who, route, "focus");
    await js(who, "(document.activeElement?.blur(), true)");
  }

  /**
   * The checks on the page as it is now: contrast of text over pictures and on glass, backdrop edges and hairlines,
   * duplicate navigation, a repeated title, Back's place, each title once on Home and the top bar after scrolling; with `pointer`, hover and press must not move a control and a click 1px inside
   * its edge must land on it. The page is made tall enough to show all of its content first.
   */
  async function audit(who: string, route: string, w: number, h: number, zoom: number, pointer: boolean) {
    const [vw, vh] = [Math.round(w / zoom), Math.round(h / zoom)];
    const tall = Math.min(3000, Number(await js(who, CONTENT_HEIGHT_JS)) || vh);
    if (tall > vh + 4) {
      await ab(who, "set", "viewport", String(vw), String(tall), String(zoom));
      await ab(who, "wait", "500");
    }
    await js(who, "(scrollTo(0, 0), true)");
    const s = (await js(who, SURVEY_JS)) as Survey;
    await snap(who, route, "loaded");
    await js(who, transparentText(true));
    await ab(who, "wait", "100");
    const clear = join(work, "clear.png");
    await ab(who, "screenshot", clear);
    await js(who, transparentText(false));
    const pic = decode(clear);
    const k = pic.w / s.vw;
    const add = (f: Omit<Finding, "route">) => findings.push({ route, ...f });

    const said = new Set<string>();
    for (const t of s.texts) {
      // Text on glass is measured against the glass's solid colour (glass-contrast), not the blurred picture.
      if (!t.overImage || t.glass || said.has(t.text)) continue;
      const color = parseColor(t.color);
      if (!color || color[3] === 0) continue;
      const c = textContrast(pic, [t.box[0] * k, t.box[1] * k, t.box[2] * k, t.box[3] * k], color);
      const need = contrastNeeded(t.size, t.weight);
      if (!c || c.low >= need) continue;
      said.add(t.text);
      add({
        check: "contrast",
        element: `"${t.text.slice(0, 50)}" (${t.size}px ${t.weight})`,
        value: `${c.low.toFixed(2)}:1 (median ${c.median.toFixed(2)}:1)`,
        threshold: `${need}:1`,
      });
    }
    // Backdrop edges on a shot that shows only the backdrops, their veils and the ground.
    const big = s.images.filter((i) => i.box[2] >= s.vw * 0.6);
    let bd: Picture | null = null;
    if (big.length) {
      await js(who, backdropsOnly(true));
      await ab(who, "wait", "100");
      await ab(who, "screenshot", clear);
      await js(who, backdropsOnly(false));
      bd = decode(clear);
    }
    const edges = new Set<string>();
    for (const img of big) {
      const [x, y, iw, ih] = img.box;
      const exact = (y + ih) * k;
      const bottom = Math.round(exact);
      const key = `${Math.round(x)},${bottom}`;
      if (!bd || edges.has(key) || bottom < 8 || bottom > bd.h - 8) continue;
      edges.add(key);
      const e = edgeBands(bd, bottom, Math.max(0, x) * k, Math.min(s.vw, x + iw) * k);
      const what = `backdrop ${Math.round(iw)}×${Math.round(ih)} at y ${Math.round(y)} (${img.src
        .split("/")
        .pop()
        ?.replace(/["')]+$/, "")})`;
      const tail = edgeTail(bd, bottom, Math.round(TAIL_PX * k), Math.max(0, x) * k, Math.min(s.vw, x + iw) * k);
      if (e.step > EDGE_STEP)
        add({
          check: "backdrop-edge",
          element: what,
          value: `step ${e.step.toFixed(1)} levels`,
          threshold: `≤ ${EDGE_STEP}`,
        });
      else if (tail > TAIL)
        add({
          check: "backdrop-edge",
          element: what,
          value: `${tail.toFixed(0)} levels above the ground ${TAIL_PX}px before its end`,
          threshold: `≤ ${TAIL} (faded into the ground)`,
        });
      if (e.spike > HAIRLINE && Math.abs(e.spikeAt) <= 3)
        add({
          check: "hairline",
          element: what,
          value: `row ${e.spikeAt >= 0 ? "+" : ""}${e.spikeAt}: ${e.spike.toFixed(1)} levels above its neighbours`,
          threshold: `≤ ${HAIRLINE}`,
        });
      // The cause even where this renderer draws it clean: the veil ends on the picture's own last row, so at a
      // fractional height (content past minHeight, browser zoom) that row is only partly covered and shows.
      else if (img.veil !== null && img.veil < y + ih + 1)
        add({
          check: "hairline",
          element: what,
          value: `veil ends with the picture (device row ${exact.toFixed(2)})`,
          threshold: "veil ≥ 1px past the picture's edge",
        });
    }
    findings.push(
      ...navFindings(route, { ...s, back: s.back.filter(isBack) }),
      ...repeatedTitle(route, s),
      ...backFindings(route, s, who === "tv"),
      ...glassFindings(route, s.texts),
      // Home on the web (the TV's home is a hash route of its own app).
      ...(who !== "tv" && s.path === "/" ? titleTwice(route, s.mentions ?? []) : []),
    );
    if (pointer) await pointerChecks(who, route);
    if (tall > vh + 4) await ab(who, "set", "viewport", String(vw), String(vh), String(zoom));
    // The top bar once the page has scrolled by a screen, at the window's own height.
    findings.push(...headerFindings(route, (await js(who, HEADER_JS)) as HeaderScan));
    await js(who, SCROLL_TOP_JS);
    return s;
  }

  /** Hover, press and edge clicks on up to 8 controls of different looks; the click trap keeps them from acting. */
  async function pointerChecks(who: string, route: string) {
    const list = (await js(who, controlsJs(8))) as { i: number; name: string; box: [number, number, number, number] }[];
    await js(who, CLICK_TRAP_JS);
    for (const c of list) {
      const [x, y, w, h] = c.box;
      const [cx, cy] = [x + w / 2, y + h / 2];
      const away = ["mouse", "move", "2", String(Math.max(2, y - 40))];
      const edgePoints: [string, number, number][] = [
        ["left edge", x + 1, cy],
        ["bottom edge", cx, y + h - 1],
      ];
      // Points another element covers at rest are not this control's to answer for.
      const hits = (await js(
        who,
        `[${edgePoints.map(([, px, py]) => `(document.querySelector('[data-dc="${c.i}"]')?.contains(document.elementFromPoint(${px}, ${py})) ?? false)`).join(",")}]`,
      )) as boolean[];
      const cmds: string[][] = [
        away,
        ["wait", "150"],
        ["eval", geoJs(c.i)],
        ["mouse", "move", String(cx), String(cy)],
        ["wait", "200"],
        ["eval", geoJs(c.i)],
        ["mouse", "down"],
        ["wait", "150"],
        ["eval", geoJs(c.i)],
        ["mouse", "up"],
        ["eval", clickedJs(c.i)],
      ];
      for (const [, px, py] of edgePoints)
        cmds.push(
          away,
          ["wait", "150"],
          ["mouse", "move", String(px), String(py)],
          ["wait", "200"],
          ["mouse", "down"],
          ["wait", "150"],
          ["mouse", "up"],
          ["eval", clickedJs(c.i)],
        );
      cmds.push(away);
      let r: unknown[];
      try {
        r = (await batch(who, cmds)).filter((_, i) => cmds[i]?.[0] === "eval");
      } catch (e) {
        console.error(`  pointer ${route} ${c.name}: ${(e as Error).message}`);
        continue;
      }
      const [g0, g1, g2] = r as (Geo | null)[];
      if (g0 && g1) {
        const m = geoChange(g0, g1);
        if (m) findings.push({ route, check: "hover-moves", element: c.name, value: m, threshold: "colour only" });
      }
      if (g1 && g2) {
        const m = geoChange(g1, g2);
        if (m) findings.push({ route, check: "press-moves", element: c.name, value: m, threshold: "colour only" });
      }
      edgePoints.forEach(([where], i) => {
        if (hits[i] && r[4 + i] === false)
          findings.push({
            route,
            check: "edge-click",
            element: c.name,
            value: `a click 1px inside the ${where} missed it`,
            threshold: "lands on the control",
          });
      });
    }
  }

  /** A fresh load of a route: layout shift from navigation to settled, then its step, then the checks. */
  async function visit(
    who: string,
    route: string,
    url: string,
    step: string | undefined,
    w: number,
    h: number,
    zoom = 1,
    pointer = w >= 1024 && zoom === 1,
  ) {
    await ab(who, "set", "viewport", String(Math.round(w / zoom)), String(Math.round(h / zoom)), String(zoom));
    await open(who, "about:blank");
    await ab(who, "open", url);
    await settle(who);
    const shifts = clsSum((await js(who, SHIFTS_JS)) as Parameters<typeof clsSum>[0]);
    if (shifts.total > CLS_LIMIT)
      findings.push({
        route,
        check: "layout-shift",
        element: shifts.sources.join(", ") || "page",
        value: shifts.total.toFixed(3),
        threshold: `≤ ${CLS_LIMIT}`,
      });
    if (step) await steps[step]?.(who);
    if (step) await ab(who, "wait", "600");
    // A step opens a dialog or a menu of its own: the bar's states are the plain route's.
    else await barStates(who, route);
    await audit(who, route, w, h, zoom, pointer);
  }

  /** A fresh load of a route for the top bar alone (the tablet widths). */
  async function barVisit(who: string, route: string, url: string, w: number, h: number) {
    await ab(who, "set", "viewport", String(w), String(h), "1");
    await open(who, "about:blank");
    await ab(who, "open", url);
    await settle(who);
    await snap(who, route, "loaded");
    await barStates(who, route);
  }
  return { audit, visit, barVisit, shots };
}

/**
 * The findings as Markdown: counts per check, then a table per route with its shot (a JPEG next to the report,
 * `check-<route>.jpg`, at most 960px wide), linked under `shots` (the report's folder for them).
 */
export function findingsReport(
  findings: Finding[],
  ffmpeg: string,
  out: string,
  shots: string,
  taken: Shot[] = [],
): string {
  const routes = [...new Set(findings.map((f) => f.route))];
  const lines = [
    "| Check | Findings |",
    "|---|---|",
    ...Object.entries(countByCheck(findings)).map(([c, n]) => `| ${c} | ${n} |`),
    "",
  ];
  for (const r of routes) {
    const name = r.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const png = join(out, `check-${name}.png`);
    lines.push(`### ${r}`, "");
    if (existsSync(png)) {
      Bun.spawnSync([
        ffmpeg,
        "-v",
        "error",
        "-y",
        "-i",
        png,
        "-vf",
        "scale='min(960,iw)':-2",
        "-q:v",
        "7",
        join(out, `check-${name}.jpg`),
      ]);
      lines.push(`![${r}](${shots}/check-${name}.jpg)`, "");
    }
    lines.push(findingsTable(findings.filter((f) => f.route === r)), "");
  }
  if (taken.length)
    lines.push(
      "## Shots",
      "",
      "Every state the run opened (loaded, scrolled by a screen, the profile menu, the avatar's focus after Esc, and",
      "the steps' dialogs and menus).",
      "",
      "| Route | State | Shot |",
      "|---|---|---|",
      ...taken.map((t) => `| ${t.route} | ${t.state} | [${t.file}](${shots}/${t.file}) |`),
      "",
    );
  return `${lines.join("\n")}\n`;
}
