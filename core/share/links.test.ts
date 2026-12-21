// Guest links on a real Postgres schema with an injected clock and a fake copy hook: create (kids, limit), list,
// revoke (owner, admin, someone else), and the checks every guest call runs (mac, expiry, single use, sharer, copy).
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccessRow } from "@catodi/access";
import { type Me, person } from "@catodi/identity";
import { createLogger, Problem } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { testDb } from "@catodi/testdb";
import { shareKey } from "./index.ts";
import { createLinks, linkId, linkMac, MAX_LINKS, type ShareInfo } from "./links.ts";
import { shareLink } from "./schema.ts";

const db = await testDb({ person, shareLink, event });
const dir = mkdtempSync(join(tmpdir(), "catodi-links-"));
afterAll(async () => {
  await db.drop();
  rmSync(dir, { recursive: true, force: true });
});

let clock = Date.parse("2026-11-24T20:00:00Z");
const DAY = 24 * 3600_000;
const log = createLogger("error", () => {});
const events = createEvents({ db, log, now: () => clock });
const recorded: string[] = [];
const disabled = new Set<string>();
const playable = new Set<string>();
const key = shareKey(dir);
const links = createLinks({
  db,
  events,
  audit: { record: async (_tx, e) => void recorded.push(`${e.kind.kind} ${e.subject}`) },
  access: {
    get: async (id) =>
      ({
        role: "viewer",
        flags: { request: false, autoApprove: false, download: false, manageCollections: false },
        libraries: null,
        disabled: disabled.has(id),
      }) satisfies AccessRow,
  },
  key,
  publicUrl: () => "https://media.example.org/",
  now: () => clock,
});
const copy = async (who: Me | string, itemId?: string | null, copyId?: string | null) => {
  const id = typeof who === "string" ? who : who.person.id;
  if (!playable.has(`${id} ${copyId}`)) throw new Error("catalog.not-found");
  return { titleId: "ti_aaaaaaaaaaaaaaaa", name: `Film ${itemId}`, lang: "de" } satisfies ShareInfo;
};
links.useTarget({
  describe: (who, i) => copy(who, i.itemId, i.copyId),
  playable: async (personId, l) => !!(await copy(personId, l.itemId, l.copyId)),
});

const ANN = "us_01kav9ft00b9d5mpjtb9d5mpja";
const BOB = "us_01kav9ft00b9d5mpjtb9d5mpjb";
const me = (id: string, kidsMaxAge: number | null = null) =>
  ({ person: { id }, profile: { id: "pr_x", kidsMaxAge } }) as unknown as Me;
const IT = "it_aaaaaaaaaaaaaaaa";
const CP = "cp_aaaaaaaaaaaaaaaa";
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof Problem ? e.def.code : String(e);
  }
};
const tokenOf = (url: string) => url.split("/g/")[1] ?? "";

await db.db.insert(person).values([
  { id: ANN, name: "Ann", language: "de", createdAt: new Date(clock) },
  { id: BOB, name: "Bob", language: "it", createdAt: new Date(clock) },
]);

beforeEach(async () => {
  await db.db.delete(shareLink);
  playable.clear();
  playable.add(`${ANN} ${CP}`);
  disabled.clear();
  recorded.length = 0;
});

test("a link plays its copy until it runs out; the URL carries the link's own token, never a session", async () => {
  const l = await links.create(me(ANN), { itemId: IT, copyId: CP, days: 2 }, ANN);
  expect(l.url).toMatch(/^https:\/\/media\.example\.org\/g\/sh_[0-9a-z]{26}\.[A-Za-z0-9_-]{22}$/);
  expect(l.url).not.toContain("ctk_");
  expect(l).toMatchObject({ name: `Film ${IT}`, lang: "de", singleUse: false, createdBy: { id: ANN, name: "Ann" } });
  expect(recorded).toEqual([`share-link.created ${l.id}`]);
  const t = tokenOf(l.url);
  expect(linkId(key, t)).toBe(l.id);
  expect((await links.check(t)).sharedBy).toBe("Ann");
  clock += 2 * DAY - 1;
  expect(await code(links.check(t))).toBe("ok");
  clock += 1;
  expect(await code(links.check(t))).toBe("share.expired");
  clock -= 2 * DAY;
});

test("wrong, tampered and foreign tokens are not found", async () => {
  const l = await links.create(me(ANN), { itemId: IT, copyId: CP }, ANN);
  const t = tokenOf(l.url);
  const [id, mac = ""] = t.split(".");
  expect(await code(links.check(`${id}.${mac[0] === "A" ? "B" : "A"}${mac.slice(1)}`))).toBe("share.not-found");
  expect(await code(links.check(`${id}.${linkMac(shareKey(join(dir, "other")), id ?? "")}`))).toBe("share.not-found");
  expect(await code(links.check("sh_nonsense"))).toBe("share.not-found");
  // A well-formed token for a link that does not exist.
  const ghost = "sh_01kav9ft00b9d5mpjtb9d5mpjz";
  expect(await code(links.check(`${ghost}.${linkMac(key, ghost)}`))).toBe("share.not-found");
});

test("revoked, sharer disabled, or the sharer lost the copy: refused as not found", async () => {
  const l = await links.create(me(ANN), { itemId: IT, copyId: CP }, ANN);
  const t = tokenOf(l.url);
  disabled.add(ANN);
  expect(await code(links.check(t))).toBe("share.not-found");
  disabled.clear();
  playable.clear();
  expect(await code(links.check(t))).toBe("share.not-found");
  playable.add(`${ANN} ${CP}`);
  // Bob may not revoke Ann's link; Ann may.
  expect(await code(links.revoke(BOB, false, l.id, BOB))).toBe("share.not-found");
  await links.revoke(ANN, false, l.id, ANN);
  expect(recorded).toContain(`share-link.revoked ${l.id}`);
  expect(await code(links.check(t))).toBe("share.not-found");
  // An admin revokes anyone's.
  const l2 = await links.create(me(ANN), { itemId: IT, copyId: CP }, ANN);
  await links.revoke(BOB, true, l2.id, BOB);
  expect((await links.list(ANN)).items).toEqual([]);
});

test("single use: the first start uses it; later checks say used unless it is that session", async () => {
  const l = await links.create(me(ANN), { itemId: IT, copyId: CP, singleUse: true }, ANN);
  const t = tokenOf(l.url);
  const { link } = await links.check(t);
  expect(await links.use(link)).toBe(true);
  expect(await code(links.check(t))).toBe("share.used");
  expect(await code(links.check(t, { allowUsed: true }))).toBe("ok");
  expect(await links.use(link)).toBe(false);
  // A reusable link keeps working and remembers the first start.
  const r = await links.create(me(ANN), { itemId: IT, copyId: CP }, ANN);
  const again = (await links.check(tokenOf(r.url))).link;
  expect(await links.use(again)).toBe(true);
  expect(await links.use(again)).toBe(true);
  expect((await links.list(ANN)).items.find((x) => x.id === r.id)?.usedAt).toBe(new Date(clock).toISOString());
});

test("a locked (shared demo) account makes no link; a normal one does and may revoke it", async () => {
  const locked = { ...me(ANN), locked: true } as unknown as Me;
  expect(await code(links.create(locked, { itemId: IT, copyId: CP }, ANN))).toBe("auth.account-locked");
  const made = await links.create(me(ANN), { itemId: IT, copyId: CP }, ANN);
  expect(await code(links.revoke(ANN, false, made.id, ANN))).toBe("ok");
});

test("kids profiles, copies the person cannot play and the 21st link are refused", async () => {
  expect(await code(links.create(me(ANN, 12), { itemId: IT, copyId: CP }, ANN))).toBe("share.not-allowed");
  expect(await code(links.create(me(BOB), { itemId: IT, copyId: CP }, BOB))).toBe("share.not-found");
  for (let i = 0; i < MAX_LINKS; i++) {
    clock += 1;
    await links.create(ANN, { itemId: IT, copyId: CP }, "ag_x");
  }
  expect(await code(links.create(ANN, { itemId: IT, copyId: CP }, "ag_x"))).toBe("share.too-many");
  const page = await links.list(ANN, { limit: 15 });
  expect(page.items).toHaveLength(15);
  expect((page.items[0]?.createdAt ?? "") > (page.items[1]?.createdAt ?? "")).toBe(true);
  expect((await links.list(ANN, { limit: 15, cursor: page.nextCursor ?? "" })).items).toHaveLength(5);
  expect((await links.list(BOB)).items).toEqual([]);
  expect((await links.list(null)).items).toHaveLength(20);
});

test("prune deletes links a day after they ran out; expired ones leave the lists at once", async () => {
  const l = await links.create(me(ANN), { itemId: IT, copyId: CP, days: 1 }, ANN);
  clock += DAY;
  expect((await links.list(ANN)).items).toEqual([]);
  expect(await links.prune()).toBe(0);
  clock += DAY + 1;
  expect(await links.prune()).toBe(1);
  expect(await code(links.check(tokenOf(l.url)))).toBe("share.not-found");
  clock -= 2 * DAY + 1;
});

test("a server whose product shares nothing refuses a link as not found, never a crash (Music's 500, MU-6)", async () => {
  const bare = createLinks({
    db,
    events,
    audit: { record: async () => {} },
    access: { get: async () => ({ disabled: false }) as AccessRow },
    key,
    publicUrl: () => "https://media.example.org/",
    now: () => clock,
  });
  playable.add(`${ANN} ${CP}`);
  expect(await code(bare.create(me(ANN), { itemId: IT, copyId: CP }, ANN))).toBe("share.not-found");
});
