import { expect, test } from "bun:test";
import {
  folderPicks,
  fragment,
  keepReturn,
  libraryInputs,
  returnDone,
  returnWaiting,
  showCode,
  tvCode,
} from "./links.ts";

test("links and codes", () => {
  expect(fragment("#code=abc&x=1", "code")).toBe("abc");
  expect(fragment("", "t")).toBe("");
  expect(tvCode("1234 5678")).toBe("12345678");
  expect(tvCode("1234-5678")).toBe("12345678");
  expect(tvCode("1234")).toBeNull();
  expect(showCode("12345678")).toBe("1234 5678");
});

test("setup offers the free top folders as libraries, named by folder", () => {
  const items = [
    { path: "/media/music", libraryId: null },
    { path: "/media/tidal", libraryId: null },
    { path: "/media/old", libraryId: "lb_x" },
    { path: "/media/music/Artist", libraryId: null },
  ] as never;
  const picks = folderPicks({ items });
  expect(picks.map((p) => p.name)).toEqual(["Music", "Tidal"]);
  expect(libraryInputs(picks, new Set(["/media/tidal"]))).toEqual([
    { name: "Tidal", language: null, paths: ["/media/tidal"] },
  ]);
  expect(folderPicks({ items: [] })).toEqual([]);
});

test("an approval link opened signed out comes back with its query: the scanned /approve-tv code survives the sign-in", () => {
  returnDone();
  keepReturn("/approve-tv", "?code=12345678");
  expect(returnWaiting()).toBe("/approve-tv?code=12345678");
  keepReturn("/approve/ap_1", "#x=1");
  expect(returnWaiting()).toBe("/approve/ap_1#x=1");
  returnDone();
  // Other pages are not kept: the sign-in goes Home as usual.
  keepReturn("/album/al_1", "?q=1");
  expect(returnWaiting()).toBeNull();
});
