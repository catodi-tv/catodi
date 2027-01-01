// The UI languages, loaded on demand. English is in main.js; the build (build.ts) leaves the other languages' strings
// out of it and writes each as `lang-<l>.js` beside it, a classic script that fills the empty object the bundle keeps
// for that language. That keeps four fifths of the strings out of the first-paint JS (W7.6). Under `bun test` and
// in a build without that split the strings are already there and nothing loads.
import { appLanguage, type Lang, strings, translator } from "@catodi/i18n";
import { loadScript } from "./play.ts";

/** The file a language's strings come in, beside main.js. */
export const langFile = (l: Lang) => `lang-${l}.js`;

/**
 * The language to speak once its strings are in: `l`, or English when they cannot be loaded (a missing file, a
 * broken package), so the TV still says something.
 */
export function langReady(
  l: Lang,
  load: (src: string) => Promise<void> = loadScript,
  table: Record<string, object> = strings,
): Promise<Lang> {
  const has = () => Object.keys(table[l] || {}).length > 0;
  if (has()) return Promise.resolve(l);
  return load(langFile(l)).then(
    () => (has() ? l : "en"),
    () => "en" as Lang,
  );
}

/** A translator for `l`, after its strings are in (English if they never come); clocks and ratings follow it (`appLanguage`). */
export const loadLang = (l: Lang) =>
  langReady(l).then((lang) => {
    appLanguage.set(lang);
    return translator(lang);
  });
