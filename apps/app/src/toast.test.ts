import { expect, test } from "bun:test";
import { createToasts, TOAST_MS } from "./toast.ts";

function fakeTimers() {
  const due: { fn: () => void; at: number; live: boolean }[] = [];
  let now = 0;
  return {
    timers: {
      set: (fn: () => void, ms: number) => {
        const h = { fn, at: now + ms, live: true };
        due.push(h);
        return h;
      },
      clear: (h: unknown) => {
        (h as { live: boolean }).live = false;
      },
    },
    advance(ms: number) {
      now += ms;
      for (const h of due) if (h.live && h.at <= now) (h.live = false), h.fn();
    },
  };
}

test("a toast shows, then goes after four seconds", () => {
  const f = fakeTimers();
  const s = createToasts(f.timers);
  let changes = 0;
  s.subscribe(() => changes++);
  s.show("Gespeichert.");
  expect(s.get()?.text).toBe("Gespeichert.");
  f.advance(TOAST_MS - 1);
  expect(s.get()).not.toBeNull();
  f.advance(1);
  expect(s.get()).toBeNull();
  expect(changes).toBe(2);
});

test("a new toast replaces the old one and gets its own four seconds", () => {
  const f = fakeTimers();
  const s = createToasts(f.timers);
  s.show("first");
  f.advance(3000);
  s.show("Etwas ist schiefgelaufen.", true);
  f.advance(1500);
  expect(s.get()).toMatchObject({ text: "Etwas ist schiefgelaufen.", danger: true });
  f.advance(TOAST_MS);
  expect(s.get()).toBeNull();
});
