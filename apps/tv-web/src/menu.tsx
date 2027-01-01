// The TV menu (board TvHome, README "TV rules"): the cat and wordmark, Start · Filme · Serien · Meine Liste ·
// Sammlungen, then on Start and Browse the language toggles, a hairline, search and the profile avatar (always, one
// profile too). The tabs are text toggles (`tvtab`): selected = cream with an amber underline, focused = amber pill.
// The language toggles are `Toggle`s (owner, 13 Dec 2026: on or off must read while focused, from 3 m).
// Fixed inside the safe area, so it never moves when a page scrolls (C1 tour: the menu sat at y 21 on Movies).
import type { Key } from "@catodi/i18n";
import type { S } from "./api.ts";
import { Brand, Icon } from "./icons.tsx";
import "./menu.css";
import { toggleChip } from "./screens.ts";

type T = (key: Key, vars?: Record<string, string | number>) => string;
export type Tab = "home" | "movies" | "series" | "mylist" | "collections";
const TABS: [Tab, Key][] = [
  ["home", "tvHome"],
  ["movies", "tvMovies"],
  ["series", "tvSeries"],
  ["mylist", "tvMyList"],
  ["collections", "tvCollections"],
];

/** The avatar's ground: the profile's place in the household's list, so the picker and the menu agree. */
export const tone = (profiles: { id: string }[], id: string | undefined) => {
  let i = 0;
  for (let n = 0; n < profiles.length; n++) if ((profiles[n] as { id: string }).id === id) i = n;
  return `a${i % 4}`;
};
export const initial = (name: string) => name.trim().charAt(0).toUpperCase() || "?";

/**
 * An on/off chip (`tvchip`; the menu's languages, the title page's Audio and Version rows, Settings' languages): on is
 * a cream fill with a check in a dark disc, off an outline with an empty ring, both the same size. Focus adds the amber
 * ring, bloom and scale and never replaces the on/off look (owner, 13 Dec 2026).
 */
export function Toggle(props: { on: boolean; label: string; dataKey: string; onPick: () => void }) {
  return (
    <button
      type="button"
      class={props.on ? "tvchip on" : "tvchip"}
      aria-pressed={props.on}
      data-focusable
      data-key={props.dataKey}
      onClick={props.onPick}
    >
      <span class="mk" aria-hidden="true">
        {props.on && <Icon name="check" size={28} />}
      </span>
      {props.label}
    </button>
  );
}

export function Menu(props: {
  t: T;
  /** The selected tab; none on settings and person pages. */
  tab?: Tab;
  go: (tab: Tab) => void;
  /** The language toggles, only where they narrow anything (Start and Browse with 2+ languages). */
  chips?: S["Chips"];
  setLang: (lang: string) => void;
  search: () => void;
  profile: { name: string; tone: string };
  avatar: () => void;
  /** Over a backdrop (Home) the band behind the menu stays clear; elsewhere it is solid, so content scrolls under it. */
  clear?: boolean;
}) {
  const { t, chips } = props;
  return (
    <header class={props.clear ? "tvmenu" : "tvmenu solid"} data-focus-menu>
      <Brand label={t("appName")} />
      <nav class="tvtabs" aria-label={t("tvMenu")} data-focus-group>
        {TABS.map(([tab, key]) => (
          <button
            type="button"
            key={tab}
            class={props.tab === tab ? "tvtab on" : "tvtab"}
            aria-current={props.tab === tab ? "page" : undefined}
            data-focusable
            data-key={`menu/${tab}`}
            onClick={() => props.go(tab)}
          >
            {t(key)}
          </button>
        ))}
      </nav>
      <span class="grow" />
      {chips &&
        chips.langs.length > 1 && [
          <div key="langs" class={chips.langs.length > 5 ? "tvtabs langs many" : "tvtabs langs"} data-focus-group>
            {chips.langs.map((l) => (
              <Toggle
                key={l}
                on={chips.selected.indexOf(l) >= 0}
                label={l.toUpperCase()}
                dataKey={`chip/${l}`}
                onPick={() => props.setLang(toggleChip(chips, chips.selected, l).join(","))}
              />
            ))}
          </div>,
          <span key="rule" class="rule" aria-hidden="true" />,
        ]}
      <button
        type="button"
        class="tvicon"
        aria-label={t("navSearch")}
        data-focusable
        data-key="menu/search"
        onClick={props.search}
      >
        <Icon name="search" />
      </button>
      <button
        type="button"
        class={`tvavatar ${props.profile.tone}`}
        aria-label={t("profileMenu", { name: props.profile.name })}
        data-focusable
        data-key="menu/avatar"
        onClick={props.avatar}
      >
        {initial(props.profile.name)}
      </button>
    </header>
  );
}
