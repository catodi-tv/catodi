// Atkinson Hyperlegible Next 400/700/800 and Mono 500 (SIL OFL), a file per weight; family names match `font()` and
// `mono` in tokens.ts.
import { useFonts } from "expo-font";
import { isWeb } from "./tokens.ts";

const fontFiles = {
  "Atkinson-400": require("@expo-google-fonts/atkinson-hyperlegible-next/400Regular/AtkinsonHyperlegibleNext_400Regular.ttf"),
  "Atkinson-700": require("@expo-google-fonts/atkinson-hyperlegible-next/700Bold/AtkinsonHyperlegibleNext_700Bold.ttf"),
  "Atkinson-800": require("@expo-google-fonts/atkinson-hyperlegible-next/800ExtraBold/AtkinsonHyperlegibleNext_800ExtraBold.ttf"),
  "AtkinsonMono-500": require("@expo-google-fonts/atkinson-hyperlegible-mono/500Medium/AtkinsonHyperlegibleMono_500Medium.ttf"),
} as const;

/**
 * Call once in the root layout. Native loads the files here; text uses the system font until they are in, nothing
 * waits for them. The web declares and preloads the same files in apps/app/public/index.html (with fallbacks sized
 * to them), so it has nothing to load.
 */
export const useUiFonts: () => boolean = isWeb
  ? () => true
  : () => {
      const [loaded, error] = useFonts(fontFiles);
      return loaded || !!error;
    };
