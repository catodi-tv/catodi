// APP-54 on the composed server: deleting your own account removes every row that names you or your profiles, in
// every module (foreign keys cascade, onDeletePerson hooks clean the rest), and keeps everyone else's.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@catodi/kernel";
import postgres from "postgres";
import { buildApp } from "./app.ts";

const data = mkdtempSync(join(tmpdir(), "catodi-delete-me-"));
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `delete_me_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = postgres(DB, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const lines: string[] = [];
const { app, close } = await buildApp({
  env: { CATODI_DATA: data, CATODI_MEDIA: join(data, "media"), DATABASE_URL: `${DB}?search_path=${schema}` },
  log: createLogger("warn", (l) => lines.push(l)),
});
const sql = postgres(`${DB}?search_path=${schema}`, { max: 1, onnotice: () => {} });
afterAll(async () => {
  await close();
  await sql.end();
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.end();
  rmSync(data, { recursive: true, force: true });
});

const phone = { name: "Phone", platform: "ios", appVersion: "0.1.0" } as const;
const call = async (method: string, path: string, token?: string, body?: unknown) => {
  const res = await app.request(path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  // biome-ignore lint/suspicious/noExplicitAny: answers are read field by field
  return { status: res.status, json: (text ? JSON.parse(text) : undefined) as any };
};

/** Rows a module keeps per person without a foreign key: what each onDeletePerson hook must clean. */
async function personalRows(personId: string, profileId: string, n: number) {
  const at = new Date();
  await sql`INSERT INTO report (id, session_id, person_id, state, created_at, data)
    VALUES (${`rp_${n}`}, ${`ps_${n}`}, ${personId}, 'kept', ${at}, '{}'::jsonb)`;
  await sql`INSERT INTO content_report (id, person_id, title_id, problem, note, state, created_at)
    VALUES (${`cr_${n}`}, ${personId}, 'tt_1', 'bad-file', 'my note', 'open', ${at})`;
  await sql`INSERT INTO playback_session (id, person_id, person_name, profile_id, profile_name, device_id, device_name,
      platform, item_id, copy_id, version_id, mode, reasons, device_profile, start_ms, position_ms, started_at,
      heartbeat_at, ended_at)
    VALUES (${`ps_${n}`}, ${personId}, 'Name', ${profileId}, 'Profile', 'dv_1', 'My phone', 'ios', 'it_1', 'cp_1',
      'vr_1', 'direct-play', '[]'::jsonb, '{}'::jsonb, 0, 0, ${at}, ${at}, ${at})`;
  for (const [kind, key, target] of <[string, string, string][]>[
    ["person", "", personId],
    ["play", "it_1", "it_1"],
  ])
    await sql`INSERT INTO state_merge (source, person, kind, key, hash, target, fact, at)
      VALUES ('import', ${`key${n}`}, ${kind}, ${key}, 'h', ${target}, '{"name":"Name"}'::jsonb, ${at})`;
}

/** Every row of every table whose person or profile columns hold one of `ids`, as `table.column`. */
async function mentions(ids: string[]) {
  const cols = await sql<{ t: string; c: string }[]>`SELECT table_name AS t, column_name AS c
    FROM information_schema.columns WHERE table_schema = ${schema} AND data_type = 'text'
      AND column_name ~ '(person|profile|_by$|^by$|actor|subject|owner|target)'`;
  const found: string[] = [];
  for (const { t, c } of cols) {
    const [r] = await sql`SELECT count(*)::int AS n FROM ${sql(t)} WHERE ${sql(c)} = ANY(${ids})`;
    if (r?.n) found.push(`${t}.${c}`);
  }
  return found.sort();
}

test("APP-54: DELETE /api/v1/me removes everything personal in every module and keeps the others' data", async () => {
  const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
  const setup = await call("POST", "/api/v1/setup", undefined, {
    code,
    name: "Anna",
    password: "a good password",
    language: "en",
    libraries: [],
    device: phone,
  });
  expect(setup.status).toBe(200);
  const anna = setup.json.token as string;
  const join_ = async (name: string) => {
    const invite = await call("POST", "/api/v1/invites", anna, { role: "viewer" });
    const token = invite.json.link.url.split("#t=")[1];
    const joined = await call("POST", "/api/v1/invites/accept", undefined, {
      token,
      name,
      language: "en",
      password: "another good one",
      device: phone,
    });
    expect(joined.status).toBe(200);
    const t = joined.json.token as string;
    const me = (await call("GET", "/api/v1/me", t)).json;
    const made = await call("POST", "/api/v1/profiles", t, { name: `${name} 2` });
    expect(made.status).toBe(201);
    const profile = made.json as { id: string };
    expect((await call("PUT", "/api/v1/me/playback-settings", t, { intro: "auto" })).status).toBe(200);
    return { token: t, id: me.person.id as string, profile: profile.id };
  };
  const bruno = await join_("Bruno");
  const carla = await join_("Carla");
  await personalRows(bruno.id, bruno.profile, 1);
  await personalRows(carla.id, carla.profile, 2);
  const carlaBefore = await mentions([carla.id, carla.profile]);

  const res = await call("DELETE", "/api/v1/me", bruno.token, {});
  expect(res.status).toBe(204);
  expect((await call("GET", "/api/v1/me", bruno.token)).status).toBe(401);

  // Kept on purpose: the activity log (IDs only, no address), finished playback sessions (IDs only, no names), and
  // the merge ledger's emptied mapping row, so a later merge of the same file leaves them out.
  expect(await mentions([bruno.id, bruno.profile])).toEqual([
    "activity.actor",
    "activity.subject",
    "playback_session.person_id",
    "playback_session.profile_id",
    "state_merge.target",
  ]);
  const [ps] = await sql`SELECT person_name, profile_name, device_name FROM playback_session WHERE id = 'ps_1'`;
  expect(ps).toEqual({ person_name: "", profile_name: null, device_name: "" });
  const ledger = await sql`SELECT kind, fact, hash FROM state_merge WHERE person = 'key1'`;
  expect([...ledger]).toEqual([{ kind: "person", fact: {}, hash: "" }]);
  const [ip] = await sql`SELECT count(*)::int AS n FROM activity WHERE actor = ${bruno.id} AND ip IS NOT NULL`;
  expect(ip?.n).toBe(0);

  // Carla's rows are all still there, and she is still signed in.
  expect(await mentions([carla.id, carla.profile])).toEqual(carlaBefore);
  expect((await sql`SELECT * FROM state_merge WHERE person = 'key2'`).length).toBe(2);
  expect((await call("GET", "/api/v1/me", carla.token)).status).toBe(200);

  // The last admin cannot delete herself.
  expect((await call("DELETE", "/api/v1/me", anna, {})).json.code).toBe("access.last-admin");
}, 30_000);
