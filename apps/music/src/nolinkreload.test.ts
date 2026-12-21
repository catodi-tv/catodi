import { expect, test } from "bun:test";
import { Glob } from "bun";

// A web `href` on a pressable makes the browser load the address after the app's own navigation: a full reload that
// stops the music. Every link in the app gets its href through `navLink` / `linkPress` (packages/ui-core/link.ts,
// proven in link.test.ts), never a bare `href` prop.
test("no link in the Music app sets a bare href (it would reload the page)", async () => {
  const bad: string[] = [];
  for (const dir of ["app", "src"])
    for await (const f of new Glob("**/*.tsx").scan({ cwd: `${import.meta.dir}/../${dir}` })) {
      const text = await Bun.file(`${import.meta.dir}/../${dir}/${f}`).text();
      // Only ui.tsx's SquareCard and ArtistLink spread `web({ href })` themselves, each with `linkPress` on the next line.
      const spread = text.match(/web\(\{ href[ }]|\? \{ href/g)?.length ?? 0;
      const guarded = text.match(/\{\.\.\.web\(\{ href \}\)\}\n\s*onPress=\{linkPress\(href,/g)?.length ?? 0;
      if (spread !== (f === "ui.tsx" ? 2 : 0) || guarded !== spread) bad.push(`${dir}/${f}`);
    }
  expect(bad).toEqual([]);
});
