import { expect, mock, test } from "bun:test";

mock.module("react-native", () => ({ Platform: { OS: "web", isTV: false, constants: {} } }));
const { webSource, xhrSource } = await import("./events.ts");

type Fn = (m: { data: string; lastEventId: string }) => void;
const made: FakeSource[] = [];
class FakeSource {
  readyState = 0;
  fns = new Map<string, Fn[]>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    made.push(this);
  }
  addEventListener(type: string, fn: Fn) {
    this.fns.set(type, [...(this.fns.get(type) ?? []), fn]);
  }
  close() {
    this.readyState = 2;
  }
  emit(type: string, data: string, id: string) {
    for (const fn of this.fns.get(type) ?? []) fn({ data, lastEventId: id });
  }
}
(globalThis as { EventSource?: unknown }).EventSource = FakeSource;

test("a stream the browser gave up on reopens from the last event id, with its listeners", async () => {
  const got: string[] = [];
  const s = webSource("/api/v1/events");
  s.addEventListener("title.added", (m) => got.push(m.data));
  const first = made[0] as FakeSource;
  first.emit("title.added", "a", "7");
  // The browser's own retry (still connecting) is left alone; a closed stream (a 502 on reconnect) is reopened.
  first.onerror?.();
  expect(made.length).toBe(1);
  first.readyState = 2;
  first.onerror?.();
  await Bun.sleep(1100);
  const second = made[1] as FakeSource;
  expect(second.url).toBe("/api/v1/events?lastEventId=7");
  second.emit("title.added", "b", "8");
  expect(got).toEqual(["a", "b"]);
  s.close();
});

test("a page put away in the back/forward cache lets go of its stream and picks it up again on return", () => {
  const s = webSource("/api/v1/events");
  s.addEventListener("title.added", () => {});
  const first = made.at(-1) as FakeSource;
  first.emit("title.added", "a", "9");
  // Kept open, the cached page holds one of the browser's six connections to the server.
  dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
  expect(first.readyState).toBe(2);
  const count = made.length;
  dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  expect(made.length).toBe(count + 1);
  expect((made.at(-1) as FakeSource).url).toBe("/api/v1/events?lastEventId=9");
  s.close();
  // Closed for good: a later return opens nothing.
  dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  expect(made.length).toBe(count + 1);
});

test("an app stream that went silent (a half-open connection after a network change) is reopened", async () => {
  const xhrs: FakeXhr[] = [];
  class FakeXhr {
    url = "";
    status = 200;
    responseText = "";
    aborted = false;
    onprogress: (() => void) | null = null;
    onloadend: (() => void) | null = null;
    constructor() {
      xhrs.push(this);
    }
    open(_m: string, url: string) {
      this.url = url;
    }
    setRequestHeader() {}
    send() {}
    abort() {
      this.aborted = true;
      this.onloadend?.();
    }
  }
  (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXhr;
  const got: string[] = [];
  const s = xhrSource(() => "/api/v1/events", 50);
  s.addEventListener("title.added", (m) => got.push(m.data));
  const first = xhrs[0] as FakeXhr;
  first.responseText = "id: 7\nevent: title.added\ndata: a\n\n";
  first.onprogress?.();
  // Keep-alives keep it open; then nothing arrives, not even the keep-alive, and no close either.
  await Bun.sleep(30);
  first.responseText += ": keep-alive\n\n";
  first.onprogress?.();
  await Bun.sleep(30);
  expect(first.aborted).toBe(false);
  await Bun.sleep(1100);
  expect(first.aborted).toBe(true);
  const second = xhrs[1] as FakeXhr;
  expect(second.url).toBe("/api/v1/events?lastEventId=7");
  second.responseText = "id: 8\nevent: title.added\ndata: b\n\n";
  second.onprogress?.();
  expect(got).toEqual(["a", "b"]);
  s.close();
});

test("an app stream started before the saved server was read asks the server once it is known", async () => {
  const urls: string[] = [];
  class FakeXhr {
    status = 0;
    responseText = "";
    onprogress: (() => void) | null = null;
    onloadend: (() => void) | null = null;
    open(_m: string, url: string) {
      urls.push(url);
    }
    setRequestHeader() {}
    send() {
      // A relative URL on a phone: the request fails at once.
      if (!urls.at(-1)?.startsWith("http")) queueMicrotask(() => this.onloadend?.());
    }
    abort() {}
  }
  (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXhr;
  let base = "";
  const s = xhrSource(() => `${base}/api/v1/events`);
  base = "http://10.0.2.2:18098";
  await Bun.sleep(1100);
  expect(urls).toEqual(["/api/v1/events", "http://10.0.2.2:18098/api/v1/events"]);
  s.close();
});
