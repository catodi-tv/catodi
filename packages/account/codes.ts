// The waiting device's side of the device-code sign-in (auth spec §10), one loop for every client (the apps on a
// phone, the web or a TV, and tv-web): start a code, show it, poll every intervalS until a signed-in device approves
// or declines it; an expired code is replaced by a new one. ES2019 and types only, so tv-web can bundle it for
// Chromium 79 (it imports this file alone: `@catodi/account/codes`).
import type { Schemas } from "@catodi/client";

export type CodeApi = {
  start(): Promise<Schemas["DeviceCodeStarted"]>;
  poll(pollToken: string): Promise<Schemas["DeviceCodeState"]>;
};

/**
 * Resolves the session on approval, "denied" when declined, null once `live()` turns false (the screen left).
 * A failed poll (Wi-Fi hiccup) is retried at the next interval; a failed start rejects.
 */
export async function codeSignIn(
  api: CodeApi,
  show: (started: Schemas["DeviceCodeStarted"]) => void,
  sleep: (ms: number) => Promise<void>,
  live: () => boolean,
): Promise<Schemas["SignedIn"] | "denied" | null> {
  let started = await api.start();
  show(started);
  while (live()) {
    await sleep(started.intervalS * 1000);
    if (!live()) return null;
    let s: Schemas["DeviceCodeState"];
    try {
      s = await api.poll(started.pollToken);
    } catch {
      continue;
    }
    if (s.state === "approved") return s.signedIn;
    if (s.state === "denied") return "denied";
    if (s.state === "expired") {
      started = await api.start();
      if (live()) show(started);
    }
  }
  return null;
}

/** The address people type when they cannot scan: the verification URL without its query. */
export const linkAddress = (verificationUrl: string) => verificationUrl.split("?")[0] as string;
