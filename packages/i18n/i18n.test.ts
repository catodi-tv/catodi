import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { en } from "./en.ts";
import { languages, pickLanguage, strings, translator } from "./index.ts";

type Dict = Record<string, string>;
const placeholders = (s: string) => [...s.matchAll(/{{(\w+)}}/g)].map((m) => m[1]).sort();

/** What is wrong with a language compared to English; empty when nothing is. */
function problems(code: string, lang: Dict, base: Dict = en): string[] {
  const out: string[] = [];
  for (const key of Object.keys(base)) if (!(key in lang)) out.push(`${code}: missing ${key}`);
  for (const [key, value] of Object.entries(lang)) {
    if (!(key in base)) out.push(`${code}: ${key} is not in en`);
    else if (!value.trim()) out.push(`${code}: ${key} is empty`);
    else if (String(placeholders(value)) !== String(placeholders(base[key] ?? "")))
      out.push(`${code}: ${key} has other placeholders than en`);
  }
  return out;
}

test("every language has every key with the same placeholders", () => {
  expect(languages.flatMap((code) => problems(code, strings[code]))).toEqual([]);
});

test("the check fails on a missing key, an unknown key, an empty one and a lost placeholder", () => {
  const base = { hello: "Hello {{name}}", bye: "Bye" };
  expect(problems("de", { hello: "Hallo {{name}}", bye: "Tschüss" }, base)).toEqual([]);
  expect(problems("de", { hello: "Hallo {{name}}" }, base)).toEqual(["de: missing bye"]);
  expect(problems("de", { hello: "Hallo", bye: " ", extra: "x" }, base)).toEqual([
    "de: hello has other placeholders than en",
    "de: bye is empty",
    "de: extra is not in en",
  ]);
});

test("pickLanguage takes the first supported base language, else English", () => {
  expect(pickLanguage(["rm-CH", "de-CH", "en"])).toBe("de");
  expect(pickLanguage(["pt_BR"])).toBe("en");
  expect(pickLanguage([])).toBe("en");
});

test("translator fills placeholders and leaves unknown ones visible", () => {
  const t = translator("it");
  expect(t("retry")).toBe("Riprova");
  (strings.en as Dict).probe = "Hi {{name}} {{other}}";
  expect(translator("en")("probe" as never, { name: "Mia" })).toBe("Hi Mia {{other}}");
  delete (strings.en as Dict).probe;
});

// Static keys only (`t("key")`); a key built at run time is not seen here.
test('every t("key") in the app and in ui-core exists', () => {
  const repo = join(import.meta.dir, "../..");
  const missing: string[] = [];
  for (const dir of ["apps/app/app", "apps/app/src", "packages/ui-core", "apps/tv-web/src"])
    for (const file of new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: join(repo, dir) }))
      if (!file.includes(".test.") && !file.includes("node_modules"))
        for (const [, key] of readFileSync(join(repo, dir, file), "utf8").matchAll(/\bt\(\s*"([^"]+)"/g))
          if (key && !(key in en)) missing.push(`${dir}/${file}: ${key}`);
  expect(missing).toEqual([]);
});

// Codes only an agent, a worker or a download service ever gets: no screen shows them, so they need no translation.
const NOT_FOR_PEOPLE: Record<string, string> = {
  "job.attempt-stale": "a transcode worker reporting on a job",
  "mcp.approval-denied": "the agent, after the person said no in the app",
  "mcp.approval-invalid": "an agent repeating a call with other arguments",
  "mcp.approval-pending": "an agent repeating a call too early",
  "mcp.confirmation-invalid": "an agent with a stale confirm token",
  "mcp.origin-refused": "a web page calling /mcp",
  "mcp.scope-missing": "an agent token without the tool's scope",
  "mcp.token-invalid": "/mcp without an agent token",
  "mcp.unknown-id": "an agent passing an ID that names nothing",
  "request.hook-invalid": "a download app calling an unknown webhook",
  "request.hook-throttled": "a download app flooding a webhook",
  "worker.protocol-mismatch": "a transcode worker of another version",
  "worker.too-many-enrolments": "a transcode worker asking to enrol",
  "worker.unauthorized": "a transcode worker without a valid token",
};

/** The codes in the generated error reference (docs/reference/errors.md, from the module registry). */
const referenceCodes = (md: string) => [...md.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1] as string);

/** Codes a person can meet in the app or tv-web that have no message, and exceptions that are no longer codes. */
function untranslated(codes: string[], keys: Dict, skip: Record<string, string>): string[] {
  return [
    ...codes.filter((c) => !(c in skip) && !(c in keys)).map((c) => `${c}: no message`),
    ...Object.keys(skip)
      .filter((c) => !codes.includes(c))
      .map((c) => `${c}: not an error code any more`),
  ];
}

test("every error code a person can meet has a message (all languages: see the first test)", () => {
  const md = readFileSync(join(import.meta.dir, "../../docs/reference/errors.md"), "utf8");
  const codes = referenceCodes(md);
  expect(codes.length).toBeGreaterThan(50);
  expect(untranslated(codes, en, NOT_FOR_PEOPLE)).toEqual([]);
});

test("the error check fails on a code without a message and on a stale exception", () => {
  const md = "| Code | Status |\n|---|---|\n| `a.one` | 400 |\n| `a.two` | 409 |\n| `mcp.x` | 401 |\n";
  expect(referenceCodes(md)).toEqual(["a.one", "a.two", "mcp.x"]);
  expect(untranslated(referenceCodes(md), { "a.one": "One" }, { "mcp.x": "agents", "gone.y": "old" })).toEqual([
    "a.two: no message",
    "gone.y: not an error code any more",
  ]);
});

test("a counted string takes its one form by the language's plural rule", () => {
  expect(translator("en")("collectionTitles", { n: 1 })).toBe("1 title");
  expect(translator("en")("collectionTitles", { n: 2 })).toBe("2 titles");
  expect(translator("en")("collectionTitles", { n: 0 })).toBe("0 titles");
  expect(translator("fr")("collectionTitles", { n: 0 })).toBe("0 titre");
  expect(translator("it")("collectionTitles", { n: 1 })).toBe("1 titolo");
});

test("the translator works where Intl.PluralRules is missing (Hermes on Android)", () => {
  const intl = Intl as { PluralRules?: unknown };
  const real = intl.PluralRules;
  const text = (lang: "de" | "fr", n: number) => translator(lang)("collectionTitles", { n });
  const withEngine = { fr0: text("fr", 0), de1: text("de", 1), de2: text("de", 2) };
  try {
    intl.PluralRules = undefined;
    expect(text("fr", 0)).toBe(withEngine.fr0);
    expect(text("de", 1)).toBe(withEngine.de1);
    expect(text("de", 2)).toBe(withEngine.de2);
  } finally {
    intl.PluralRules = real;
  }
});
