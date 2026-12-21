// The screen's brightness for the player's swipe on the left (phones and tablets), through the local module
// modules/catodi-keys; null where it cannot be set (the web, a TV, a build without the module).
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

type Native = { brightness(): Promise<number>; setBrightness(v: number): Promise<void> };
const mod = Platform.OS === "web" || Platform.isTV ? null : requireOptionalNativeModule<Native>("CatodiKeys");
const native = mod?.brightness ? mod : null; // a build from before the brightness functions has none

export const brightness = native && {
  get: () => native.brightness(),
  set: (v: number) => void native.setBrightness(v).catch(() => {}),
  /** Back to the system's own brightness (leaving the player). */
  restore: () => void native.setBrightness(-1).catch(() => {}),
};
