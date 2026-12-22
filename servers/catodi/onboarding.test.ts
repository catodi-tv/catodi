// M1 onboarding end to end through the generated client: fresh database → setup link from the log →
// admin with a library; invite → new person; TV device code approved → TV session.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCatodiClient } from "@catodi/client";
import { createLogger } from "@catodi/kernel";
import postgres from "postgres";
import { buildApp } from "./app.ts";

const data = mkdtempSync(join(tmpdir(), "catodi-onboarding-"));
const media = join(data, "media");
// Setup offers only folders that hold something (core/files).
for (const d of ["filme-de", "film-it", "movies"]) {
  mkdirSync(join(media, d), { recursive: true });
  writeFileSync(join(media, d, "x.mkv"), "x");
}
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `w1_4_server_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = postgres(DB, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const lines: string[] = [];
const { app, close } = await buildApp({
  env: { CATODI_DATA: data, CATODI_MEDIA: media, DATABASE_URL: `${DB}?search_path=${schema}` },
  log: createLogger("warn", (l) => lines.push(l)),
});
afterAll(async () => {
  await close();
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.end();
  rmSync(data, { recursive: true, force: true });
});

const client = (token?: string) =>
  createCatodiClient({
    baseUrl: "http://catodi.local:7787",
    fetch: async (req) => app.fetch(req),
    ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
  });
let admin = client();
const phone = { name: "Anna's phone", platform: "ios", appVersion: "0.1.0" } as const;
const tv = { name: "Living room TV", platform: "webos", appVersion: "0.1.0" } as const;

test("fresh database → setup link → admin; invite → person; device code approved → TV session", async () => {
  const anon = client();
  expect((await anon.GET("/api/v1/auth/methods")).data?.setupNeeded).toBe(true);
  const line = lines.find((l) => l.includes("Set up Catodi:")) ?? "";
  const code = line.match(/\/setup#code=([0-9a-z]{8})"/)?.[1] ?? "";
  expect(code).toHaveLength(8);

  const folders = (await anon.POST("/api/v1/setup/folders", { body: { code } })).data?.items ?? [];
  expect(folders.map((f) => [f.path.slice(media.length + 1), f.language])).toEqual([
    ["film-it", "it"],
    ["filme-de", "de"],
    ["movies", null],
  ]);
  const setup = await anon.POST("/api/v1/setup", {
    body: {
      code,
      name: "Anna",
      password: "a good password",
      language: "de",
      libraries: [{ name: "Film", language: "it", paths: [join(media, "film-it")] }],
      device: phone,
    },
  });
  expect(setup.response.status).toBe(200);
  admin = client(setup.data?.token);
  expect((await admin.GET("/api/v1/me")).data?.role).toBe("admin");
  expect((await admin.GET("/api/v1/libraries")).data?.items.map((l) => l.name)).toEqual(["Film"]);

  const invite = await admin.POST("/api/v1/invites", { body: { role: "viewer" } });
  expect(invite.response.status).toBe(201);
  const token = invite.data?.link.url.split("#t=")[1] ?? "";
  expect((await anon.POST("/api/v1/invites/inspect", { body: { token } })).data?.invitedBy).toBe("Anna");
  const joined = await anon.POST("/api/v1/invites/accept", {
    body: { token, name: "Bruno", language: "it", device: phone },
  });
  expect(joined.data?.me.role).toBe("viewer");
  const bruno = client(joined.data?.token);

  const started = (await anon.POST("/api/v1/device-codes", { body: { device: tv } })).data;
  if (!started) throw new Error("no device code");
  expect((await anon.POST("/api/v1/device-codes/poll", { body: { pollToken: started.pollToken } })).data).toEqual({
    state: "pending",
  });
  expect(
    (await bruno.GET("/api/v1/device-codes/{code}", { params: { path: { code: started.code } } })).data?.name,
  ).toBe("Living room TV");
  const ok = await bruno.POST("/api/v1/device-codes/{code}/approve", {
    params: { path: { code: started.code } },
    body: {},
  });
  expect(ok.response.status).toBe(204);
  const polled = (await anon.POST("/api/v1/device-codes/poll", { body: { pollToken: started.pollToken } })).data;
  if (polled?.state !== "approved") throw new Error(`not approved: ${polled?.state}`);
  const tvClient = client(polled.signedIn.token);
  const me = (await tvClient.GET("/api/v1/me")).data;
  expect(me?.person.name).toBe("Bruno");
  const devices = (await bruno.GET("/api/v1/me/devices")).data?.items.map((d) => d.name);
  expect(devices).toContain("Living room TV");
});

test("a library the admin removes takes its titles off everyone's screens at once, not at the next daily job", async () => {
  const shown = async () =>
    Number((await pg.unsafe(`select count(*) from "${schema}".title where available`))[0]?.count);
  const until = async (n: number) => {
    for (let i = 0; i < 100 && (await shown()) !== n; i++) await Bun.sleep(100);
    expect(await shown()).toBe(n);
  };
  await until(1); // the setup's library is scanned and placed
  const [l] = (await admin.GET("/api/v1/libraries")).data?.items ?? [];
  // A placing run of the library is still going when it is removed: the removal must not count as that run.
  await pg.unsafe(
    `insert into "${schema}".job (id, kind, dedupe_key, state, run_at, attempt, max_attempts, lease_until, created_at)
     values ('jb_busy', 'video.place', $1, 'running', now(), 1, 1, now() + interval '1 hour', now())
     on conflict do nothing`,
    [l?.id ?? ""],
  );
  await admin.DELETE("/api/v1/libraries/{lb}", { params: { path: { lb: l?.id ?? "" } } });
  await pg.unsafe(`update "${schema}".job set state = 'done' where id = 'jb_busy'`);
  await until(0);
}, 25_000);
