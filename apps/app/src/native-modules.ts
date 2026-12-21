// The native modules the shared account code uses (packages/account-ui config), required lazily. Metro picks
// native-modules.web.ts for the web build, so expo-network, expo-crypto and expo-web-browser stay out of it.
import type { AccountConfig } from "@catodi/account-ui/config";

export const nativeModules: Pick<AccountConfig, "ownIp" | "authSession" | "random" | "sha256Base64"> = {
  // The device's own address on Wi-Fi or Ethernet, for the quiet sweep of its /24; nothing on mobile data.
  ownIp: async () => {
    const Network = require("expo-network") as typeof import("expo-network");
    const { type } = await Network.getNetworkStateAsync();
    if (type !== Network.NetworkStateType.WIFI && type !== Network.NetworkStateType.ETHERNET) return undefined;
    return (await Network.getIpAddressAsync()) || undefined;
  },
  authSession: (url, redirect) =>
    (require("expo-web-browser") as typeof import("expo-web-browser")).openAuthSessionAsync(url, redirect),
  random: (n) => (require("expo-crypto") as typeof import("expo-crypto")).getRandomBytes(n),
  sha256Base64: (s) => {
    const Crypto = require("expo-crypto") as typeof import("expo-crypto");
    return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, s, { encoding: Crypto.CryptoEncoding.BASE64 });
  },
};
