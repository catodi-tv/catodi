import { afterAll, beforeEach, expect, test } from "bun:test";
import postgres from "postgres";
import { openDb } from "../db/index.ts";
import { createLogger } from "../log.ts";
import { createEvents, type EventRow, KEEP_MS, type Viewer } from "./index.ts";
import { event } from "./schema.ts";

const URL = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `kernel_events_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const admin = postgres(URL, { max: 1, onnotice: () => {} });
await admin.unsafe(`CREATE SCHEMA "${name}"`);
const db = await openDb(URL, { event }, { searchPath: name, max: 4 });
let clock = Date.parse("2026-11-24T10:00:00Z");
const events = createEvents({ db, log: createLogger("error", () => {}), now: () => clock });
await events.start({ timers: false });

afterAll(async () => {
  await events.stop();
  await db.close();
  await admin.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await admin.end();
});
beforeEach(async () => {
  await events.wake();
});

const emit = (type: string, subject: string, audience = "everyone") =>
  db.db.transaction((tx) => events.emit(tx, { type, subject, audience, data: { status: "x" } }));

const viewer = (over: Partial<Viewer> = {}): Viewer => ({
  personId: "us_ann",
  sessionId: "ss_1",
  can: (e: EventRow) => e.audience === "everyone" || e.audience === "us_ann",
  recheck: async () => true,
  ...over,
});

/** Reads the stream until `done` holds for what arrived; fails after 2 s instead of hanging. */
function reader(res: Response) {
  const r = (res.body as ReadableStream<Uint8Array>).getReader();
  const dec = new TextDecoder();
  let text = "";
  let closed = false;
  return {
    get text() {
      return text;
    },
    get closed() {
      return closed;
    },
    async until(done: (text: string) => boolean) {
      const deadline = setTimeout(() => r.cancel(), 2000);
      while (!done(text) && !closed) {
        const { value, done: end } = await r.read();
        if (end) closed = true;
        else text += dec.decode(value);
      }
      clearTimeout(deadline);
      return text;
    },
    ids: () => [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1])),
    cancel: () => r.cancel(),
  };
}

const lastId = async () => (await db.db.select({ id: event.id }).from(event)).map((r) => r.id).sort((a, b) => b - a)[0];

test("a committed event reaches the stream; a rolled-back transaction emits nothing", async () => {
  const s = reader(events.stream(new Request("http://x/api/v1/events"), viewer()));
  await s.until((t) => t.includes(": connected"));
  await expect(
    db.db.transaction(async (tx) => {
      await events.emit(tx, { type: "request.approved", subject: "rq_lost", audience: "everyone" });
      throw new Error("rollback");
    }),
  ).rejects.toThrow("rollback");
  await emit("request.approved", "rq_kept");
  await events.wake();
  const text = await s.until((t) => t.includes("rq_kept"));
  expect(text).not.toContain("rq_lost");
  expect(text).toMatch(/id: \d+\nevent: request.approved\ndata: \{"type":"request.approved","subject":"rq_kept"/);
  expect((await db.db.select().from(event)).map((r) => r.subject)).not.toContain("rq_lost");
  s.cancel();
});

test("resuming with Last-Event-ID gives exactly the missed events, then live ones, once each", async () => {
  await emit("title.added", "ti_a");
  await events.wake();
  const from = (await lastId()) as number;
  // Missed while disconnected: two commits, the hub has already read them.
  await emit("title.added", "ti_b");
  await emit("title.added", "ti_c");
  await events.wake();
  const s = reader(
    events.stream(new Request("http://x/api/v1/events", { headers: { "last-event-id": String(from) } }), viewer()),
  );
  await s.until((t) => t.includes("ti_c"));
  await emit("title.added", "ti_d");
  await events.wake();
  const text = await s.until((t) => t.includes("ti_d"));
  expect(text).not.toContain("ti_a");
  expect([...text.matchAll(/"subject":"(ti_\w)"/g)].map((m) => m[1])).toEqual(["ti_b", "ti_c", "ti_d"]);
  const ids = s.ids();
  expect(ids).toEqual([...ids].sort((a, b) => a - b));
  expect(ids[0]).toBeGreaterThan(from);
  s.cancel();
});

test("a cursor the outbox no longer holds gets event: reset", async () => {
  const s = reader(
    events.stream(new Request("http://x/api/v1/events", { headers: { "last-event-id": "999999999" } }), viewer()),
  );
  expect(await s.until((t) => t.includes("event: reset"))).toContain("event: reset");
  s.cancel();
});

test("topics and audience filter the stream; me is the viewer's own events", async () => {
  const s = reader(events.stream(new Request("http://x/api/v1/events?topics=requests,me"), viewer()));
  await s.until((t) => t.includes(": connected"));
  await emit("title.added", "ti_other_topic");
  await emit("request.approved", "rq_admins_only", "admins");
  await emit("play-state.updated", "it_mine", "us_ann");
  await emit("request.declined", "rq_seen");
  await events.wake();
  const text = await s.until((t) => t.includes("rq_seen"));
  expect(text).toContain("it_mine");
  expect(text).not.toContain("ti_other_topic");
  expect(text).not.toContain("rq_admins_only");
  s.cancel();
});

test("an event's origin session does not get it; the person's other sessions do", async () => {
  const mine = reader(events.stream(new Request("http://x/api/v1/events"), viewer()));
  const other = reader(events.stream(new Request("http://x/api/v1/events"), viewer({ sessionId: "ss_2" })));
  await mine.until((t) => t.includes(": connected"));
  await other.until((t) => t.includes(": connected"));
  await db.db.transaction((tx) =>
    events.emit(tx, { type: "play-state.updated", subject: "it_own", audience: "us_ann", data: { origin: "ss_1" } }),
  );
  await emit("play-state.updated", "it_after", "us_ann");
  await events.wake();
  expect(await other.until((t) => t.includes("it_after"))).toContain("it_own");
  expect(await mine.until((t) => t.includes("it_after"))).not.toContain("it_own");
  mine.cancel();
  other.cancel();
});

test("session.revoked for the viewer's session closes the stream at once", async () => {
  const s = reader(events.stream(new Request("http://x/api/v1/events?topics=titles"), viewer()));
  await s.until((t) => t.includes(": connected"));
  await emit("session.revoked", "ss_1", "us_ann");
  await events.wake();
  await s.until(() => false);
  expect(s.closed).toBe(true);
  expect(events.size).toBe(0);
});

test("keep-alive comments go out; a failed session re-check closes the stream", async () => {
  let valid = true;
  const s = reader(events.stream(new Request("http://x/api/v1/events"), viewer({ recheck: async () => valid })));
  await s.until((t) => t.includes(": connected"));
  events.keepAlive();
  await s.until((t) => t.includes(": keep-alive"));
  await events.recheck();
  expect(s.closed).toBe(false);
  valid = false;
  await events.recheck();
  await s.until(() => false);
  expect(s.closed).toBe(true);
});

test("without a sign-in hook the handler refuses with problem+json 401", async () => {
  const res = await events.handler(new Request("http://x/api/v1/events"));
  expect(res.status).toBe(401);
  expect(((await res.json()) as { code: string }).code).toBe("events.sign-in-required");
  events.authorizeWith(async () => viewer());
  const ok = await events.handler(new Request("http://x/api/v1/events"));
  expect(ok.headers.get("content-type")).toBe("text/event-stream");
  await ok.body?.cancel();
});

test("listeners hear committed events in order; rows older than 48 h are pruned", async () => {
  const heard: string[] = [];
  const off = events.onEvent((e) => heard.push(e.subject));
  await emit("job.queued", "jb_1");
  await emit("job.queued", "jb_2");
  await events.wake();
  off();
  expect(heard).toEqual(["jb_1", "jb_2"]);
  const before = (await db.db.select().from(event)).length;
  clock += KEEP_MS + 1;
  await emit("job.queued", "jb_new");
  await events.prune();
  const left = await db.db.select().from(event);
  expect(before).toBeGreaterThan(1);
  expect(left.map((r) => r.subject)).toEqual(["jb_new"]);
});
