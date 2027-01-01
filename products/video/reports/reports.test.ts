// Playback reports on a real Postgres schema with fakes for jobs, workers, catalogue and identity: the planted-secret
// redaction test, a forced job failure with argv and stderr, triggers (stall, fallback, player error), the one tap,
// drop after a clean end, retention, the self-test matrix and the diagnosis.
import { afterAll, beforeEach, expect, test } from "bun:test";
import type { Version } from "@catodi/files";
import { createLogger, Problem } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import type { Decision, DeviceProfile } from "@catodi/playback-decision";
import { testDb } from "@catodi/testdb";
import { eq } from "drizzle-orm";
import type { Viewer } from "../catalog/index.ts";
import { CAST_PROFILE } from "../playback/cast.ts";
import type { SessionFacts } from "../playback/playback.ts";
import { playbackSession } from "../playback/schema.ts";
import { selftestBrief } from "./index.ts";
import { createReports, DROP_AFTER_MS, KEEP_MS, newestClientProfile } from "./reports.ts";
import { report } from "./schema.ts";

const db = await testDb({ report, event, playbackSession });
afterAll(() => db.drop());

let clock = Date.parse("2026-11-24T20:00:00Z");
const now = () => clock;
const log = createLogger("error", () => {});
const events = createEvents({ db, log, now });

// The secrets a report must never hold, one per kind (spec.md "Redaction").
const SECRET = {
  session: `ctk_s_${"S".repeat(43)}`,
  device: `ctk_d_${"D".repeat(43)}`,
  agent: `ctk_a_${"A".repeat(43)}`,
  worker: `ctk_w_${"W".repeat(43)}`,
  share: `1764000000.${"H".repeat(43)}`,
  cookie: "plainCookie42value",
  jwt: `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0bWRiIn0.${"J".repeat(43)}`,
  sealed: `v1.${"T".repeat(60)}`,
  apiKey: "arrApiKey0123456789",
};
const leaks = (json: string) => Object.values(SECRET).filter((s) => json.includes(s.slice(-30)));

const PERSON = "us_01kav9ft00b9d5mpjtb9d5mpjt";
const OTHER = "us_01kav9ft00b9d5mpjtb9d5mpzz";
const JOB = "jb_01kav9ft00b9d5mpjtb9d5mpjt";
const WK = "wk_01kav9ft00b9d5mpjtb9d5mpjt";

const version: Version = {
  id: "mf_5vsyf9485m92keng",
  libraryId: "lb_01kav9ft00b9d5mpjtb9d5mpjt",
  itemId: "it_xk3hgb4fe1ryfpyp",
  path: "film.mkv",
  folder: null,
  size: 1000,
  container: "matroska",
  durationMs: 7_200_000,
  bitrateKbps: 8000,
  edition: null,
  streams: [
    {
      index: 0,
      kind: "video",
      codec: "hevc",
      language: null,
      title: null,
      default: true,
      forced: false,
      hearingImpaired: false,
      channels: null,
      width: 3840,
      height: 2160,
      hdr: "hdr10",
      dvProfile: null,
      bitDepth: 10,
      profile: "Main 10",
      level: 153,
      interlaced: false,
      external: false,
    },
    {
      index: 1,
      kind: "audio",
      codec: "truehd",
      language: "en",
      title: null,
      default: true,
      forced: false,
      hearingImpaired: false,
      channels: 8,
      width: null,
      height: null,
      hdr: null,
      dvProfile: null,
      bitDepth: null,
      profile: null,
      level: null,
      interlaced: false,
      external: false,
    },
  ],
  missingSince: null,
  addedAt: "2026-11-24T10:00:00Z",
};
const decision: Decision = {
  mode: "transcode",
  versionId: version.id,
  reasons: [{ code: "video-range", params: { range: "hdr10" } }],
  target: {
    video: { codec: "h264", width: 1920, height: 1080, bitrateKbps: 8000, tonemap: true, deinterlace: false },
    audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 192 },
    segmentType: "fmp4",
  },
};
const profile: DeviceProfile = {
  platform: "webos",
  model: `OLED55C1 Cookie: catodi=${SECRET.cookie}`,
  modelYear: 2021,
  os: `Mozilla/5.0 (Web0S) token=${SECRET.apiKey}`,
  containers: ["mp4"],
  hls: { native: true, mse: true, fmp4: true },
  video: [],
  audio: [{ codec: "truehd", maxChannels: 8 }],
  webvtt: true,
  ass: false,
  network: "wifi",
};

let captures: { jobId: string; attempt: number; capture: unknown }[] = [];
const sent: string[] = [];
const kept: string[] = [];
const sessions = new Map<string, string>();
let n = 0;

const r = createReports({
  db,
  events,
  audit: { record: async () => {} },
  jobs: { row: async (id) => (id === JOB ? ({ claimedBy: WK } as never) : null) },
  workers: {
    list: async () => ({
      workers: [
        {
          id: WK,
          name: "pc-nvenc",
          version: "1",
          sameHost: true,
          capabilities: {
            backend: "nvenc",
            host: "pc",
            ffmpeg: "ffmpeg version 7.0.2",
            device: "RTX 5090",
            kinds: ["live"],
            units: 4,
            encode: ["h264", "hevc"],
            tonemap: ["hdr10"],
          },
          lastSeenAt: new Date(clock).toISOString(),
          stale: false,
        },
      ],
      enrolments: [],
    }),
    captures: async (ids) => captures.filter((c) => ids.includes(c.jobId)) as never,
    selftests: async () => [
      {
        workerId: WK,
        name: "pc-nvenc",
        at: "2026-11-24T03:00:00.000Z",
        result: {
          backend: "nvenc",
          ffmpeg: "7.0.2",
          cases: [
            { id: "h264-sdr", outcome: "pass", ssim: 0.99, speed: 12, durationMs: 900 },
            { id: "dv-5", outcome: "fail", durationMs: 900, code: "tonemap.no-rpu" },
            { id: "hlg", outcome: "pass", durationMs: 900 },
            { id: "encode-av1", outcome: "fail", durationMs: 900, code: "selftest.ffmpeg-failed" },
          ],
        },
      },
    ],
  },
  catalog: {
    copies: async () =>
      [
        { id: "cp_t9mmmcycxpb2pka3", itemId: version.itemId, edition: null, audioLanguage: "en", versions: [version] },
      ] as never,
  },
  itemName: async () => "The Glass Harbour",
  device: async () => ({ name: `Living room ${SECRET.device}`, appVersion: "0.3.0" }),
  adminNames: async () => ["Max"],
  sessionOwner: async (ps) => sessions.get(ps),
  clientProfile: (platform, modelYear) => newestClientProfile(db, platform, modelYear),
  now,
});
r.onKept((ps) => kept.push(ps));
events.onEvent((e) => e.type === "playback-report.sent" && sent.push(e.subject ?? ""));

const facts = (o: Partial<SessionFacts> = {}): SessionFacts => {
  const sessionId = `ps_01kav9ft00b9d5mpjtb9d5m${String(++n).padStart(3, "0")}`;
  sessions.set(sessionId, o.personId ?? PERSON);
  return {
    sessionId,
    personId: PERSON,
    personName: "Max",
    deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt",
    deviceName: "OLED55C1 · webOS 6.0",
    platform: "webos",
    deviceProfile: profile,
    itemId: version.itemId ?? "",
    copyId: "cp_t9mmmcycxpb2pka3",
    version,
    decision,
    jobId: JOB,
    ...o,
  };
};
const rowOf = async (ps: string) => (await db.db.select().from(report).where(eq(report.sessionId, ps)))[0];
const at = (ms: number) => new Date(clock + ms).toISOString();

beforeEach(async () => {
  captures = [];
  kept.length = 0;
  await db.db.delete(report);
});

test("planted secrets: the stored report and its reads hold none", async () => {
  const f = facts();
  await r.open(f);
  captures = [
    {
      jobId: JOB,
      attempt: 1,
      capture: {
        argv: [
          "ffmpeg",
          "-headers",
          `Authorization: Bearer ${SECRET.worker}`,
          "-i",
          `http://catodi:8080/s/${SECRET.share}/v/ps_x`,
          `/cache/jobs/${JOB}/a1/seg_%05d.m4s`,
        ],
        exitCode: 1,
        signal: null,
        stderrTail: `[hevc_cuvid] No device\nopen /s/${SECRET.share}/hls/x failed; agent ${SECRET.agent}\ntmdb ${SECRET.jwt}`,
        durationMs: 1200,
      },
    },
  ];
  await r.events(f.sessionId, {
    events: [
      { at: at(0), kind: "error", positionMs: 1000, detail: `MEDIA_ERR ${SECRET.session}` },
      { at: at(0), kind: "quality", positionMs: 1000, detail: `sealed ${SECRET.sealed}` },
    ],
    error: {
      code: "media.decode",
      message: `failed at /s/${SECRET.share}/hls/jb/seg_00001.m4s cookie=${SECRET.cookie}`,
    },
  });
  const { reportId } = await r.tap(PERSON, f.sessionId, `It froze. My key is apikey=${SECRET.apiKey} ${SECRET.device}`);
  await r.close(f.sessionId, false);

  const stored = JSON.stringify(await rowOf(f.sessionId));
  expect(leaks(stored)).toEqual([]);
  const read = await r.get(reportId);
  expect(leaks(JSON.stringify(read))).toEqual([]);
  expect(leaks(JSON.stringify(await r.list({ limit: 10 })))).toEqual([]);
  // Redacted, not emptied: the shapes stay readable.
  expect(read.ffmpeg[0]?.argv).toContain("http://catodi:8080/s/…/v/ps_x");
  expect(read.ffmpeg[0]?.stderrTail).toContain("[hevc_cuvid] No device");
  expect(read.client.deviceName).toBe("Living room ctk_d_[redacted]");
  expect(read.person).toEqual({ id: PERSON, name: "Max" });
});

test("a forced failure: the job fails, the report is kept with argv and stderr tail", async () => {
  const f = facts();
  await r.open(f);
  captures = [
    {
      jobId: JOB,
      attempt: 1,
      capture: {
        argv: ["ffmpeg", "-hwaccel", "cuda", "-i", "/media/film.mkv"],
        exitCode: 187,
        signal: null,
        stderrTail: "Impossible to convert between the formats supported by the filter",
        durationMs: 300,
      },
    },
  ];
  await r.jobFailed(JOB, "ffmpeg.failed");
  expect((await rowOf(f.sessionId))?.state).toBe("kept");
  await r.close(f.sessionId, false);
  captures = []; // the job and its captures are pruned later; the report keeps its copy
  const [summary] = (await r.list({ limit: 10 })).items;
  expect(summary).toMatchObject({ triggers: ["job-failed"], errorCode: "ffmpeg.failed", mode: "transcode" });
  const full = await r.get(summary?.id ?? "");
  expect(full.ffmpeg).toEqual([
    expect.objectContaining({
      jobId: JOB,
      attempt: 1,
      exitCode: 187,
      argv: ["ffmpeg", "-hwaccel", "cuda", "-i", "/media/film.mkv"],
    }),
  ]);
  expect(full.ffmpeg[0]?.stderrTail).toContain("Impossible to convert");
  expect(full.worker).toMatchObject({ id: WK, backend: "nvenc", selftest: { passed: 2, failed: 1, unsupported: 1 } });
  expect(full.file.streams).toHaveLength(2);
  expect(full.decision.mode).toBe("transcode");
});

test("a job that fails after the session closed still freezes argv and stderr tail into the report", async () => {
  const f = facts();
  await r.open(f);
  await r.close(f.sessionId, false);
  captures = [
    {
      jobId: JOB,
      attempt: 3,
      capture: {
        argv: ["ffmpeg", "-i", "/media/film.mkv"],
        exitCode: 1,
        signal: null,
        stderrTail: "late",
        durationMs: 9,
      },
    },
  ];
  await r.jobFailed(JOB, "ffmpeg.failed");
  captures = [];
  const row = await rowOf(f.sessionId);
  expect(row).toMatchObject({ state: "kept", dropAt: null });
  const full = await r.get(row?.id ?? "");
  expect(full.ffmpeg).toEqual([expect.objectContaining({ attempt: 3, argv: ["ffmpeg", "-i", "/media/film.mkv"] })]);
  expect(full.ffmpeg[0]?.stderrTail).toBe("late");
  expect(full.worker).toMatchObject({ id: WK });
});

test("a job its worker lost keeps the report; the player's new session marks it recovered once it plays", async () => {
  const f = facts();
  await r.open(f);
  await r.jobFailed(JOB, "job.lost");
  await r.close(f.sessionId, false);
  const id = (await rowOf(f.sessionId))?.id ?? "";
  expect((await r.get(id)).recoveredBy).toBeNull();
  await r.recovered(f.sessionId, "ps_01kav9ft00b9d5mpjtb9d5mpjv");
  expect(await r.get(id)).toMatchObject({ triggers: ["job-failed"], recoveredBy: "ps_01kav9ft00b9d5mpjtb9d5mpjv" });
  expect((await r.list({ limit: 10 })).items[0]).toMatchObject({
    errorCode: "job.lost",
    recoveredBy: expect.any(String),
  });
  // The session that recovered: no report of its own while it plays on fine (a draft), its report once kept.
  expect((await r.get(id)).recoveredReport).toBeNull();
  const next = facts();
  await r.open(next);
  await r.recovered(f.sessionId, next.sessionId);
  expect(await r.get(id)).toMatchObject({ recoveredBy: next.sessionId, recoveredReport: null });
  const { reportId } = await r.tap(PERSON, next.sessionId, "Froze again");
  expect((await r.get(id)).recoveredReport).toBe(reportId);
  expect((await r.get(reportId)).recoveredReport).toBeNull();
});

test("triggers: a stall over 5 s, a fallback and a player error keep; a short stall does not", async () => {
  const f = facts();
  await r.open(f);
  const short = await r.events(f.sessionId, {
    events: [
      { at: at(0), kind: "stall", positionMs: 60_000 },
      { at: at(3000), kind: "stall-end", positionMs: 60_000 },
      { at: at(4000), kind: "seek", positionMs: 90_000 },
    ],
    waits: [
      { segment: 10, ms: 200, outcome: "served" },
      { segment: 11, ms: 900, outcome: "served" },
      { segment: 12, ms: 400, outcome: "served" },
    ],
    firstSegmentMs: 350,
    restarts: 1,
    throttles: 2,
  });
  expect(short.kept).toBe(false);
  expect((await rowOf(f.sessionId))?.state).toBe("draft");
  // A stall that started in one heartbeat and ended in the next.
  await r.events(f.sessionId, { events: [{ at: at(10_000), kind: "stall", positionMs: 95_000 }] });
  const long = await r.events(f.sessionId, { events: [{ at: at(16_500), kind: "stall-end", positionMs: 95_000 }] });
  expect(long.kept).toBe(true);
  await r.events(f.sessionId, { events: [], fallback: true, jobId: "jb_01kav9ft00b9d5mpjtb9d5mzzz" });
  const row = await rowOf(f.sessionId);
  expect(row?.state).toBe("kept");
  expect(row?.triggers).toEqual(["stall", "fallback"]);
  expect(row?.jobIds).toEqual([JOB, "jb_01kav9ft00b9d5mpjtb9d5mzzz"]);
  const t = (await r.get(row?.id ?? "")).timings;
  expect(t).toMatchObject({ firstSegmentMs: 350, seeks: 1, restarts: 1, throttles: 2 });
  expect(t.segmentWaits).toEqual({ count: 3, p50Ms: 400, maxMs: 900 });
  expect(t.stalls).toEqual([
    { atMs: 60_000, durationMs: 3000 },
    { atMs: 95_000, durationMs: 6500 },
  ]);
});

test("a session that ended without a picture is kept as a stall, with its waits", async () => {
  const f = facts();
  await r.open(f);
  const waits = [{ segment: 874, ms: 15_029, outcome: "timeout" as const }];
  expect((await r.events(f.sessionId, { events: [], waits, neverStarted: true })).kept).toBe(true);
  const row = await rowOf(f.sessionId);
  expect(row).toMatchObject({ state: "kept", triggers: ["stall"] });
  expect((await r.get(row?.id ?? "")).timings).toMatchObject({ firstSegmentMs: null, segmentWaits: { maxMs: 15_029 } });
});

test("a new stream's start after a track or quality switch is no stall trigger; a stall after it still is", async () => {
  const f = facts();
  await r.open(f);
  // PLAY-10: the switch, then the new stream loads for 5.7 s (Bleach, a recovery that played fine otherwise).
  await r.events(f.sessionId, {
    events: [
      { at: at(0), kind: "track", detail: "stream", positionMs: 67_000 },
      { at: at(5), kind: "stall", positionMs: 67_000 },
    ],
  });
  const switched = await r.events(f.sessionId, {
    events: [
      { at: at(10), kind: "pause", positionMs: 67_000 },
      { at: at(5700), kind: "stall-end", positionMs: 66_000 },
      { at: at(6000), kind: "quality", detail: "720p", positionMs: 66_000 },
      { at: at(6010), kind: "stall", positionMs: 66_000 },
      { at: at(12_000), kind: "stall-end", positionMs: 66_000 },
    ],
  });
  expect(switched.kept).toBe(false);
  expect((await rowOf(f.sessionId))?.state).toBe("draft");
  const later = await r.events(f.sessionId, {
    events: [
      { at: at(20_000), kind: "stall", positionMs: 80_000 },
      { at: at(26_000), kind: "stall-end", positionMs: 80_000 },
    ],
  });
  expect(later.kept).toBe(true);
});

test("the last 50 player events and 20 errors", async () => {
  const f = facts();
  await r.open(f);
  for (let i = 0; i < 30; i++)
    await r.events(f.sessionId, {
      events: [
        { at: at(i), kind: "play", positionMs: i },
        { at: at(i), kind: "pause", positionMs: i },
      ],
      error: { code: `e${i}`, message: "x" },
    });
  const g = await r.get((await rowOf(f.sessionId))?.id ?? "");
  expect(g.player.events).toHaveLength(50);
  expect(g.player.events.at(-1)?.positionMs).toBe(29);
  expect(g.player.errors).toHaveLength(20);
  expect(g.player.errors[0]?.code).toBe("e10");
});

test("the report names the build that played and the player error's native domain and code", async () => {
  // Mayday on an iPad (6 Dec 2026): the report said only appVersion 0.0.1 (the sign-in's) and "Cannot Open".
  const f = facts({ deviceProfile: { ...profile, appVersion: "0.0.2", appBuild: "202612061755" } });
  await r.open(f);
  await r.events(f.sessionId, {
    events: [],
    error: {
      code: "player.native",
      message: "Cannot Open (AVFoundationErrorDomain -11828; CoreMediaErrorDomain -12642)",
      domain: "AVFoundationErrorDomain",
      nativeCode: "-11828",
    },
  });
  const g = await r.get((await rowOf(f.sessionId))?.id ?? "");
  expect(g.client).toMatchObject({ appVersion: "0.0.2", appBuild: "202612061755" });
  expect(g.player.errors).toEqual([
    {
      code: "player.native",
      message: "Cannot Open (AVFoundationErrorDomain -11828; CoreMediaErrorDomain -12642)",
      domain: "AVFoundationErrorDomain",
      nativeCode: "-11828",
    },
  ]);
  // An older app sends neither: the sign-in's version, no build, no domain.
  const old = facts();
  await r.open(old);
  await r.events(old.sessionId, { events: [], error: { code: "media.4", message: "x" } });
  const o = await r.get((await rowOf(old.sessionId))?.id ?? "");
  expect(o.client).toMatchObject({ appVersion: "0.3.0", appBuild: null });
  expect(o.player.errors).toEqual([{ code: "media.4", message: "x", domain: null, nativeCode: null }]);
});

test("one tap: sent to the admins, a capture asked for, the note kept", async () => {
  const f = facts();
  await r.open(f);
  const out = await r.tap(PERSON, f.sessionId, "Audio out of sync");
  expect(out.sentTo).toEqual(["Max"]);
  expect(kept).toEqual([f.sessionId]);
  const row = await rowOf(f.sessionId);
  expect(row).toMatchObject({ id: out.reportId, state: "sent", triggers: ["tap"] });
  expect(row?.sentAt).not.toBeNull();
  const g = await r.get(out.reportId);
  expect(g.note).toBe("Audio out of sync");
  // Someone else's session, and one that never existed: the same 404.
  for (const who of [OTHER])
    await expect(r.tap(who, f.sessionId, undefined)).rejects.toMatchObject({
      def: { code: "playback.session-not-found" },
    });
  await expect(r.tap(PERSON, "ps_01kav9ft00b9d5mpjtb9d5mnone", undefined)).rejects.toMatchObject({
    def: { code: "playback.session-not-found" },
  });
});

test("a clean end drops the draft after 10 minutes; a late tap still finds it, a later one gets report.gone", async () => {
  const late = facts();
  const gone = facts();
  await r.open(late);
  await r.open(gone);
  await r.close(late.sessionId, true);
  await r.close(gone.sessionId, true);
  clock += DROP_AFTER_MS - 1000;
  await r.tap(PERSON, late.sessionId, "it stuttered at the start");
  clock += 2000;
  await r.prune();
  expect((await rowOf(late.sessionId))?.state).toBe("sent");
  expect(await rowOf(gone.sessionId)).toBeUndefined();
  const err = await r.tap(PERSON, gone.sessionId, undefined).catch((e) => e);
  expect(err).toBeInstanceOf(Problem);
  expect((err as Problem).def.code).toBe("report.gone");
  await expect(r.get((await rowOf(late.sessionId))?.id ?? "")).resolves.toMatchObject({ state: "sent" });
});

test("retention: kept 30 days, sent until resolved, resolved 30 days more; drafts are never listed", async () => {
  const fk = facts();
  const fs = facts();
  const fd = facts();
  for (const f of [fk, fs, fd]) await r.open(f);
  await r.events(fk.sessionId, { events: [], fallback: true });
  const { reportId } = await r.tap(PERSON, fs.sessionId, undefined);
  expect((await r.list({ limit: 10 })).items.map((i) => i.sessionId).sort()).toEqual(
    [fk.sessionId, fs.sessionId].sort(),
  );
  expect((await r.list({ state: "open", limit: 10 })).items).toHaveLength(2); // whoever noticed it
  await expect(r.get((await rowOf(fd.sessionId))?.id ?? "")).rejects.toMatchObject({
    def: { code: "report.not-found" },
  });
  clock += KEEP_MS + 1000;
  await r.prune();
  expect(await rowOf(fk.sessionId)).toBeUndefined();
  expect(await rowOf(fd.sessionId)).toBeUndefined();
  expect((await r.list({ state: "open", limit: 10 })).items.map((i) => i.id)).toEqual([reportId]);
  const resolved = await r.resolve(reportId, "Re-encoded the file", "us_admin");
  expect(resolved).toMatchObject({ state: "resolved", resolution: "Re-encoded the file" });
  expect((await r.list({ state: "resolved", limit: 10 })).items).toHaveLength(1);
  expect((await r.list({ state: "open", limit: 10 })).items).toEqual([]);
  clock += KEEP_MS - 1000;
  await r.prune();
  expect(await rowOf(fs.sessionId)).toBeDefined();
  clock += 2000;
  await r.prune();
  expect(await rowOf(fs.sessionId)).toBeUndefined();
});

test("list pages newest first", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    clock += 1000;
    const f = facts();
    await r.open(f);
    ids.push((await r.tap(PERSON, f.sessionId, undefined)).reportId);
  }
  const p1 = await r.list({ limit: 2 });
  expect(p1.items.map((i) => i.id)).toEqual([ids[2], ids[1]] as string[]);
  const p2 = await r.list({ limit: 2, cursor: p1.nextCursor ?? "" });
  expect(p2.items.map((i) => i.id)).toEqual([ids[0]] as string[]);
  expect(p2.nextCursor).toBeNull();
});

test("the self-test matrix puts each case next to its expected result", async () => {
  const [row] = await r.selftests();
  expect(row).toMatchObject({ workerId: WK, backend: "nvenc", device: "RTX 5090", at: "2026-11-24T03:00:00.000Z" });
  expect(row?.cases).toEqual([
    { id: "h264-sdr", outcome: "pass", expected: "pass", ssim: 0.99, speed: 12, code: null },
    { id: "dv-5", outcome: "fail", expected: "pass", ssim: null, speed: null, code: "tonemap.no-rpu" },
    { id: "hlg", outcome: "pass", expected: "pass", ssim: null, speed: null, code: null },
    // This worker registered without an AV1 encoder, so its AV1 case is no failure.
    {
      id: "encode-av1",
      outcome: "unsupported",
      expected: "unsupported",
      ssim: null,
      speed: null,
      code: "selftest.ffmpeg-failed",
    },
  ]);
  // The tool's brief: counts, and only the case that did not come out as expected.
  expect(selftestBrief(row as NonNullable<typeof row>)).toMatchObject({
    counts: { pass: 2, fail: 1, unsupported: 1 },
    unexpected: [{ id: "dv-5", outcome: "fail", code: "tonemap.no-rpu" }],
  });
});

test("diagnosis on the C1's reference profile names the quirks and every version's reasons", async () => {
  const d = await r.diagnose({} as Viewer, { itemId: version.itemId ?? "", platform: "webos" });
  expect(d.quirks.length).toBeGreaterThan(0);
  expect(d.profileSource).toBe("reference");
  expect(d.deviceProfile.audio.some((a) => a.codec === "truehd")).toBe(false);
  expect(d.versions).toHaveLength(1);
  expect(d.versions[0]?.versionId).toBe(version.id);
  expect(d.chosen.mode).not.toBe("direct-play");
  expect(d.chosen.reasons.map((x) => x.code)).toContain("quirk");
});

test("PLAY-12: a diagnosis prefers the newest profile a real client reported, else the reference", async () => {
  const row = (id: string, at: string, deviceProfile: DeviceProfile) => ({
    id,
    personId: PERSON,
    personName: "Max",
    deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt",
    deviceName: "TV",
    platform: deviceProfile.platform,
    itemId: version.itemId ?? "",
    copyId: "cp_t9mmmcycxpb2pka3",
    versionId: version.id,
    mode: "direct-play" as const,
    reasons: [],
    deviceProfile,
    startMs: 0,
    positionMs: 0,
    startedAt: new Date(at),
    heartbeatAt: new Date(at),
  });
  // The C1 as tv-web measured it: it reports TrueHD and MKV (the quirks still trim TrueHD), no HEVC Main 10 here.
  const measured: DeviceProfile = {
    ...profile,
    model: "OLED55C1PUB",
    containers: ["mp4", "matroska"],
    video: [{ codec: "h264", maxWidth: 3840, maxHeight: 2160, bitDepths: [8], ranges: ["sdr"], interlaced: true }],
  };
  await db.db.insert(playbackSession).values([
    row("ps_play12old", "2026-11-20T20:00:00Z", { ...measured, model: "older" }),
    row("ps_play12new", "2026-11-23T20:00:00Z", {
      ...measured,
      bandwidthKbps: 4000,
      network: "cellular",
      maxHeight: 720,
      loadFailed: true,
    }),
    // A cast session is newer, on "other": never a measured profile.
    row("ps_play12cast", "2026-11-24T19:00:00Z", CAST_PROFILE),
  ]);
  try {
    const d = await r.diagnose({} as Viewer, { itemId: version.itemId ?? "", platform: "webos" });
    expect(d.profileSource).toBe("client");
    expect(d.profileAt).toBe("2026-11-23T20:00:00.000Z");
    expect(d.deviceProfile.model).toBe("OLED55C1PUB");
    // Device data only: that person's connection and Quality pick stay theirs.
    expect(d.deviceProfile).not.toHaveProperty("bandwidthKbps");
    expect(d.deviceProfile).not.toHaveProperty("maxHeight");
    expect(d.deviceProfile).not.toHaveProperty("loadFailed");
    expect(d.deviceProfile.network).toBe("unknown");
    expect(d.deviceProfile.audio.some((a) => a.codec === "truehd")).toBe(false);
    expect(d.quirks).toContain("webos6-no-truehd");
    // Another model year has no client yet: the reference.
    const y = await r.diagnose({} as Viewer, { itemId: version.itemId ?? "", platform: "webos", modelYear: 2023 });
    expect(y).toMatchObject({ profileSource: "reference", profileAt: null, deviceProfile: { modelYear: 2023 } });
    expect((await r.diagnose({} as Viewer, { itemId: version.itemId ?? "", platform: "other" })).profileSource).toBe(
      "reference",
    );
    const sent = await r.diagnose({} as Viewer, { itemId: version.itemId ?? "", deviceProfile: measured });
    expect(sent.profileSource).toBe("sent");
  } finally {
    await db.db.delete(playbackSession);
  }
});

test("PLAY-4: a refused start's report is listed for the admins with what the workers could do", async () => {
  const f = facts({
    jobId: null,
    decision: {
      mode: "transcode",
      versionId: version.id,
      reasons: [{ code: "video-codec", params: { codec: "av1" } }],
    },
    workers: { fresh: 0, encode: [], tonemap: [], maxHeight: null },
  });
  await r.open(f);
  await r.events(f.sessionId, { events: [], error: { code: "playback.no-worker", message: "no worker" } });
  await r.close(f.sessionId, false);
  const item = (await r.list({ limit: 50 })).items.find((x) => x.sessionId === f.sessionId);
  expect(item).toMatchObject({ triggers: ["player-error"], errorCode: "playback.no-worker", mode: "transcode" });
  const full = await r.get(item?.id as string);
  expect(full.workers).toEqual({ fresh: 0, encode: [], tonemap: [], maxHeight: null });
  expect(full.decision.reasons).toEqual([{ code: "video-codec", params: { codec: "av1" } }]);
  expect(full.deviceProfile.platform).toBe("webos");
  expect(full.file.versionId).toBe(version.id);
  expect(full.worker).toBeNull();
});
