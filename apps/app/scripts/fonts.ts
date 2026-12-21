// Copies the four Atkinson files into public/fonts/ before an export or the dev server, so index.html can declare
// them with @font-face and preload them before the bundle runs (no reflow from a font that arrives late). The files
// come from ui-core's font packages (SIL OFL, in THIRD-PARTY-NOTICES.md); public/fonts/ is not in git.
import { copyFileSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";

/** The files, by the family names `font()` and `mono` use in packages/ui-core/tokens.ts. */
export const FONTS = {
  "Atkinson-400": "@expo-google-fonts/atkinson-hyperlegible-next/400Regular/AtkinsonHyperlegibleNext_400Regular.ttf",
  "Atkinson-700": "@expo-google-fonts/atkinson-hyperlegible-next/700Bold/AtkinsonHyperlegibleNext_700Bold.ttf",
  "Atkinson-800":
    "@expo-google-fonts/atkinson-hyperlegible-next/800ExtraBold/AtkinsonHyperlegibleNext_800ExtraBold.ttf",
  "AtkinsonMono-500": "@expo-google-fonts/atkinson-hyperlegible-mono/500Medium/AtkinsonHyperlegibleMono_500Medium.ttf",
} as const;

if (import.meta.main) {
  const uiCore = join(import.meta.dir, "../../../packages/ui-core");
  const out = join(import.meta.dir, "../public/fonts");
  mkdirSync(out, { recursive: true });
  for (const spec of Object.values(FONTS)) copyFileSync(Bun.resolveSync(spec, uiCore), join(out, basename(spec)));
}
