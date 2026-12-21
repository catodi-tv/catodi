// "Wer schaut?" and the PIN (boards TvProfiles, TvPin): big round avatars with the cat above; the PIN on a keypad
// the remote reaches, its number keys work too. Profiles are made and changed on a phone or in a browser. ES2019 only.
import type { Key } from "@catodi/i18n";
import { focus, isBack } from "@catodi/ui-tv";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { S } from "./api.ts";
import { Logo } from "./icons.tsx";
import { initial, tone } from "./menu.tsx";
import { PIN_MAX, PIN_MIN, PIN_REST_MS, pinDigit } from "./pin.ts";

type T = (key: Key, vars?: Record<string, string | number>) => string;

/** Where profiles are added or changed (never on the TV), in the app's own menu words: "Settings → Manage profiles". */
export const profilesHint = (t: T) =>
  t("tvProfilesHint", { path: `${t("settingsTitle")} \u2192 ${t("profilesManage")}` });

export function Who(props: {
  t: T;
  profiles: S["Profile"][];
  /** The profile this TV opens by default. */
  mine?: string;
  remember: boolean;
  pick: (p: S["Profile"]) => void;
  setRemember: (on: boolean) => void;
}) {
  const { t, profiles } = props;
  return (
    <div class="who">
      <Logo width={52} height={65} />
      <h1 class="tv-hero">{t("tvWhoIsWatching")}</h1>
      <div class="faces" data-focus-group>
        {profiles.map((p) => {
          const meta = [
            p.id === props.mine ? t("profileDefault") : "",
            p.hasPin ? t("profileHasPin") : "",
            p.kidsMaxAge !== null ? t("profileKids", { age: p.kidsMaxAge }) : "",
          ].filter(Boolean);
          return (
            <button
              type="button"
              key={p.id}
              class="face"
              data-focusable
              data-primary={p.id === (props.mine || (profiles[0] as S["Profile"]).id) || undefined}
              onClick={() => props.pick(p)}
            >
              <span class={`avatar ${tone(profiles, p.id)}`} aria-hidden="true">
                {initial(p.name)}
              </span>
              <span class="name">{p.name}</span>
              {meta.length > 0 && <span class="meta">{meta.join(" · ")}</span>}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        class="remember"
        role="switch"
        aria-checked={props.remember}
        data-focusable
        onClick={() => props.setRemember(!props.remember)}
      >
        <span class={props.remember ? "box on" : "box"} aria-hidden="true">
          {props.remember ? "✓" : ""}
        </span>
        {t("profileRemember")}
      </button>
      <p class="hint">{profilesHint(t)}</p>
    </div>
  );
}

export function Pin(props: {
  t: T;
  profile: S["Profile"];
  profiles: S["Profile"][];
  error?: string;
  submit: (pin: string) => void;
  cancel: () => void;
}) {
  const { t, profile } = props;
  const [pin, setPin] = useState("");
  const live = useRef({ pin, props });
  live.current = { pin, props };
  // A wrong PIN clears the dots. A layout effect: run passively, its first run came after the next paint and wiped
  // the digits typed since the pad took the focus (the key handler below is a layout effect too).
  useLayoutEffect(() => setPin(""), [props.error]);
  // ponytail: a PIN is 4 to 6 digits and the keypad has no OK key (TvPin), so it is sent once the person stops typing
  // for PIN_REST_MS with at least 4 digits; at 6 it goes at once.
  useEffect(() => {
    if (pin.length < PIN_MIN) return;
    const id = setTimeout(() => live.current.props.submit(pin), pin.length >= PIN_MAX ? 0 : PIN_REST_MS);
    return () => clearTimeout(id);
  }, [pin]);
  const type = (d: string) => setPin((p) => (p.length < PIN_MAX ? p + d : p));
  const erase = () => setPin((p) => p.slice(0, -1));
  // A layout effect: Preact runs a passive effect's cleanup only after the next paint, and a key in that frame would
  // still reach the old handler (panel.tsx).
  useLayoutEffect(() => {
    const first = document.querySelector('[data-key="pin/5"]') as HTMLElement | null;
    if (first) focus(first);
    const onKey = (e: KeyboardEvent) => {
      const d = pinDigit(e.keyCode, e.key);
      if (d !== null) {
        e.preventDefault();
        type(d);
      } else if (isBack(e.keyCode)) {
        e.preventDefault();
        if (live.current.pin) erase();
        else live.current.props.cancel();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const key = (label: string, onClick: () => void, k: string) => (
    <button type="button" key={k} class="pinkey" data-focusable data-key={`pin/${k}`} onClick={onClick}>
      {label}
    </button>
  );
  const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
  return (
    <div class="pinpad">
      <span class={`avatar ${tone(props.profiles, profile.id)}`} aria-hidden="true">
        {initial(profile.name)}
      </span>
      <h1>{t("tvPin", { profile: profile.name })}</h1>
      <p class="dots" role="img" aria-label={`${pin.length}`}>
        {[0, 1, 2, 3, 4, 5].slice(0, Math.max(PIN_MIN, pin.length)).map((i) => (
          <span key={i} class={i < pin.length ? "on" : ""} />
        ))}
      </p>
      {props.error && <p role="alert">{props.error}</p>}
      <div class="keys" data-focus-group>
        {digits.map((d) => key(d, () => type(d), d))}
        {key(t("tvDelete"), erase, "del")}
        {key("0", () => type("0"), "0")}
        {key(t("tvBack"), props.cancel, "back")}
      </div>
      <p class="hint">{t("tvPinDigits")}</p>
    </div>
  );
}
