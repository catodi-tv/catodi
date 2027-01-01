// What the account pages (setup, join, recover, approve, consent) read from links and folders. Pure, so bun test
// covers it. Same rules as apps/app/src/{links,consent,scopes}.ts; the two apps do not import each other.
import { rememberAfter } from "@catodi/account";
import type { Schemas } from "@catodi/client";

export { fragment, showCode, tvCode } from "@catodi/account";

export type FolderPick = { path: string; shown: string; name: string };

/**
 * Setup's music folders: the free folders directly below the media root (/media/music, /media/tidal), each offered
 * as one library named like the folder. Music has no movies or TV suggestions to group, and no language.
 */
export function folderPicks(folders: Pick<Schemas["Folders"], "items">): FolderPick[] {
  const free = folders.items.filter((i) => !i.libraryId).map((i) => i.path.replace(/\/+$/, ""));
  const depth = Math.min(...free.map((p) => p.split("/").length));
  const used = new Set<string>();
  return free
    .filter((p) => p.split("/").length === depth)
    .map((path) => {
      const base = (path.split("/").pop() ?? path).slice(0, 37);
      let name = base[0]?.toUpperCase() + base.slice(1);
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
      used.add(name.toLowerCase());
      return { path, shown: path, name };
    });
}

/** The ticked folders as the server takes them. */
export const libraryInputs = (picks: FolderPick[], on: Set<string>) =>
  picks.filter((p) => on.has(p.path)).map((p) => ({ name: p.name, language: null, paths: [p.path] }));

export {
  afterDone as returnDone,
  afterWaiting as returnWaiting,
  consentAnswered,
  consentAnsweredLately,
  consentDone,
  consentGone,
  consentWaiting,
  risky,
  type Scope,
  scopeKey,
  takeConsent,
} from "@catodi/account";

/**
 * An approval link (/approve/…, /approve-tv?code=…) opened signed out: kept in this tab, with its query and fragment
 * (`rest`), so the sign-in comes back to it and the scanned code is still there. So is a shared album, song or playlist,
 * unless someone was signed in here before (`first`): the page they signed out on is not the next person's.
 */
export const keepReturn = (path: string, rest: string, first = false) => {
  if (path.startsWith("/approve") || (first && /^\/(album|artist|mix|playlist|podcast)\//.test(path)))
    rememberAfter(path + rest);
};
