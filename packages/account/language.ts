// The language before anyone has signed in (W14.8): the sign-in screens of both apps offer a choice, kept on this
// device. Once signed in, the person's own language wins; signed out, the choice wins over the device's.
import { type Lang, languages, pickLanguage } from "@catodi/i18n";

export const LANGUAGE_KEY = "catodi.language";

/** The language in force: the person's, else the one chosen on this device, else the device's first supported one. */
export const languageFor = (o: { person: string | null; chosen: Lang | null; device: readonly string[] }): Lang =>
  pickLanguage([...(o.person ? [o.person] : []), ...(o.chosen ? [o.chosen] : []), ...o.device]);

const listeners = new Set<() => void>();
let chosen: Lang | null | undefined;

const stored = (): Lang | null => {
  try {
    const v = globalThis.localStorage?.getItem(LANGUAGE_KEY);
    return (languages as readonly string[]).includes(v ?? "") ? (v as Lang) : null;
  } catch {
    return null;
  }
};

/**
 * The device's choice, observable (`useSyncExternalStore(chosenLanguage.subscribe, chosenLanguage.get)`).
 * ponytail: remembered in localStorage on the web; a native app forgets it on restart and follows the phone's
 * language, which is what the person set there anyway.
 */
export const chosenLanguage = {
  get(): Lang | null {
    if (chosen === undefined) chosen = stored();
    return chosen;
  },
  set(l: Lang) {
    chosen = l;
    try {
      globalThis.localStorage?.setItem(LANGUAGE_KEY, l);
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
    for (const fn of listeners) fn();
  },
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
};
