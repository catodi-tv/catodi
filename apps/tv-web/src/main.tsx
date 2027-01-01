import { pickLanguage } from "@catodi/i18n";
import { fitScreen, isOk, keyDir, move } from "@catodi/ui-tv";
// The base styles first: each screen imports its own file after them (README "CSS").
import "./style.css";
import { render } from "preact";
import { App, setTranslator } from "./app.tsx";
import { loadLang } from "./lang.ts";
import { trapRoot } from "./panel.tsx";

fitScreen();
// The TV's language first (a small file beside main.js unless it is English), then the first render.
loadLang(pickLanguage(navigator.languages || [navigator.language])).then((tr) => {
  setTranslator(tr);
  render(<App />, document.getElementById("app") as HTMLElement);
  // Read over CDP on the C1 (spikes/README.md): ms from navigation start to the first render.
  (window as unknown as { catodiFirstRender: number }).catodiFirstRender = performance.now();
});

// A C1 check records the real order of a physical press: `window.__catodiKeyLog = []` over CDP, press, read it back.
for (const type of ["keydown", "keyup", "mousedown", "mouseup", "click"]) {
  document.addEventListener(
    type,
    (e) => {
      const log = (window as unknown as { __catodiKeyLog?: unknown }).__catodiKeyLog;
      if (!Array.isArray(log)) return;
      const k = e as KeyboardEvent & MouseEvent;
      log.push({
        type,
        key: k.keyCode,
        detail: k.detail,
        at: Math.round(performance.now()),
        target: (e.target as Element).className || (e.target as Element).tagName,
      });
    },
    true,
  );
}

// OK gives under the finger at once (style.css `.pressed`), before whatever it opens has rendered: the press is seen
// within the frame even when the next screen takes a while on the C1. Capture on window: the player stops its keys.
let pressed: Element | null = null;
const release = () => {
  if (pressed) pressed.classList.remove("pressed");
  pressed = null;
};
window.addEventListener(
  "keydown",
  (e) => {
    if (!isOk(e.keyCode) || e.repeat) return;
    release();
    const el = document.activeElement;
    if (!el || el === document.body) return;
    pressed = el;
    el.classList.add("pressed");
  },
  true,
);
window.addEventListener("keyup", release, true);
window.addEventListener("blur", release);

document.addEventListener("keydown", (e) => {
  // A held OK repeats: the repeats would press whatever the next screen focuses (a collection, then its first
  // title, then Play: C1 tour #11). One press, one action; cancelling the keydown also cancels its click. A long press
  // repeats only on the audio offset stepper (README build default 4) and search's Delete.
  if (isOk(e.keyCode) && e.repeat && !(e.target as Element).closest("[data-repeat]")) return e.preventDefault();
  const dir = keyDir(e.keyCode);
  // An open panel keeps focus inside it (panel.tsx).
  if (dir && move(dir, trapRoot())) e.preventDefault();
});

// The Magic Remote's wheel is Up and Down: the screens move with the focus, never by the browser's own scrolling. A
// flick sends a burst of events, so at most one step per 90 ms. The bare picture has nothing to scroll.
let wheelAt = 0;
document.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (!e.deltaY || e.timeStamp - wheelAt < 90) return;
    if (trapRoot() === document && document.querySelector(".player")) return;
    wheelAt = e.timeStamp;
    const key = new KeyboardEvent("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(key, "keyCode", { value: e.deltaY > 0 ? 40 : 38 });
    (document.activeElement || document.body).dispatchEvent(key);
  },
  { passive: false },
);
