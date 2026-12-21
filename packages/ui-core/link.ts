import type { GestureResponderEvent } from "react-native";
import { isWeb } from "./tokens.ts";

/**
 * A real link on the web: a plain click runs `onPress` (the app's router) and stops the browser from loading the
 * address too (that reload would drop the page, and the music with it), while Cmd/Ctrl/Shift-click and the middle
 * button keep the browser's new tab or window. Elsewhere just `onPress`.
 */
export function linkPress(href: string | undefined, onPress: (() => void) | undefined) {
  return (e: GestureResponderEvent) => {
    const n = e.nativeEvent as unknown as { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; button?: number };
    if (isWeb && href) {
      if (n.metaKey || n.ctrlKey || n.shiftKey || (n.button ?? 0) !== 0) return;
      (e as unknown as { preventDefault: () => void }).preventDefault();
    }
    onPress?.();
  };
}

/** Props of an in-app link: the `href` on the web (right-click, new tab, status bar) and a press that stays in the page. */
export const navLink = (href: string, go: (href: string) => void) => ({
  ...(isWeb ? { href } : {}),
  onPress: linkPress(href, () => go(href)),
});
