// Catodi Music's three themes (README "Colour", D20): Cinema (dark, ui-core's own colours), Paper (light) and
// Contrast (pure black, white text, 3:1 control borders). Same token names in all three; the values are
// tokens.json's (theme.test.ts checks them). The player is always Cinema in Catodi, but Music has no video player.
import type { ColorName } from "@catodi/ui-core";

export const THEMES = ["cinema", "paper", "contrast"] as const;
export type Theme = (typeof THEMES)[number];
export const THEME_KEY = "catodi-music.theme";

export const readTheme = (raw: string | null | undefined): Theme =>
  (THEMES as readonly string[]).includes(raw ?? "") ? (raw as Theme) : "cinema";

/** What the person picks: one of the three themes, or "system" (Paper in a light system, Cinema in a dark one). */
export const APPEARANCES = [...THEMES, "system"] as const;
export type Appearance = (typeof APPEARANCES)[number];
export const readAppearance = (raw: string | null | undefined): Appearance =>
  (APPEARANCES as readonly string[]).includes(raw ?? "") ? (raw as Appearance) : "cinema";
/** The theme in force for a pick; `prefersLight` is the system's `prefers-color-scheme: light`. */
export const resolveTheme = (a: Appearance, prefersLight: boolean): Theme =>
  a === "system" ? (prefersLight ? "paper" : "cinema") : a;

type Palette = Partial<Record<ColorName, string>>;

/** Paper and Contrast over Cinema: every colour token that changes, by ui-core's key (`ink-000` is `ink0`). */
export const PALETTES: Record<Exclude<Theme, "cinema">, Palette> = {
  paper: {
    ink0: "#fbf7f1",
    ink1: "#f4eee5",
    ink2: "#ede5d9",
    ink3: "#e2d8ca",
    line: "#a89a88",
    // The scrubber track is `line` in Paper and Contrast (player-v1-spec), the buffered part a darker/lighter veil on it.
    track: "#a89a88",
    buffered: "rgba(26,20,15,0.25)",
    cream: "#1a140f",
    sand: "#4a3f33",
    dust: "#635647",
    amber: "#805000",
    amberHot: "#6b4000",
    amberPressed: "#5a3500",
    onAmber: "#ffffff",
    glowFill: "rgba(128,80,0,0.10)",
    glowHaze: "rgba(227,154,31,0.18)",
    detail: "#1e1206",
    available: "#1e6b3b",
    requested: "#2457a0",
    danger: "#b3261e",
    veil: "rgba(26,20,15,0.45)",
    avatar1: "#e3a07c",
    avatar2: "#9fc7b6",
    avatar3: "#bcaee0",
    avatar4: "#d9b98a",
    onAvatar: "#1a140f",
    glassBar: "rgba(251,247,241,0.84)",
    glassLayer: "rgba(237,229,217,0.92)",
    // Not a token per theme: the button over covers, dark at 10% on Paper.
    glass: "rgba(26,20,15,0.10)",
  },
  contrast: {
    ink0: "#000000",
    ink1: "#0a0a0a",
    ink2: "#141414",
    ink3: "#1f1f1f",
    line: "#8a8a8a",
    track: "#8a8a8a",
    buffered: "rgba(255,255,255,0.25)",
    cream: "#ffffff",
    sand: "#e6e0d6",
    dust: "#c9c2b8",
    amber: "#ffc861",
    amberHot: "#ffe2a8",
    amberPressed: "#f0b040",
    onAmber: "#000000",
    glowFill: "rgba(255,200,97,0.20)",
    glowHaze: "rgba(255,200,97,0.30)",
    detail: "#000000",
    available: "#c8ffd9",
    requested: "#c2dbff",
    danger: "#ffb4a6",
    veil: "rgba(0,0,0,0.78)",
    avatar1: "#d9693a",
    avatar2: "#4f8a76",
    avatar3: "#7360a8",
    avatar4: "#9a7436",
    onAvatar: "#ffffff",
    // Glass is solid in Contrast (README build default 1).
    glassBar: "#000000",
    glassLayer: "#141414",
    glass: "rgba(255,255,255,0.20)",
  },
};

/** The shadow tokens that change (focus ring, TV bloom, floating layers). */
export const SHADOWS: Record<Exclude<Theme, "cinema">, Record<"focusRing" | "focusBloom" | "float", string>> = {
  paper: {
    focusRing: "0 0 0 3px #fbf7f1, 0 0 0 6px #805000",
    focusBloom: "0 0 0 4px #805000, 0 18px 40px rgba(26,20,15,0.25)",
    float: "0 16px 40px rgba(26,20,15,0.18)",
  },
  contrast: {
    focusRing: "0 0 0 3px #000000, 0 0 0 6px #ffc861",
    focusBloom: "0 0 0 5px #ffc861, 0 0 40px 6px rgba(255,200,97,0.45)",
    float: "0 0 0 2px #8a8a8a",
  },
};

/** Contrast gives every surface a 1.5px `line` border, because shade alone does not separate them there. */
export const surfaceBorder = (theme: Theme) => (theme === "contrast" ? 1.5 : 0);
