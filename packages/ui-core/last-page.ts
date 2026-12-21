// AND-12 (decision 31): after Android ended the app in the background, the next start reopens the page it was on;
// any other start (swiped away, left with Back, a first install) opens Home. Each app keeps the page it shows in its
// documents folder (`last-page.json`); the native start (apps/app/plugins/last-page.js, both apps) deletes that file
// unless Android restores the activity, which it does only after it ended the process itself.
import { useEffect, useState } from "react";

export const LAST_PAGE = "last-page";
type Store = { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void> };

/**
 * One visit per page shown while signed in: the first one, on Home, answers the page to reopen (the kept one); every
 * later one keeps its page (`keep`: false for a page that must not come back by itself, such as the player).
 */
export function lastPage(store: Store) {
  const saved = store
    .get(LAST_PAGE)
    .then((s) => (s ? (JSON.parse(s) as string) : null))
    .catch(() => null);
  let decided = false;
  return async (here: string, keep: boolean): Promise<string | null> => {
    const was = await saved;
    if (!decided) {
      decided = true;
      if (was && here === "/" && was !== "/") return was;
    }
    if (keep) await store.set(LAST_PAGE, JSON.stringify(here)).catch(() => {});
    return null;
  };
}

/** The apps' hook: `store` only on Android (null elsewhere), `ready` once signed in and not being sent elsewhere. */
export function useLastPage(
  store: Store | null,
  here: string,
  ready: boolean,
  keep: boolean,
  go: (to: string) => void,
) {
  const [visit] = useState(() => (store ? lastPage(store) : null));
  useEffect(() => {
    if (visit && ready) void visit(here, keep).then((to) => to && go(to));
  }, [visit, ready, here, keep, go]);
}
