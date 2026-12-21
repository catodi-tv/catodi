// LRC text (a sidecar file, a LYRICS tag, LRCLIB's `syncedLyrics`) to lines. Pure.
export type LyricLine = { ms: number; text: string };

export type Found = { synced: LyricLine[] | null; plain: string | null; language: string | null };

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const TAG = /^\[([a-z]+):(.*)\]$/i;
// Word-level stamps of "enhanced" LRC: `<00:12.34>`.
const WORD = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

// ISO 639-2 (ID3 USLT) to the BCP 47 short form, for the app's five languages and a few common others.
const LONG: Record<string, string> = {
  eng: "en",
  deu: "de",
  ger: "de",
  ita: "it",
  fra: "fr",
  fre: "fr",
  spa: "es",
  por: "pt",
  nld: "nl",
  dut: "nl",
  jpn: "ja",
  kor: "ko",
  swe: "sv",
};

/** BCP 47 when it looks like a language; null for "und", "XXX" and noise. */
export function language(code: string | null | undefined): string | null {
  const c = code?.trim().toLowerCase();
  if (!c) return null;
  if (/^[a-z]{2}(-[a-z0-9]{2,8})*$/.test(c)) return c;
  return LONG[c] ?? null;
}

const ms = (m: string, s: string, frac = "0") => (Number(m) * 60 + Number(s)) * 1000 + Number(frac.padEnd(3, "0"));

/**
 * Timed lines (several stamps on one line repeat it), `[offset:±ms]` applied (positive = earlier), `[la:xx]`
 * read. Without any timed line the text is plain. null when there is no text at all.
 */
export function parseLrc(text: string): Found | null {
  const synced: LyricLine[] = [];
  const plain: string[] = [];
  let offset = 0;
  let lang: string | null = null;
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    const tag = TAG.exec(line);
    if (tag && !/^\d/.test(tag[1] as string)) {
      const [, key, value] = tag as unknown as [string, string, string];
      if (key.toLowerCase() === "offset") offset = Number.parseInt(value, 10) || 0;
      if (key.toLowerCase() === "la") lang = language(value);
      continue;
    }
    const stamps = [...line.matchAll(STAMP)];
    const words = line.replace(STAMP, "").replace(WORD, "").replace(/\s+/g, " ").trim();
    if (stamps.length === 0) plain.push(words);
    for (const [, m, s, f] of stamps) synced.push({ ms: ms(m as string, s as string, f), text: words });
  }
  if (synced.length > 0) {
    const lines = synced.map((l) => ({ ms: Math.max(0, l.ms - offset), text: l.text })).sort((a, b) => a.ms - b.ms);
    return { synced: lines, plain: lines.map((l) => l.text).join("\n"), language: lang };
  }
  const body = plain.join("\n").trim();
  return body ? { synced: null, plain: body, language: lang } : null;
}
