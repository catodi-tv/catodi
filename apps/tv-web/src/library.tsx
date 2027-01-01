// The signed-in TV: home, browse and title, each from one screen route (spec.md "Library"). A stack of views under
// the menu (menu.tsx); Back closes a panel, pops the stack, at Start moves to the menu and then asks before leaving;
// going back lands on the card you came from. Cards: OK opens, ▶︎ plays, long OK opens the options (options.tsx).
// ES2019 only.

import type { Found } from "@catodi/account/find-server";
import { badgeLabels, yearRating } from "@catodi/client/home";
import { appLanguage, type Key } from "@catodi/i18n";
import { focus, focusFirst, isBack, rectOf, refocus, toPage, toWindow } from "@catodi/ui-tv";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { type ApiError, errorKey, type S } from "./api.ts";
import { Browse, Collection, Collections, MyList } from "./browse.tsx";
import { epsBand } from "./grid.ts";
import { Home } from "./home.tsx";
import { Icon } from "./icons.tsx";
import { Leave } from "./leave.tsx";
import { Menu, type Tab, tone } from "./menu.tsx";
import { type Held, playViews } from "./options.ts";
import { CardOptions, useCardKeys } from "./options.tsx";
import { Panel, PanelRow } from "./panel.tsx";
import { Person } from "./person.tsx";
import { capture, type Place, putBack, SavedPlace, scrollers } from "./place.ts";
import { playerBack } from "./play.ts";
import { Player } from "./player.tsx";
import { listen, REMOTE_EVENT, STALE_EVENT, waitCall } from "./remote.ts";
import { art, fetchGet, homePath, retriesItself, retryWait, type Screens, screenCache } from "./screens.ts";
import { Search } from "./search.tsx";
import { type Section, Settings } from "./settings.tsx";
import { Title } from "./titleview.tsx";

type T = (key: Key, vars?: Record<string, string | number>) => string;
export type View =
  | { at: "home" }
  | { at: "browse"; kind: S["TitleKind"]; genre?: string; sort?: "name" | "year" }
  | { at: "title"; ti: string; season?: number }
  | {
      at: "player";
      it: string;
      /** 0 starts over ("Von vorn"); otherwise playback starts at the resume point. */
      from?: 0;
      queue?: string[];
      /** The title page's Quality pick: this playback only (owner, 7 Dec); none starts from the kept choice. */
      quality?: number | null;
      /** The copy picked on the title page's language tabs (`copyPick: "chosen"`); none plays the server's default. */
      copy?: string;
      /** The title page's Version pick: a file of `copy`, sent as `versionId`. */
      version?: { id: string; copy: string };
      /** A series' language picked on its page: the episode's copy in it plays (`copyPick: "chosen"`). */
      lang?: string;
      /** Started from a phone (Play on TV): its copy, its toast; `seq` remounts on a new play. */
      remote?: { seq: number; copyId?: string; by: string };
    }
  | { at: "mylist" }
  | { at: "collections" }
  | { at: "collection"; co: string }
  | { at: "search"; q?: string }
  | { at: "person"; pe: string }
  | { at: "settings"; section: Section };
/** A view on the stack, the `data-key` that had focus when the person left it, and where it was scrolled. */
type Entry = { view: View; key?: string; place?: Place };
export type Ctx = {
  t: T;
  base: string;
  token: string;
  screens: Screens;
  open: (v: View) => void;
  /** Plays an item started past the title page: its title page goes under the player (options.ts `playViews`). */
  play: (it: string, ti: string, season?: number | null) => void;
  lang?: string;
  /** The menu's language toggles; undefined goes back to the profile's own chips. */
  setLang: (l: string | undefined) => void;
  /** Start and Browse hand the menu their chips (the language toggles), the other views none. */
  setChips: (c: S["Chips"] | undefined) => void;
  /** The profile's name (Home's welcome). */
  who: string;
};

/** Content stays below the fixed menu: its band ends at 140px (menu.css). */
const MENU_BOTTOM = 140;
/** tokens.css `--tv-safe-y`: nothing focused sits closer to the screen's bottom. */
const SAFE_Y = 54;

/** The menu's tab for a view; views without a menu (title, search, a collection, the player) have none. */
function tabOf(v: View): Tab | "none" | undefined {
  if (v.at === "home") return "home";
  if (v.at === "browse") return v.kind === "movie" ? "movies" : "series";
  if (v.at === "mylist") return "mylist";
  if (v.at === "collections") return "collections";
  if (v.at === "person" || v.at === "settings") return undefined;
  return "none";
}

export function Library(props: {
  t: T;
  base: string;
  token: string;
  server: Found;
  profile?: S["Profile"];
  profiles: S["Profile"][];
  locked?: boolean;
  setProfile: (p: S["Profile"]) => void;
  switchProfile: () => void;
  signOut: () => void;
}) {
  const { t, base, token } = props;
  const screens = useMemo(() => screenCache(fetchGet(base, token)), [base, token]);
  const [stack, setStack] = useState<Entry[]>([{ view: { at: "home" } }]);
  const [lang, setLang] = useState<string | undefined>(undefined);
  const [chips, setChips] = useState<S["Chips"] | undefined>(undefined);
  const [exit, setExit] = useState(false);
  /** The item the player plays (its `onItem`), for Back to its title page. */
  const playing = useRef<S["Item"] | null>(null);
  /** The open panel: the options of what OK was held on, or the profile's. */
  const [panel, setPanel] = useState<Held | "profile" | null>(null);
  /** Counts closed option panels: My list, Home and the title page read theirs again (marked, listed, removed). */
  const [closed, setClosed] = useState(0);
  const top = stack[stack.length - 1] as Entry;

  /** What the open panel was opened on: Back from a view one of its rows opened lands there, not on that row. */
  const opener = useRef<string | undefined>(undefined);
  const here = () => {
    if (panel) return opener.current;
    const el = document.activeElement;
    return el ? el.getAttribute("data-key") || undefined : undefined;
  };
  const openPanel = (p: Held | "profile") => {
    opener.current = here();
    setPanel(p);
  };
  /**
   * Another view comes up at the top of the page; one that kept a place gets it back as it lands (Landing). The page
   * kept the last view's scroll, so a person's photo opened from a title's cast row sat under the menu (TV-N13).
   */
  const show = (next: Entry[]) => {
    window.scrollTo(0, 0);
    setStack(next);
  };
  const open = (...views: View[]) =>
    show(
      stack
        .slice(0, -1)
        .concat(
          { view: top.view, key: here(), place: capture(scrollers(document)) },
          ...views.map((view) => ({ view })),
        ),
    );
  const replace = (view: View) => setStack(stack.slice(0, -1).concat({ view }));
  /**
   * A menu tab: Start is the stack's root; any other tab sits right on it, so Back from there lands on Start, focus on
   * its menu entry (not on the tab the person had opened from it, TV-N8).
   */
  const go = (tab: Tab) => {
    const root: Entry = {
      ...(stack.length === 1 ? { view: top.view, place: capture(scrollers(document)) } : (stack[0] as Entry)),
      key: "menu/home",
    };
    if (tab === "home") return show([stack[0] as Entry]);
    const view: View =
      tab === "movies" || tab === "series"
        ? { at: "browse", kind: tab === "movies" ? "movie" : "series" }
        : { at: tab };
    show([root, { view }]);
  };

  // A layout effect, re-added in every commit: a passive one is swapped only after the next paint, and a second Back
  // in that frame met the old handler with the old stack and was lost (panel.tsx).
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isBack(e.keyCode)) return;
      const el = e.target as HTMLElement;
      if (e.keyCode === 8 && (el.tagName === "INPUT" || el.closest("[data-typing]"))) return; // Backspace edits text
      e.preventDefault();
      // Back from the player: the playing title's page first, unless it opened the player (C1-18, `playerBack`).
      const below = stack.length > 1 ? (stack[stack.length - 2] as Entry).view : undefined;
      const now = playing.current;
      const toTitle = top.view.at === "player" && now && now.id === top.view.it ? playerBack(below, now) : null;
      if (exit) setExit(false);
      else if (toTitle) replace(toTitle);
      else if (stack.length > 1) show(stack.slice(0, -1));
      else if (!el.closest(".tvmenu")) {
        // At Start, Back first leaves the rows for the menu (TV rules); the rows remember their card for Down.
        const start = document.querySelector('[data-key="menu/home"]') as HTMLElement | null;
        if (start) focus(start);
      } else {
        // Remember the focus, so "Bleiben" lands where the person was.
        setStack([{ view: top.view, key: here() }]);
        setExit(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // The page scrolls under the fixed menu: a focused element that would sit behind it is brought below it, and one
  // past the bottom edge up into the safe area (the browser's own focus scroll stops at the screen's edge, TV-N10).
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      if (!el.closest || el.closest(".tvmenu,.tvhome,.tvpanel,.title,.tmore,.player")) return;
      const r = rectOf(el);
      const low = r.bottom - toPage(window.innerHeight) + SAFE_Y;
      if (r.top < MENU_BOTTOM + 24) window.scrollBy(0, toWindow(r.top - MENU_BOTTOM - 24));
      else if (low > 0) window.scrollBy(0, toWindow(low));
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, []);

  // Play on TV: a phone's play opens the player over whatever shows (a playing title is replaced); its other commands
  // go to the open player. A revoked session signs the TV out.
  useEffect(
    () =>
      listen(
        waitCall(base, token),
        (d) => {
          const c = d.command;
          if (c.action !== "play") {
            document.dispatchEvent(new CustomEvent(REMOTE_EVENT, { detail: c }));
            return;
          }
          const view: View = { at: "player", it: c.itemId, remote: { seq: d.seq, copyId: c.copyId, by: d.from } };
          setExit(false);
          setPanel(null);
          setStack((st) => {
            const last = st[st.length - 1] as Entry;
            return (last.view.at === "player" ? st.slice(0, -1) : st).concat({ view });
          });
        },
        undefined,
        () => document.dispatchEvent(new CustomEvent(STALE_EVENT)),
        props.signOut, // a revoked session: forget the token and show the code screen
      ),
    [base, token],
  );

  const ctx: Ctx = {
    t,
    base,
    token,
    screens,
    open,
    play: (it, ti, season) => open(...playViews(top.view, it, ti, season)),
    lang,
    setLang,
    setChips,
    who: props.profile ? props.profile.name : "",
  };
  useCardKeys(ctx, openPanel);

  if (exit) return <Leave t={t} stay={() => setExit(false)} />;

  const v = top.view;
  if (v.at === "player")
    return (
      <Player
        key={v.remote ? `${v.it}/${v.remote.seq}` : v.it}
        t={t}
        base={base}
        token={token}
        screens={screens}
        itemId={v.it}
        from={v.from}
        queue={v.queue}
        quality={v.quality}
        copy={v.copy}
        version={v.version}
        lang={v.lang}
        remote={v.remote}
        onItem={(item) => {
          playing.current = item;
        }}
        next={(it, queue, then) => replace({ at: "player", it, queue, ...then })}
        close={() => setStack(stack.slice(0, -1))}
      />
    );
  const tab = tabOf(v);
  const me = props.profile || props.profiles[0];
  const profile = { name: me ? me.name : "", tone: tone(props.profiles, me ? me.id : undefined) };
  return (
    <div class={tab === "none" ? (v.at === "title" ? "library bare" : "library") : "library withmenu"}>
      {tab !== "none" && (
        <Menu
          t={t}
          tab={tab}
          go={go}
          chips={v.at === "home" || v.at === "browse" ? chips : undefined}
          setLang={setLang}
          search={() => open({ at: "search" })}
          profile={profile}
          avatar={() => openPanel("profile")}
          clear={v.at === "home"}
        />
      )}
      <SavedPlace.Provider value={top.place}>
        {v.at === "home" && <Home ctx={ctx} landKey={top.key} nonce={closed} />}
        {v.at === "browse" && <Browse key={v.kind} ctx={ctx} view={v} landKey={top.key} set={replace} />}
        {v.at === "mylist" && <MyList ctx={ctx} landKey={top.key} nonce={closed} />}
        {v.at === "collections" && <Collections ctx={ctx} landKey={top.key} />}
        {v.at === "collection" && <Collection ctx={ctx} co={v.co} landKey={top.key} />}
        {v.at === "search" && (
          <Search
            t={t}
            base={base}
            token={token}
            lang={ctx.lang || homeChips(screens)}
            initial={v.q}
            remember={(q) => {
              v.q = q; // kept on the stack entry, so Back from a title finds the hits again
            }}
            landKey={top.key}
            card={(c, i) => <Card key={c.id} ctx={ctx} card={c} dataKey={`search/${c.id}`} primary={i === 0} />}
            person={(pe) => open({ at: "person", pe })}
          />
        )}
        {v.at === "person" && <Person ctx={ctx} pe={v.pe} landKey={top.key} />}
        {v.at === "title" && (
          <Title ctx={ctx} view={v} landKey={top.key} nonce={closed} season={(season) => replace({ ...v, season })} />
        )}
        {v.at === "settings" && (
          <Settings
            ctx={ctx}
            section={v.section}
            show={(section) => section !== v.section && replace({ at: "settings", section })}
            profile={props.profile}
            locked={props.locked}
            setProfile={props.setProfile}
            server={props.server}
            switchProfile={props.switchProfile}
            signOut={props.signOut}
            back={() => show(stack.slice(0, -1))}
          />
        )}
      </SavedPlace.Provider>
      {panel && panel !== "profile" && (
        <CardOptions
          ctx={ctx}
          held={panel}
          close={() => {
            setPanel(null);
            setClosed(closed + 1);
          }}
        />
      )}
      {panel === "profile" && (
        <Panel
          label={t("profileMenu", { name: profile.name })}
          close={() => setPanel(null)}
          head={[
            <span key="a" class={`avatar ${profile.tone}`} aria-hidden="true">
              {profile.name.trim().charAt(0).toUpperCase() || "?"}
            </span>,
            <span key="n" class="ptitle">
              {profile.name}
            </span>,
          ]}
        >
          <PanelRow
            icon="profiles"
            name={t("tvSwitchProfile")}
            dataKey="me/switch"
            onClick={() => {
              setPanel(null);
              props.switchProfile();
            }}
          />
          <PanelRow
            icon="settings"
            name={t("settingsTitle")}
            dataKey="me/settings"
            onClick={() => {
              setPanel(null);
              open({ at: "settings", section: "langs" });
            }}
          />
          <PanelRow
            icon="signout"
            name={t("signOut")}
            dataKey="me/signout"
            onClick={() => {
              setPanel(null);
              open({ at: "settings", section: "signout" });
            }}
          />
        </Panel>
      )}
    </div>
  );
}

/** The profile's chips from the kept home screen, when they narrow anything; search sends them (no lang = all). */
function homeChips(screens: Screens): string | undefined {
  const home = screens.peek<S["HomeScreen"]>(homePath());
  const c = home ? home.chips : undefined;
  return c && c.selected.length < c.langs.length ? c.selected.join(",") : undefined;
}

/**
 * One screen route: the kept body at once, then the server's (304 keeps it); polls when asked, on foreground, and when
 * play progress changed elsewhere.
 */
export function useScreen<B>(screens: Screens, path: string, pollMs?: number, nonce?: number) {
  const [got, setGot] = useState<{ path: string; body?: B; failed?: ApiError }>({ path });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    let first = true;
    const go = () =>
      screens.load<B>(path).then(
        (r) => {
          if (live && (r.changed || first)) setGot({ path, body: r.body });
          first = false;
        },
        (e: ApiError) => live && setGot((g) => (g.path === path && g.body ? g : { path, failed: e })),
      );
    go();
    const timer = pollMs ? setInterval(go, pollMs) : 0;
    const onShow = () => {
      if (!document.hidden) go();
    };
    document.addEventListener("visibilitychange", onShow);
    // Play progress on another device (remote.ts STALE_EVENT): Continue watching and the title page catch up.
    document.addEventListener(STALE_EVENT, onShow);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
      document.removeEventListener(STALE_EVENT, onShow);
    };
  }, [path, tries, nonce]);
  // While a new path of the same screen loads (another season, genre or chip), the old body stays: focus keeps its
  // place instead of falling off a blank screen.
  const body = (got.path === path && got.body) || screens.peek<B>(path) || got.body;
  const failed = (!body && got.path === path && got.failed) || undefined;
  // A server that did not answer (or answered 5xx) is asked again on its own, sooner when the TV is back online; a
  // refusal waits for Try again (screens.ts `retriesItself`).
  const auto = useRef(0);
  useEffect(() => {
    if (!failed) {
      auto.current = 0;
      return;
    }
    if (!retriesItself(failed)) return;
    const again = () => {
      auto.current++;
      setTries((n) => n + 1);
    };
    const timer = setTimeout(again, retryWait(auto.current));
    window.addEventListener("online", again);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", again);
    };
  }, [failed]);
  return { body, failed, retry: () => setTries(tries + 1) };
}

/**
 * Puts focus where the screen lands once its body is there: the card you came back to, with the scroll and the rows
 * where they were (place.ts), else the primary action.
 */
export function Landing({ ready, landKey }: { ready: boolean; landKey: string | undefined }) {
  const done = useRef(false);
  const place = useContext(SavedPlace);
  // Before the frame is painted: the first frame already has focus where it lands (and Home's rows on their line).
  useLayoutEffect(() => {
    // Landed already: only pick focus up again when a revalidated body moved the focused card (a row sorted anew) or
    // dropped it (My list after a title left it), so the remote never points at nothing.
    if (!ready || (done.current && (document.activeElement !== document.body || refocus()))) return;
    const first = !done.current;
    done.current = true;
    const back = landKey ? (document.querySelector(`[data-key="${landKey}"]`) as HTMLElement | null) : null;
    // Moved along the menu while the screen loaded (another tab than this one): the remote keeps its place.
    if (first && !back && movedInMenu()) return;
    if (back && first) putBack(place);
    const el = back || (document.querySelector("[data-primary]") as HTMLElement | null);
    if (el) focus(el);
    else focusFirst();
  });
  return null;
}

/** Focus sits on a menu entry other than the open tab: the person moved there themselves. */
const movedInMenu = () => {
  const el = document.activeElement;
  return !!el && !!el.closest(".tvmenu") && el.getAttribute("aria-current") !== "page";
};

/**
 * A screen that could not load: what happened, Try again focused (Back still leaves), and, when the server did not
 * answer, that it tries again on its own (useScreen).
 */
export function Failed({ ctx, retry, error }: { ctx: Ctx; retry: () => void; error?: ApiError }) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (button.current && !movedInMenu()) focus(button.current);
  }, []);
  return (
    <div class="tvstate" role="alert">
      <Icon name="info" size={48} />
      <h2 class="tv-title">{ctx.t(errorKey(error))}</h2>
      {retriesItself(error) && <p>{ctx.t("tvRetrying")}</p>}
      <button type="button" ref={button} data-focusable data-primary onClick={retry}>
        {ctx.t("retry")}
      </button>
    </div>
  );
}

/**
 * What shows while a screen's first answer is on its way (nothing kept for it yet): quiet blocks in the shape of
 * the content, fading in only after a moment so a fast answer never flashes them. `rows` is Home, `grid` a page of
 * cards under the menu, `page` a title, a person or a collection.
 */
export function Skeleton({ t, kind }: { t: T; kind: "rows" | "grid" | "page" }) {
  const tiles = (n: number) => Array.from({ length: n }, (_, i) => <i key={i} class="sk tile" />);
  return (
    <div class={`skel ${kind}`} role="status" aria-busy="true" aria-label={t("loading")}>
      <div class="skbody">
        {kind !== "grid" && <i class="sk over" />}
        <i class="sk head" />
        <i class="sk line" />
        {kind !== "grid" && <i class="sk line short" />}
        {kind === "page" && (
          <div class="skbtns">
            <i class="sk pill" />
            <i class="sk pill" />
          </div>
        )}
        <div class="skrow">{tiles(kind === "grid" ? 14 : 7)}</div>
      </div>
    </div>
  );
}

let firstCard = false;

/**
 * A poster card (PosterCard + tvf): one fixed art size per screen (CSS), so rows never go ragged; a series carries
 * its episode band (grid.ts epsBand) and dims when all is watched; a card without artwork is a quiet frame with the
 * film glyph, the name printed once below. The meta line is year · ★ rating and the art carries the 4K/HDR/DV
 * badges, as in the app (@catodi/client/home); `meta` replaces the line (a person's role).
 */
export function Card(props: {
  ctx: Ctx;
  card: S["Card"];
  dataKey: string;
  primary?: boolean;
  onFocus?: () => void;
  name?: string;
  meta?: string;
  /** Watched: dimmed, and the meta line says so. */
  seen?: boolean;
}) {
  const { ctx, card } = props;
  const badges = badgeLabels(card.badges);
  const band = epsBand(ctx.t, card.eps);
  useEffect(() => {
    // Read over CDP (spec.md, Timing): ms from navigation start to the first card on screen.
    if (firstCard) return;
    firstCard = true;
    (window as unknown as { catodiFirstCard: number }).catodiFirstCard = performance.now();
  }, []);
  const meta =
    props.meta !== undefined
      ? props.meta
      : props.seen
        ? [`${ctx.t("episodeWatched")}\u00a0✓`, card.year].filter(Boolean).join(" · ")
        : yearRating(card, appLanguage.get());
  return (
    <button
      type="button"
      class={`card${card.availability === "missing" ? " missing" : ""}${props.seen || (band && band.done) ? " seen" : ""}`}
      data-focusable
      data-key={props.dataKey}
      data-ti={card.id}
      data-primary={props.primary || undefined}
      aria-label={[
        card.name,
        meta,
        badges ? badges.join(" ") : "",
        card.availability === "missing" ? ctx.t("tvMissing") : "",
      ]
        .join(" ")
        .trim()}
      onFocus={props.onFocus}
      onClick={() => ctx.open({ at: "title", ti: card.id })}
    >
      <span class={card.poster ? "art poster" : "art poster noart"}>
        {card.poster ? (
          <img src={art(ctx.base, card.poster)} alt="" width={240} height={360} loading="lazy" decoding="async" />
        ) : (
          <Icon name="film" size={40} />
        )}
        {badges && badges.length > 0 && (
          <span class="badges">
            {badges.slice(0, 2).map((b) => (
              <span key={b}>{b}</span>
            ))}
          </span>
        )}
        {band && (
          <span class="eps">
            {band.fresh && (
              <span class="new">
                <i class="dot" />
                {band.fresh}
              </span>
            )}
            <span class="g">
              <b>{band.count}</b>
              {band.of && ` / ${band.of}`}
            </span>{" "}
            <span class="g">
              {band.word}
              {band.done && "\u00a0✓"}
            </span>
          </span>
        )}
      </span>
      <span class="name">{props.name || card.name}</span>
      <span class="meta">{meta}</span>
    </button>
  );
}

/** A frame without artwork (TV rules): the film glyph in a quiet frame; the name is printed once, below it. */
export const NoArt = () => (
  <span class="art poster noart" aria-hidden="true">
    <Icon name="film" size={40} />
  </span>
);
