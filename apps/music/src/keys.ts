// The player's keyboard shortcuts on the web (MUSIC-38, owner 1 Dec 2026): Space, ←/→ seek, Shift+←/→ or N/P the
// track, Shift+↑/↓ volume (plain ↑/↓ scroll the page, MUSIC-50), M mute, L like, ? the overlay. Pure, so the map is tested; shortcuts.tsx binds it.

export type MusicKey =
  | { act: "toggle" | "next" | "previous" | "mute" | "like" | "keys" | "press" }
  | { seek: number }
  | { volume: number };

export const SEEK_MS = 10_000;
export const VOLUME_STEP = 0.1;

/** What the overlay lists, in order: the keys shown and the i18n key of what they do. */
export const KEY_LIST = [
  { keys: ["Space"], label: "musicKeyPlayPause" },
  { keys: ["←", "→"], label: "musicKeySeek" },
  { keys: ["Shift ←", "P"], label: "musicPrevious" },
  { keys: ["Shift →", "N"], label: "musicNext" },
  { keys: ["Shift ↑", "Shift ↓"], label: "musicVolume" },
  { keys: ["M"], label: "musicMute" },
  { keys: ["L"], label: "musicKeyLike" },
  { keys: ["?"], label: "keysTitle" },
] as const;

/**
 * The action of a key, or null (the browser's or the focused control's): never with Cmd, Ctrl or Alt (browser
 * shortcuts stay), never while typing in a field. A control that moves with arrows itself (a slider, tabs, a menu)
 * keeps its arrows, and Space works a switch, checkbox or radio button ("press") as everywhere else.
 */
export function musicKey(
  e: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean },
  target: { typing: boolean; arrows: boolean; press?: boolean },
): MusicKey | null {
  if (e.metaKey || e.ctrlKey || e.altKey || target.typing) return null;
  if (e.key.startsWith("Arrow") && target.arrows) return null;
  switch (e.key) {
    case " ":
      return { act: target.press ? "press" : "toggle" };
    case "ArrowLeft":
      return e.shiftKey ? { act: "previous" } : { seek: -SEEK_MS };
    case "ArrowRight":
      return e.shiftKey ? { act: "next" } : { seek: SEEK_MS };
    case "ArrowUp":
      return e.shiftKey ? { volume: VOLUME_STEP } : null;
    case "ArrowDown":
      return e.shiftKey ? { volume: -VOLUME_STEP } : null;
    case "?":
      return { act: "keys" };
  }
  switch (e.key.toLowerCase()) {
    case "n":
      return { act: "next" };
    case "p":
      return { act: "previous" };
    case "m":
      return { act: "mute" };
    case "l":
      return { act: "like" };
  }
  return null;
}

/** Roles whose element moves with the arrow keys itself. */
const ARROW_ROLES = new Set(["slider", "tab", "radio", "menuitem", "menuitemradio", "menuitemcheckbox", "option"]);

/** Roles Space sets. React Native Web presses only buttons with it. */
const SPACE_ROLES = new Set(["switch", "checkbox", "radio"]);

/** What the focused element is to `musicKey`. */
export function keyTarget(el: Element | null): { typing: boolean; arrows: boolean; press?: boolean } {
  if (!el) return { typing: false, arrows: false };
  const tag = el.tagName;
  const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (el as HTMLElement).isContentEditable;
  const role = el.getAttribute("role") ?? "";
  return { typing, arrows: ARROW_ROLES.has(role), press: SPACE_ROLES.has(role) };
}

/** Mute keeps the volume it had, to come back to (`last`: the volume before muting; full when none). */
export const muteStep = (volume: number, last: number) =>
  volume > 0 ? { volume: 0, last: volume } : { volume: last > 0 ? last : 1, last };
