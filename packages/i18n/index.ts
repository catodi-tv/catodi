// UI strings in en, de, it, fr, es (AGENTS.md §8). Pure: no framework, so the app, tv-web and the server share it.
// Plural forms: a counted string has its "one" form beside it as `key_one`, picked by Intl.PluralRules for `n`.
import { de } from "./de.ts";
import { en, type Key, type Strings } from "./en.ts";
import { es } from "./es.ts";
import { fr } from "./fr.ts";
import { it } from "./it.ts";

export type { Key, Strings };
export const strings = { en, de, it, fr, es } satisfies Record<string, Strings>;
export type Lang = keyof typeof strings;
export const languages = Object.keys(strings) as Lang[];

/** The first supported language in the person's preference list ("de-CH" → de), else English. */
export function pickLanguage(preferred: readonly string[]): Lang {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split(/[-_]/)[0] as Lang;
    if (base in strings) return base;
  }
  return "en";
}

/**
 * `t("key", { name })` for one language; `{{name}}` placeholders are filled, unknown ones stay visible. With a
 * number `n` and a `key_one` string, the "one" plural form of that language takes it ("1 title", French "0 titre").
 * ES2019 (no `??`): tv-web bundles this for Chromium 79 (Intl.PluralRules is there since 63).
 */
export const translator = (lang: Lang) => {
  // Hermes (Android) has no Intl.PluralRules: the app crashed at start-up (emulator tour, 26 Nov). Our five languages
  // only need "one" or "other": French counts 0 and 1 as one, the rest only 1.
  const plural =
    typeof Intl.PluralRules === "function"
      ? new Intl.PluralRules(lang)
      : { select: (n: number) => ((lang === "fr" ? n < 2 : n === 1) ? "one" : "other") };
  const dict = strings[lang] as Record<string, string>;
  return (key: Key, vars: Record<string, string | number> = {}): string => {
    const one = typeof vars.n === "number" && plural.select(vars.n) === "one" ? dict[`${key}_one`] : undefined;
    return (one || dict[key] || "").replace(/{{(\w+)}}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
  };
};

let inForce: Lang = "en";
/**
 * The language the app runs in, for shared UI that takes no `t` from the app (ui-core's QrScan). Each app's
 * `useLanguage` (src/i18n.ts) keeps it current.
 */
export const appLanguage = {
  get: (): Lang => inForce,
  set: (l: Lang) => {
    inForce = l;
  },
};

/**
 * A clock time in the language's way, the one formatter for every "ends at" (V13): "22:25" in German and Italian,
 * "10:25 PM" in English, never a leading zero on the hour.
 */
export const clockTime = (ms: number, lang: string) =>
  new Date(ms).toLocaleTimeString(lang, { hour: "numeric", minute: "2-digit" });

/**
 * A day in words, as an expected date reads: "March 3", "3. März"; with the year when it is over half a year away.
 * Takes a date or a timestamp and reads its UTC day.
 */
export const longDay = (iso: string, lang: string, now = Date.now()) =>
  new Date(iso).toLocaleDateString(lang, {
    day: "numeric",
    month: "long",
    year: Math.abs(Date.parse(iso) - now) < 183 * 86_400_000 ? undefined : "numeric",
    timeZone: "UTC",
  });
