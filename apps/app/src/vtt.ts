// WebVTT cues for the player's own subtitle line (W3C WebVTT §4: cue timings `[hh:]mm:ss.ttt --> [hh:]mm:ss.ttt`).
// One renderer on every platform: expo-video cannot side-load a subtitle file, and the web then needs no <track>.
// Styling, positions and regions are dropped; the text keeps its line breaks.

export type Cue = { startMs: number; endMs: number; text: string };

const TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})$/;

function ms(s: string): number | null {
  const m = s.trim().match(TIME);
  if (!m) return null;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4]);
}

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": " ",
  "&lrm;": "",
  "&rlm;": "",
};

/** The cues of a WebVTT file, by start time. Blocks without a timing line (header, NOTE, STYLE) are skipped. */
export function parseVtt(text: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of text.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const [a = "", b = ""] = (lines[at] as string).split("-->");
    const startMs = ms(a);
    const endMs = ms(b.trim().split(/\s+/)[0] ?? "");
    if (startMs === null || endMs === null) continue;
    const body = lines
      .slice(at + 1)
      .join("\n")
      .replace(/<[^>]*>/g, "")
      .replace(/&[a-z]+;/g, (e) => ENTITIES[e] ?? e)
      .trim();
    if (body) cues.push({ startMs, endMs, text: body });
  }
  return cues.sort((x, y) => x.startMs - y.startMs);
}

/** The text shown at `posMs` (overlapping cues one under the other), or "". */
export function cueAt(cues: readonly Cue[], posMs: number): string {
  return cues
    .filter((c) => c.startMs <= posMs && posMs < c.endMs)
    .map((c) => c.text)
    .join("\n");
}

/** The profile's subtitle look (core/profiles "Subtitle look"). */
export type SubLook = { size: "s" | "m" | "l"; box: boolean };
export const DEFAULT_LOOK: SubLook = { size: "m", box: true };
export const subSizes = ["s", "m", "l"] as const;
export const subSizeKey = { s: "subSizeS", m: "subSizeM", l: "subSizeL" } as const;

/** Font size per step; a TV draws each step bigger for the couch (apps/tv-web/src/player.css has the same steps). */
const SUB_PX = { phone: { s: 18, m: 22, l: 28 }, tv: { s: 34, m: 42, l: 54 } } as const;

/** The cue line's text style: its size, and a dark box behind it or, without one, a dark shadow around the letters. */
export function cueLook(look: SubLook, tv: boolean) {
  const fontSize = SUB_PX[tv ? "tv" : "phone"][look.size];
  return {
    fontSize,
    lineHeight: Math.round(fontSize * 1.3),
    ...(look.box
      ? { backgroundColor: "rgba(0,0,0,0.6)" }
      : {
          textShadowColor: "rgba(0,0,0,0.95)",
          textShadowRadius: Math.max(3, fontSize / 8),
          textShadowOffset: { width: 0, height: 0 },
        }),
  };
}
