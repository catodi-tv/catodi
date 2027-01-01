// The TV library grids (boards TvBrowse, TvMyList, TvCollections, TvCollection): Filme/Serien with the genre rail
// (genre-colour dots, counts, "Sortieren" in a panel) beside a five-wide poster grid, My list, the collections as box
// sets and one collection on its backdrop. Every poster in a grid has one art size (library.css), so rows never go
// ragged. OK opens, ▶︎ plays, long OK opens a card's options (options.tsx). ES2019 only.
import { queueAfter } from "@catodi/client/playback";
import { focus, genreCover, keyDir, rectOf } from "@catodi/ui-tv";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { S } from "./api.ts";
import { cachedPages, gridWindow, ROWS_AROUND, railCaption, recentre, yearSpan } from "./grid.ts";
import { boxLines } from "./home.ts";
import { Card, type Ctx, Failed, Landing, NoArt, Skeleton, useScreen, type View } from "./library.tsx";
import "./library.css";
import { playTitle } from "./options.tsx";
import { Panel, PanelRow } from "./panel.tsx";
import { art, collectionPath, collectionsPath, entriesPath, listsPath, query } from "./screens.ts";

type Sort = "added" | "name" | "year";
const SORTS: [Sort, "sortAdded" | "sortName" | "sortYear"][] = [
  ["added", "sortAdded"],
  ["name", "sortName"],
  ["year", "sortYear"],
];
/** Browse asks for the next page when focus is this close to the end. */
const PAGE_AHEAD = 12;
/** A browse card's width and right margin (library.css `.lgrid .card`): five fit beside the rail. */
const CARD_PITCH = 226 + 34;

export const browseAt = (p: { kind: S["TitleKind"]; lang?: string; genre?: string; sort?: Sort; cursor?: string }) =>
  `/api/v1/screens/browse${query({ kind: p.kind, lang: p.lang, genre: p.genre, sort: p.sort, cursor: p.cursor })}`;

/** Left from a card in the grid's first column lands on the marked genre, not the rail item that happens to be nearest. */
const toRail = (e: KeyboardEvent) => {
  const g = e.currentTarget as HTMLElement;
  const at = document.activeElement as HTMLElement;
  if (keyDir(e.keyCode) !== "left" || rectOf(at).left - rectOf(g).left > CARD_PITCH / 2) return;
  const on = document.querySelector<HTMLElement>(".rail .railitem.on");
  if (!on) return;
  e.preventDefault();
  e.stopPropagation();
  focus(on);
};

export function Browse(props: {
  ctx: Ctx;
  view: Extract<View, { at: "browse" }>;
  landKey?: string;
  set: (v: Extract<View, { at: "browse" }>) => void;
}) {
  const { ctx, view } = props;
  const { t } = ctx;
  const q = { kind: view.kind, lang: ctx.lang, genre: view.genre, sort: view.sort };
  const first = browseAt(q);
  const s = useScreen<S["BrowseScreen"]>(ctx.screens, first);
  useEffect(() => ctx.setChips(s.body ? s.body.chips : undefined), [s.body]);
  const [sorting, setSorting] = useState(false);
  // Pages after the first, for this first page only.
  const [more, setMore] = useState<{ of: string; items: S["Card"][]; next: string | null }>({
    of: "",
    items: [],
    next: null,
  });
  const loading = useRef("");
  // OK on a genre moves focus to the grid's first card once that genre's page is in (board TvBrowse: the genre stays
  // marked in the rail, the focus is on the posters; Left from the first column goes back to the marked genre).
  const toGrid = useRef("");
  useEffect(() => {
    if (toGrid.current !== first || !ctx.screens.peek(first)) return;
    toGrid.current = "";
    const card = grid.current && grid.current.querySelector<HTMLElement>("[data-focusable]");
    if (card) focus(card);
  });
  // The grid's window (grid.ts): cards a row and a row's height, measured from what is mounted, and the card it
  // centres on (-1: the card Back lands on, else the first).
  const grid = useRef<HTMLDivElement>(null);
  const [perRow, setPerRow] = useState(5);
  const rowH = useRef(470);
  const [centre, setCentre] = useState({ of: "", i: -1 });
  const wanted = useRef(-1);
  useLayoutEffect(() => {
    const g = grid.current;
    if (!g) return;
    const per = Math.max(1, Math.floor((g.clientWidth + 34) / CARD_PITCH));
    if (per !== perRow) return setPerRow(per);
    const cards = g.querySelectorAll<HTMLElement>(".card");
    const a = cards[0];
    const b = cards[cards.length - 1];
    const rows = Math.ceil(cards.length / per);
    // Every card has the same height now (one art size, name and meta clamped), so this is exact.
    if (a && b && rows > 1) rowH.current = (b.offsetTop - a.offsetTop) / (rows - 1);
  });
  if (s.failed) return <Failed ctx={ctx} retry={s.retry} error={s.failed} />;
  const page = s.body;
  if (!page) return <Skeleton t={t} kind="grid" />;
  const extra =
    more.of === first
      ? more
      : {
          of: first,
          ...cachedPages(page.nextCursor, (cursor) => ctx.screens.peek<S["BrowseScreen"]>(browseAt({ ...q, cursor }))),
        };
  const items = page.items.concat(extra.items);
  const at =
    centre.of === first && centre.i >= 0
      ? centre.i
      : Math.max(
          0,
          items.findIndex((c) => `browse/${c.id}` === props.landKey),
        );
  const win = gridWindow(items.length, at, perRow);
  const spacer = (rows: number) =>
    rows > 0 && <div class="spacer" style={{ height: `${Math.round(rows * rowH.current)}px` }} />;
  // The next page, once per cursor. A focus can run a handler of the render before (the setState from the last
  // focus has not rendered yet, which a slow CPU makes likely): the ref and the updater keep that from loading twice
  // or dropping the page that just came.
  const ahead = (i: number) => {
    const cursor = extra.next;
    if (i < items.length - PAGE_AHEAD || !cursor || loading.current === `${first}@${cursor}`) return;
    loading.current = `${first}@${cursor}`;
    ctx.screens.load<S["BrowseScreen"]>(browseAt({ ...q, cursor })).then(
      (r) =>
        setMore((m) => {
          const base = m.of === first ? m : extra;
          return base.next === cursor
            ? { of: first, items: base.items.concat(r.body.items), next: r.body.nextCursor }
            : m;
        }),
      () => {
        loading.current = "";
      },
    );
  };
  const follow = (i: number) => {
    ahead(i);
    const next = recentre(at, i, perRow);
    if (next === at) return;
    // The window moves after the key's frame (TV-5): mounting two rows of posters cost the C1 ~100 ms that the focus
    // ring no longer waits for. At the window's edge it moves at once, or the next Down would find no card.
    const late = wanted.current >= 0;
    wanted.current = next;
    if (Math.abs(Math.floor(i / perRow) - Math.floor(at / perRow)) >= ROWS_AROUND) {
      wanted.current = -1;
      return setCentre({ of: first, i: next });
    }
    if (late) return;
    requestAnimationFrame(() =>
      setTimeout(() => {
        if (wanted.current >= 0) setCentre({ of: first, i: wanted.current });
        wanted.current = -1;
      }, 0),
    );
  };
  const sort = view.sort || "added";
  const sortName = t(sort === "name" ? "sortName" : sort === "year" ? "sortYear" : "sortAdded");
  const genres: { id: string; name: string; titles?: number }[] = [
    { id: "", name: t("tvAllGenres"), titles: page.total },
  ].concat(page.genres);
  return (
    <div class="browse">
      <Landing ready landKey={props.landKey} />
      <aside class="rail" aria-label={t("browseGenre")} data-focus-side>
        <h1 class="tv-title">{t(view.kind === "movie" ? "tvMovies" : "tvSeries")}</h1>
        <p class="cap">{railCaption(t, page, view.genre)}</p>
        <div class="railbox" data-focus-group>
          <button
            type="button"
            class="railitem sort"
            data-focusable
            data-key="browse/sort"
            onClick={() => setSorting(true)}
          >
            {t("tvSortBy", { sort: sortName })}
          </button>
          {genres.map((g) => {
            const on = (view.genre || "") === g.id;
            return (
              <button
                type="button"
                key={g.id}
                class={on ? "railitem on" : "railitem"}
                data-focusable
                data-key={`genre/${g.id}`}
                aria-pressed={on}
                onClick={() => {
                  const next = { ...view, genre: g.id || undefined };
                  toGrid.current = browseAt({ kind: next.kind, lang: ctx.lang, genre: next.genre, sort: next.sort });
                  props.set(next);
                }}
              >
                <span class={g.id ? `dot ${genreCover(g.id)}` : "dot all"} aria-hidden="true" />
                <span class="gname">{g.name}</span>
                {typeof g.titles === "number" && <span class="n">{g.titles}</span>}
              </button>
            );
          })}
        </div>
      </aside>
      {items.length === 0 && <p class="lempty">{t("tvNothing")}</p>}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the remote's Left back to the marked genre, not a control */}
      <div class="lgrid" data-focus-group data-focus-side ref={grid} onKeyDown={toRail}>
        {spacer(win.above)}
        {items.slice(win.from, win.to).map((c, j) => {
          const i = win.from + j;
          return (
            <Card
              key={c.id}
              ctx={ctx}
              card={c}
              dataKey={`browse/${c.id}`}
              primary={i === 0}
              onFocus={() => follow(i)}
            />
          );
        })}
        {spacer(win.below)}
      </div>
      {sorting && (
        <Panel
          label={t("browseSort")}
          close={() => setSorting(false)}
          head={<span class="ptitle">{t("browseSort")}</span>}
        >
          {SORTS.map(([id, key]) => (
            <PanelRow
              key={id}
              name={t(key)}
              on={id === sort}
              primary={id === sort}
              dataKey={`sort/${id}`}
              onClick={() => {
                setSorting(false);
                props.set({ ...view, sort: id === "added" ? undefined : id });
              }}
            />
          ))}
        </Panel>
      )}
    </div>
  );
}

/** My list (board TvMyList): the watchlist as posters; titles not in the library yet are one plain line below. */
export function MyList({ ctx, landKey, nonce }: { ctx: Ctx; landKey?: string; nonce: number }) {
  const lists = useScreen<{ items: S["List"][] }>(ctx.screens, listsPath);
  if (lists.failed) return <Failed ctx={ctx} retry={lists.retry} error={lists.failed} />;
  if (!lists.body) return <Skeleton t={ctx.t} kind="grid" />;
  const watchlist = lists.body.items.filter((l) => l.kind === "watchlist")[0];
  if (!watchlist) return null;
  return <Entries ctx={ctx} ls={watchlist.id} landKey={landKey} nonce={nonce} />;
}

function Entries({ ctx, ls, landKey, nonce }: { ctx: Ctx; ls: string; landKey?: string; nonce: number }) {
  const s = useScreen<{ items: S["ListEntry"][] }>(ctx.screens, entriesPath(ls), undefined, nonce);
  if (s.failed) return <Failed ctx={ctx} retry={s.retry} error={s.failed} />;
  if (!s.body) return <Skeleton t={ctx.t} kind="grid" />;
  const cards = s.body.items.filter((e) => e.card).map((e) => e.card as S["Card"]);
  const wanted = s.body.items.filter((e) => e.wanted);
  return (
    <div class="lpage">
      <Landing ready landKey={landKey} />
      <h1 class="tv-title">{ctx.t("tvMyList")}</h1>
      <p class="cap">{s.body.items.length > 0 ? ctx.t("collectionTitles", { n: cards.length }) : ctx.t("listEmpty")}</p>
      <div class="lgrid wide" data-focus-group>
        {cards.map((c, i) => (
          <Card key={c.id} ctx={ctx} card={c} dataKey={`mylist/${c.id}`} primary={i === 0} />
        ))}
      </div>
      {wanted.length > 0 && (
        <p class="wanted">
          {ctx.t("listWanted")}: {wanted.map((e) => (e.wanted as { name: string }).name).join(", ")}
        </p>
      )}
    </div>
  );
}

/** Sammlungen (board TvCollections): every collection as a box set, four a row. */
export function Collections({ ctx, landKey }: { ctx: Ctx; landKey?: string }) {
  const { t } = ctx;
  const s = useScreen<{ items: S["Collection"][] }>(ctx.screens, collectionsPath);
  if (s.failed) return <Failed ctx={ctx} retry={s.retry} error={s.failed} />;
  if (!s.body) return <Skeleton t={t} kind="grid" />;
  const items = s.body.items;
  return (
    <div class="lpage">
      <Landing ready landKey={landKey} />
      <h1 class="tv-title">{t("tvCollections")}</h1>
      <p class="cap">{items.length ? t("tvCollectionsCount", { n: items.length }) : t("collectionsNone")}</p>
      <div class="lgrid boxes" data-focus-group>
        {items.map((c, i) => {
          // Everything a box set shows comes with the collection itself (no other screen's cache, W14.9).
          const lines = boxLines(t, c);
          const posters = c.posters.filter((p): p is NonNullable<S["Image"]> => !!p);
          return (
            <button
              type="button"
              key={c.id}
              class="boxset"
              data-focusable
              data-key={`collection/${c.id}`}
              data-primary={i === 0 || undefined}
              aria-label={[c.name, lines.meta, lines.watched].filter(Boolean).join(", ")}
              onClick={() => ctx.open({ at: "collection", co: c.id })}
            >
              <span class="fan podium" aria-hidden="true">
                {posters.length === 0 && <NoArt />}
                {posters.map((p) => (
                  <img
                    key={p.url}
                    src={art(ctx.base, p)}
                    alt=""
                    width={140}
                    height={210}
                    loading="lazy"
                    decoding="async"
                  />
                ))}
              </span>
              <span class="name">{c.name}</span>
              <span class="meta">{[lines.meta, lines.watched].filter(Boolean).join(" · ")}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * One collection (board TvCollection): the first title's backdrop, "Sammlung · 4 Titel", the name, years and how
 * much is watched, "Continue with part 2" once something was (as in the app), play from part 1, then the titles in
 * order, numbered, the watched ones dimmed and marked.
 */
export function Collection({ ctx, co, landKey }: { ctx: Ctx; co: string; landKey?: string }) {
  const { t } = ctx;
  const s = useScreen<{ collection: S["CollectionDetail"]; cards: S["Card"][] }>(ctx.screens, collectionPath(co));
  if (s.failed) return <Failed ctx={ctx} retry={s.retry} error={s.failed} />;
  if (!s.body) return <Skeleton t={t} kind="page" />;
  // One answer draws the page: its backdrop and what is watched come with the collection (W14.9), no title screen
  // fetched after the first paint and no Home cache borrowed.
  const { collection, cards } = s.body;
  const lead = cards[0] ? cards[0].id : "";
  const ids = cards.map((c) => c.id);
  const backdrop = collection.backdrop;
  const facts = [yearSpan(cards), boxLines(t, collection).watched].filter(Boolean).join(" · ");
  const first = collection.start ? collection.start.titleId : lead;
  const next = collection.watched > 0 ? collection.next : null;
  return (
    <div class="lcollection">
      <Landing ready landKey={landKey} />
      {backdrop && <img class="cbackdrop" src={art(ctx.base, backdrop)} alt="" />}
      <section class="chead">
        <p class="over">
          {t("tvCollection")} · {t("collectionTitles", { n: cards.length })}
        </p>
        <h1 class="tv-hero">{collection.name}</h1>
        {facts && <p class="cap">{facts}</p>}
        {lead && (
          <div class="cbtns" data-focus-group>
            {next && (
              <button
                type="button"
                data-focusable
                data-primary
                data-key="co/next"
                onClick={() => ctx.open({ at: "player", it: next.itemId, queue: queueAfter(ids, next.titleId) })}
              >
                {t("collectionContinue", { part: next.part })}
              </button>
            )}
            {(!next || next.titleId !== first) && (
              <button
                type="button"
                data-focusable
                data-primary={!next || undefined}
                data-key="co/play"
                onClick={() => playTitle(ctx, first, queueAfter(ids, first))}
              >
                {t("tvCollectionPlay")}
              </button>
            )}
          </div>
        )}
      </section>
      {cards.length === 0 && <p>{t("collectionEmpty")}</p>}
      <div class="cards ctrack" data-focus-group>
        <div class="track">
          {cards.map((c, i) => (
            <Card
              key={c.id}
              ctx={ctx}
              card={c}
              dataKey={`co/${c.id}`}
              name={`${i + 1} · ${c.name}`}
              seen={collection.watchedIds.indexOf(c.id) >= 0}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
