import { afterAll, expect, test } from "bun:test";
import { testDb } from "@catodi/testdb";
import { playbackSetting } from "./schema.ts";
import { createPlaybackSettings, DEFAULT_SETTINGS, skipAction } from "./settings.ts";

const db = await testDb({ playbackSetting });
afterAll(() => db.drop());
const s = createPlaybackSettings(db);

test("no row gives the defaults; a patch keeps the other fields; each person has their own", async () => {
  expect(await s.get("pe_a")).toEqual(DEFAULT_SETTINGS);
  expect(await s.put("pe_a", { intro: "auto", autoplayNextSeconds: 0 })).toEqual({
    ...DEFAULT_SETTINGS,
    intro: "auto",
    autoplayNextSeconds: 0,
  });
  expect(await s.put("pe_a", { stillWatchingAfter: 5 })).toMatchObject({ intro: "auto", stillWatchingAfter: 5 });
  expect((await s.get("pe_a")).autoplayNextSeconds).toBe(0);
  expect(await s.get("pe_b")).toEqual(DEFAULT_SETTINGS);
  expect(Object.keys(await s.get("pe_a")).sort()).toEqual(Object.keys(DEFAULT_SETTINGS).sort());
});

test("skipAction: auto except episode 1 buttons the first episode only", () => {
  expect(skipAction("off", 2)).toBe("none");
  expect(skipAction("button", 2)).toBe("button");
  expect(skipAction("auto", 1)).toBe("skip");
  expect(skipAction("auto-not-first", 1)).toBe("button");
  expect(skipAction("auto-not-first", 2)).toBe("skip");
  expect(skipAction("auto-not-first", null)).toBe("skip");
});
