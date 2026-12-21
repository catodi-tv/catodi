// Following artists on the test Postgres with the fake library: follow, list, "new from followed", per profile.
import { afterAll, expect, test } from "bun:test";
import { Problem } from "@catodi/kernel";
import { createFollow } from "./follow.ts";
import { musicFollow } from "./schema.ts";
import { ADULT, fakeSources, library, musicDb, OTHER } from "./testkit.ts";

const db = await musicDb({ musicFollow });
afterAll(() => db.drop());
const now = Date.parse("2026-11-20T12:00:00Z");
let clock = now;
const follow = createFollow({ db, sources: () => fakeSources(library(now)).sources, now: () => clock++ });

test("follow is idempotent, listed newest first, private to the profile, and unfollow removes it", async () => {
  await follow.follow(ADULT, "ar-bram");
  await follow.follow(ADULT, "ar-dex");
  await follow.follow(ADULT, "ar-bram");
  expect((await follow.list(ADULT, { limit: 10 })).items.map((c) => c.id)).toEqual(["ar-dex", "ar-bram"]);
  expect((await follow.list(OTHER, { limit: 10 })).items).toEqual([]);
  expect(await follow.unfollow(ADULT, "ar-bram")).toEqual({ following: false });
  expect((await follow.list(ADULT, { limit: 10 })).items.map((c) => c.id)).toEqual(["ar-dex"]);
});

test("an unknown artist cannot be followed", async () => {
  const err = await follow.follow(ADULT, "ar-nobody").catch((e) => e);
  expect(err instanceof Problem && err.def.code).toBe("follow.not-found");
});

test("new from followed: albums that came in within 60 days, of followed artists only", async () => {
  // Dex's album came in 5 days ago; Bram's is old.
  await follow.follow(ADULT, "ar-bram");
  expect((await follow.newFrom(ADULT, 20)).items.map((c) => c.id)).toEqual(["al-dex"]);
  expect((await follow.newFrom(OTHER, 20)).items).toEqual([]);
  await follow.unfollow(ADULT, "ar-dex");
  expect((await follow.newFrom(ADULT, 20)).items).toEqual([]);
});
