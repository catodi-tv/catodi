// video.reports (spec.md): one playback report per session. A draft from the session's start, kept by a trigger
// (a job failure, a player error, a stall over 5 s, a fallback, a tap), redacted through the kernel's log masker
// before every write, read by admins and agents, pruned by trigger. Also the diagnosis and the self-test matrix.
import type { Audit } from "@catodi/audit";
import { defineActivity } from "@catodi/audit";
import type { playbackReports as contract, playback as pcontract } from "@catodi/contract";
import type { Version } from "@catodi/files";
import { newId } from "@catodi/ids";
import type { Jobs } from "@catodi/jobs";
import type { Workers } from "@catodi/jobs/workers";
import { defineError, maskTokens, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events } from "@catodi/kernel/events";
import { applyQuirks, type Decision, DeviceProfile, decide } from "@catodi/playback-decision";
import { type ReferenceName, reference } from "@catodi/playback-decision/reference";
import { type Backend, EXPECTED, type GoldenCaseId } from "@catodi/transcode";
import { and, asc, desc, eq, inArray, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { type Catalog, catalogErrors, type Viewer } from "../catalog/index.ts";
import { CAST_DEVICE } from "../playback/cast.ts";
import {
  limitsOf,
  pickAudio,
  playbackErrors,
  type ReportEvents,
  type SessionFacts,
  type WorkerFacts,
} from "../playback/playback.ts";
import { playbackSession } from "../playback/schema.ts";
import { report } from "./schema.ts";

export type PlaybackReport = z.infer<typeof contract.PlaybackReport>;
export type ReportSummary = z.infer<typeof contract.ReportSummary>;
export type Trigger = z.infer<typeof contract.ReportTrigger>;
type PlayerEvent = z.infer<typeof pcontract.PlayerEvent>;
type Capture = PlaybackReport["ffmpeg"][number];

export const reportErrors = {
  notFound: defineError({ code: "report.not-found", status: 404, title: "There is no such playback report." }),
  gone: defineError({
    code: "report.gone",
    status: 404,
    title: "This playback went fine and its report was already dropped. Report it again if it happens again.",
  }),
};

export const reportActivity = {
  resolved: defineActivity("playback-report.resolved", z.object({})),
};

/** A draft without a trigger stays this long after the session ended, so a late tap still finds it. */
export const DROP_AFTER_MS = 10 * 60_000;
export const STALL_MS = 5000;
const DAY_MS = 24 * 3600_000;
/** Kept and resolved reports live this long; sent ones until resolved, then this long. */
export const KEEP_MS = 30 * DAY_MS;
export const MAX_REPORTS = 2000;

/** Everything of `PlaybackReport` that is not a column, plus what timings and the summary are computed from. */
type Data = Pick<
  PlaybackReport,
  "person" | "note" | "resolution" | "client" | "deviceProfile" | "file" | "decision"
> & {
  worker: PlaybackReport["worker"];
  /** Only a refused start has it (older rows lack it). */
  workers?: PlaybackReport["workers"];
  ffmpeg: Capture[];
  itemName: string;
  errorCode: string | null;
  firstSegmentMs: number | null;
  waitsMs: number[];
  stalls: { atMs: number; durationMs: number }[];
  /** `load`: the stall is a new stream's start after a track or quality switch, timed but no trigger. */
  stallStart: { at: string; positionMs: number; load?: boolean } | null;
  seeks: number;
  restarts: number;
  throttles: number;
  errors: { code: string; message: string; domain?: string | null; nativeCode?: string | null }[];
  events: PlayerEvent[];
  /** The session that went on after a worker loss ended this one (`recovered`). */
  recoveredBy?: string;
};
type Row = typeof report.$inferSelect;

/** Every string in a value through the log masker (no depth limit: the report's shape is ours and finite). */
export function redact<T>(v: T): T {
  if (typeof v === "string") return maskTokens(v) as T;
  if (Array.isArray(v)) return v.map(redact) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact(x)])) as T;
  return v;
}

const last = <T>(xs: T[], n: number) => xs.slice(Math.max(0, xs.length - n));

/** The platform's reference profile from the decision package, for a diagnosis without a sent profile. */
const REFERENCE_OF: Record<DeviceProfile["platform"], ReferenceName> = {
  webos: "c1",
  tizen: "tizen",
  android: "androidPhone",
  "android-tv": "androidTv",
  ios: "iphone",
  tvos: "iphone",
  web: "chrome",
  other: "chrome",
};

/**
 * The newest device profile a client of `platform` (and `modelYear`) sent at a session start (PLAY-12): measured by
 * the app, so a diagnosis without a profile prefers it to the vendor-page reference. Cast sessions carry the server's
 * own Chromecast floor, not a measurement, and are left out.
 */
export async function newestClientProfile(db: Db, platform: DeviceProfile["platform"], modelYear?: number) {
  const [s] = await db.db
    .select({ profile: playbackSession.deviceProfile, at: playbackSession.startedAt })
    .from(playbackSession)
    .where(
      and(
        eq(playbackSession.platform, platform),
        sql`${playbackSession.deviceProfile}->>'model' is distinct from ${CAST_DEVICE}`,
        ...(modelYear ? [sql`${playbackSession.deviceProfile}->>'modelYear' = ${String(modelYear)}`] : []),
      ),
    )
    .orderBy(desc(playbackSession.startedAt))
    .limit(1);
  return s && { profile: s.profile as DeviceProfile, at: s.at };
}

export type DiagnosisInput = {
  itemId: string;
  copyId?: string;
  deviceProfile?: DeviceProfile;
  platform?: DeviceProfile["platform"];
  modelYear?: number;
};

export type ReportsDeps = {
  db: Db;
  events: Pick<Events, "emit">;
  audit: Pick<Audit, "record">;
  jobs: Pick<Jobs, "row">;
  workers: Pick<Workers, "list" | "captures" | "selftests">;
  catalog: Pick<Catalog, "copies">;
  /** The item's name for the list: the title, and `S01E02` for an episode. */
  itemName(itemId: string): Promise<string>;
  /** The signed-in device (core/identity): its own name and app version. */
  device(personId: string, deviceId: string): Promise<{ name: string; appVersion: string } | undefined>;
  /** Display names of the enabled admins: who a tap was sent to. */
  adminNames(): Promise<string[]>;
  /** Who a playback session belongs to (video.playback's table), to tell `report.gone` from someone else's. */
  sessionOwner(ps: string): Promise<string | undefined>;
  /**
   * The newest device profile a client of this platform (and model year) sent at a session start (video.playback's
   * table, PLAY-12): measured by the app, so it beats the vendor-page reference.
   */
  clientProfile?(
    platform: DeviceProfile["platform"],
    modelYear?: number,
  ): Promise<{ profile: DeviceProfile; at: Date } | undefined>;
  now?: () => number;
};

export type Reports = ReturnType<typeof createReports>;

/** Older chips of a backend have no AV1 encoder (Intel UHD 770): their worker registers without it, so that is no failure. */
const noAv1 = (w: { capabilities: unknown }, id: string) =>
  id === "encode-av1" && (w.capabilities as { encode?: string[] }).encode?.includes("av1") === false;

export function createReports(deps: ReportsDeps) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  const at = (plus = 0) => new Date(now() + plus);
  let kept: ((ps: string) => void) | undefined;

  const bySession = async (tx: typeof d, ps: string) =>
    (await tx.select().from(report).where(eq(report.sessionId, ps)).for("update"))[0];

  /** The worker that ran the session's newest job, from its registration and last self-test. */
  async function workerOf(jobIds: string[]): Promise<PlaybackReport["worker"]> {
    for (const id of [...jobIds].reverse()) {
      const wk = (await deps.jobs.row(id))?.claimedBy;
      if (!wk) continue;
      const w = (await deps.workers.list()).workers.find((x) => x.id === wk);
      if (!w) return null;
      const st = (await deps.workers.selftests()).find((s) => s.workerId === wk);
      const count = (o: string) =>
        st?.result.cases.filter((c) => (noAv1(w, c.id) ? "unsupported" : c.outcome) === o).length ?? 0;
      const caps = w.capabilities as {
        backend: string;
        host?: string;
        device?: string;
        driver?: string;
        ffmpeg?: string;
      };
      return redact({
        id: w.id,
        name: w.name,
        host: caps.host ?? "",
        backend: caps.backend,
        device: caps.device ?? null,
        driver: caps.driver ?? null,
        ffmpeg: caps.ffmpeg ?? "",
        selftest: st
          ? { at: st.at, passed: count("pass"), failed: count("fail"), unsupported: count("unsupported") }
          : null,
      });
    }
    return null;
  }

  async function capturesOf(jobIds: string[]): Promise<Capture[]> {
    const rows = await deps.workers.captures(jobIds);
    return redact(
      rows.map((r) => {
        const c = r.capture as Omit<Capture, "jobId" | "attempt">;
        return {
          jobId: r.jobId,
          attempt: r.attempt,
          argv: c.argv,
          exitCode: c.exitCode,
          signal: c.signal,
          stderrTail: c.stderrTail,
          durationMs: c.durationMs,
        };
      }),
    );
  }

  /** Adds triggers; a draft becomes kept and is no longer dropped. */
  function keep(row: Row, fired: Trigger[]) {
    const triggers = [...new Set([...row.triggers, ...fired])];
    const state = row.state === "draft" && triggers.length ? "kept" : row.state;
    return { triggers, state, dropAt: triggers.length ? null : row.dropAt };
  }

  /** A draft whose session already closed became kept: close() skipped freeze() for it, so the caller freezes. */
  const lateKeep = (row: Row, k: ReturnType<typeof keep>) =>
    !!row.closedAt && row.state === "draft" && k.state === "kept";

  function view(row: Row): PlaybackReport {
    const x = row.data as Data;
    const waits = x.waitsMs.toSorted((a, b) => a - b);
    return {
      id: row.id,
      sessionId: row.sessionId,
      state: row.state as PlaybackReport["state"],
      triggers: row.triggers as Trigger[],
      createdAt: row.createdAt.toISOString(),
      sentAt: row.sentAt?.toISOString() ?? null,
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      resolution: x.resolution,
      person: x.person,
      note: x.note,
      // Rows from before the build was sent have none.
      client: { ...x.client, appBuild: x.client.appBuild ?? null },
      deviceProfile: x.deviceProfile,
      file: x.file,
      decision: x.decision,
      worker: x.worker,
      workers: x.workers ?? null,
      ffmpeg: x.ffmpeg,
      timings: {
        firstSegmentMs: x.firstSegmentMs,
        segmentWaits: {
          count: waits.length,
          p50Ms: waits[Math.floor((waits.length - 1) / 2)] ?? 0,
          maxMs: waits.at(-1) ?? 0,
        },
        stalls: x.stalls,
        seeks: x.seeks,
        restarts: x.restarts,
        // ponytail: preemption of a live job is not tracked yet (core.jobs preempts batch only); always 0.
        preemptions: 0,
        throttles: x.throttles,
      },
      player: {
        errors: x.errors.map((e) => ({ ...e, domain: e.domain ?? null, nativeCode: e.nativeCode ?? null })),
        events: x.events,
      },
      recoveredBy: x.recoveredBy ?? null,
      recoveredReport: null,
    };
  }

  /** A report that is no draft, or `report.not-found`. */
  async function visible(rp: string): Promise<Row> {
    const [row] = await d.select().from(report).where(eq(report.id, rp));
    if (!row || row.state === "draft") throw new Problem(reportErrors.notFound);
    return row;
  }

  const api = {
    /** video.playback calls this once: a tap asks the live job for a capture. */
    onKept(fn: (ps: string) => void) {
      kept = fn;
    },

    /** A session started: write its draft. */
    async open(s: SessionFacts) {
      const dev = await deps.device(s.personId, s.deviceId);
      const p = s.deviceProfile;
      const data: Data = {
        person: { id: s.personId, name: s.personName },
        note: null,
        resolution: null,
        client: {
          // This start's own version and build: the device row keeps the version from its sign-in.
          appVersion: p.appVersion ?? dev?.appVersion ?? "",
          appBuild: p.appBuild ?? null,
          platform: s.platform,
          deviceName: dev?.name ?? s.deviceName,
          model: p.model ?? null,
          modelYear: p.modelYear ?? null,
          os: p.os ?? null,
          network: p.network,
          bandwidthKbps: p.bandwidthKbps ?? null,
        },
        deviceProfile: applyQuirks(p).profile,
        file: fileOf(s.itemId, s.copyId, s.version),
        decision: s.decision,
        worker: null,
        workers: s.workers ?? null,
        ffmpeg: [],
        itemName: await deps.itemName(s.itemId),
        errorCode: null,
        firstSegmentMs: null,
        waitsMs: [],
        stalls: [],
        stallStart: null,
        seeks: 0,
        restarts: 0,
        throttles: 0,
        errors: [],
        events: [],
      };
      await d
        .insert(report)
        .values({
          id: newId("rp", now()),
          sessionId: s.sessionId,
          personId: s.personId,
          state: "draft",
          jobIds: s.jobId ? [s.jobId] : [],
          createdAt: at(),
          data: redact(data),
        })
        .onConflictDoNothing();
    },

    /** A heartbeat's player events and the origin's timings; `kept` when a trigger fired now. */
    async events(ps: string, e: ReportEvents): Promise<{ kept: boolean }> {
      const out = await d.transaction(async (tx) => {
        const row = await bySession(tx as unknown as typeof d, ps);
        if (!row) return { kept: false, late: null };
        const x = row.data as Data;
        const fired: Trigger[] = [];
        if (e.error) {
          x.errors = last([...x.errors, e.error], 20);
          x.errorCode = e.error.code;
          fired.push("player-error");
        }
        let prev = x.events.at(-1);
        for (const ev of e.events) {
          if (ev.kind === "seek") x.seeks++;
          if (ev.kind === "error") {
            fired.push("player-error");
            x.errorCode ??= ev.detail ?? null;
          }
          if (ev.kind === "stall") {
            const load = prev?.kind === "quality" || (prev?.kind === "track" && prev.detail === "stream");
            x.stallStart = { at: ev.at, positionMs: ev.positionMs, ...(load ? { load } : {}) };
          }
          if (ev.kind === "stall-end" && x.stallStart) {
            const ms = Date.parse(ev.at) - Date.parse(x.stallStart.at);
            x.stalls = last([...x.stalls, { atMs: x.stallStart.positionMs, durationMs: Math.max(0, ms) }], 50);
            if (ms > STALL_MS && !x.stallStart.load) fired.push("stall");
            x.stallStart = null;
          }
          prev = ev;
        }
        x.events = last([...x.events, ...e.events], 50);
        // ponytail: the last 1000 waits feed p50 and max; enough for a 2 h film at one wait per segment.
        if (e.waits) x.waitsMs = last([...x.waitsMs, ...e.waits.map((w) => w.ms)], 1000);
        x.firstSegmentMs ??= e.firstSegmentMs ?? null;
        if (e.restarts !== undefined) x.restarts = e.restarts;
        if (e.throttles !== undefined) x.throttles = e.throttles;
        if (e.fallback) fired.push("fallback");
        if (e.neverStarted) fired.push("stall");
        const jobIds = e.jobId && !row.jobIds.includes(e.jobId) ? [...row.jobIds, e.jobId] : row.jobIds;
        const k = keep(row, fired);
        await tx
          .update(report)
          .set({ ...k, jobIds, data: redact(x) })
          .where(eq(report.id, row.id));
        return { kept: fired.length > 0, late: lateKeep(row, k) ? { ...row, jobIds, data: x } : null };
      });
      if (out.late) await freeze(out.late);
      return { kept: out.kept };
    },

    /** A live job of some session failed (an attempt, or for good): keep its report. */
    async jobFailed(jobId: string, code: string | null) {
      const late = await d.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(report)
          .where(sql`${report.jobIds} @> ${JSON.stringify([jobId])}::jsonb`)
          .for("update");
        if (!row) return null;
        const x = row.data as Data;
        x.errorCode = code ?? x.errorCode;
        const k = keep(row, ["job-failed"]);
        await tx
          .update(report)
          .set({ ...k, data: redact(x) })
          .where(eq(report.id, row.id));
        return lateKeep(row, k) ? { ...row, data: x } : null;
      });
      // The last retry can fail after the player gave up: the session closed as a draft, so freeze it now.
      if (late) await freeze(late);
    },

    /** The session ended: a draft is dropped soon; a kept report gets every capture and the worker. */
    async close(ps: string, _clean: boolean) {
      const [row] = await d.select().from(report).where(eq(report.sessionId, ps));
      if (!row || row.closedAt) return;
      if (row.state === "draft") {
        // ponytail: an unclean end (the player vanished) without a trigger is dropped too; it is not a trigger.
        await d
          .update(report)
          .set({ closedAt: at(), dropAt: at(DROP_AFTER_MS) })
          .where(eq(report.id, row.id));
        return;
      }
      await freeze(row);
    },

    /** A worker loss ended session `ps` and the player went on by itself in `by`, which plays now. */
    async recovered(ps: string, by: string) {
      await d.transaction(async (tx) => {
        const row = await bySession(tx as unknown as typeof d, ps);
        if (row)
          await tx
            .update(report)
            .set({ data: { ...(row.data as Data), recoveredBy: by } })
            .where(eq(report.id, row.id));
      });
    },

    /** One tap: keep the report as `tap`, mark it sent, tell the admins. */
    async tap(personId: string, ps: string, note: string | undefined) {
      const out = await d.transaction(async (tx) => {
        const row = await bySession(tx as unknown as typeof d, ps);
        if (!row) {
          const owner = await deps.sessionOwner(ps);
          throw new Problem(owner === personId ? reportErrors.gone : playbackErrors.sessionNotFound);
        }
        if (row.personId !== personId) throw new Problem(playbackErrors.sessionNotFound);
        const x = row.data as Data;
        if (note) x.note = note;
        const k = keep(row, ["tap"]);
        await tx
          .update(report)
          .set({ ...k, state: "sent", sentAt: at(), resolvedAt: null, data: redact(x) })
          .where(eq(report.id, row.id));
        await deps.events.emit(tx, { type: "playback-report.sent", subject: row.id, audience: "admins", data: {} });
        return row;
      });
      kept?.(ps);
      // A tap after the end: the captures are there already.
      if (out.closedAt) await freeze(out);
      return { reportId: out.id, sentTo: await deps.adminNames() };
    },

    /** Reports, newest first (`open`: not resolved yet); `cursor` is the last ID of the previous page. */
    async list(q: { state?: PlaybackReport["state"] | "open"; cursor?: string; limit: number }) {
      const rows = await d
        .select()
        .from(report)
        .where(
          and(
            q.state === "open"
              ? inArray(report.state, ["kept", "sent"])
              : q.state
                ? eq(report.state, q.state)
                : ne(report.state, "draft"),
            q.cursor ? lt(report.id, q.cursor) : undefined,
          ),
        )
        .orderBy(desc(report.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const items: ReportSummary[] = page.map((r) => {
        const x = r.data as Data;
        return {
          id: r.id,
          sessionId: r.sessionId,
          state: r.state as PlaybackReport["state"],
          triggers: r.triggers as Trigger[],
          createdAt: r.createdAt.toISOString(),
          person: x.person,
          note: x.note,
          recoveredBy: x.recoveredBy ?? null,
          itemName: x.itemName,
          versionId: x.file.versionId,
          platform: x.client.platform,
          mode: x.decision.mode,
          errorCode: x.errorCode,
        };
      });
      return { items, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
    },

    /** One report; while its session runs, with the captures and worker so far. */
    async get(rp: string): Promise<PlaybackReport> {
      const row = await visible(rp);
      const r = view(row);
      // The session that recovered: its own report, when that one was kept too (no draft).
      if (r.recoveredBy) {
        const [by] = await d
          .select({ id: report.id })
          .from(report)
          .where(and(eq(report.sessionId, r.recoveredBy), ne(report.state, "draft")));
        r.recoveredReport = by?.id ?? null;
      }
      if (row.closedAt) return r;
      return { ...r, ffmpeg: await capturesOf(row.jobIds), worker: await workerOf(row.jobIds) };
    },

    async resolve(rp: string, resolution: string, by: string): Promise<PlaybackReport> {
      await visible(rp);
      await d.transaction(async (tx) => {
        const [row] = await tx.select().from(report).where(eq(report.id, rp)).for("update");
        if (!row) throw new Problem(reportErrors.notFound);
        const x = row.data as Data;
        x.resolution = resolution;
        await tx
          .update(report)
          .set({ state: "resolved", resolvedAt: at(), data: redact(x) })
          .where(eq(report.id, rp));
        await deps.audit.record(tx, { kind: reportActivity.resolved, actor: by, subject: rp });
      });
      return api.get(rp);
    },

    /** Retention by trigger (spec.md): drafts after their drop time (or a day, never closed), kept 30 days, resolved
     *  30 days after resolving, sent until resolved; then at most 2000, oldest resolved first, then oldest kept. */
    async prune() {
      const t = at();
      await d
        .delete(report)
        .where(
          or(
            and(eq(report.state, "draft"), or(lt(report.dropAt, t), lt(report.createdAt, at(-DAY_MS)))),
            and(eq(report.state, "kept"), lt(report.createdAt, at(-KEEP_MS))),
            and(eq(report.state, "resolved"), lt(report.resolvedAt, at(-KEEP_MS))),
          ),
        );
      for (const state of ["resolved", "kept"] as const) {
        const [{ n } = { n: 0 }] = await d
          .select({ n: sql<number>`count(*)::int` })
          .from(report)
          .where(ne(report.state, "draft"));
        const over = n - MAX_REPORTS;
        if (over <= 0) return;
        const old = await d
          .select({ id: report.id })
          .from(report)
          .where(eq(report.state, state))
          .orderBy(asc(report.createdAt))
          .limit(over);
        if (old.length)
          await d.delete(report).where(
            inArray(
              report.id,
              old.map((o) => o.id),
            ),
          );
      }
    },

    /** How an item would play on a device, every version of the copy with its reasons. */
    async diagnose(viewer: Viewer, input: DiagnosisInput) {
      const copies = await deps.catalog.copies(viewer, input.itemId);
      const copy = input.copyId ? copies.find((c) => c.id === input.copyId) : copies[0];
      if (!copy) throw new Problem(catalogErrors.notFound);
      const versions = copy.versions.filter((v) => !v.missingSince);
      // PLAY-12: what a real client measured beats the vendor pages; the reference only when none has played yet.
      let sent = input.deviceProfile;
      let profileSource: "sent" | "client" | "reference" = "sent";
      let profileAt: string | null = null;
      if (!sent) {
        const platform = input.platform ?? "web";
        const seen = await deps.clientProfile?.(platform, input.modelYear);
        const parsed = seen && DeviceProfile.safeParse(seen.profile);
        if (seen && parsed?.success) {
          // Someone else's session: only what the device decodes, never their connection, Quality pick or a fallback.
          const { bandwidthKbps: _b, network: _n, maxHeight: _m, loadFailed: _l, ...device } = parsed.data;
          sent = { ...device, network: "unknown" };
          profileSource = "client";
          profileAt = seen.at.toISOString();
        } else {
          sent = reference(REFERENCE_OF[platform]);
          if (input.modelYear) sent = { ...sent, modelYear: input.modelYear };
          profileSource = "reference";
        }
      }
      const { profile, quirks } = applyQuirks(sent);
      const lim = limitsOf((await deps.workers.list()).workers as unknown as WorkerFacts[], now());
      const decideOn = (vs: Version[]): Decision => {
        const first = vs[0];
        const audio = first ? pickAudio(first, copy.audioLanguage) : undefined;
        const audioTrack = first && audio ? first.streams.filter((s) => s.kind === "audio").indexOf(audio) : 0;
        return decide(vs, sent, { ...lim, audioTrack: Math.max(0, audioTrack), subtitle: null });
      };
      return {
        deviceProfile: profile,
        quirks,
        profileSource,
        profileAt,
        chosen: decideOn(versions),
        versions: versions.map((v) => {
          const r = decideOn([v]);
          return { versionId: v.id, mode: r.mode, reasons: r.reasons };
        }),
      };
    },

    /** Every registered worker's last golden-set run against `EXPECTED`. */
    async selftests(): Promise<z.infer<typeof contract.SelftestRow>[]> {
      const [{ workers }, runs] = await Promise.all([deps.workers.list(), deps.workers.selftests()]);
      return workers.map((w) => {
        const caps = w.capabilities as { backend: Backend; device?: string };
        const run = runs.find((r) => r.workerId === w.id);
        return {
          workerId: w.id,
          workerName: w.name,
          backend: caps.backend,
          device: caps.device ?? null,
          at: run?.at ?? null,
          cases: (run?.result.cases ?? []).map((c) => ({
            id: c.id,
            outcome: noAv1(w, c.id) ? "unsupported" : c.outcome,
            expected: noAv1(w, c.id)
              ? "unsupported"
              : (EXPECTED[c.id as GoldenCaseId]?.[run?.result.backend ?? caps.backend] ?? "pass"),
            ssim: c.ssim ?? null,
            speed: c.speed ?? null,
            code: c.code ?? null,
          })),
        };
      });
    },
  };
  return api;

  /** Copies the captures and the worker into a kept report once its session ended (jobs and captures are pruned). */
  async function freeze(row: Row) {
    const x = row.data as Data;
    x.ffmpeg = await capturesOf(row.jobIds);
    x.worker = await workerOf(row.jobIds);
    await d
      .update(report)
      .set({ closedAt: row.closedAt ?? at(), data: redact(x) })
      .where(eq(report.id, row.id));
  }
}

function fileOf(itemId: string, copyId: string, v: Version): PlaybackReport["file"] {
  return {
    itemId,
    copyId,
    versionId: v.id,
    container: v.container,
    sizeBytes: v.size,
    bitrateKbps: v.bitrateKbps,
    durationMs: v.durationMs,
    streams: v.streams,
  };
}
