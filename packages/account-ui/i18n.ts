// The app's language, the same in both apps: the signed-in person's, else the one chosen on this device (the sign-in
// screen's language field), else the device's first supported one (packages/i18n). The root layout remounts the
// screens when it changes, so `t` can be a plain function.
import { chosenLanguage, languageFor } from "@catodi/account";
import { appLanguage, type Lang, languages, translator } from "@catodi/i18n";
import { useSyncExternalStore } from "react";
import { config, configured } from "./config.ts";

// Worked out on first use after the app's configureAccount (which brings the device's languages); before it (a
// module that looks a string up while loading) the chosen language or English, not kept.
let current: Lang | null = null;
let tr: ReturnType<typeof translator> = translator("en");
/** The language in force for shared UI and, on the web, `<html lang>` so screen readers pronounce it (MUSIC-45). */
const inForce = (l: Lang) => {
  appLanguage.set(l);
  if (typeof document !== "undefined") document.documentElement.lang = l;
};
const now = (): Lang => {
  if (current) return current;
  const device = configured() ? config().locales() : [];
  const found = languageFor({ person: null, chosen: chosenLanguage.get(), device });
  if (configured()) current = found;
  tr = translator(found);
  inForce(found);
  return found;
};

export const lang = () => now();
export const t: ReturnType<typeof translator> = (key, vars) => {
  now();
  return tr(key, vars);
};

/**
 * `t` in a language just picked (V29): the app switches at its next render, so the confirmation of the switch would
 * still speak the old one. Anything else: plain `t`.
 */
export const tIn = (l: string | undefined): typeof t =>
  l && (languages as string[]).includes(l) ? translator(l as Lang) : t;

let override: Lang | null = null;
/** Tells the server the language shown when it is not the person's saved one, so names and texts match the app. */
export const languageHeader = (): Record<string, string> => (override ? { "x-catodi-language": override } : {});

/** Follow the person's language, or `instead` while it is set; returns the language now in force. */
export function useLanguage(personLang: string | null, instead: Lang | null = null): Lang {
  override = instead;
  const chosen = useSyncExternalStore(chosenLanguage.subscribe, chosenLanguage.get, () => null);
  const next = languageFor({ person: instead ?? personLang, chosen, device: config().locales() });
  if (next !== current) {
    current = next;
    tr = translator(next);
    inForce(next);
  }
  return next;
}

/** Endonyms for the language pickers (ui-rules §8). */
export const languageNames: Record<Lang, string> = {
  en: "English",
  de: "Deutsch",
  it: "Italiano",
  fr: "Français",
  es: "Español",
};

/** A date in the person's locale, e.g. "24 Nov 2026, 21:05". */
export const when = (iso: string) => new Date(iso).toLocaleString(now(), { dateStyle: "medium", timeStyle: "short" });

/** A device platform as people say it; webOS, Tizen and Android TV are names, the rest translated. */
export function platformName(p: string): string {
  const names: Record<string, string> = {
    web: t("platformWeb"),
    ios: "iOS",
    tvos: "tvOS",
    android: "Android",
    "android-tv": "Android TV",
    webos: "LG webOS",
    tizen: "Samsung Tizen",
  };
  return names[p] ?? t("platformOther");
}
