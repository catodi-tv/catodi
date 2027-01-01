// The TV title page (boards TvFilm, TvSeries, TvFilmMore): two screens of 1080px. The first: the backdrop under its
// veil, the poster at the left edge (a quiet frame with the film glyph when there is none: it confirms the card you
// chose), then title, facts ("**Serie** · 3 Staffeln · …" for a series), overview, the request status, the play
// button (the resume point or the next-up episode; the player asks resume or start over), "Von vorn" when there is a
// resume point, My list and the progress; at the bottom a film's languages (tabs that pick the copy Play opens, as the
// app's language table does) and the file Play opens, or a series' season tabs with how much was watched and the
// episode track, and the hint "▼ Besetzung, …". One Down press below: the cast and crew row,
// "Mehr wie das" and the collection's box set over the dimmed backdrop, "▲ Zurück zum Abspielen" at the top.
// ES2019 only.
import type { Key } from "@catodi/i18n";
import { focus, keyDir, lastIn, rectOf, reveal, toPage, toWindow } from "@catodi/ui-tv";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { call, type S } from "./api.ts";
import { gridWindow, recentre } from "./grid.ts";
import { Icon } from "./icons.tsx";
import { Card, type Ctx, Failed, Landing, Skeleton, useScreen, type View } from "./library.tsx";
import { Toggle } from "./menu.tsx";
import { clock } from "./play.ts";
import { QualityButton } from "./quality.tsx";
import { requestLine, requestsPath, subjectOf } from "./requests.ts";
import { art, episodesPath, type Screens, titlePath, watchlistPath } from "./screens.ts";
import "./title.css";
import {
  boxLines,
  castAndCrew,
  chips,
  episodeAt,
  episodeLine,
  episodeName,
  facts,
  initials,
  left,
  moreHint,
  type Played,
  playLang,
  progress,
  rowStart,
  seasonTab,
  seriesKind,
  seriesLangRow,
  seriesPlay,
  subtitleChips,
  versionChoices,
} from "./title.ts";

/** One GET for the title page's extras (the resume point, next-up); null while loading or when it fails. */
function useCall<B>(ctx: Ctx, path: string | null): B | null {
  const [got, setGot] = useState<{ path: string | null; body: B | null }>({ path: null, body: null });
  useEffect(() => {
    if (!path) return;
    let live = true;
    call<B>(ctx.base, path, { token: ctx.token }).then(
      (body) => live && setGot({ path, body }),
      () => {}, // no extras: the page still plays
    );
    return () => {
      live = false;
    };
  }, [path, ctx.base, ctx.token]);
  return got.path === path ? got.body : null;
}

/** The TV's bottom safe edge (tv-safe-y): a focused card never ends below it. */
const SAFE_Y = 54;

/** Scrolls the page so the screen that just got focus fills the TV (no animation, principle 7): its top, or, when the
 * focused control would end below the safe area, the next place that shows it whole and cuts no heading: the bottom of
 * a long first screen, a row of the second one. Never by the card's own height: moving sideways made the page jump. */
const showScreen = (e: FocusEvent) => {
  const el = e.currentTarget as HTMLElement;
  const screen = rectOf(el);
  const height = toPage(window.innerHeight);
  const stops = [screen.top];
  if (el.classList.contains("title")) stops.push(screen.bottom - height);
  else [].forEach.call(el.querySelectorAll("section"), (s: HTMLElement) => stops.push(rectOf(s).top - SAFE_Y));
  const { bottom } = rectOf(e.target as HTMLElement);
  const y = stops.filter((top) => bottom - top <= height - SAFE_Y)[0];
  window.scrollTo(0, toWindow(y === undefined ? (stops.pop() as number) : y) + window.pageYOffset);
};

/**
 * Up and Down where spatial focus would guess wrong, now that the poster moves the buttons right: from the buttons, the
 * languages' last line and the episodes to the season shown (not the tab that happens to sit nearest), and from the
 * first screen's last row to the second screen's first row (not a card of a lower row; it skipped the cast). Down from
 * the seasons lands on the episode the row opens on, or on the one left there. Buttons that wrapped are walked through
 * line by line first.
 */
const rowKey = (e: KeyboardEvent) => {
  const dir = keyDir(e.keyCode);
  const at = document.activeElement as HTMLElement;
  const page = e.currentTarget as HTMLElement;
  const shown = ".tseasons [aria-pressed=true]";
  const from = rectOf(at);
  const below = (all: string) =>
    [].some.call(page.querySelectorAll(all), (el: HTMLElement) => rectOf(el).top >= from.bottom - 1);
  let to: HTMLElement | null = null;
  if (dir === "up" && at.closest(".episodes")) to = page.querySelector(shown);
  else if (dir === "down" && at.closest(".tseasons")) {
    const row = page.querySelector(".episodes");
    to = row && (lastIn(row) || row.querySelector("[data-opens]"));
  } else if (dir === "down" && at.closest(".title .actions")) {
    if (!below(".actions [data-focusable]")) to = page.querySelector(`${shown}, .tlangs [aria-pressed=true]`);
  } else if (dir === "down" && at.closest(".title")) {
    if (at.closest(".tlangs") && !below(".tlangs [data-focusable]")) to = page.querySelector(shown);
    if (!to && !below(".title [data-focusable]")) to = page.querySelector(".tmore [data-focusable]");
  }
  if (!to) return;
  e.preventDefault();
  e.stopPropagation();
  focus(to);
};

export function Title(props: {
  ctx: Ctx;
  view: Extract<View, { at: "title" }>;
  landKey?: string;
  /** Changes when the options panel closed: what it marked shows. */
  nonce: number;
  season: (n: number) => void;
}) {
  const { ctx, view } = props;
  const { t } = ctx;
  const s = useScreen<S["TitleScreen"]>(ctx.screens, titlePath(view.ti, view.season), undefined, props.nonce);
  const screen = s.body;
  const kind = screen ? screen.title.kind : null;
  // The copy tab picked here goes with Play only, as the app's language table (`copyPick: "chosen"`).
  const [tapped, setPicked] = useState<string | null>(null);
  // Only a copy (film) or a language with episodes (series) of this title (the page can be kept while another opens).
  const picked =
    screen &&
    (screen.copies.some((c) => c.id === tapped) || screen.languages.some((l) => l.items > 0 && l.lang === tapped))
      ? tapped
      : null;
  const langs = screen ? chips(t, screen, picked) : [];
  const onKey = (langs.filter((c) => c.on)[0] || { key: "" }).key;
  const first =
    screen && kind === "movie" && screen.copies.length
      ? screen.copies.filter((c) => c.id === onKey)[0] || (screen.copies[0] as S["Copy"])
      : null;
  const pick = picked && kind === "movie" ? { copy: picked } : {};
  // A series' language picked on the page: its episodes start in it (the player finds the episode's copy).
  const epLang = picked && kind === "series" ? { lang: picked } : {};
  // What Play starts in (C1-11: a pick must say what it changes), when there is a choice.
  const playsIn = langs.filter((c) => !c.missing).length > 1 ? (langs.filter((c) => c.on)[0] || { name: "" }).name : "";
  // The Version row (owner, 13 Dec 2026): a file picked here, else the profile's remembered one, else Automatic.
  const [vTapped, setVTapped] = useState<{ copy: string; id: string } | null>(null);
  const vPicked =
    first && vTapped && vTapped.copy === first.id ? vTapped.id : screen ? screen.defaults.versionId : null;
  const versions = first ? versionChoices(t, first, vPicked) : [];
  const vOn = (versions.filter((v) => v.on)[0] || { key: "" }).key;
  const pickVersion = (id: string) => {
    if (!first || !screen) return;
    setVTapped({ copy: first.id, id });
    const ti = screen.title.id;
    // Remembered for the profile; the kept title screen is read again so Back shows the pick too.
    call(ctx.base, `/api/v1/me/titles/${ti}/version`, {
      token: ctx.token,
      method: "PUT",
      body: { versionId: id || null },
    }).then(
      () => ctx.screens.reload(titlePath(ti)),
      () => {}, // not remembered: this visit still plays it
    );
  };
  const vPlay = first && vOn ? { version: { id: vOn, copy: first.id } } : {};
  // Quality before the picture (owner, 6 Dec): a film's file names its own class; a series offers every class.
  const version = first && (first.versions.filter((v) => v.id === vOn)[0] || first.versions[0]);
  const picture = version ? version.streams.filter((x) => x.kind === "video")[0] : undefined;
  // The Quality picked here goes with Play only (owner, 7 Dec); the kept choice stays.
  const [cap, setCap] = useState<number | null | undefined>(undefined);
  const q = cap === undefined ? {} : { quality: cap };
  const related = useCall<{ items: S["RelatedCard"][] }>(
    ctx,
    screen ? `/api/v1/titles/${screen.title.id}/related` : null,
  );
  if (s.failed) return <Failed ctx={ctx} retry={s.retry} error={s.failed} />;
  if (!screen) return <Skeleton t={t} kind="page" />;
  const { title, season, collection } = screen;
  const episodes = season ? season.items : [];
  // The screen carries the resume point and the next episode: the play button and the bar paint with the page.
  const state = first ? screen.playState : null;
  const next = screen.nextUp;
  const ep = kind === "series" ? seriesPlay(t, next, episodes) : null;
  const resume = state && !state.watched ? progress(state.positionMs, state.durationMs) : 0;
  const bar =
    resume && state
      ? { value: resume, left: left(t, state.positionMs, state.durationMs || 0) }
      : next && progress(next.positionMs, next.durationMs)
        ? {
            value: progress(next.positionMs, next.durationMs),
            left: left(t, next.positionMs || 0, next.durationMs || 0),
          }
        : null;
  const seriesRow = kind === "series" && seriesLangRow(screen);
  const lang =
    kind === "series"
      ? picked || playLang(screen) || (screen.languages.filter((l) => l.items > 0)[0] || { lang: null }).lang
      : null;
  const like = related ? related.items : [];
  const subs = first ? subtitleChips(t, screen, first) : [];
  const hint = moreHint(t, screen, like.length);
  const people = castAndCrew(t, title.cast, title.crew);
  const backdrop = title.backdrop ? art(ctx.base, title.backdrop) : null;
  const sk = seriesKind(t, screen);
  /** After "**Serie**": "3 Staffeln · 2021 · FSK 12 · Drama · IMDb 8.1"; a film's facts alone, and that it was watched. */
  const tail = [sk ? sk.rest : "", facts(t, screen), state && state.watched ? t("episodeWatched") : ""]
    .filter(Boolean)
    .join(" · ");
  const runtime = kind === "movie" && title.runtimeMs ? Math.round(title.runtimeMs / 60000) : 0;
  const short = [title.year === null ? "" : String(title.year), runtime ? t("tvMinutes", { n: runtime }) : ""]
    .filter(Boolean)
    .join(" · ");
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the remote's Up and Down between the page's rows, not a control
    <div class="tpage" onKeyDown={rowKey}>
      <div class={kind === "series" ? "title series" : backdrop ? "title" : "title quiet"} onFocusIn={showScreen}>
        <Landing ready landKey={props.landKey} />
        {backdrop && <img class="backdrop" src={backdrop} alt="" />}
        <div class="thero">
          {title.poster ? (
            <img class="tposter" src={art(ctx.base, title.poster)} alt="" width={260} height={390} />
          ) : (
            <span class="tposter noart" aria-hidden="true">
              <Icon name="film" size={64} />
            </span>
          )}
          <section class="scrim">
            <h1>{title.name}</h1>
            {(sk || tail) && (
              <p class="facts">
                {sk && <b class="kind">{sk.kind}</b>}
                {sk && tail ? " · " : ""}
                {tail}
              </p>
            )}
            {title.overview && <p class="overview">{title.overview}</p>}
            <RequestStatus ctx={ctx} subject={subjectOf(title)} />
            <div class="actions" data-focus-group>
              {first && (
                <button
                  type="button"
                  data-focusable
                  data-primary
                  data-key="play"
                  data-ti={title.id}
                  data-it={first.itemId}
                  onClick={() => ctx.open({ at: "player", it: first.itemId, ...pick, ...q, ...vPlay })}
                >
                  <Icon name="play" />
                  {resume && state ? t("tvResumeAt", { time: clock(state.positionMs) }) : t("tvPlay")}
                </button>
              )}
              {first && resume > 0 && (
                <button
                  type="button"
                  data-focusable
                  data-key="over"
                  onClick={() => ctx.open({ at: "player", it: first.itemId, from: 0, ...pick, ...q, ...vPlay })}
                >
                  {t("tvStartOver")}
                </button>
              )}
              {ep && (
                <button
                  type="button"
                  data-focusable
                  data-primary
                  data-key="play"
                  data-ti={title.id}
                  data-it={ep.it}
                  onClick={() => ctx.open({ at: "player", it: ep.it, ...q, ...epLang })}
                >
                  <Icon name="play" />
                  {ep.label}
                </button>
              )}
              {(first || ep) && (
                <QualityButton
                  t={t}
                  width={picture && picture.width}
                  height={picture && picture.height}
                  cap={cap}
                  onPick={setCap}
                />
              )}
              <MyListToggle ctx={ctx} ti={title.id} on={screen.onList} primary={!first && !ep} />
            </div>
            {playsIn && <p class="tplays">{t("titlePlaysIn", { lang: playsIn })}</p>}
            {bar && (
              <div class="tprog">
                <span class="track">
                  <span class="fill" style={{ width: `${Math.round(bar.value * 100)}%` }} />
                </span>
                <span class="meta">{bar.left}</span>
              </div>
            )}
          </section>
        </div>
        <section class="tbottom">
          {kind === "movie" && (
            <div class="trows">
              <div class="trow">
                <span class="rlabel">{t("titleAudio")}</span>
                <div class="tlangs" data-focus-group>
                  {langs.map((c) =>
                    c.missing ? (
                      <span key={c.label} class="tlang ask">
                        {c.label}
                      </span>
                    ) : (
                      <Toggle
                        key={c.key}
                        dataKey={`copy/${c.key}`}
                        on={c.on}
                        label={c.label}
                        onPick={() => setPicked(c.key)}
                      />
                    ),
                  )}
                </div>
              </div>
              {first && (
                <div class="trow">
                  <span class="rlabel">{t("titleSubtitlesRow")}</span>
                  {/* Read-only and quieter than Audio: never focused (owner, 13 Dec 2026). */}
                  {subs.length ? (
                    <div class="tsubs">
                      {subs.map((n) => (
                        <span key={n} class="tsub">
                          {n}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p class="rtext">{t("titleSubtitlesNone")}</p>
                  )}
                </div>
              )}
              {versions.length > 0 && (
                <div class="trow">
                  <span class="rlabel">{t("titleVersion")}</span>
                  <div class="tvers" data-focus-group>
                    {versions.map((v) => (
                      <Toggle
                        key={v.key || "auto"}
                        dataKey={`version/${v.key || "auto"}`}
                        on={v.on}
                        label={v.label}
                        onPick={() => pickVersion(v.key)}
                      />
                    ))}
                  </div>
                </div>
              )}
              {/* Admins only: the server sends no path to anyone else (C1-8). */}
              {version && version.path && (
                <p class="tfile">{[version.folder, version.path].filter(Boolean).join("/")}</p>
              )}
            </div>
          )}
          {seriesRow && (
            <div class="trows">
              <div class="trow">
                <span class="rlabel">{t("titleAudio")}</span>
                <div class="tlangs" data-focus-group>
                  {langs.map((c) =>
                    c.missing ? (
                      <span key={c.label} class="tlang ask">
                        {c.label}
                      </span>
                    ) : (
                      <Toggle
                        key={c.key}
                        dataKey={`lang/${c.key}`}
                        on={c.on}
                        label={c.label}
                        onPick={() => setPicked(c.key)}
                      />
                    ),
                  )}
                </div>
              </div>
            </div>
          )}
          {screen.seasons.length > 0 && (
            <Seasons
              t={t}
              seasons={screen.seasons}
              shown={season ? season.number : null}
              primary={!ep}
              pick={props.season}
            />
          )}
          {season && (
            <Episodes
              key={`${title.id}/${season.number}`}
              t={t}
              base={ctx.base}
              screens={ctx.screens}
              screen={screen}
              season={season}
              lang={lang}
              start={rowStart(props.landKey, next, season.number)}
              hold={epLang}
              onPlay={(it) => ctx.open({ at: "player", it: it.id, ...epLang })}
            />
          )}
          <p class="hint">
            {hint && <Icon name="down" />}
            {hint && <span>{hint}</span>}
            <span class="hold">{t("tvHintHold")}</span>
          </p>
        </section>
      </div>
      {hint && (
        <div class="tmore" onFocusIn={showScreen}>
          {backdrop && <img class="backdrop" src={backdrop} alt="" />}
          <header class="thead">
            <h2>{title.name}</h2>
            <span class="meta">{short}</span>
            <span class="grow" />
            <span class="meta">
              <Icon name="up" />
              {t("tvBackToPlay")}
            </span>
          </header>
          {people.length > 0 && (
            <section>
              <h2>{t("tvCast")}</h2>
              <div class="cards" data-focus-group>
                <div class="track">
                  {people.map((c) => (
                    <button
                      type="button"
                      key={c.id}
                      class="cast"
                      data-focusable
                      data-key={`cast/${c.id}`}
                      onClick={() => ctx.open({ at: "person", pe: c.id })}
                      aria-label={c.role ? `${c.name}, ${c.role}` : c.name}
                    >
                      <span class="ph">
                        {c.photo ? (
                          <img src={art(ctx.base, c.photo)} alt="" width={180} height={180} loading="lazy" />
                        ) : (
                          initials(c.name)
                        )}
                      </span>
                      <span class="nm">{c.name}</span>
                      {c.role && <span class="rl">{c.role}</span>}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          )}
          {like.length > 0 && (
            <section>
              <h2>{t("relatedTitle")}</h2>
              <div class="cards" data-focus-group>
                <div class="track">
                  {like.map((r) => (
                    <Card key={r.title.id} ctx={ctx} card={r.title} dataKey={`related/${r.title.id}`} />
                  ))}
                </div>
              </div>
            </section>
          )}
          {collection && <Box ctx={ctx} box={collection} />}
          <p class="notice">{[t("tmdbNotice"), title.imdbRating ? t("imdbNotice") : ""].filter(Boolean).join(" ")}</p>
        </div>
      )}
    </div>
  );
}

/** The season tabs: one row that slides like a row of cards, on the season shown while focus is elsewhere. */
function Seasons(p: {
  t: Ctx["t"];
  seasons: S["TitleScreen"]["seasons"];
  shown: number | null;
  /** Nothing plays: the page lands on the season shown. */
  primary: boolean;
  pick: (n: number) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = row.current as HTMLElement;
    const on = el.querySelector<HTMLElement>("[aria-pressed=true]");
    if (on && !el.contains(document.activeElement)) reveal(on);
  }, [p.shown, p.seasons.length]);
  return (
    <div
      class="tseasons"
      data-focus-group
      ref={row}
      onFocusOut={(e) => {
        // Focus walked along the tabs and left without a pick: the row shows the season on the page again.
        const el = e.currentTarget;
        const on = el.querySelector<HTMLElement>("[aria-pressed=true]");
        if (on && e.relatedTarget && !el.contains(e.relatedTarget as Node)) reveal(on);
      }}
    >
      <div class="track">
        {p.seasons.map((se) => {
          const on = p.shown === se.number;
          return (
            <button
              type="button"
              key={se.id}
              data-focusable
              data-key={`season/${se.number}`}
              data-primary={(on && p.primary) || undefined}
              aria-pressed={on}
              class={on ? "tvtab on" : "tvtab"}
              onClick={() => p.pick(se.number)}
            >
              {seasonTab(p.t, se)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Episode cards mounted on each side of the focused one: four show at a time, the rest is for a held key. */
const CARDS_AROUND = 8;
/** The rest of a long season is asked for when focus is this close to the end of what is here. */
const REST_AHEAD = 12;
/** An episode card's width and right margin (style.css `.card.wide`). */
const EPISODE_PITCH = 400 + 32;

/**
 * A season's episode track, on the title page and under the player's bar: only the cards around the focused one are
 * in the DOM (grid.ts, as Browse does), so a season of hundreds costs the same per key. The screen carries the first
 * episodes; the rest comes when focus nears their end, or at once when `start` is not among them.
 */
export function Episodes(p: {
  t: Ctx["t"];
  base: string;
  screens: Screens;
  screen: S["TitleScreen"];
  season: NonNullable<S["TitleScreen"]["season"]>;
  lang: string | null;
  /** The `data-key` of the card the row opens on; none or another control's: the first. */
  start?: string;
  /** The episode playing now (the player's row). */
  current?: string;
  class?: string;
  label?: string;
  /** A held OK opens an episode's options (the title page; the player's row plays at once), with its language picked. */
  hold?: { lang?: string };
  onPlay: (it: S["Item"]) => void;
}) {
  const { season } = p;
  const path = episodesPath(p.screen.title.id, season.number);
  const [, redraw] = useState(0);
  const [centre, setCentre] = useState(-1);
  const loading = useRef(false);
  const row = useRef<HTMLElement>(null);
  const long = season.total > season.items.length;
  const all = long ? p.screens.peek<{ items: S["Item"][]; played: typeof season.played }>(path) : undefined;
  const items = all ? all.items : season.items;
  const short = season.total > items.length;
  const rest = () => {
    if (loading.current) return;
    loading.current = true;
    p.screens.load(path).then(
      (r) => {
        loading.current = false;
        if (r.changed) redraw((n) => n + 1);
      },
      () => {
        loading.current = false; // asked again on the next focus
      },
    );
  };
  const from = items.findIndex((it) => `episode/${it.id}` === p.start);
  const far = long && from < 0 && !!p.start && p.start.indexOf("episode/") === 0;
  // Kept from an earlier visit, or the title screen answered anew: the marks may have changed.
  useEffect(() => {
    if (far || all) rest();
  }, [far, p.screen]);
  const opens = Math.max(0, from);
  // Until focus enters it, the row stands on the episode it opens on.
  useLayoutEffect(() => {
    const el = row.current as HTMLElement;
    const card = el.querySelector<HTMLElement>("[data-opens]");
    if (centre < 0 && card && !el.contains(document.activeElement)) reveal(card);
  }, [opens]);
  const at = centre >= 0 ? centre : opens;
  const win = gridWindow(items.length, at, 1, CARDS_AROUND);
  const spacer = (n: number) => n > 0 && <span class="spacer" style={{ width: `${n * EPISODE_PITCH}px` }} />;
  const played: Record<string, Played> = {};
  for (const x of (all || season).played) played[x.itemId] = x;
  return (
    <section class={`cards episodes ${p.class || ""}`} data-focus-group aria-label={p.label} ref={row}>
      <div class="track">
        {spacer(win.above)}
        {items.slice(win.from, win.to).map((it, j) => (
          <EpisodeCard
            key={it.id}
            t={p.t}
            base={p.base}
            it={it}
            next={p.screen.nextUp}
            lang={p.lang}
            played={played[it.id]}
            current={it.id === p.current}
            opens={win.from + j === opens}
            hold={p.hold}
            onFocus={() => {
              const i = win.from + j;
              if (short && i >= items.length - REST_AHEAD) rest();
              setCentre(recentre(at, i, 1));
            }}
            onPlay={() => p.onPlay(it)}
          />
        ))}
        {spacer(win.below)}
        {short && <p class="more">{p.t("tvMoreEpisodes", { n: season.total - items.length })}</p>}
      </div>
    </section>
  );
}

/** The title's collection as one box set (fanned posters, count and years, how much was watched). */
function Box({ ctx, box }: { ctx: Ctx; box: S["BoxSet"] }) {
  const lines = boxLines(ctx.t, box);
  return (
    <section>
      <h2>{ctx.t("titleCollection")}</h2>
      <div class="cards" data-focus-group>
        <div class="track">
          <button
            type="button"
            class="boxset"
            data-focusable
            data-key={`collection/${box.id}`}
            aria-label={[box.name, lines.meta, lines.watched].join(", ")}
            onClick={() => ctx.open({ at: "collection", co: box.id })}
          >
            <span class="fan podium">
              {box.posters.slice(0, 3).map((p, i) => (
                <img key={i} src={art(ctx.base, p)} alt="" width={156} height={234} loading="lazy" />
              ))}
            </span>
            <span class="name">{box.name}</span>
            <span class="meta">{lines.meta}</span>
            <span class="why">{lines.watched}</span>
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * "Auf meine Liste" / "Auf meiner Liste" on the title page; the state comes with the title screen (`onList`), so the
 * button paints with the page; the toggle is the watchlist route (W4.9).
 */
function MyListToggle({ ctx, ti, on: shown, primary }: { ctx: Ctx; ti: string; on: boolean; primary: boolean }) {
  // The person's own change, until the screen answers again.
  const [mine, setMine] = useState<boolean | null>(null);
  useEffect(() => setMine(null), [ti, shown]);
  const on = mine === null ? shown : mine;
  const toggle = () =>
    call(ctx.base, watchlistPath(ti), { token: ctx.token, method: on ? "DELETE" : "PUT" }).then(
      () => {
        setMine(!on);
        // The kept title screens (Back, Home's stage) carry `onList` too: read them again, so none paints the old label.
        void ctx.screens.reload(titlePath(ti));
      },
      () => undefined,
    );
  return (
    <button
      type="button"
      data-focusable
      data-key="mylist"
      data-ti={primary ? ti : undefined}
      data-primary={primary || undefined}
      onClick={toggle}
    >
      <Icon name={on ? "check" : "plus"} />
      {ctx.t(on ? "myListOn" : "myListAdd")}
    </button>
  );
}

/** The person's own request for this title, if any (status only; requesting is in the app). */
function RequestStatus({ ctx, subject }: { ctx: Ctx; subject: string | null }) {
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    if (!subject) return;
    let live = true;
    call<{ items: S["Request"][] }>(ctx.base, requestsPath, { token: ctx.token }).then(
      (p) => live && setLine(requestLine(ctx.t, p.items, subject)),
      () => {}, // no request flag, an older server: no line
    );
    return () => {
      live = false;
    };
  }, [subject, ctx.base, ctx.token]);
  return line ? <p class="request">{line}</p> : null;
}

/** An episode's 16:9 card: the title page's episode track and the player's episode row (TV-2). */
function EpisodeCard(p: {
  t: (key: Key, vars?: Record<string, string | number>) => string;
  base: string;
  it: S["Item"];
  next: S["NextUp"] | null;
  lang: string | null;
  played?: Played;
  /** The episode playing now (the player's row): marked, and where the row's focus lands. */
  current?: boolean;
  /** The card the row opens on (rowKey). */
  opens: boolean;
  hold?: { lang?: string };
  onFocus: () => void;
  onPlay: () => void;
}) {
  const { t, it } = p;
  const at = episodeAt(it, p.next, p.played);
  const prog = at ? progress(at.positionMs, at.durationMs) : 0;
  const name = episodeName(t, it);
  const line = p.current ? t("playerEpisodeNow") : episodeLine(t, it, p.next, p.lang, p.played);
  return (
    <button
      type="button"
      data-focusable
      data-key={`episode/${it.id}`}
      data-current={p.current || undefined}
      data-opens={p.opens || undefined}
      data-ti={p.hold && it.titleId}
      data-it={p.hold && it.id}
      data-season={p.hold && it.season}
      data-lang={p.hold && p.hold.lang}
      class={it.available ? "card wide" : "card wide missing"}
      aria-label={[name, line].filter(Boolean).join(", ")}
      aria-current={p.current || undefined}
      onFocus={p.onFocus}
      onClick={() => it.available && p.onPlay()}
    >
      <span class="art">
        {it.still ? (
          <img src={art(p.base, it.still)} alt="" width={400} height={225} loading="lazy" decoding="async" />
        ) : (
          // No still: the quiet frame with the film glyph; the name is printed once, below (TV rules).
          <span class="noposter noart" aria-hidden="true">
            <Icon name="film" size={40} />
          </span>
        )}
        {prog > 0 && (
          <span class="prog">
            <span class="fill" style={{ width: `${Math.round(prog * 100)}%` }} />
          </span>
        )}
      </span>
      <span class="name">{name}</span>
      <span class="meta">{line}</span>
    </button>
  );
}
