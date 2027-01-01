// Pure helpers of the library screens (bun test covers them): chips, language labels, art URLs, version facts.

import type { Schemas } from "@catodi/client";
import { type Key, type Lang, languages } from "@catodi/i18n";
import { languageName, qualityName, rangeName } from "@catodi/lang/streams";
import type { EpisodeBand } from "@catodi/ui-core";
import { useSyncExternalStore } from "react";

export type Chips = Schemas["Chips"];
export type Version = Schemas["MediaVersion"];

/**
 * The chips after a tap on `lang`: on → off, off → on. Turning off the last one turns them all on, since all on
 * means no filter (architecture §6) and no chip on would show nothing.
 */
export function toggleChip(chips: Chips, lang: string): string[] {
  const next = chips.selected.includes(lang) ? chips.selected.filter((l) => l !== lang) : [...chips.selected, lang];
  return next.length ? chips.langs.filter((l) => next.includes(l)) : [...chips.langs];
}

// The chips the person picked on this device this session; null: the profile's own selection (the server's default).
let picked: string[] | null = null;
let ownLanguage = false; // the app's language was set in Settings since: it wins over the chips
const listeners = new Set<() => void>();
export const chipStore = {
  get: () => picked,
  set(next: string[] | null) {
    picked = next;
    ownLanguage = false;
    for (const l of listeners) l();
  },
  /** The app's language while the person picked exactly one library language that it speaks; else null. */
  language: (): Lang | null =>
    !ownLanguage && picked?.length === 1 ? (languages.find((l) => l === picked?.[0]) ?? null) : null,
  keepLanguage() {
    ownLanguage = true;
    for (const l of listeners) l();
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
/** `?lang=` for the screen routes: absent until the person changed the chips (spec: the server then uses the profile's). */
export function useChipParam(): string | undefined {
  const p = usePicked();
  return p ? p.join(",") : undefined;
}

export const usePicked = () => useSyncExternalStore(chipStore.subscribe, chipStore.get, chipStore.get);
export const usePickedLanguage = () =>
  useSyncExternalStore(chipStore.subscribe, chipStore.language, chipStore.language);

/** A content language's own name ("Deutsch", "Italiano") from packages/lang's table, on every platform (no Intl.DisplayNames). */
export const langName = languageName;

/** The language of a copy's or a track's sound or subtitles for people: a file that names none says so. */
export const trackLang = (code: string | null | undefined, t: (key: "playerTrackUnknown") => string) =>
  code ? langName(code) : t("playerTrackUnknown");

/** Server art is a relative capability URL; native apps prefix their server. */
export const artUrl = (url: string, base: string) => (url.startsWith("/") ? base + url : url);

/** "1080p", "4K", "720p" from a video stream's size: packages/lang's one name, on every screen. */
export const resolution = qualityName;

/** The facts that tell two versions apart: resolution, HDR, video codec, audio, size. Data, not UI words. */
export function versionFacts(v: Version, locale: string): string[] {
  const video = v.streams.find((s) => s.kind === "video");
  const audio = v.streams.filter((s) => s.kind === "audio");
  const gb = v.size / 1e9;
  return [
    video ? resolution(video.width, video.height) : null,
    video?.hdr && video.hdr !== "sdr" ? rangeName(video.hdr) : null,
    video?.codec.toUpperCase() ?? null,
    audio.length
      ? [...new Set(audio.map((a) => `${a.language?.toUpperCase() ?? "?"} ${a.codec.toUpperCase()}`))].join(", ")
      : null,
    `${gb.toLocaleString(locale, { maximumFractionDigits: gb < 10 ? 1 : 0 })} GB`,
  ].filter((x): x is string => !!x);
}

/** Minutes from milliseconds, rounded; null stays null. */
export const minutes = (ms: number | null) => (ms ? Math.round(ms / 60_000) : null);

type Tr = (key: Key, vars?: Record<string, string | number>) => string;

/**
 * A series card's episode band (README "Films and series apart"), or null (films, requests, no episodes): "32 Folgen"
 * not started or without watch data, "18 / 32" + "Folgen" started, "32 / 32" + "Folgen ✓" and `seen` when all are
 * watched, a green "2 neu" line on top for new ones. The word agrees with the total; numbers in the locale's digits.
 * `label` is the same in words for the card's accessible name.
 */
export function episodeBand(
  e: Schemas["Episodes"] | undefined,
  locale: string,
  t: Tr,
): (EpisodeBand & { label: string }) | null {
  if (!e || e.total <= 0) return null;
  const num = new Intl.NumberFormat(locale).format;
  const word = t("epsWord", { n: e.total });
  const seen = e.watched >= e.total;
  const groups: EpisodeBand["groups"] =
    e.watched > 0
      ? [
          { b: num(Math.min(e.watched, e.total)), rest: ` / ${num(e.total)}` },
          { rest: word, check: seen },
        ]
      : [{ b: num(e.total), rest: ` ${word}` }];
  const fresh = e.new > 0 ? t("epsNew", { n: e.new, num: num(e.new) }) : undefined;
  const text = groups.map((g) => `${g.b ?? ""}${g.rest ?? ""}`).join(" ");
  return { fresh, groups, seen, label: [fresh, text].filter(Boolean).join(", ") };
}
