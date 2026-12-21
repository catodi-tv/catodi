// The server's licences, served at /api/v1/licences (AGPL section 13, D31): Catodi's own and every third party's, so
// the apps' "Licences" link always opens, wherever the source lives. The image copies the files next to main.js; a
// workspace run reads them from the repo root.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const FILES = ["LICENSE", "LICENSE-EXCEPTION.md", "THIRD-PARTY-NOTICES.md"];

/** The licence files of the first folder that has them (`dirs` for tests), joined into one text. */
export function licencesText(dirs = [import.meta.dir, resolve(import.meta.dir, "../..")]): string {
  const dir = dirs.find((d) => existsSync(join(d, FILES[2] as string)));
  if (!dir) return "The licence files are missing from this build.\n";
  return FILES.filter((f) => existsSync(join(dir, f)))
    .map((f) => `==> ${f} <==\n\n${readFileSync(join(dir, f), "utf8")}`)
    .join("\n\n");
}
