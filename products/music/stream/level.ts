// Levelling (spec.md): the gain a player applies so tracks sound equally loud. ReplayGain 2 tags first (their
// reference is -18 LUFS), else the loudness the scan measured (EBU R 128) against the same reference. The gain never
// pushes the peak past full scale.
export type Levelling = "off" | "album" | "track";
/** What music.library knows of a track's loudness (the `track` columns, nulls where unknown). */
export type Loudness = {
  rgTrackGain?: number | null;
  rgTrackPeak?: number | null;
  rgAlbumGain?: number | null;
  rgAlbumPeak?: number | null;
  loudnessLufs?: number | null;
  loudnessAlbumLufs?: number | null;
  /** True peak in dBTP. */
  loudnessPeakDb?: number | null;
};

export const REFERENCE_LUFS = -18;
/** A wrong tag must not make music silent or deafening. */
const MIN_DB = -24;
const MAX_DB = 12;

const num = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n);

/** The gain in dB for `mode`, or null (off, or nothing known about the track). */
export function levelGainDb(l: Loudness, mode: Levelling): number | null {
  if (mode === "off") return null;
  const fromTags = mode === "album" && num(l.rgAlbumGain) ? l.rgAlbumGain : l.rgTrackGain;
  const useAlbum = mode === "album" && num(l.rgAlbumGain);
  let gain: number | null = null;
  let peak: number | null = null; // linear
  if (num(fromTags)) {
    gain = fromTags;
    peak = (useAlbum ? l.rgAlbumPeak : l.rgTrackPeak) ?? l.rgTrackPeak ?? null;
  } else {
    const lufs = mode === "album" && num(l.loudnessAlbumLufs) ? l.loudnessAlbumLufs : l.loudnessLufs;
    if (!num(lufs)) return null;
    gain = REFERENCE_LUFS - lufs;
    peak = num(l.loudnessPeakDb) ? 10 ** (l.loudnessPeakDb / 20) : null;
  }
  if (num(peak) && peak > 0) gain = Math.min(gain, -20 * Math.log10(peak));
  return Math.round(Math.min(MAX_DB, Math.max(MIN_DB, gain)) * 100) / 100;
}
