// This device's SSDP search (modules/catodi-ssdp, Android only), or null where there is none: the web, iOS (AirPlay
// only, D33), a build without the module. Apart from lan.ts so its logic tests without Expo.
import { requireOptionalNativeModule } from "expo";
import { music } from "./api.ts";
import { findSpeakers, type SsdpSearch } from "./lan.ts";

const native = requireOptionalNativeModule<{ search: SsdpSearch }>("CatodiSsdp");
export const nativeSearch: SsdpSearch | null = native ? (t, ms) => native.search(t, ms) : null;

let running: Promise<unknown> | null = null;
/**
 * Finds the speakers on this device's network and reports them (lan.ts `findSpeakers`); one search at a time, the
 * callers share it. Resolves true when it searched (false on the web and iOS), so the caller refetches the list.
 */
export async function findHere(): Promise<boolean> {
  if (!nativeSearch) return false;
  running ??= findSpeakers({
    search: nativeSearch,
    // Plain HTTP to the speaker: the app allows cleartext (plugins/cleartext.js), parseSsdp only private senders.
    fetch: (url, init) => fetch(url, init),
    report: (id, body) => music("PUT", `/api/v1/music/renderers/${id}`, body),
  }).finally(() => {
    running = null;
  });
  await running;
  return true;
}
