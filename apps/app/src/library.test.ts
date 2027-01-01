import { expect, test } from "bun:test";
import { ApiError } from "@catodi/account";
import { languages, translator } from "@catodi/i18n";
import { droppedOut, persistable, slotPersister } from "./cache.ts";
import {
  artUrl,
  chipStore,
  episodeBand,
  langName,
  minutes,
  resolution,
  toggleChip,
  type Version,
  versionFacts,
} from "./library.ts";

test("one picked library language is the app's language, until Settings says otherwise", () => {
  const after = (picked: string[] | null) => {
    chipStore.set(picked);
    return chipStore.language();
  };
  expect(after(null)).toBeNull();
  expect(after(["de"])).toBe("de");
  expect(after(["de", "en"])).toBeNull();
  expect(after(["ja"])).toBeNull(); // no app strings
  after(["it"]);
  chipStore.keepLanguage();
  expect(chipStore.language()).toBeNull();
  expect(after(["fr"])).toBe("fr");
  chipStore.set(null);
});

test("toggleChip turns one chip on or off and never leaves none on", () => {
  const chips = { langs: ["en", "de", "it"], selected: ["de"] };
  expect(toggleChip(chips, "it")).toEqual(["de", "it"]);
  expect(toggleChip({ ...chips, selected: ["de", "it"] }, "de")).toEqual(["it"]);
  // the last one off: all on, which means no filter
  expect(toggleChip(chips, "de")).toEqual(["en", "de", "it"]);
  // the order follows the offered chips, not the taps
  expect(toggleChip({ ...chips, selected: ["it"] }, "en")).toEqual(["en", "it"]);
});

test("langName gives a language's own name, else its code", () => {
  expect(langName("de")).toBe("Deutsch");
  expect(langName("it")).toBe("Italiano");
  expect(langName("xx")).toBe("XX");
  // packages/lang's table, not Intl.DisplayNames (Hermes and Chromium 79 have none)
  expect(langName("ja")).toBe("日本語");
});

const band = (e: { total: number; watched: number; new: number }, l = "de") => episodeBand(e, l, translator(l as "de"));

test("episodeBand: each state of the README table, in German", () => {
  // not started, and no watch data (a guest): one group
  expect(band({ total: 32, watched: 0, new: 0 })).toEqual({
    fresh: undefined,
    groups: [{ b: "32", rest: " Folgen" }],
    seen: false,
    label: "32 Folgen",
  });
  // started: the watched number bold, then the word as its own group
  expect(band({ total: 32, watched: 18, new: 0 })?.groups).toEqual([
    { b: "18", rest: " / 32" },
    { rest: "Folgen", check: false },
  ]);
  // new episodes: a line of their own on top
  const fresh = band({ total: 16, watched: 14, new: 2 });
  expect(fresh?.fresh).toBe("2 neu");
  expect(fresh?.label).toBe("2 neu, 14 / 16 Folgen");
  // all watched: the ✓ with its word, and the card turns seen
  const all = band({ total: 32, watched: 32, new: 0 });
  expect(all?.seen).toBe(true);
  expect(all?.groups[1]).toEqual({ rest: "Folgen", check: true });
  // one episode: the singular
  expect(band({ total: 1, watched: 0, new: 0 })?.label).toBe("1 Folge");
  // no episodes (requests have no counts at all): no band
  expect(band({ total: 0, watched: 0, new: 0 })).toBeNull();
  expect(episodeBand(undefined, "de", translator("de"))).toBeNull();
});

test("episodeBand: words agree and numbers use the locale's digits in all five languages", () => {
  const e = { total: 1504, watched: 1293, new: 2 };
  const want: Record<string, [string, string]> = {
    en: ["2 new", "1,293 / 1,504 episodes"],
    de: ["2 neu", "1.293 / 1.504 Folgen"],
    // Intl.NumberFormat's own rule: Italian and Spanish group only from five digits
    it: ["2 nuovi", "1293 / 1504 episodi"],
    fr: ["2 nouveaux", "1\u202f293 / 1\u202f504 épisodes"],
    es: ["2 nuevos", "1293 / 1504 episodios"],
  };
  for (const l of languages) expect(band(e, l)?.label).toBe(want[l]?.join(", ") as string);
  expect(band({ total: 12504, watched: 0, new: 1 }, "es")?.label).toBe("1 nuevo, 12.504 episodios");
  expect(band({ total: 1, watched: 1, new: 0 }, "it")?.label).toBe("1 / 1 episodio");
  expect(band({ total: 1, watched: 0, new: 0 }, "fr")?.label).toBe("1 épisode");
});

test("artUrl prefixes relative capability URLs with the server", () => {
  expect(artUrl("/s/tok/img/w342/a.jpg", "http://h:7787")).toBe("http://h:7787/s/tok/img/w342/a.jpg");
  expect(artUrl("/s/tok/img/a.jpg", "")).toBe("/s/tok/img/a.jpg");
  expect(artUrl("https://cdn/a.jpg", "http://h")).toBe("https://cdn/a.jpg");
});

test("resolution reads width and height, cropped scope included", () => {
  expect(resolution(3840, 1600)).toBe("4K");
  expect(resolution(1920, 800)).toBe("1080p");
  expect(resolution(1280, 534)).toBe("720p");
  expect(resolution(720, 576)).toBe("576p");
  expect(resolution(null, 1080)).toBeNull();
  expect(minutes(5_400_000)).toBe(90);
  expect(minutes(null)).toBeNull();
});

test("versionFacts names resolution, HDR, codec, audio and size", () => {
  const s = { index: 0, title: null, default: true, forced: false, hearingImpaired: false, external: false };
  const v = {
    size: 12_345_678_901,
    streams: [
      {
        ...s,
        kind: "video",
        codec: "hevc",
        language: null,
        channels: null,
        width: 3840,
        height: 2160,
        hdr: "dv",
        dvProfile: 8,
        bitDepth: 10,
      },
      {
        ...s,
        kind: "audio",
        codec: "eac3",
        language: "de",
        channels: 6,
        width: null,
        height: null,
        hdr: null,
        dvProfile: null,
        bitDepth: null,
      },
      {
        ...s,
        kind: "audio",
        codec: "eac3",
        language: "de",
        channels: 2,
        width: null,
        height: null,
        hdr: null,
        dvProfile: null,
        bitDepth: null,
      },
      {
        ...s,
        kind: "audio",
        codec: "aac",
        language: null,
        channels: 2,
        width: null,
        height: null,
        hdr: null,
        dvProfile: null,
        bitDepth: null,
      },
    ],
  } as unknown as Version;
  expect(versionFacts(v, "en")).toEqual(["4K", "Dolby Vision", "HEVC", "DE EAC3, ? AAC", "12 GB"]);
  expect(versionFacts({ ...v, size: 1_600_000_000, streams: [] }, "de")).toEqual(["1,6 GB"]);
});

test("only finished screen and search answers are persisted", () => {
  const q = (key: unknown[], status = "success") => ({ queryKey: key, state: { status } }) as never;
  expect(persistable(q(["", "us_1", "pr_1", "screen", "home"]))).toBe(true);
  expect(persistable(q(["", "us_1", "pr_1", "search", "x"]))).toBe(true);
  expect(persistable(q(["", "us_1", "pr_1", "screen", "home"], "error"))).toBe(false);
  expect(persistable(q(["", "us_1", "pr_1", "season", "ti_1", 1]))).toBe(false);
  expect(persistable(q(["admin", "libraries"]))).toBe(false);
});

test("slotPersister writes once per burst, restores, and survives a broken slot", async () => {
  let slot: string | null = null;
  let writes = 0;
  const p = slotPersister(
    {
      get: async () => slot,
      set: async (v) => {
        writes++;
        slot = v;
      },
      del: async () => {
        slot = null;
      },
    },
    10,
  );
  const client = (n: number) => ({ timestamp: n, buster: "", clientState: { queries: [], mutations: [] } });
  p.persistClient(client(1));
  p.persistClient(client(2));
  await Bun.sleep(30);
  expect(writes).toBe(1);
  expect((await p.restoreClient())?.timestamp).toBe(2);
  await p.removeClient();
  expect(await p.restoreClient()).toBeUndefined();
  slot = "{cut short";
  expect(await p.restoreClient()).toBeUndefined();
});

test("droppedOut: the newest answer is a passing failure of a screen that keeps its data", () => {
  const ok = (at: number) => ({ data: {}, dataUpdatedAt: at, error: null, errorUpdatedAt: 0 });
  const failed = (at: number, e: unknown, shown = true) => ({
    data: shown ? {} : undefined,
    dataUpdatedAt: shown ? 1 : 0,
    error: e,
    errorUpdatedAt: at,
  });
  const down = new ApiError("network", 0);
  expect(droppedOut([])).toBe(false);
  expect(droppedOut([ok(5), failed(9, down)])).toBe(true);
  expect(droppedOut([failed(9, new ApiError("timeout", 0)), ok(5)])).toBe(true);
  expect(droppedOut([failed(9, new ApiError("http", 503))])).toBe(true);
  expect(droppedOut([failed(5, down), ok(9)])).toBe(false); // the server answered again
  expect(droppedOut([ok(5), failed(9, new ApiError("not_found", 404))])).toBe(false); // a refusal, not a drop
  expect(droppedOut([ok(5), failed(9, down, false)])).toBe(false); // no data: that screen shows Failed
  expect(droppedOut([ok(5), failed(9, down), failed(10, down, false)])).toBe(true); // beside one that has data
  const bare = { ...failed(10, down, false), page: true };
  expect(droppedOut([ok(5), failed(9, down), bare])).toBe(false); // the page itself is empty and says so
  expect(droppedOut([ok(5), failed(9, down), { ...bare, error: null }])).toBe(false); // while it tries again
});
