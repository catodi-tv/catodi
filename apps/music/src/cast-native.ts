// The cast service (modules/catodi-cast, Android), or null where there is none (web, iOS, tests). Apart from
// cast-remote.ts so its logic tests without Expo.
import type { Timers } from "@catodi/upnp";
import { requireOptionalNativeModule } from "expo";
import { AppRegistry } from "react-native";
import { type CastNative, nativeTimers } from "./cast-remote.ts";

const native = requireOptionalNativeModule<CastNative>("CatodiCast");
// The module starts this task while a speaker plays: in the background React Native fires JS timers only while such a
// task runs, and then only while the screen makes frames (the cast's own wait on `castTimers`). Ends when the module says so.
if (native) AppRegistry.registerHeadlessTask("CatodiCastKeepAwake", () => () => new Promise<void>(() => {}));
export const castNative: CastNative | null = native;
/**
 * The cast's timers (cast.ts polls and waits, the volume poll): React Native's own run on screen frames, which stop
 * with the screen off, headless task or not (cast-remote.ts `nativeTimers`). Null: the globals (web, iOS, tests).
 */
export const castTimers: Timers | null = native ? nativeTimers((ms) => native.sleep(ms)) : null;
