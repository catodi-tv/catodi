import { expect, test } from "bun:test";
import { longDay } from "@catodi/i18n";
import type { Me } from "./api.ts";
import {
  againLangs,
  againProblems,
  ago,
  canManage,
  canRequest,
  episodeList,
  episodeParts,
  mayCancel,
  type Request,
  requestAtOnce,
  requestLangs,
  requestSteps,
  sheetBody,
  sheetLang,
  showRequests,
  statusText,
  subjectFrom,
  subjectOf,
  subjectPath,
  subjectRequests,
  type Target,
  targetFor,
  wishLangs,
} from "./requests.ts";

const t = (key: string, vars: Record<string, string | number> = {}) =>
  Object.keys(vars).length ? `${key}(${Object.values(vars).join(",")})` : key;

const me = (role: string, request: boolean, kids: number | null = null) =>
  ({ role, flags: { request }, profile: { id: "pr_1", kidsMaxAge: kids } }) as unknown as Me;

test("only grown-up profiles with the flag request; managers and admins manage", () => {
  expect(canRequest(me("viewer", true))).toBe(true);
  expect(canRequest(me("viewer", false))).toBe(false);
  expect(canRequest(me("admin", true, 12))).toBe(false);
  expect(canRequest(null)).toBe(false);
  expect(canManage(me("manager", false))).toBe(true);
  expect(canManage(me("viewer", true))).toBe(false);
  expect(canManage(me("admin", true, 6))).toBe(false);
});

test("subjectOf names a title by its TMDB key", () => {
  expect(subjectOf("movie", 603)).toBe("tmdb:movie:603");
  expect(subjectOf("series", 1399)).toBe("tmdb:tv:1399");
  expect(subjectOf("movie", null)).toBeNull();
  expect(subjectPath("tmdb:movie:603")).toBe("tmdb-movie-603");
  expect(subjectFrom("tmdb-tv-1399")).toBe("tmdb:tv:1399");
});

const target = (
  id: string,
  kind: "movie" | "series",
  language: string | null,
  enabled = true,
  scopes: Target["scopes"] = kind === "series" ? ["seasons"] : [],
  quality4k = false,
) => ({ id, name: id, kind, language, enabled, scopes, quality4k, config: null }) as Target;

test("episodeParts cuts a long season in fifties", () => {
  expect(episodeParts(50)).toEqual([{ from: 1, to: 50 }]);
  expect(episodeParts(120).at(-1)).toEqual({ from: 101, to: 120 });
  expect(episodeParts(0)).toEqual([]);
});

test("episodeList joins runs, whatever order they were picked in", () => {
  const s2 = [4, 1, 2, 3, 9].map((episode) => ({ season: 2, episode }));
  expect(episodeList([...s2, { season: 1, episode: 30 }])).toBe("S1E30, S2E1–E4, S2E9");
});

test("episodeList names single episodes", () => {
  expect(
    episodeList([
      { season: 1, episode: 3 },
      { season: 2, episode: 1 },
    ]),
  ).toBe("S1E3, S2E1");
});

test("targetFor prefers the language's target, then the any-language one; no fit, no button", () => {
  const ts = [target("tg_de", "movie", "de"), target("tg_any", "movie", null), target("tg_it", "series", "it")];
  expect(targetFor(ts, "movie", "de")?.id).toBe("tg_de");
  expect(targetFor(ts, "movie", "fr")?.id).toBe("tg_any");
  expect(targetFor(ts, "series", "it")?.id).toBe("tg_it");
  expect(targetFor(ts, "series", "de")).toBeNull();
  expect(targetFor([target("tg_off", "movie", "de", false)], "movie", "de")).toBeNull();
  expect(requestLangs(ts, "movie")).toEqual(["de", null]);
});

test("requestLangs leaves out what the library holds already (V7)", () => {
  const ts = [
    target("tg_en", "movie", "en"),
    target("tg_it", "movie", "it"),
    target("tg_de", "movie", "de"),
    target("tg_any", "movie", null),
    target("tg_sen", "series", "en"),
    target("tg_sany", "series", null),
  ];
  expect(requestLangs(ts, "movie", ["en", "it"])).toEqual(["de"]);
  expect(requestLangs(ts, "movie", [])).toEqual(["en", "it", "de", null]);
  // A series can still miss seasons: "any" stays, a language every episode has goes.
  expect(requestLangs(ts, "series", ["en"])).toEqual([null]);
});

test("wishLangs offers the targets' languages a card lacks, never when it hides some behind +N", () => {
  const ts = [
    target("tg_de", "movie", "de"),
    target("tg_en", "movie", "en"),
    target("tg_en2", "movie", "en"),
    target("tg_any", "movie", null),
    target("tg_fr", "movie", "fr", false),
    target("tg_it", "series", "it"),
  ];
  expect(wishLangs({ kind: "movie", langs: ["de"], moreLangs: 0 }, ts)).toEqual(["en"]);
  expect(wishLangs({ kind: "movie", langs: ["de", "en"], moreLangs: 0 }, ts)).toEqual([]);
  expect(wishLangs({ kind: "movie", langs: ["de"], moreLangs: 1 }, ts)).toEqual([]);
  expect(wishLangs({ kind: "series", langs: ["de"], moreLangs: 0 }, ts)).toEqual(["it"]);
});

const req = (o: Partial<Omit<Request, "phase">> & { phase?: unknown }): Request =>
  ({
    id: "rq_1",
    subject: "tmdb:movie:603",
    kind: "movie",
    scope: { seasons: null, language: "it" },
    name: "Matrix",
    year: 1999,
    posterUrl: null,
    titleId: null,
    status: "pending",
    phase: null,
    detail: null,
    reason: null,
    target: null,
    requester: { id: "us_1", name: "Anna" },
    decidedBy: null,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    decidedAt: null,
    availableAt: null,
    ...o,
  }) as Request;

test("statusText shows the phase while processing, else the status with its reason", () => {
  expect(statusText(req({}), t)).toBe("requestPending");
  expect(statusText(req({ status: "processing", phase: { kind: "downloading", pct: 41.7, etaS: 60 } }), t)).toBe(
    "phaseDownloading(41)",
  );
  expect(
    statusText(req({ status: "processing", phase: { kind: "waiting", releaseAt: "2027-02-01T00:00:00Z" } }), t),
  ).toBe(`phaseWaitingUntil(${longDay("2027-02-01", "en")})`);
  expect(statusText(req({ status: "processing", phase: { kind: "searching" } }), t)).toBe("phaseSearching");
  expect(statusText(req({ status: "processing", phase: null }), t)).toBe("requestProcessing");
  expect(statusText(req({ status: "declined", reason: "We have it on disc" }), t)).toBe(
    "requestDeclined: We have it on disc",
  );
  expect(statusText(req({ status: "failed", detail: { code: "request.target-unreachable", message: null } }), t)).toBe(
    "requestFailed: request.target-unreachable",
  );
});

test("the status bar: one step per phase, green when available, no bar when declined, failed or cancelled", () => {
  const at = (status: string, phase: unknown = null) => requestSteps({ status, phase } as never);
  expect(at("pending")).toEqual({ done: 1, state: "progress" });
  expect(at("approved")).toEqual({ done: 1, state: "progress" });
  expect(at("processing", { kind: "queued" })).toEqual({ done: 1, state: "progress" });
  expect(at("processing", { kind: "waiting", releaseAt: null })).toEqual({ done: 1, state: "progress" });
  expect(at("processing", { kind: "searching" }).done).toBe(2);
  expect(at("processing", { kind: "downloading", pct: 40 }).done).toBe(3);
  expect(at("processing", { kind: "importing" }).done).toBe(4);
  expect(at("processing", { kind: "something-new" }).done).toBe(1);
  expect(at("processing", null).done).toBe(1);
  expect(at("available")).toEqual({ done: 5, state: "available" });
  expect(at("declined").state).toBe("failed");
  expect(at("failed").state).toBe("failed");
  expect(at("cancelled")).toEqual({ done: 0, state: "ended" });
});

test("ago says minutes, hours and days in the language, and the date beyond a month", () => {
  const now = Date.parse("2026-11-25T12:00:00Z");
  expect(ago("2026-11-25T11:59:40Z", now, "en")).toBe("this minute");
  expect(ago("2026-11-25T11:55:00Z", now, "en")).toBe("5 min. ago");
  expect(ago("2026-11-25T10:00:00Z", now, "de")).toBe("vor 2 Std.");
  expect(ago("2026-11-24T12:00:00Z", now, "de")).toBe("gestern");
  expect(ago("2026-09-01T12:00:00Z", now, "it")).toBe("2026-09-01");
});

test("request again: broken wherever a target takes it, 4K only with a 4K profile, episodes only where taken", () => {
  const ts = [
    target("tg_de", "movie", "de", true, [], true),
    target("tg_any", "movie", null),
    target("tg_it", "series", "it", true, ["seasons", "episodes"], true),
    target("tg_fr", "series", "fr"),
  ];
  expect(againProblems(ts, "movie", "de")).toEqual(["broken", "better-quality"]);
  expect(againProblems(ts, "movie", "ja")).toEqual(["broken"]); // the any-language target, no 4K
  expect(againProblems(ts, "movie", null)).toEqual(["broken"]);
  expect(againProblems(ts, "series", "it", true)).toEqual(["broken", "better-quality"]);
  expect(againProblems(ts, "series", "fr", true)).toEqual([]);
  expect(againProblems(ts, "series", "fr")).toEqual(["broken"]);
  expect(againProblems(ts, "series", "ja")).toEqual([]);
  expect(againProblems(ts, "series", null)).toEqual(["broken", "better-quality"]); // no any-language: the first
  expect(againProblems([target("tg_off", "movie", null, false, [], true)], "movie", null)).toEqual([]);
});

test("a request again offers the held language first, then every other one with a target", () => {
  const ts = [
    target("tg_de", "movie", "de"),
    target("tg_en", "movie", "en"),
    target("tg_off", "movie", "it", false),
    target("tg_sde", "series", "de", true, ["seasons", "episodes"]),
    target("tg_sen", "series", "en"),
  ];
  expect(againLangs(ts, "movie", "en")).toEqual(["en", "de"]);
  expect(againLangs(ts, "movie", "fr")).toEqual(["de", "en"]); // held in a language nobody takes
  expect(againLangs(ts, "series", "en", true)).toEqual(["de"]); // English takes no single episodes
  expect(againLangs([], "movie", "en")).toEqual([]);
});

test("showRequests: managers always; a requester only once an enabled target is known", () => {
  const tg = (enabled: boolean) => [{ enabled } as Target];
  expect(showRequests(me("admin", false), undefined)).toBe(true);
  expect(showRequests(me("viewer", true), undefined)).toBe(false);
  expect(showRequests(me("viewer", true), tg(false))).toBe(false);
  expect(showRequests(me("viewer", true), tg(true))).toBe(true);
  expect(showRequests(me("viewer", false), tg(true))).toBe(false);
  expect(showRequests(me("admin", false, 12), tg(true))).toBe(false); // kids profile
});

test("a request sends at once only for a film in one language without a 4K question; else the sheet asks", () => {
  const ts = [
    target("tg_de", "movie", "de"),
    target("tg_en", "movie", "en", true, [], true),
    target("tg_s", "series", "de"),
  ];
  expect(requestAtOnce(ts, "movie", ["de"])).toBe(true);
  expect(requestAtOnce(ts, "movie", ["en"])).toBe(false);
  expect(requestAtOnce(ts, "movie", ["de", "en"])).toBe(false);
  expect(requestAtOnce(ts, "series", ["de"])).toBe(false);
  // A series of one season leaves nothing to choose, unless the target takes single episodes.
  expect(requestAtOnce(ts, "series", ["de"], false, 1)).toBe(true);
  expect(requestAtOnce(ts, "series", ["de"], false, 2)).toBe(false);
  // The person page always opens the sheet, a one-language film too.
  expect(requestAtOnce(ts, "movie", ["de"], true)).toBe(false);
});

test("the sheet starts on the profile's language (find's first target) and sends the scope picked", () => {
  const fits = [{ language: "en" }, { language: "de" }];
  expect(sheetLang(["de", "en", "it"], fits)).toBe("en");
  expect(sheetLang(["de", "it"], fits)).toBe("de");
  expect(sheetLang(["it"], fits)).toBe("it");
  // The library languages picked on this device come first, the profile's among them before the others.
  expect(sheetLang(["de", "en", "it"], fits, ["it"])).toBe("it");
  expect(sheetLang(["de", "en", "it"], fits, ["it", "de"])).toBe("de");
  expect(sheetLang(["en"], fits, ["it"])).toBe("en");
  const base = { language: "en", season: 2, episodes: [{ season: 2, episode: 3 }], quality4k: false };
  expect(sheetBody("tmdb:tv:1", { ...base, scope: "all" })).toEqual({ subject: "tmdb:tv:1", language: "en" });
  expect(sheetBody("tmdb:tv:1", { ...base, scope: "season" })).toEqual({
    subject: "tmdb:tv:1",
    language: "en",
    seasons: [2],
  });
  expect(sheetBody("tmdb:tv:1", { ...base, language: null, scope: "episodes", quality4k: true })).toEqual({
    subject: "tmdb:tv:1",
    episodes: [{ season: 2, episode: 3 }],
    quality: "4k",
  });
});

test("subjectRequests: what is under way, else what failed last, and the languages still open", () => {
  const tgs = ["de", "it"].map((language, i) => ({ id: `tg_${i}`, enabled: true, kind: "movie", language }) as Target);
  const at = (mine: Request[]) => {
    const { shown, langs } = subjectRequests(tgs, "movie", "tmdb:movie:603", mine);
    return [shown.map((r) => r.id), [...langs].sort()];
  };
  expect(at([])).toEqual([[], ["de", "it"]]);
  expect(at([req({ subject: "tmdb:movie:604" })])).toEqual([[], ["de", "it"]]);
  expect(at([req({})])).toEqual([["rq_1"], ["de"]]);
  // Some seasons only: the language can be asked for again.
  expect(at([req({ scope: { ...req({}).scope, seasons: [1] } })])).toEqual([["rq_1"], ["de", "it"]]);
  const failed = req({ id: "rq_2", status: "failed" });
  // The failed one is sent again, not asked for anew (request.already-requested).
  expect(at([failed])).toEqual([["rq_2"], ["de"]]);
  expect(at([failed, req({})])).toEqual([["rq_1"], ["de"]]);
  // A newer cancelled one hides an old failure.
  expect(at([req({ status: "cancelled" }), failed])).toEqual([[], ["de", "it"]]);
});

test("mayCancel: anyone while it waits, managers while it is under way or failed", () => {
  expect(mayCancel({ status: "pending" }, me("viewer", true))).toBe(true);
  expect(mayCancel({ status: "processing" }, me("viewer", true))).toBe(false);
  expect(mayCancel({ status: "processing" }, me("manager", true))).toBe(true);
  expect(mayCancel({ status: "available" }, me("admin", true))).toBe(false);
});
