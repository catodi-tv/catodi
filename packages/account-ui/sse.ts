// Server-sent events framing (WHATWG HTML "Server-sent events", the parts our server sends: `id`, `event`, `data`,
// comments). The apps read the stream as text over XHR (events.ts); this cuts it into events. Pure, so it is tested.

export type SseEvent = { event: string; data: string; id: string | null };

/** The complete events in `text`, and the unfinished rest to prepend to the next chunk. */
export function parseSse(text: string): { events: SseEvent[]; rest: string } {
  const blocks = text.replace(/\r\n?/g, "\n").split("\n\n");
  const rest = blocks.pop() ?? "";
  const events: SseEvent[] = [];
  for (const block of blocks) {
    let event = "message";
    let id: string | null = null;
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const at = line.indexOf(":");
      const field = at < 0 ? line : line.slice(0, at);
      const value = at < 0 ? "" : line.slice(at + 1).replace(/^ /, "");
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
      else if (field === "id") id = value;
    }
    if (data.length) events.push({ event, data: data.join("\n"), id });
  }
  return { events, rest };
}
