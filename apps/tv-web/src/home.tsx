// TV Home (boards TvHome, TvHomeRows, TvHomeGenre, TvHomeBox; README "TV rules", "Home rhythm"): the stage in the
// upper half always describes what has focus (a title, a genre tile, a box set), the rows below it. The focused row's
// cards sit on one fixed line (LINE); rows above it leave the screen, rows below wait under it; each row remembers its
// card (data-focus-group). The rows move with one transform, never by scrolling. ES2019 only.
import { genreKind, homeEmpty, panelKind } from "@catodi/client/home";
import { genreCover, rectOf, reveal } from "@catodi/ui-tv";
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useState } from "preact/hooks";
import type { S } from "./api.ts";
import {
  arrivalsText,
  boxLines,
  boxStage,
  complete,
  continueRow,
  dayGroups,
  genreDetail,
  genreStage,
  homePicks,
  landingStage,
  progressPct,
  STAGE_REST_MS,
  type Stage,
  titleStage,
  tvSections,
  upStage,
} from "./home.ts";
import "./home.css";
import { Card, type Ctx, Failed, Landing, Skeleton, useScreen } from "./library.tsx";
import { art, discoverPath, homePath, titlePath } from "./screens.ts";

/** How often home asks for news while it is shown (spec: the C1 polls with its ETag; no SSE on TVs). */
const POLL_MS = 60_000;
/** Home rows and cards a row in the first frame: what the screen shows under the stage. */
const FIRST_ROWS = 2;
const FIRST_CARDS = 8;
/** The focused row's cards start here, on every row (TV rules: the focused row sits at a fixed line). */
export const LINE = 640;

/** One row of Home: the section head it opens (if any), its own head, and its body (`cut` trims the first frame). */
type HomeRow = {
  id: string;
  sect?: string;
  head?: string;
  /** In the first frame whatever the row budget (Continue watching and the arrivals). */
  always?: boolean;
  body: (cut: <X>(xs: X[]) => X[]) => JSX.Element;
};

/**
 * Home's rows, each its own shape, in the app's order (tvSections: Continue watching, the profile's rows as
 * `home.rows` lists them, Für heute Abend and the top 10 among them, Entdecken), with the day's picks ahead of recently added. Continue opens
 * "Für dich", recently added "Neu in der Mediathek", the top 10 and the genre panels "Entdecken" (genre tiles are a
 * profile row of their own, as in the app), the box sets "Sammlungen". No spotlight: the stage does it.
 */
function homeRows(
  ctx: Ctx,
  home: S["HomeScreen"],
  upNext: S["ContinueCard"][],
  trending: S["DiscoverCard"][],
  setStage: (s: Stage) => void,
): HomeRow[] {
  const { t } = ctx;
  const picks = homePicks(home);
  // The picks and tonight are heroes: their card's stage gets the backdrop and the kicker at once.
  const heroes = home.tonight ? home.hero.concat(home.tonight) : home.hero;
  const onCard = (c: S["Card"]) => () => setStage(titleStage(t, c, heroes, home.landing));
  const card = (key: string, primary: boolean) => (c: S["Card"], i: number) => (
    <Card key={c.id} ctx={ctx} card={c} dataKey={`${key}/${c.id}`} primary={primary && i === 0} onFocus={onCard(c)} />
  );
  const cards =
    (key: string, xs: S["Card"][], primary = false) =>
    (cut: <X>(xs: X[]) => X[]) => (
      <div class="cards" data-focus-group>
        <div class="track">{cut(xs).map(card(key, primary))}</div>
      </div>
    );
  const genreOpen = (g: S["GenreTile"] | S["GenrePanel"]) => () =>
    ctx.open({ at: "browse", kind: "cards" in g ? panelKind(g) : genreKind(g.id), genre: g.id });
  const section = (k: ReturnType<typeof tvSections>[number]): HomeRow[] => {
    if (k === "continue")
      return upNext.length
        ? [
            {
              id: "up",
              sect: t("homeForYou"),
              head: t("rowContinue"),
              always: true,
              body: (cut) => (
                <div class="cards" data-focus-group>
                  <div class="track">
                    {cut(upNext).map((n, i) => (
                      <UpCard
                        key={n.item.id}
                        ctx={ctx}
                        n={n}
                        primary={i === 0}
                        onFocus={() => setStage(upStage(t, n, home.hero))}
                      />
                    ))}
                  </div>
                </div>
              ),
            },
          ]
        : [];
    if (k === "picks")
      return picks.length
        ? [{ id: "picks", head: t("heroLabel"), always: true, body: cards("pick", picks, upNext.length === 0) }]
        : [];
    if (k === "arrivals")
      return home.arrivals.length
        ? [
            {
              id: "arrivals",
              always: true,
              body: () => (
                <div class="cards" data-focus-group>
                  <div class="track">
                    <div class="arrivals">
                      <span class="stack" aria-hidden="true">
                        {home.arrivals
                          .slice(0, 3)
                          .map((c) =>
                            c.poster ? (
                              <img key={c.id} src={art(ctx.base, c.poster)} alt="" width={64} height={96} />
                            ) : null,
                          )}
                      </span>
                      <span class="text">
                        <span class="name">{t("homeArrivals")}</span>
                        <span class="meta">
                          {arrivalsText(
                            t,
                            home.arrivals.map((c) => c.name),
                          )}
                        </span>
                      </span>
                      <span class="picks">
                        {home.arrivals.slice(0, 3).map((c) => (
                          <button
                            type="button"
                            key={c.id}
                            data-focusable
                            data-key={`arrived/${c.id}`}
                            onFocus={onCard(c)}
                            onClick={() => ctx.open({ at: "title", ti: c.id })}
                          >
                            {c.name}
                          </button>
                        ))}
                      </span>
                    </div>
                  </div>
                </div>
              ),
            },
          ]
        : [];
    if (k === "recent")
      return home.recent.length
        ? [
            {
              id: "recent",
              sect: t("homeNewInLibrary"),
              head: t("rowRecent"),
              body: (cut) => {
                let n = 0;
                const primary = upNext.length === 0 && picks.length === 0;
                return (
                  <div class="cards" data-focus-group>
                    <div class="track">
                      {dayGroups(cut(home.recent), Date.now()).map((g) => [
                        <div key={g.key} class="daymark" aria-hidden="true">
                          <span>{t(g.key)}</span>
                        </div>,
                        g.cards.map((c) => card("recent", primary)(c, n++)),
                      ])}
                    </div>
                  </div>
                );
              },
            },
          ]
        : [];
    if (k === "because")
      return home.because
        ? [
            {
              id: "because",
              head: t("homeBecause", { name: home.because.of.name }),
              body: cards("because", home.because.cards),
            },
          ]
        : [];
    if (k === "trending")
      return trending.length
        ? [
            {
              id: "trending",
              head: t("homeTrending"),
              body: (cut) => (
                <div class="cards" data-focus-group>
                  <div class="track">
                    {cut(trending).map((e) => (
                      <TrendCard key={e.subject} ctx={ctx} e={e} setStage={setStage} />
                    ))}
                  </div>
                </div>
              ),
            },
          ]
        : [];
    if (k === "genres")
      return home.genres.length
        ? [
            {
              id: "genres",
              head: t("homeGenres"),
              body: (cut) => (
                <div class="cards" data-focus-group>
                  <div class="track">
                    {cut(home.genres).map((g) => {
                      const count = t("collectionTitles", { n: g.titles });
                      return (
                        <button
                          type="button"
                          key={g.id}
                          class={`genre ${genreCover(g.id)}`}
                          data-focusable
                          data-key={`tile/${g.id}`}
                          aria-label={`${g.name}, ${count}`}
                          onFocus={() => setStage(genreStage(t, g, ctx.lang))}
                          onClick={genreOpen(g)}
                        >
                          {g.poster && <img class="peek" src={art(ctx.base, g.poster)} alt="" />}
                          <span class="gn">{g.name}</span>
                          <span class="gc">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ),
            },
          ]
        : [];
    if (k === "tonight")
      return home.tonight ? [{ id: "tonight", head: t("homeTonight"), body: cards("tonight", [home.tonight]) }] : [];
    if (k === "collections")
      return home.collections.length
        ? [
            {
              id: "collections",
              sect: t("collectionsTitle"),
              body: (cut) => (
                <div class="cards" data-focus-group>
                  <div class="track">
                    {cut(home.collections).map((b) => {
                      const lines = boxLines(t, b);
                      return (
                        <button
                          type="button"
                          key={b.id}
                          class="boxset"
                          data-focusable
                          data-key={`box/${b.id}`}
                          aria-label={[b.name, lines.meta, lines.watched].join(", ")}
                          onFocus={() => setStage(boxStage(t, b))}
                          onClick={() => ctx.open({ at: "collection", co: b.id })}
                        >
                          <span class="fan podium" aria-hidden="true">
                            {b.posters.map((p) =>
                              p ? <img key={p.url} src={art(ctx.base, p)} alt="" width={156} height={234} /> : null,
                            )}
                          </span>
                          <span class="name">{b.name}</span>
                          <span class="meta">{lines.meta}</span>
                          <span class="why">{lines.watched}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ),
            },
          ]
        : [];
    if (k === "top")
      return home.top.length
        ? [
            {
              id: "top",
              head: t(`homeTop.${(home.topMode && home.topMode.mode) || "all"}`, {
                year: (home.topMode && home.topMode.year) || "",
              }),
              body: (cut) => (
                <div class="cards" data-focus-group>
                  <div class="track">
                    {cut(home.top).map((c, i) => (
                      <div key={c.id} class="rank">
                        <span class="n" aria-hidden="true">
                          {i + 1}
                        </span>
                        {card("top", false)(c, i)}
                      </div>
                    ))}
                  </div>
                </div>
              ),
            },
          ]
        : [];
    // Entdecken: the genre panels, each leading its row.
    const rows: HomeRow[] = [];
    for (const g of home.genrePanels) {
      const detail = genreDetail(t, g);
      rows.push({
        id: `genre:${g.id}`,
        head: g.name,
        body: (cut) => (
          <div class="cards" data-focus-group>
            <div class="track">
              <button
                type="button"
                class={`gpanel ${genreCover(g.id)}`}
                data-focusable
                data-key={`panel/${g.id}`}
                onFocus={() => setStage(genreStage(t, g, ctx.lang))}
                onClick={genreOpen(g)}
              >
                <span>
                  <span class="over">{t("browseGenre")}</span>
                  <span class="gn">{g.name}</span>
                </span>
                <span class="gc">
                  {detail}
                  <br />
                  {t("homeSeeAll")}
                </span>
              </button>
              {cut(g.cards).map(card(`genre:${g.id}`, false))}
            </div>
          </div>
        ),
      });
    }
    if (rows[0]) rows[0].sect = t("homeDiscover");
    return rows;
  };
  return tvSections(home).reduce((all: HomeRow[], k) => all.concat(section(k)), []);
}

/**
 * Home: the stage, then the rows (homeRows) in a box under it. Lands on the first continue card, else the first new
 * title. A card's own screen route fills its stage once focus rests on it (complete): a title's backdrop, a genre's
 * newest posters, a box set's next title; the route is then in the screen cache, so OK opens that screen at once.
 */
export function Home({ ctx, landKey, nonce }: { ctx: Ctx; landKey?: string; nonce?: number }) {
  const { t } = ctx;
  const s = useScreen<S["HomeScreen"]>(ctx.screens, homePath(ctx.lang), POLL_MS, nonce);
  const [stage, setStage] = useState<Stage | undefined>(undefined);
  // W7.6, for the C1: the first frame gets Continue watching, the arrivals and FIRST_ROWS rows of FIRST_CARDS (what
  // the screen shows under the stage); the rest mounts right after it. The rows are one memoised tree, so a focus
  // that only moves the stage re-renders the stage, not 120 cards.
  const [full, setFull] = useState(false);
  const home = s.body;
  // Trending (a profile row, off by default) is a row of Discover, as in the app; asked only when it is on.
  const [trending, setTrending] = useState<S["DiscoverCard"][]>([]);
  const wantsTrending = !!home && home.rows.indexOf("trending") >= 0;
  useEffect(() => {
    if (!wantsTrending) return setTrending([]);
    let live = true;
    ctx.screens.load<S["DiscoverScreen"]>(discoverPath).then(
      (r) => {
        const row = r.body.rows.filter((x) => x.key === "trending")[0];
        if (live) setTrending(row ? row.items : []);
      },
      () => undefined, // no row then
    );
    return () => {
      live = false;
    };
  }, [wantsTrending]);
  // The language toggles sit in the menu (TvHome), never in the rows where focus could cut them.
  useEffect(() => ctx.setChips(home ? home.chips : undefined), [home]);
  useEffect(() => {
    if (!home || full) return;
    let id = 0;
    const raf = requestAnimationFrame(() => {
      id = window.setTimeout(() => setFull(true), 0);
    });
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(id);
    };
  }, [home, full]);
  const rows = useMemo(() => {
    if (!home) return <Skeleton t={t} kind="rows" />;
    const cut = <X,>(xs: X[]) => (full ? xs : xs.slice(0, FIRST_CARDS));
    const all = homeRows(ctx, home, continueRow(home), trending, setStage);
    let others = 0;
    const shown = all.filter((r) => full || r.always || others++ < FIRST_ROWS);
    return (
      <div class="rows">
        <div class="rail">
          {homeEmpty(home) && (
            <div class="empty">
              <h2>{t("homeWelcome", { name: ctx.who })}</h2>
              <p class="meta">
                {t(home.chips.selected.length < home.chips.langs.length ? "homeEmptyChips" : "homeEmpty")}
              </p>
            </div>
          )}
          {shown.map((row) => (
            <section key={row.id} class={row.head ? "row" : "row nohead"}>
              {row.sect && <h2 class="secthead">{row.sect}</h2>}
              {row.head && <h3>{row.head}</h3>}
              {row.body(cut)}
            </section>
          ))}
        </div>
      </div>
    );
  }, [home, full, trending, ctx, t]);
  // The rows box places its rail for the focused element (place).
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      const box = (e.target as Element).closest(".tvhome .rows");
      if (box) place(box as HTMLElement, e.target as HTMLElement);
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, []);
  // New data can sort a row anew around the focused card (Continue watching after a play): the row and the rail follow
  // it, or it would sit off screen.
  useLayoutEffect(() => {
    const el = document.activeElement as HTMLElement | null;
    const box = el && (el.closest(".tvhome .rows") as HTMLElement | null);
    if (!el || !box) return;
    reveal(el);
    place(box, el);
  }, [rows]);
  const load = stage ? stage.load : undefined;
  useEffect(() => {
    if (!load) return;
    const fill = (b: unknown) => setStage((st) => (st && st.load === load ? complete(t, st, b) : st));
    const kept = ctx.screens.peek(load);
    if (kept) return fill(kept);
    const timer = setTimeout(
      () =>
        ctx.screens.load(load).then(
          (r) => fill(r.body),
          () => undefined, // nothing more then; the stage keeps its text
        ),
      STAGE_REST_MS,
    );
    return () => clearTimeout(timer);
  }, [load]);
  if (s.failed) return <Failed ctx={ctx} retry={s.retry} error={s.failed} />;
  if (!home) return <Skeleton t={t} kind="rows" />;
  // Before focus lands, the stage is already the landing card's (landingStage): the first paint never shows a hero
  // that focus replaces a frame later.
  const shown = stage || landingStage(t, home);
  return (
    <div class="tvhome">
      {/* Back onto a card waits for every row. */}
      <Landing ready={full || !landKey} landKey={landKey} />
      {shown && <StageView ctx={ctx} stage={shown} />}
      {rows}
    </div>
  );
}

/** The stage (TvHome, TvHomeGenre, TvHomeBox) and the hint for OK and ▶︎ at the line of the focused row's head. */
function StageView({ ctx, stage }: { ctx: Ctx; stage: Stage }) {
  const { t } = ctx;
  const posters = stage.posters || [];
  const next = stage.next;
  const wash = stage.kind === "genre" && stage.cover ? `var(--${stage.cover})` : "";
  return (
    <section class={stage.kind ? `hero ${stage.kind}` : "hero"}>
      {wash && (
        <div
          class="wash"
          aria-hidden="true"
          style={{ background: `radial-gradient(ellipse 70% 80% at 20% 20%, ${wash}, rgba(11, 9, 8, 0) 70%)` }}
        />
      )}
      {/* Keyed by its picture: a new title's backdrop never shows the last one's while it loads. */}
      {stage.image && <img key={stage.image.url} class="backdrop" src={art(ctx.base, stage.image)} alt="" />}
      {posters.length > 0 && (
        <div class="fanned podium" aria-hidden="true">
          {posters.map((pic) => (
            <img key={pic.url} src={art(ctx.base, pic)} alt="" width={220} height={330} />
          ))}
        </div>
      )}
      <div class="scrim">
        {stage.over && <p class="over">{stage.over}</p>}
        <h2>{stage.name}</h2>
        {stage.facts && <p class="facts">{stage.facts}</p>}
        {stage.overview && <p class="ov">{stage.overview}</p>}
        {stage.more && <p class="ov">{stage.more}</p>}
        {/* A box set always holds the slot (hidden until its next title loads, or when all are watched), so the
            title above never jumps; other stages have none. */}
        {stage.kind === "box" && (
          <div class={next ? "boxnext" : "boxnext off"} aria-hidden={next ? undefined : "true"}>
            {next && next.poster ? <img src={art(ctx.base, next.poster)} alt="" width={60} height={90} /> : <span />}
            <span>
              <span class="nl">{t("tvUpNext")}</span>
              <span class="nn">{next ? next.name : ""}</span>
            </span>
          </div>
        )}
      </div>
      <p class="hint">
        {t(
          stage.kind === "genre"
            ? "tvHintGenre"
            : stage.kind === "box"
              ? "tvHintBox"
              : stage.up
                ? "tvHintResume"
                : "tvHintCard",
        )}
      </p>
    </section>
  );
}

/**
 * Puts the focused element's row on the line: its cards' top at LINE, by moving the rail (one transform, 180 ms).
 * Rows above it are marked `past` and fade out, so nothing of them shows between the stage and the row; focus() may
 * have scrolled the box to reach a card under the clip, which the transform replaces.
 */
function place(box: HTMLElement, el: HTMLElement) {
  const row = el.closest(".row") as HTMLElement | null;
  const rail = box.firstElementChild as HTMLElement | null;
  const cards = row ? (row.querySelector(".cards") as HTMLElement | null) : null;
  if (!row || !rail || !cards) return;
  box.scrollTop = 0;
  const pad = parseFloat(getComputedStyle(cards).paddingTop) || 0;
  const y = LINE - rectOf(box).top - (row.offsetTop + cards.offsetTop + pad);
  // The first placement (landing) is not a move: it goes on without the transition, so the first frame has the row
  // on its line instead of sliding there.
  const first = !rail.style.transform;
  if (first) rail.style.transition = "none";
  rail.style.transform = `translateY(${Math.round(y)}px)`;
  if (first) {
    void rail.offsetHeight;
    rail.style.transition = "";
  }
  let past = true;
  for (let r = rail.firstElementChild; r; r = r.nextElementSibling) {
    if (r === row) past = false;
    r.classList.toggle("past", past);
  }
}

/**
 * A continue card (PosterCard wide): the server's 16:9 art (a poster standing inside the frame when the title has no
 * backdrop or still, `nobd`) with the amber progress, the title once below and what is next or left.
 */
function UpCard(props: { ctx: Ctx; n: S["ContinueCard"]; primary: boolean; onFocus: () => void }) {
  const { ctx, n } = props;
  const pct = progressPct(n);
  const line = upStage(ctx.t, n, []);
  const meta = [line.over, line.facts].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      class="card wide"
      data-focusable
      data-key={`up/${n.item.id}`}
      data-ti={n.item.titleId}
      data-it={n.item.id}
      data-season={n.item.season === null ? undefined : n.item.season}
      data-primary={props.primary || undefined}
      aria-label={[n.titleName, meta].filter(Boolean).join(", ")}
      onFocus={props.onFocus}
      onClick={() => ctx.play(n.item.id, n.item.titleId, n.item.season)}
    >
      <span class={n.nobd ? "art nobd" : "art"}>
        {n.art && n.nobd ? (
          <img class="inposter" src={art(ctx.base, n.art)} alt="" width={123} height={173} decoding="async" />
        ) : n.art ? (
          <img src={art(ctx.base, n.art)} alt="" width={400} height={225} loading="lazy" decoding="async" />
        ) : null}
        {pct > 0 && (
          <span class="prog">
            <i style={{ width: `${pct}%` }} />
          </span>
        )}
      </span>
      <span class="name">{n.titleName}</span>
      {meta && <span class="meta">{meta}</span>}
    </button>
  );
}

/**
 * A trending entry (the app's TrendingRow): one in the library opens its title (OK, ▶︎ and the options as any card);
 * one it lacks only shows, and its stage says to ask for it in the app (requests happen there).
 */
function TrendCard({ ctx, e, setStage }: { ctx: Ctx; e: S["DiscoverCard"]; setStage: (s: Stage) => void }) {
  const { t } = ctx;
  const ti = e.titleId;
  const src = e.poster ? art(ctx.base, e.poster) : e.posterUrl;
  const meta = [e.year === null ? "" : String(e.year), ti ? t("newInLibrary") : ""].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      class="card"
      data-focusable
      data-key={`trend/${e.subject}`}
      data-ti={ti || undefined}
      aria-label={[e.name, meta].filter(Boolean).join(", ")}
      onFocus={() =>
        setStage({
          image: null,
          over: t("homeTrending"),
          name: e.name,
          facts: meta,
          overview: ti ? null : t("tvTrendingMissing"),
          load: ti ? titlePath(ti) : undefined,
        })
      }
      onClick={() => ti && ctx.open({ at: "title", ti })}
    >
      <span class={src ? "art poster" : "art poster noart"}>
        {src ? <img src={src} alt="" width={240} height={360} loading="lazy" decoding="async" /> : null}
      </span>
      <span class="name">{e.name}</span>
      {meta && <span class="meta">{meta}</span>}
    </button>
  );
}
