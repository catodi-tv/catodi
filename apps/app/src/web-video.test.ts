import { expect, test } from "bun:test";
import { unlockOnPress, webVideo } from "./web-video.ts";

test("one element for every player; a press reaches it only while it is empty", () => {
  let made = 0;
  let loads = 0;
  const heard: Record<string, () => void> = {};
  const v = { NETWORK_EMPTY: 0, networkState: 0, style: {}, dataset: {}, setAttribute() {}, load: () => loads++ };
  const g = globalThis as { document?: unknown };
  const was = g.document;
  g.document = {
    createElement: () => {
      made++;
      return v;
    },
    addEventListener: (kind: string, f: () => void) => {
      heard[kind] = f;
    },
  };
  try {
    unlockOnPress();
    heard.click?.();
    expect(loads).toBe(1);
    v.networkState = 1; // a stream is in it: a press must not take it out
    heard.keydown?.();
    heard.touchend?.();
    expect(loads).toBe(1);
    expect(webVideo()).toBe(webVideo());
    expect(made).toBe(1);
  } finally {
    g.document = was;
  }
});
