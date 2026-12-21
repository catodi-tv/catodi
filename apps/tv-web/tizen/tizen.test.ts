import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isBack, isOk, keyDir, mediaKey, TIZEN_MEDIA_KEYS } from "@catodi/ui-tv";
import { profilesXml, tizenHtml, WEBAPIS } from "./package";

// Samsung's "Remote Control" guide: key name → keyCode. Arrows, Enter and Back arrive unasked; the rest only after
// tvinputdevice.registerKey(name).
const SAMSUNG = {
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Enter: 13,
  Back: 10009,
  MediaPlay: 415,
  MediaPause: 19,
  MediaPlayPause: 10252,
  MediaStop: 413,
  MediaRewind: 412,
  MediaFastForward: 417,
} as const;

test("the default keys move focus, select and go back", () => {
  expect([SAMSUNG.ArrowLeft, SAMSUNG.ArrowUp, SAMSUNG.ArrowRight, SAMSUNG.ArrowDown].map(keyDir)).toEqual([
    "left",
    "up",
    "right",
    "down",
  ]);
  expect(isOk(SAMSUNG.Enter)).toBe(true);
  expect(isBack(SAMSUNG.Back)).toBe(true);
});

test("every registered media key has its Samsung name and maps to the right action", () => {
  const want: Record<string, string> = {
    MediaPlay: "play",
    MediaPause: "pause",
    MediaPlayPause: "playpause",
    MediaStop: "stop",
    MediaRewind: "rewind",
    MediaFastForward: "forward",
  };
  expect([...TIZEN_MEDIA_KEYS].sort()).toEqual(Object.keys(want).sort());
  for (const name of TIZEN_MEDIA_KEYS)
    expect(mediaKey(SAMSUNG[name as keyof typeof SAMSUNG])).toBe(want[name] as never);
});

test("Back is not a media key and media keys are not Back", () => {
  expect(mediaKey(SAMSUNG.Back)).toBeUndefined();
  for (const name of TIZEN_MEDIA_KEYS) expect(isBack(SAMSUNG[name as keyof typeof SAMSUNG])).toBe(false);
});

test("webapis.js loads before the app script, once", () => {
  const html = tizenHtml(readFileSync(join(import.meta.dir, "../src/index.html"), "utf8"));
  expect(html.indexOf(WEBAPIS)).toBeGreaterThan(0);
  expect(html.indexOf(WEBAPIS)).toBeLessThan(html.indexOf("main.js"));
  expect(html.split(WEBAPIS).length).toBe(2);
  expect(() => tizenHtml("<html></html>")).toThrow();
});

test("config.xml: package id rules, privileges the code uses, version in step with package.json", () => {
  const xml = readFileSync(join(import.meta.dir, "config.xml"), "utf8");
  const app = /<tizen:application id="([^"]+)" package="([^"]+)"/.exec(xml);
  expect(app).not.toBeNull();
  const [, id, pkg] = app as RegExpExecArray;
  expect(pkg).toMatch(/^[0-9A-Za-z]{10}$/);
  expect(id?.startsWith(`${pkg}.`)).toBe(true);
  for (const p of [
    "http://tizen.org/privilege/internet",
    "http://tizen.org/privilege/tv.inputdevice",
    "http://developer.samsung.com/privilege/network.public",
  ])
    expect(xml).toContain(`<tizen:privilege name="${p}"/>`);
  expect(xml).toContain('<tizen:profile name="tv-samsung"/>');
  const version = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")).version;
  expect(xml).toContain(`version="${version}"`);
  // Samsung: x.y.z with 0-255, 0-255, 0-65535.
  const [a, b, c] = (version as string).split(".").map(Number) as [number, number, number];
  expect(a <= 255 && b <= 255 && c <= 65535).toBe(true);
});

test("the signing profile names our author key and the SDK's distributor, with attribute values escaped", () => {
  const xml = profilesXml("catodi-ci", "/k/author.p12", 'a"b&c', "/sdk/tools");
  expect(xml).toContain('<profiles active="catodi-ci"');
  expect(xml).toContain('distributor="0" key="/k/author.p12" password="a&quot;b&amp;c"');
  expect(xml).toContain('key="/sdk/tools/certificate-generator/certificates/distributor/tizen-distributor-signer.p12"');
});
