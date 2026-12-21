// MUS-12: an element that cannot play its stream says little (Chrome: code 4 "not supported" for a 502 or a connection
// dropped before the first byte too; the apps' native players give no code at all). Before the player blames the file
// and skips, it asks the stream URL itself: no answer, a server fault or a timeout is the network's or the server's,
// and the item waits and is asked again; an answer is the file's (a 4xx: refused or gone).

/** How long the probe waits for the stream's first answer. */
const PROBE_MS = 10_000;

export async function streamFault(
  url: string,
  get: (
    url: string,
    init: RequestInit,
  ) => Promise<{ status: number; body?: { cancel(): Promise<void> } | null }> = fetch,
  timeoutMs = PROBE_MS,
): Promise<"network" | "file"> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeoutMs);
  try {
    // One byte: only the answer counts, never the whole file (or a transcode).
    const r = await get(url, { headers: { Range: "bytes=0-0" }, signal: stop.signal });
    void r.body?.cancel().catch(() => {});
    return r.status === 0 || r.status === 408 || r.status === 429 || r.status >= 500 ? "network" : "file";
  } catch {
    return "network";
  } finally {
    clearTimeout(timer);
  }
}
