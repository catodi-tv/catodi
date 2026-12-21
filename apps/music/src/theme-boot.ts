// Applies the person's theme before anything draws (index.ts imports this first). ui-core's colours are module
// constants its styles read when its modules load, so the theme's values go into that same object before the first
// ui-core module that makes styles loads: the relative import reaches ui-core's palette module itself (the bundler
// keys modules by real path, so it is the one `@catodi/ui-core` uses). A theme change reloads the page.
// ponytail: web only (localStorage); native apps stay Cinema until ui-core has themes of its own (MUSIC-10 in docs/handoff.md).
import { color, shadow } from "../../../packages/ui-core/palette.ts";
import { PALETTES, readAppearance, resolveTheme, SHADOWS, THEME_KEY } from "./theme.ts";

const stored = (() => {
  try {
    return globalThis.localStorage?.getItem(THEME_KEY) ?? null;
  } catch {
    return null;
  }
})();
export const appearance = readAppearance(stored);
const prefersLight = (() => {
  try {
    return !!globalThis.matchMedia?.("(prefers-color-scheme: light)").matches;
  } catch {
    return false;
  }
})();
export const theme = resolveTheme(appearance, prefersLight);
if (theme !== "cinema") {
  Object.assign(color as Record<string, string>, PALETTES[theme]);
  Object.assign(shadow as Record<string, string>, SHADOWS[theme]);
}
if (typeof document !== "undefined") {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.backgroundColor = color.ink0;
  document.body.style.backgroundColor = color.ink0;
  const css = document.createElement("style");
  css.textContent = `:focus-visible{outline-color:${color.amber}!important}#root .shell{color:${color.cream}}`;
  document.head.appendChild(css);
}
