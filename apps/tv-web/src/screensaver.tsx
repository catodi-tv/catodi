// The TV screensaver (board TvStates): after a few idle minutes the cat on its warm TV and the time wander slowly
// over a black screen; any key brings the screen back and is not passed on. Never while a video plays.
import { appLanguage, clockTime, type Key } from "@catodi/i18n";
import { focusFirst } from "@catodi/ui-tv";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { trapRoot } from "./panel.tsx";
import { createIdle, STILL_IDLE_MS, spot, WANDER_MS } from "./screensaver.ts";
import "./screensaver.css";

const playing = () => {
  const v = document.querySelector("video");
  return !!v && !v.paused && !v.ended;
};
const clock = () => clockTime(Date.now(), appLanguage.get());

export function Screensaver({ t }: { t: (key: Key, vars?: Record<string, string | number>) => string }) {
  const [on, setOn] = useState(false);
  const [step, setStep] = useState(0);
  const [time, setTime] = useState(clock);
  useEffect(() => {
    const idle = createIdle(Date.now);
    const wake = (e: Event) => {
      if (!idle.input()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setOn(false);
    };
    const tick = setInterval(
      () => setOn(idle.tick(playing(), document.querySelector(".still") ? STILL_IDLE_MS : undefined)),
      5000,
    );
    // Capture on window runs before every document listener (the D-pad mover, the library, the player).
    window.addEventListener("keydown", wake, true);
    window.addEventListener("pointerdown", wake, true);
    return () => {
      clearInterval(tick);
      window.removeEventListener("keydown", wake, true);
      window.removeEventListener("pointerdown", wake, true);
    };
  }, []);
  // The screen under the saver is hidden while it shows: nothing of it can sit on the clock line (C1 tour after 8b:
  // the stage's overview did), and the C1 composites one black layer instead of Home under it. The browser takes the
  // focus off a hidden element, so waking puts it back where it was; a screen that had none (the bare picture) gets none.
  const focused = useRef(false);
  useLayoutEffect(() => {
    if (on) focused.current = document.activeElement !== document.body;
    document.body.classList.toggle("saving", on);
    if (!on && focused.current) focusFirst(trapRoot());
  }, [on]);
  useEffect(() => {
    if (!on) return;
    setTime(clock());
    const id = setInterval(() => {
      setStep((s) => s + 1);
      setTime(clock());
    }, WANDER_MS);
    return () => clearInterval(id);
  }, [on]);
  if (!on) return null;
  const p = spot(step);
  return (
    <div class="saver" role="presentation">
      <div class="saver-cat" style={{ transform: `translate(${p.x * 100}%, ${p.y * 100}%)` }}>
        <div>
          <svg viewBox="14 7 72 90" width="160" height="200" aria-hidden="true">
            <path
              d="M30 34 L32 14 L44 25 Q50 23.5 56 25 L68 14 L70 34 Q72 56 50 56 Q28 56 30 34 Z"
              fill="#F6ECDD"
              stroke="#F6ECDD"
              stroke-width="3"
              stroke-linejoin="round"
            />
            <ellipse cx="42" cy="35" rx="3" ry="4" fill="#1E1206" />
            <ellipse cx="58" cy="35" rx="3" ry="4" fill="#1E1206" />
            <rect x="20" y="44" width="60" height="48" rx="10" fill="#16110D" stroke="#F6ECDD" stroke-width="5" />
            <path
              d="M34 51 Q50 48.5 66 51 Q72 51 72 57 Q74.5 67.5 72 78 Q72 84 66 84 Q50 86.5 34 84 Q28 84 28 78 Q25.5 67.5 28 57 Q28 51 34 51 Z"
              fill="#F6B648"
            />
          </svg>
          <p>{t("tvScreensaver", { time })}</p>
        </div>
      </div>
    </div>
  );
}
