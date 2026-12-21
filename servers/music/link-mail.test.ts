// Catodi Music: the informational link mail (auth spec §17 "Mail on every new link") end to end, through a local SMTP sink
// and the fake provider (tools/fake-oidc/link-mail.ts); only to the linked person, no link in it.
import { afterAll, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkMailRoundTrip } from "@catodi/fake-oidc/link-mail";
import { createLogger } from "@catodi/kernel";
import postgres from "postgres";
import { buildApp } from "./app.ts";

const data = mkdtempSync(join(tmpdir(), "catodi-link-mail-"));
const media = join(data, "media");
mkdirSync(join(media, "lib"), { recursive: true });
writeFileSync(join(media, "lib", "x.flac"), "x");
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `link_mail_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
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

test("a new OIDC link mails the linked person at their own address: account, time, no link; never the admin", async () => {
  const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
  const setup = await app.request("/api/v1/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      name: "Anna",
      password: "a good password",
      language: "en",
      libraries: [{ name: "Musica", language: "it", paths: [join(media, "lib")] }],
      device: { name: "Anna's phone", platform: "ios", appVersion: "0.1.0" },
    }),
  });
  expect(setup.status).toBe(200);
  const { token } = (await setup.json()) as { token: string };
  // A fixed mid-year clock for the round trip, so the year the mail shows is known (no New Year's Eve flake).
  setSystemTime(new Date("2026-06-15T12:00:00Z"));
  const { sent, linked } = await linkMailRoundTrip((req) => app.fetch(req), token).finally(() => setSystemTime());
  expect(linked).toBe(true);
  expect(sent.map((m) => m.to)).toEqual(["mia.home@example.org"]);
  const text = sent[0]?.text ?? "";
  expect(text).toContain("L’account Authentik (mia@example.org) è stato collegato al tuo account su ");
  expect(text).toContain("15 giugno 2026");
  expect(text).toContain("Impostazioni → Sicurezza");
  expect(text).not.toMatch(/https?:|\/\/|<a |href/i);
});
