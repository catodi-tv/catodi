// OK opens, ▶︎ plays, long OK opens the options (README "TV rules", board TvMyList). Every card carries `data-ti` (its
// title); a continue card, an episode and the title page's Play button also `data-it` (the item their OK plays) and
// `data-season`. This file turns the remote's keys on them into actions, and draws the options panel. ES2019 only.
import { isOk, mediaKey } from "@catodi/ui-tv";
import { useEffect, useRef, useState } from "preact/hooks";
import { call, errorKey, type S } from "./api.ts";
import type { Ctx } from "./library.tsx";
import { type Held, heldOn, marks, okPress, playTarget } from "./options.ts";
import { Panel, PanelRow } from "./panel.tsx";
import { art, episodesPath, titlePath, watchlistPath } from "./screens.ts";
import { episodeCode, episodeLine, episodeName, facts, type Played } from "./title.ts";

/** OK by its keyCode (the remotes) or its key name (a keyboard driven over CDP sends no keyCode). */
const ok = (e: KeyboardEvent) => isOk(e.keyCode) || e.key === "Enter";
const cardOf = (el: EventTarget | null) => (el instanceof HTMLElement && el.hasAttribute("data-ti") ? el : null);

/** The item ▶︎ plays for a title (its title screen carries a series' next-up); null when nothing plays. */
export function resolvePlay(ctx: Ctx, ti: string): Promise<string | null> {
  return ctx.screens.load<S["TitleScreen"]>(titlePath(ti)).then(({ body }) => playTarget(body));
}

/**
 * Plays what ▶︎ plays for a title, or opens its title page when nothing plays from here. A queue (a row's "Play all")
 * opens the player alone; a single title gets its title page under it (`playViews`).
 */
export function playTitle(ctx: Ctx, ti: string, queue?: string[]) {
  resolvePlay(ctx, ti).then(
    (it) => (!it ? ctx.open({ at: "title", ti }) : queue ? ctx.open({ at: "player", it, queue }) : ctx.play(it, ti)),
    () => ctx.open({ at: "title", ti }),
  );
}

/**
 * The remote on cards: a tapped OK clicks the card, a held OK opens its options, ▶︎ (or play/pause) plays it. Mounted
 * once by the library; keys on anything that is not a card pass through untouched.
 */
export function useCardKeys(ctx: Ctx, options: (held: Held) => void) {
  const live = useRef({ ctx, options });
  live.current = { ctx, options };
  useEffect(() => {
    let press: { up: () => void } | null = null;
    const onDown = (e: KeyboardEvent) => {
      const card = cardOf(e.target);
      if (!card || card !== document.activeElement) return;
      const media = mediaKey(e.keyCode);
      if (media === "play" || media === "playpause") {
        e.preventDefault();
        if (card.hasAttribute("data-it")) card.click();
        else if (card.classList.contains("card")) playTitle(live.current.ctx, card.getAttribute("data-ti") as string);
        return;
      }
      if (!ok(e)) return;
      e.preventDefault(); // no click on keydown: the keyup decides between a tap and a hold
      if (e.repeat || press) return;
      press = okPress(
        () => card.click(),
        () => live.current.options(heldOn((name) => card.getAttribute(name))),
        (fn, ms) => {
          const id = setTimeout(fn, ms);
          return () => clearTimeout(id);
        },
      );
    };
    // A keyboard (and CDP's char event) clicks a button on keypress: the keyup does that here instead.
    const onPress = (e: KeyboardEvent) => {
      if (ok(e) && cardOf(e.target)) e.preventDefault();
    };
    const onUp = (e: KeyboardEvent) => {
      if (!ok(e) || !press) return;
      const p = press;
      press = null;
      p.up();
    };
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keypress", onPress, true);
    window.addEventListener("keyup", onUp, true);
    return () => {
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keypress", onPress, true);
      window.removeEventListener("keyup", onUp, true);
    };
  }, []);
}

/**
 * The options panel of what OK is held on, with its whole description on top (a page and a card show two or three
 * lines of it). A title's card: play, its title page, My list on or off. A continue card (as the app's card menu) adds
 * "Start over" when it has a position, "Mark as watched" and "Remove from Continue watching". An episode: play, "Start
 * over", watched or not, the season up to it. The title page's own button: what the page has no button for (a film
 * watched or not, My list). Closing the panel reads the screen under it again.
 */
export function CardOptions({ ctx, held, close }: { ctx: Ctx; held: Held; close: () => void }) {
  const { t } = ctx;
  const { ti, it, on } = held;
  const [screen, setScreen] = useState<S["TitleScreen"] | undefined>(ctx.screens.peek(titlePath(ti)));
  const [play, setPlay] = useState<string | null | undefined>(undefined);
  /** The episode itself: its title screen's copy has a shortened description. */
  const [ep, setEp] = useState<{ item: S["Item"]; played?: Played } | null | undefined>(undefined);
  // Known from the page under it: the title's own Play button offers nothing else, and the focus needs a row to start on.
  const [listed, setListed] = useState<boolean | undefined>(screen ? screen.onList : undefined);
  // A refused or unanswered action says why (the app's toast), and the panel stays open for another try.
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(t(errorKey(e)));
  useEffect(() => {
    let live = true;
    (on === "card" ? resolvePlay(ctx, ti) : Promise.resolve(it)).then(
      (x) => live && setPlay(x),
      () => live && setPlay(null),
    );
    if (held.season === null) setEp(null);
    else
      ctx.screens
        .load<{ items: S["Item"][]; played: (Played & { itemId: string })[] }>(episodesPath(ti, held.season))
        .then(
          ({ body }) => {
            const item = body.items.filter((x) => x.id === it)[0];
            if (live) setEp(item ? { item, played: body.played.filter((x) => x.itemId === it)[0] } : null);
          },
          () => live && setEp(null),
        );
    // The title screen carries the watchlist state (`onList`).
    ctx.screens.load<S["TitleScreen"]>(titlePath(ti)).then(
      (r) => {
        if (!live) return;
        setScreen(r.body);
        setListed(r.body.onList);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [ti]);
  // The panel opens once ▶︎'s target is known, so focus starts on Play (the most likely action), not below it (C1).
  if (play === undefined || ep === undefined) return null;
  const title = screen ? screen.title : null;
  const episode = on === "episode" && ep ? ep.item : null;
  const name = episode ? episodeName(t, episode) : title ? title.name : "";
  const at = ep ? ep.played : screen && screen.playState;
  const watched = on !== "up" && !!at && at.watched;
  const next = screen && screen.nextUp && screen.nextUp.item.id === it ? screen.nextUp : null;
  const started = at ? !at.watched && !!at.positionMs : !!next && !!next.positionMs;
  const line = episode
    ? [title ? title.name : "", episodeCode(t, episode), episodeLine(t, episode, null, null, at || undefined)]
    : [screen ? facts(t, screen) : "", watched ? t("episodeWatched") : ""];
  const text = (ep && ep.item.overview) || (title && !episode ? title.overview : null);
  const toggle = () =>
    call(ctx.base, watchlistPath(ti), { token: ctx.token, method: listed ? "DELETE" : "PUT" }).then(() => {
      setError(null);
      setListed(!listed);
      void ctx.screens.reload(titlePath(ti));
    }, fail);
  const send = (path: string, body?: unknown) => () =>
    call(ctx.base, path, body ? { token: ctx.token, body } : { token: ctx.token, method: "DELETE" }).then(close, fail);
  return (
    <Panel
      label={t("tvOptions", { name })}
      close={close}
      hint={t("tvOptionsHint")}
      error={error}
      text={text || undefined}
      head={
        title && [
          title.poster ? (
            <img key="p" class="pposter" src={art(ctx.base, title.poster)} alt="" width={80} height={120} />
          ) : (
            <span key="p" class="pposter" aria-hidden="true" />
          ),
          <span key="n">
            <span class="ptitle">{name}</span>
            <span class="pfacts">{line.filter(Boolean).join(" · ")}</span>
          </span>,
        ]
      }
    >
      {play && on !== "page" && (!episode || episode.available) && (
        <PanelRow
          icon="play"
          name={t("tvPlay")}
          dataKey="opt/play"
          onClick={() => {
            close();
            if (episode) ctx.open({ at: "player", it: play, lang: held.lang });
            else ctx.play(play, ti, held.season);
          }}
        />
      )}
      {it && on !== "page" && started && (
        <PanelRow
          icon="rew"
          name={t("tvStartOver")}
          dataKey="opt/over"
          onClick={() => {
            close();
            ctx.open({ at: "player", it, from: 0, lang: held.lang });
          }}
        />
      )}
      {(on === "card" || on === "up") && (
        <PanelRow
          icon="info"
          name={t("tvToTitle")}
          dataKey="opt/title"
          onClick={() => {
            close();
            ctx.open({ at: "title", ti });
          }}
        />
      )}
      {marks(held, watched, episode || title).map((m) => (
        <PanelRow
          key={m.label}
          icon="check"
          name={t(m.label)}
          dataKey={`opt/${m.body.upTo ? "upto" : "watched"}`}
          onClick={send(m.path, m.body)}
        />
      ))}
      {listed !== undefined && on !== "episode" && (
        <PanelRow
          icon={listed ? "close" : "plus"}
          name={t(listed ? "tvMyListRemove" : "myListAdd")}
          dataKey="opt/list"
          onClick={toggle}
        />
      )}
      {on === "up" && (
        <PanelRow
          icon="close"
          name={t("homeHideContinue")}
          dataKey="opt/hide"
          onClick={send(`/api/v1/me/next-up/${it}`)}
        />
      )}
    </Panel>
  );
}
