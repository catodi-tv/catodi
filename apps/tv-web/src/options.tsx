// OK opens, ▶︎ plays, long OK opens the options (README "TV rules", board TvMyList). Every card carries `data-ti` (its
// title) and a continue card also `data-it` (the item it resumes); this file turns the remote's keys on them into
// actions, and draws the options panel. ES2019 only.
import { isOk, mediaKey } from "@catodi/ui-tv";
import { useEffect, useRef, useState } from "preact/hooks";
import { call, errorKey, type S } from "./api.ts";
import type { Ctx } from "./library.tsx";
import { okPress, playTarget } from "./options.ts";
import { Panel, PanelRow } from "./panel.tsx";
import { art, titlePath, watchlistPath } from "./screens.ts";
import { facts } from "./title.ts";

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
export function useCardKeys(ctx: Ctx, options: (ti: string, it: string | null) => void) {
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
        const it = card.getAttribute("data-it");
        const { ctx: c } = live.current;
        const season = card.getAttribute("data-season");
        if (it) c.play(it, card.getAttribute("data-ti") as string, season ? Number(season) : undefined);
        else playTitle(c, card.getAttribute("data-ti") as string);
        return;
      }
      if (!ok(e)) return;
      e.preventDefault(); // no click on keydown: the keyup decides between a tap and a hold
      if (e.repeat || press) return;
      press = okPress(
        () => card.click(),
        () => live.current.options(card.getAttribute("data-ti") as string, card.getAttribute("data-it")),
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
 * The options panel of one title: play, its title page, and My list on or off. A continue card's (`it`: its item, as
 * the app's card menu) adds "Start over" when it has a position, "Mark as watched" (that item only, never the rest of the series) and "Remove from Continue
 * watching"; closing the panel reads Home again.
 */
export function CardOptions({ ctx, ti, it, close }: { ctx: Ctx; ti: string; it?: string | null; close: () => void }) {
  const { t } = ctx;
  const [screen, setScreen] = useState<S["TitleScreen"] | undefined>(ctx.screens.peek(titlePath(ti)));
  const [play, setPlay] = useState<string | null | undefined>(undefined);
  const [listed, setListed] = useState<boolean | undefined>(undefined);
  // A refused or unanswered action says why (the app's toast), and the panel stays open for another try.
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(t(errorKey(e)));
  useEffect(() => {
    let on = true;
    resolvePlay(ctx, ti).then(
      (it) => on && setPlay(it),
      () => on && setPlay(null),
    );
    // The title screen carries the watchlist state (`onList`).
    ctx.screens.load<S["TitleScreen"]>(titlePath(ti)).then(
      (r) => {
        if (!on) return;
        setScreen(r.body);
        setListed(r.body.onList);
      },
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, [ti]);
  // The panel opens once ▶︎'s target is known, so focus starts on Play (the most likely action), not below it (C1).
  if (play === undefined) return null;
  const title = screen ? screen.title : null;
  const name = title ? title.name : "";
  const toggle = () =>
    call(ctx.base, watchlistPath(ti), { token: ctx.token, method: listed ? "DELETE" : "PUT" }).then(() => {
      setError(null);
      setListed(!listed);
      void ctx.screens.reload(titlePath(ti));
    }, fail);
  const at = screen && (screen.nextUp && screen.nextUp.item.id === it ? screen.nextUp : screen.playState);
  const upNext = (path: string, body?: unknown) => () =>
    call(ctx.base, path, body ? { token: ctx.token, body } : { token: ctx.token, method: "DELETE" }).then(close, fail);
  return (
    <Panel
      label={t("tvOptions", { name })}
      close={close}
      hint={t("tvOptionsHint")}
      error={error}
      head={
        title && [
          title.poster ? (
            <img key="p" class="pposter" src={art(ctx.base, title.poster)} alt="" width={80} height={120} />
          ) : (
            <span key="p" class="pposter" aria-hidden="true" />
          ),
          <span key="n">
            <span class="ptitle">{name}</span>
            <span class="pfacts">{screen ? facts(t, screen) : ""}</span>
          </span>,
        ]
      }
    >
      {play && (
        <PanelRow
          icon="play"
          name={t("tvPlay")}
          dataKey="opt/play"
          onClick={() => {
            close();
            ctx.play(play, ti);
          }}
        />
      )}
      {it && at && !!at.positionMs && (
        <PanelRow
          icon="rew"
          name={t("tvStartOver")}
          dataKey="opt/over"
          onClick={() => {
            close();
            ctx.open({ at: "player", it, from: 0 });
          }}
        />
      )}
      <PanelRow
        icon="info"
        name={t("tvToTitle")}
        dataKey="opt/title"
        onClick={() => {
          close();
          ctx.open({ at: "title", ti });
        }}
      />
      {listed !== undefined && (
        <PanelRow
          icon={listed ? "close" : "plus"}
          name={t(listed ? "tvMyListRemove" : "myListAdd")}
          dataKey="opt/list"
          onClick={toggle}
        />
      )}
      {it && (
        <PanelRow
          icon="check"
          name={t("cardWatched")}
          dataKey="opt/watched"
          onClick={upNext(`/api/v1/me/play-states/${it}/watched`, { watched: true })}
        />
      )}
      {it && (
        <PanelRow
          icon="close"
          name={t("homeHideContinue")}
          dataKey="opt/hide"
          onClick={upNext(`/api/v1/me/next-up/${it}`)}
        />
      )}
    </Panel>
  );
}
