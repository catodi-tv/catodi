// Every background job an admin page can list has a name in words (packages/account/admin.ts), in both apps.
import { expect, test } from "bun:test";
import { jobName } from "../packages/account/admin.ts";
import { MODULES as VIDEO } from "../servers/catodi/app.ts";
import { MODULES as MUSIC } from "../servers/music/app.ts";

test("no job kind shows as its raw name", () => {
  const kinds = new Set([...VIDEO, ...MUSIC].flatMap((m) => Object.keys(m.jobs ?? {})));
  expect(kinds.size).toBeGreaterThan(20);
  expect([...kinds].filter((k) => jobName(k, "en") === k)).toEqual([]);
});
