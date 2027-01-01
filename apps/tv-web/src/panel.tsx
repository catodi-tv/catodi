// The right-hand panel (README "TV rules", tvpanel): 680px, full height, solid ink-200, the rest dimmed. Focus starts
// on its first row (or the one marked data-primary) and stays inside (main.tsx moves within trapRoot()); Back closes
// it before anything else sees the key and focus goes back to where it was. The list scrolls with focus inside an
// overflow-hidden box and fades at the bottom (tvfade): never a browser scroll bar. ES2019 only.
//
//   <Panel label={t("tvOptions", { name })} close={() => setOpen(false)} head={<…/>} hint={t("tvOptionsHint")}>
//     <PanelRow icon="play" name={t("tvPlay")} onClick={play} />
//   </Panel>
import { focus, focusFirst, isBack, keyDir } from "@catodi/ui-tv";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon, type IconName } from "./icons.tsx";
import "./panel.css";

/** Where the remote's arrows move: inside an open panel, else the whole page. */
export const trapRoot = (): ParentNode => document.querySelector("[data-focus-trap]") || document;

export function Panel(props: {
  /** The panel's accessible name ("Optionen: Die Füchsin"). */
  label: string;
  close: () => void;
  /** What the panel is about: a poster and a name, an avatar and a name. */
  head?: ComponentChildren;
  /** A description in full, between the head and the rows; a long one scrolls with Up and Down. */
  text?: string;
  /** One quiet line at the bottom ("Zurück schließt."). */
  hint?: string;
  /** A failed action ("Keine Verbindung …"), in place of the hint; the panel stays open and usable. */
  error?: string | null;
  children: ComponentChildren;
}) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(props.close);
  close.current = props.close;
  // The capture phase on window runs before every other listener (the library's Back, the player's keys). A layout
  // effect: Preact runs a passive effect's cleanup only after the next paint, so a Back pressed right after the panel
  // closed went to this gone panel and was lost (e2e:screens, Back from My list); this one goes with the panel's DOM.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isBack(e.keyCode)) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const el = box.current as HTMLElement;
    const first = (el.querySelector("[data-primary]") ||
      el.querySelector(".plist [data-focusable]") ||
      el.querySelector("[data-focusable]")) as HTMLElement | null;
    if (first) focus(first);
    return () => {
      if (opener && document.body.contains(opener)) focus(opener);
      // A screen that redrew its opener (the player's bar, TV-N17) already focused the new one: leave it there.
      else if (!placed(el)) focusFirst();
    };
  }, []);
  return (
    <div class="tvpanel-layer">
      <div class="tvdim" aria-hidden="true" />
      <div class="tvpanel" role="dialog" aria-label={props.label} data-focus-trap ref={box}>
        {props.head && <div class="phead">{props.head}</div>}
        {props.text && <Text text={props.text} label={props.label} />}
        <div class="plist" data-focus-group>
          {props.children}
        </div>
        <div class="tvfade" aria-hidden="true" />
        {props.error ? (
          <p class="phint perr" role="alert">
            {props.error}
          </p>
        ) : (
          props.hint && <p class="phint">{props.hint}</p>
        )}
      </div>
    </div>
  );
}

/** How far one Up or Down moves a long text: four of its lines. */
const TEXT_STEP = 4 * 34;

/** The panel's text: what fits is plain; a longer one takes focus (Up from the rows) and moves before focus does. */
function Text({ text, label }: { text: string; label: string }) {
  const box = useRef<HTMLParagraphElement>(null);
  const [long, setLong] = useState(false);
  const [more, setMore] = useState(false);
  const measure = () => {
    const el = box.current as HTMLElement;
    setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  };
  useLayoutEffect(() => {
    const el = box.current as HTMLElement;
    setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
  }, [text]);
  const onKey = (e: KeyboardEvent) => {
    const el = box.current as HTMLElement;
    const dir = keyDir(e.keyCode);
    if (dir === "down" ? !more : dir !== "up" || el.scrollTop <= 0) return;
    e.preventDefault();
    e.stopPropagation();
    el.scrollTop += dir === "down" ? TEXT_STEP : -TEXT_STEP;
    measure();
  };
  return (
    <section
      class={more ? "ptext more" : "ptext"}
      aria-label={label}
      tabIndex={long ? 0 : undefined}
      data-focusable={long || undefined}
      data-key="panel/text"
      onKeyDown={onKey}
    >
      <p ref={box}>{text}</p>
    </section>
  );
}

/** A panel row (`pr`): 84px, the name at 26px and one 22px line under it; `on` marks the current choice. */
export function PanelRow(props: {
  name: string;
  sub?: string;
  icon?: IconName;
  on?: boolean;
  primary?: boolean;
  dataKey?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      class={props.on ? "pr on" : "pr"}
      data-focusable
      data-key={props.dataKey}
      data-primary={props.primary || undefined}
      aria-pressed={props.on === undefined ? undefined : props.on}
      onClick={props.onClick}
    >
      {props.icon && <Icon name={props.icon} />}
      <span class="grow">
        <span class="nm">{props.name}</span>
        {props.sub && <span class="sub">{props.sub}</span>}
      </span>
      {props.on && <Icon name="check" />}
    </button>
  );
}

/** Focus sits on a live element outside the closing panel `box`. */
const placed = (box: HTMLElement) => {
  const a = document.activeElement;
  return !!a && a !== document.body && document.body.contains(a) && !box.contains(a);
};
