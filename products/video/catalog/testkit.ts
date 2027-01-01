// Test wiring for the video modules: a real Postgres schema, core/files on a temp media root, the fake TMDB and
// AniList, and the catalogue, matcher and placer built on them. Tests only.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Audit } from "@catodi/audit";
import { createFakeTmdb, FAKE_TMDB_TOKEN } from "@catodi/fake-tmdb";
import * as filesSchema from "@catodi/files";
import { createFiles, createScanner, type Files, mediaStream } from "@catodi/files";
import { type Me, person } from "@catodi/identity";
import { createJobs, job, jobState } from "@catodi/jobs";
import { createLogger } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { type Profile, profile as profileTable, subtitleMode } from "@catodi/profiles";
import { testDb } from "@catodi/testdb";
import { eq } from "drizzle-orm";
import { list, listEntry, listKind } from "../lists/schema.ts";
import { createAniList } from "../match/anilist.ts";
import { createMatch } from "../match/match.ts";
import { playbackSession } from "../playback/schema.ts";
import { rating } from "../ratings/schema.ts";
import { createPlacer, PLACE } from "../scan/place.ts";
import { playEvent, playState, trackMemory, versionPick } from "../state/schema.ts";
import { createCatalog, DAILY, REFRESH } from "./catalog.ts";
import * as schema from "./schema.ts";
import { createTmdb } from "./tmdb.ts";

/** `real`: the real TMDB and AniList with this token, and `media` as the (read-only) media root. */
/** `schema`: more tables for the module under test (video.state adds its own and the profile tables). */
export async function videoKit(
  opts: {
    token?: boolean;
    real?: { token: string; media: string };
    schema?: Record<string, unknown>;
    /** The fake TMDB's catalogue, when a test needs titles of its own. */
    fake?: Parameters<typeof createFakeTmdb>[0];
  } = {},
) {
  const {
    createFiles: _a,
    createScanner: _b,
    fpQuick: _c,
    matchSidecars: _d,
    guessLanguage: _e,
    ...tables
  } = filesSchema as Record<string, unknown>;
  // A merge of two titles moves watch state and list entries (state/move.ts), so every kit has those tables.
  const people = { person, profile: profileTable, subtitleMode };
  const state = { playState, playEvent, trackMemory, versionPick, listKind, list, listEntry, playbackSession };
  const db = await testDb({ ...tables, ...schema, rating, event, job, jobState, ...people, ...state, ...opts.schema });
  let clock = Date.parse("2026-11-24T10:00:00Z");
  const now = () => clock;
  const log = createLogger("error", () => {});
  const events = createEvents({ db, log, now });
  const jobs = createJobs({
    db,
    events,
    log,
    kinds: new Map(["files.scan", "transcode.probe", REFRESH, DAILY, PLACE].map((k) => [k, {}])),
    now,
  });
  const recorded: { kind: string; subject?: string; params?: unknown }[] = [];
  const audit = {
    record: async (_tx: unknown, e: { kind: { kind: string }; subject?: string; params?: unknown }) => {
      recorded.push({ kind: e.kind.kind, subject: e.subject, params: e.params });
    },
  } as unknown as Audit;
  const tmp = mkdtempSync(join(tmpdir(), "catodi-video-"));
  const media = opts.real?.media ?? join(tmp, "media");
  if (!opts.real) mkdirSync(media);
  const lib = createFiles({ db, events, audit, mediaRoot: media, now });
  const sc = createScanner({ db, events, audit, jobs, mediaRoot: media, now, log });
  const files: Files = {
    libraries: lib.libraries,
    library: lib.library,
    folders: lib.folders,
    create: lib.create,
    scan: (id, by) => sc.scan(id, by),
    scanSummary: (id) => sc.scanSummary(id),
    retryUnreadable: (by, code) => sc.retryUnreadable(by, code),
    forget: (ids, by) => sc.forget(ids, by),
    onScanned: (fn) => sc.onScanned(fn),
    useExtensions: sc.useExtensions,
    unplaced: sc.unplaced,
    setItem: sc.setItem,
    versionsOf: sc.versionsOf,
    version: sc.version,
    mint: sc.mint,
    duplicates: sc.duplicates,
    dismissDuplicate: sc.dismissDuplicate,
    trash: sc.trash,
    guard: sc.guard,
    located: sc.located,
    destination: sc.destination,
    relocate: sc.relocate,
    clear: sc.clear,
    trashList: sc.trashList,
    restorable: sc.restorable,
    restore: sc.restore,
    purge: sc.purge,
    health: sc.health,
    issues: sc.issues,
    rescanFolder: sc.rescanFolder,
    moved: sc.moved,
  };
  const fake = createFakeTmdb(opts.fake);
  const real = opts.real;
  const tmdb = real
    ? createTmdb({ token: real.token })
    : opts.token === false
      ? null
      : createTmdb({ token: FAKE_TMDB_TOKEN, fetch: fake.handle, base: "http://tmdb", sleep: async () => {} });
  const profile: Profile = {
    id: "pr_01kav9ft00b9d5mpjtb9d5mpjt",
    name: "Me",
    kidsMaxAge: null,
    hasPin: false,
    audioLanguages: ["de", "en"],
    subtitleLanguages: [],
    subtitleMode: "auto" as Profile["subtitleMode"],
    subtitleSize: "m",
    subtitleBox: true,
    chips: [],
    createdAt: new Date(clock).toISOString(),
  };
  const peopleLanguages: string[] = [];
  const catalog = createCatalog({
    db,
    files,
    jobs,
    events,
    profiles: { active: async () => profile, textLanguages: async () => peopleLanguages },
    tmdb,
    dataDir: join(tmp, "data"),
    ...(real ? {} : { fetch: fake.handle, imageBase: "http://tmdb/t/p" }),
    now,
  });
  const anilist = real
    ? createAniList()
    : createAniList({ fetch: fake.handle, url: "http://tmdb/anilist", sleep: async () => {} });
  const match = createMatch({ db, files, catalog, audit, anilist, now });
  const placer = createPlacer({ db, files, catalog, match });

  let n = 0;
  return {
    db,
    files,
    jobs,
    catalog,
    match,
    placer,
    fake,
    profile,
    /** What core/profiles' `textLanguages` answers: push a language to have someone here read it. */
    peopleLanguages,
    recorded,
    media,
    tick: (ms: number) => {
      clock += ms;
    },
    /** Writes small files (distinct bytes each) under the media root. */
    write(...paths: string[]) {
      for (const p of paths) {
        const f = join(media, p);
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, `fake video ${p}`);
      }
    },
    async library(folder: string, language: string | null) {
      if (!real) mkdirSync(join(media, folder), { recursive: true });
      return lib.add({ name: `L${++n}`, language, paths: [folder] }, "system");
    },
    walk: (libraryId: string) => sc.run(libraryId),
    /** Scans and places a library, the way video.scan does after a scan. */
    async scan(libraryId: string) {
      await sc.run(libraryId);
      return placer.run(libraryId);
    },
    /** Runs every queued refresh job once. */
    async refreshAll() {
      const queued = await db.db.select().from(job);
      for (const j of queued.filter((x) => x.kind === REFRESH && x.state === "queued"))
        await catalog.refreshNow((j.payload as { titleId: string }).titleId);
      await db.db.delete(job);
    },
    async streams(fileId: string, audio: (string | null)[], subs: string[] = []) {
      await db.db.delete(mediaStream).where(eq(mediaStream.fileId, fileId));
      const rows = [
        { kind: "video" as const, codec: "h264", height: 1080, language: null },
        ...audio.map((language) => ({ kind: "audio" as const, codec: "aac", language })),
        ...subs.map((language) => ({ kind: "subtitle" as const, codec: "srt", language })),
      ].map((r, index) => ({ fileId, index, ...r }));
      await db.db.insert(mediaStream).values(rows);
    },
    me(over: Partial<Me> = {}): Me {
      return {
        person: { id: "us_01kav9ft00b9d5mpjtb9d5mpjt", name: "Me", language: "de", email: null },
        role: "admin",
        flags: {} as Me["flags"],
        libraries: null,
        profile: { id: profile.id, kidsMaxAge: null },
        deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt",
        ...over,
      } as Me;
    },
    async close() {
      await db.drop();
      rmSync(tmp, { recursive: true, force: true }); // never the media root of a real run: it is not under tmp
    },
  };
}
