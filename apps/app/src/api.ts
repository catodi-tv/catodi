// The app's one way to the server: the shared server session of packages/account-ui, configured here for Catodi.
// Kept free of UI (and its native modules required lazily) so plain bun tests can load it.
import { ApiError, asksForCode, call, errorKey, factorOf, needsSecond, passing } from "@catodi/account";
import { configureAccount } from "@catodi/account-ui/config";
import pkg from "../package.json" with { type: "json" };
import { nativeModules } from "./native-modules";

configureAccount({
  product: "catodi",
  version: pkg.version,
  profiles: true,
  go: (to) => (require("expo-router") as typeof import("expo-router")).router.replace(to as never),
  locales: () =>
    (require("expo-localization") as typeof import("expo-localization")).getLocales().map((l) => l.languageTag),
  store: () => require("expo-secure-store") as typeof import("expo-secure-store"),
  ...nativeModules,
});

export {
  account,
  api,
  authHeaders,
  browserName,
  type DeviceInput,
  deviceInput,
  forgetSignIn,
  isWeb,
  keepSignIn,
  loadSaved,
  type Me,
  type SignedIn,
  serverBase,
  setServer,
} from "@catodi/account-ui/server";
export { ApiError, asksForCode, call, errorKey, factorOf, needsSecond, passing };
