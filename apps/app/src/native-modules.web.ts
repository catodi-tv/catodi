// The web build of src/native-modules.ts: no network sweep (the web app is served by its server) and the browser sign-ins are
// plain redirects, so none of these is ever called there.
import type { AccountConfig } from "@catodi/account-ui/config";

const nativeOnly = () => {
  throw new Error("native only");
};
export const nativeModules: Pick<AccountConfig, "ownIp" | "authSession" | "random" | "sha256Base64"> = {
  ownIp: nativeOnly,
  authSession: nativeOnly,
  random: nativeOnly,
  sha256Base64: nativeOnly,
};
