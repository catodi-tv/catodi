// Round 3 (30 Nov 2026): on Android a responder move's `locationX` is relative to the view under the finger, so a
// slider dragged past its end read a far-off value (a drag to 0 % set a Sonos to 11). Moves and releases read
// `pageX` minus the edge taken at the touch; only the grant may use `locationX`.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

const root = join(import.meta.dir, "..");

test("no responder move or release reads locationX", () => {
  const bad: string[] = [];
  for (const pattern of ["apps/*/src/**/*.tsx", "apps/*/app/**/*.tsx", "packages/*/*.tsx", "packages/*/src/**/*.tsx"])
    for (const f of new Glob(pattern).scanSync({ cwd: root }))
      if (
        !f.includes("node_modules") &&
        /onResponder(Move|Release)=\{[^}]*locationX/.test(readFileSync(join(root, f), "utf8"))
      )
        bad.push(f);
  expect(bad).toEqual([]);
});
