// One error report from the app's error boundary, written to the server log (`sendDiagnostics`). The text comes from
// a client, so it is cleaned before it reaches a log line; core/kernel's log masks Catodi tokens on top.
import type { admin } from "@catodi/contract/music";
import type { Logger } from "@catodi/kernel";
import type { z } from "zod";
import { CLIENT_MSG } from "./logs.ts";

/** Reports one person may send a minute: enough for real faults, stops an error loop from flooding the log. */
export const PER_MINUTE = 20;
/** The zod caps apply only after parsing; this stops a huge body first. */
export const MAX_BODY = 16 * 1024;

/**
 * Masks `/s/…` signed paths (also URL-encoded) and query strings in free text. Only real query strings
 * (`?key=…`), so a question mark in an error message keeps the text after it.
 */
export function scrub(text: string): string {
  return text
    .replace(/\/s\/[^\s"'`)]+/g, "/s/[redacted]")
    .replace(/%2Fs%2F[^\s"'`)&]+/gi, "%2Fs%2F[redacted]")
    .replace(/\?[^\s"'`)=?]*=[^\s"'`)]*/g, "?[redacted]");
}

export function writeDiagnostics(log: Logger, person: string, d: z.infer<typeof admin.Diagnostics>) {
  log(d.kind === "error" ? "error" : "warn", CLIENT_MSG, {
    person,
    platform: d.platform,
    appVersion: d.appVersion,
    osVersion: d.osVersion,
    device: d.device,
    route: d.route && scrub(d.route),
    message: scrub(d.message),
    stack: d.stack && scrub(d.stack),
  });
}
