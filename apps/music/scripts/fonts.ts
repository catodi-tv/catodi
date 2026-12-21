// Copies the four Atkinson files into public/fonts/ before an export or the dev server (as apps/app does), so
// index.html can preload them. public/fonts/ is not in git.
import { copyFileSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";

// The same files as apps/app/scripts/fonts.ts (ui-core's font packages, SIL OFL).
const FONTS = [
  "@expo-google-fonts/atkinson-hyperlegible-next/400Regular/AtkinsonHyperlegibleNext_400Regular.ttf",
  "@expo-google-fonts/atkinson-hyperlegible-next/700Bold/AtkinsonHyperlegibleNext_700Bold.ttf",
  "@expo-google-fonts/atkinson-hyperlegible-next/800ExtraBold/AtkinsonHyperlegibleNext_800ExtraBold.ttf",
  "@expo-google-fonts/atkinson-hyperlegible-mono/500Medium/AtkinsonHyperlegibleMono_500Medium.ttf",
];
const uiCore = join(import.meta.dir, "../../../packages/ui-core");
const out = join(import.meta.dir, "../public/fonts");
mkdirSync(out, { recursive: true });
for (const spec of FONTS) copyFileSync(Bun.resolveSync(spec, uiCore), join(out, basename(spec)));
