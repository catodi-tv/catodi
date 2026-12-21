// Matching ListenBrainz recordings to library tracks: by MusicBrainz recording ID first, else by title and artist
// name. Works on the library's track facts; the caller applies the kids filter and the autoplay rule.
import type { TrackFact, TrackQuery } from "../taste/sources.ts";

export type Recording = { title: string; artist: string; recordingMbid: string | null; listens: number | null };

/** For comparing names: no accents, no case, no "feat." part, punctuation as single spaces. */
export const normalize = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[([]\s*(?:feat|ft|featuring|with)\b[^)\]]*[)\]]/g, " ")
    .replace(/\s(?:feat|ft|featuring)\b.*$/, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const LEAD = "g kk n d tt r m b pp s ss _ j jj ch k t p h".split(" ");
const VOWEL = "a ae ya yae eo e yeo ye o wa wae oe yo u wo we wi yu eu ui i".split(" ");
const TAIL = "_ k k k n n n t l k m p l l p l m p p t t ng t t k t p t".split(" ");

/**
 * Hangul syllables in Latin letters (Revised Romanization), so a chart's "해금" meets the library's "Haegeum".
 * ponytail: syllable by syllable, without RR's sound changes across syllables (e.g. 신라 gives "sinra", not "silla").
 */
export const romanize = (s: string) =>
  s.replace(/[\uac00-\ud7a3]/g, (ch) => {
    const n = ch.charCodeAt(0) - 0xac00;
    return `${LEAD[Math.floor(n / 588)]}${VOWEL[Math.floor((n % 588) / 28)]}${TAIL[n % 28]}`.replaceAll("_", "");
  });

/** A title's key for matching: `normalize` of its Latin form. */
const titleKey = (s: string) => normalize(romanize(s));

/** The tracks `matchRecordings` can land on (for `MusicSources.find`): by recording ID or title (also in Latin). */
export const recordingQuery = (recordings: readonly Recording[]): TrackQuery => ({
  recordingMbids: recordings.flatMap((r) => (r.recordingMbid ? [r.recordingMbid] : [])),
  titles: [...new Set(recordings.flatMap((r) => [r.title, romanize(r.title)]))],
});

/** The whole credit, "feat." included, so a featured artist matches too. */
const creditWords = (s: string) => ` ${normalize(s.replace(/\b(?:feat|ft|featuring)\b\.?/gi, " "))} `;

/**
 * Library track IDs per recording, best candidate first (the album that came first); empty: not in the library.
 * With `artistId` the name fallback looks only at that artist's tracks and compares titles alone.
 */
export function matchRecordings(
  tracks: readonly TrackFact[],
  recordings: readonly Recording[],
  artistId?: string,
): string[][] {
  const ordered = [...tracks].sort((a, b) => a.addedAt - b.addedAt || a.id.localeCompare(b.id));
  const byMbid = new Map<string, string[]>();
  const byTitle = new Map<string, TrackFact[]>();
  for (const t of ordered) {
    if (t.recordingMbid) byMbid.set(t.recordingMbid, [...(byMbid.get(t.recordingMbid) ?? []), t.id]);
    const k = titleKey(t.title);
    byTitle.set(k, [...(byTitle.get(k) ?? []), t]);
  }
  return recordings.map((rec) => {
    const exact = rec.recordingMbid ? byMbid.get(rec.recordingMbid) : undefined;
    if (exact) return exact;
    const title = titleKey(rec.title);
    if (!title) return [];
    const credit = creditWords(rec.artist);
    return (byTitle.get(title) ?? [])
      .filter(
        (c) =>
          // A track that knows another recording ID is another recording (a live take, a remix).
          (!c.recordingMbid || !rec.recordingMbid || c.recordingMbid === rec.recordingMbid) &&
          (artistId
            ? c.main.includes(artistId) || c.featured.includes(artistId)
            : [...c.artists, ...c.featuredNames].some((a) => normalize(a) && credit.includes(` ${normalize(a)} `))),
      )
      .map((c) => c.id);
  });
}
