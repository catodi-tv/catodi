// Web: a tab other than Home opened directly (a typed link, a bookmark) gets a Home entry under it in the browser's
// history, so Back goes Home instead of leaving the app (MUSIC-41; the router answers that entry with Home). It runs
// before the router starts (index.ts), so the router's own entry is the tab's. A reload keeps the router's entries.
import { homeUnder, TABS } from "./route.ts";

const h = globalThis.history;
const at = globalThis.location;
if (h && at && homeUnder(at.pathname, h.state == null, TABS)) {
  const here = at.href;
  h.replaceState(null, "", "/");
  h.pushState(null, "", here);
}
