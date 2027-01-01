// Settings on the TV (boards TvSettings, TvSignOut): a rail on the left, the section on the right. The TV edits only
// what a household changes from the sofa: the languages Start, Filme and Serien show (the profile's chips, the same on
// every device). Sound and subtitles are read here and changed on a phone or in a browser (README "What the TV
// drops": profile editing). Then switching profile, what this TV is connected to, and signing it out. ES2019 only.
import type { Key } from "@catodi/i18n";
import { languageName } from "@catodi/lang/streams";
import { focus, isBack, keyDir } from "@catodi/ui-tv";
import { useEffect, useRef, useState } from "preact/hooks";
import pkg from "../package.json" with { type: "json" };
import { call, type S } from "./api.ts";
import type { Ctx } from "./library.tsx";
import { Toggle } from "./menu.tsx";
import { DEFAULT_PLAYBACK } from "./play.ts";
import { profilesHint } from "./profiles.tsx";
import { homePath } from "./screens.ts";
import "./settings.css";
import { device } from "./signin.ts";

export type Section = "langs" | "playback" | "about" | "signout";

/** The profile's sound languages as words: "Deutsch, Italiano". */
export const audioLine = (langs: string[]) => langs.map(languageName).join(", ");

/** The chips a profile shows: its own list, else (empty means "the sound languages") those that the server offers. */
export function shownChips(profile: S["Profile"], offered: string[]): string[] {
  const own = profile.chips.length ? profile.chips : profile.audioLanguages;
  return offered.filter((l) => own.indexOf(l) >= 0);
}

/** The chips after one toggle; never none (a profile always shows at least one language). */
export function toggled(on: string[], lang: string): string[] {
  const i = on.indexOf(lang);
  if (i < 0) return on.concat(lang);
  return on.length > 1 ? on.filter((l) => l !== lang) : on;
}

const SUB: Record<S["SubtitleMode"], "subModeForeign" | "subModeForced" | "subModeAlways" | "subModeOff"> = {
  foreign: "subModeForeign",
  forced: "subModeForced",
  always: "subModeAlways",
  off: "subModeOff",
};

const SIZE = { s: "subSizeS", m: "subSizeM", l: "subSizeL" } as const;

export function Settings(props: {
  ctx: Ctx;
  section: Section;
  show: (s: Section) => void;
  profile?: S["Profile"];
  /** A locked (shared demo) account changes no profile (ADMIN-25): the languages pane only says so. */
  locked?: boolean;
  setProfile: (p: S["Profile"]) => void;
  server: { name: string; url: string };
  switchProfile: () => void;
  signOut: () => void;
  back: () => void;
}) {
  const { ctx, section, profile } = props;
  const { t } = ctx;
  // Land on the section the person came for: the rail's item, or "Abbrechen" for sign-out (TV rules: focus starts on
  // the most likely action).
  useEffect(() => {
    const el = document.querySelector(
      section === "signout" ? '[data-key="signout/cancel"]' : `[data-key="rail/${section}"]`,
    ) as HTMLElement | null;
    if (el) focus(el);
  }, []);
  // Came into the pane from the rail: "Abbrechen" goes back to the rail (TV-N7); opened from the avatar, it leaves.
  const fromRail = useRef(false);
  // T4: Right from the rail goes into the section (its first row, else nothing), not to the menu's nearest item.
  const intoPane = (e: KeyboardEvent) => {
    if (keyDir(e.keyCode) !== "right") return;
    e.stopPropagation(); // the global spatial move would pick the top menu
    e.preventDefault();
    fromRail.current = true;
    // The first row's current value, not its first option: an OK there would change it (TV-N9).
    const row = document.querySelector(".tvsettings .pane [data-focus-group]");
    const el = ((row && row.querySelector(".on[data-focusable]")) ||
      document.querySelector(".tvsettings .pane [data-focusable]")) as HTMLElement | null;
    if (el) focus(el);
  };
  const cancel = () => {
    const el = fromRail.current && (document.querySelector('[data-key="rail/signout"]') as HTMLElement | null);
    if (el) focus(el);
    else props.back();
  };
  // Back inside a section returns to its rail item (C1-16); Back on the rail leaves Settings. A sign-out opened from
  // the avatar leaves at once, as its "Abbrechen" does.
  const paneBack = (e: KeyboardEvent) => {
    if (!isBack(e.keyCode) || (section === "signout" && !fromRail.current)) return;
    const el = e.target as HTMLElement;
    if (e.keyCode === 8 && (el.tagName === "INPUT" || el.closest("[data-typing]"))) return; // Backspace edits text
    const item = document.querySelector(`[data-key="rail/${section}"]`) as HTMLElement | null;
    if (!item) return;
    e.stopPropagation(); // the screen's Back would close Settings
    e.preventDefault();
    focus(item);
  };
  const rail = (s: Section, label: string) => (
    <button
      type="button"
      class={section === s ? "railitem on" : "railitem"}
      data-focusable
      data-key={`rail/${s}`}
      onFocus={() => props.show(s)}
      onKeyDown={intoPane}
      onClick={() => props.show(s)}
    >
      {label}
    </button>
  );
  return (
    <div class="tvsettings">
      <aside class="rail" data-focus-group data-focus-side>
        <h1>{t("settingsTitle")}</h1>
        {rail("langs", t("tvLanguages"))}
        {rail("playback", t("playbackTitle"))}
        <button
          type="button"
          class="railitem"
          data-focusable
          data-key="rail/profile"
          onKeyDown={intoPane}
          onClick={props.switchProfile}
        >
          {t("tvSwitchProfile")}
        </button>
        {rail("about", t("tvAbout"))}
        {rail("signout", t("signOut"))}
        <p class="railhint">{profilesHint(t)}</p>
      </aside>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the remote's Back from a value to its rail item, not a control */}
      <section class="pane" data-focus-side onKeyDown={paneBack}>
        {section === "langs" && props.locked && <p class="over">{t("accountLocked")}</p>}
        {section === "langs" && profile && !props.locked && (
          <Langs ctx={ctx} profile={profile} setProfile={props.setProfile} />
        )}
        {section === "playback" && <Playback ctx={ctx} />}
        {section === "about" && (
          <dl class="about">
            <dt>{t("tvAboutServer")}</dt>
            <dd>{props.server.name}</dd>
            <dt>{t("tvAboutAddress")}</dt>
            <dd>{props.server.url.replace(/^https?:\/\//, "")}</dd>
            <dt>{t("tvAboutDevice")}</dt>
            <dd>{device(navigator.userAgent, pkg.version).name}</dd>
            <dt>{t("tvAboutVersion")}</dt>
            <dd>{pkg.version}</dd>
            <Source ctx={ctx} />
          </dl>
        )}
        {section === "signout" && (
          <div class="signout">
            <p class="over">{t("signOut")}</p>
            <h2>{t("tvSignOutAsk")}</h2>
            <p>{t("tvSignOutText")}</p>
            <div class="actions" data-focus-group>
              <button type="button" data-focusable data-key="signout/cancel" onClick={cancel}>
                {t("cancel")}
              </button>
              <button type="button" class="danger" data-focusable data-key="signout/go" onClick={props.signOut}>
                {t("signOut")}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function Langs({
  ctx,
  profile,
  setProfile,
}: {
  ctx: Ctx;
  profile: S["Profile"];
  setProfile: (p: S["Profile"]) => void;
}) {
  const { t } = ctx;
  const home = ctx.screens.peek<S["HomeScreen"]>(homePath());
  const offered = home ? home.chips.langs : profile.audioLanguages;
  const [on, setOn] = useState(shownChips(profile, offered));
  const save = (next: string[]) => {
    setOn(next);
    call<S["Profile"]>(ctx.base, `/api/v1/profiles/${profile.id}`, {
      token: ctx.token,
      method: "PATCH",
      body: { chips: next },
    }).then(
      (p) => {
        setProfile(p);
        ctx.setLang(undefined); // the menu's toggles start from the profile's chips again
      },
      () => setOn(shownChips(profile, offered)),
    );
  };
  return (
    <div class="langs">
      <p class="over">{t("tvSettingsLangsFor", { name: profile.name })}</p>
      <div class="pr wide">
        <span class="grow">
          <span class="nm">{t("profileChips")}</span>
          <span class="sub">{t("tvChipsHint")}</span>
        </span>
        <span class="tvtabs" data-focus-group>
          {offered.map((l) => (
            <Toggle
              key={l}
              on={on.indexOf(l) >= 0}
              label={l.toUpperCase()}
              dataKey={`setchip/${l}`}
              onPick={() => save(toggled(on, l))}
            />
          ))}
        </span>
      </div>
      <div class="pr wide">
        <span class="grow">
          <span class="nm">{t("profileAudio")}</span>
          <span class="sub">{audioLine(profile.audioLanguages)}</span>
        </span>
      </div>
      <div class="pr wide">
        <span class="grow">
          <span class="nm">{t("profileSubtitles")}</span>
          <span class="sub">{t(SUB[profile.subtitleMode])}</span>
        </span>
      </div>
      <div class="pr wide">
        <span class="grow">
          <span class="nm">{t("subLook")}</span>
          <span class="sub">
            {t(SIZE[profile.subtitleSize])}
            {profile.subtitleBox ? ` · ${t("subBox")}` : ""}
          </span>
        </span>
      </div>
      <p class="note">
        {t("tvSettingsAllDevices")} {t("tvSettingsElsewhere")}
      </p>
    </div>
  );
}

type Playback = S["PlaybackSettings"];
type Choice<V> = { value: V; label: Key | number };

const MODES: Choice<Playback["intro"]>[] = [
  { value: "off", label: "skipOff" },
  { value: "button", label: "skipButton" },
  { value: "auto", label: "skipAuto" },
  { value: "auto-not-first", label: "skipAutoNotFirst" },
];
const SECONDS: Choice<Playback["autoplayNextSeconds"]>[] = [0, 5, 10, 20].map((n) => ({
  value: n as Playback["autoplayNextSeconds"],
  label: n,
}));
const EPISODES: Choice<Playback["stillWatchingAfter"]>[] = [0, 2, 3, 5].map((n) => ({
  value: n as Playback["stillWatchingAfter"],
  label: n,
}));

/** Playback (W14.2): what an intro, recap and credits part does, the countdown to the next episode, "Schaust du noch?". Saved at once. */
function Playback({ ctx }: { ctx: Ctx }) {
  const { t } = ctx;
  const [s, setS] = useState<Playback>(DEFAULT_PLAYBACK);
  useEffect(() => {
    call<Playback>(ctx.base, "/api/v1/me/playback-settings", { token: ctx.token }).then(setS, () => undefined);
  }, []);
  const set = (patch: Partial<Playback>) => {
    const before = s;
    setS({ ...s, ...patch });
    call<Playback>(ctx.base, "/api/v1/me/playback-settings", { token: ctx.token, method: "PUT", body: patch }).then(
      setS,
      () => setS(before),
    );
  };
  const row = <K extends keyof Playback>(k: K, name: Key, sub: Key | null, options: Choice<Playback[K]>[]) => (
    <div class="pr wide">
      <span class="grow">
        <span class="nm">{t(name)}</span>
        {sub && <span class="sub">{t(sub)}</span>}
      </span>
      <span class="tvtabs" data-focus-group>
        {options.map((o) => (
          <button
            type="button"
            key={String(o.value)}
            class={s[k] === o.value ? "tvtab on" : "tvtab"}
            aria-pressed={s[k] === o.value}
            data-focusable
            data-key={`play/${k}/${o.value}`}
            onClick={() => s[k] !== o.value && set({ [k]: o.value } as Partial<Playback>)}
          >
            {typeof o.label === "number"
              ? o.label
                ? k === "stillWatchingAfter"
                  ? String(o.label)
                  : t("playbackSeconds", { n: o.label })
                : t(k === "stillWatchingAfter" ? "playbackNever" : "skipOff")
              : t(o.label)}
          </button>
        ))}
      </span>
    </div>
  );
  return (
    <div class="langs playback">
      <p class="over">{t("playbackSkipTitle")}</p>
      {row("intro", "playbackIntro", null, MODES)}
      {row("recap", "playbackRecap", null, MODES)}
      {row("credits", "playbackCredits", null, MODES)}
      <p class="over">{t("playbackNextTitle")}</p>
      {row("autoplayNextSeconds", "playbackAutoplay", "playbackAutoplayHint", SECONDS)}
      {row("stillWatchingAfter", "playbackStill", "playbackStillHint", EPISODES)}
    </div>
  );
}

/** The server's source code, offered to everyone who uses it (AGPL section 13, D31); the TV only shows the address. */
function Source({ ctx }: { ctx: Ctx }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    call<S["Version"]>(ctx.base, "/api/v1/version").then(
      (v) => setUrl(v.source || ""), // none while the repository is private (ES2019: no ??)
      () => undefined, // unreachable: no line, as with any other pane
    );
  }, [ctx.base]);
  if (!url) return null;
  return (
    <>
      <dt>{ctx.t("sourceCode")}</dt>
      <dd>{url.replace(/^https?:\/\//, "")}</dd>
    </>
  );
}
