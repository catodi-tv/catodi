import { expect, test } from "bun:test";
import { parseSse } from "./sse.ts";

test("cuts complete events, skips comments, keeps the unfinished rest", () => {
  const r = parseSse(
    ': connected\n\nid: 7\nevent: music-queue.changed\ndata: {"a":1}\n\n: keep-alive\n\nid: 8\nevent: x',
  );
  expect(r.events).toEqual([{ event: "music-queue.changed", data: '{"a":1}', id: "7" }]);
  expect(r.rest).toBe("id: 8\nevent: x");
});

test("an event split across chunks comes out whole once its blank line arrives", () => {
  const a = parseSse('id: 9\nevent: music-command.sent\ndata: {"sub');
  expect(a.events).toEqual([]);
  const b = parseSse(`${a.rest}ject":"dv"}\n\n`);
  expect(b.events).toEqual([{ event: "music-command.sent", data: '{"subject":"dv"}', id: "9" }]);
  expect(b.rest).toBe("");
});

test("CRLF line ends, several data lines, an event without a type or data", () => {
  const r = parseSse("data: one\r\ndata: two\r\n\r\nevent: reset\n\nevent: empty\ndata\n\n");
  expect(r.events).toEqual([
    { event: "message", data: "one\ntwo", id: null },
    { event: "empty", data: "", id: null },
  ]);
});
