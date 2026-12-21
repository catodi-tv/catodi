// Home on a generated library of household size (rows only, no media): ~2000 films, ~400 shows with ~14 000
// episodes, two language libraries, and a profile that has watched a good part of it. Home reads the visible titles
// once per request, whatever the number of rows that need them; the statements per request are counted.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { person } from "@catodi/identity";
import { profile, subtitleMode } from "@catodi/profiles";
import { sql } from "drizzle-orm";
import type { Viewer } from "../catalog/index.ts";
import { videoKit } from "../catalog/testkit.ts";
import { watchedTitles } from "../smartlists/smartlists.ts";
import { episodeCounts } from "../state/counts.ts";
import { playEvent, playState } from "../state/schema.ts";
import { createState } from "../state/state.ts";
import { lastWatchedTitles, releaseDates } from "./lookups.ts";
import { createHomeRows } from "./rows.ts";
import { homeRows } from "./schema.ts";
import { createScreens, type ScreenDeps, seriesWithNewEpisodes } from "./screens.ts";

const MOVIES = Number(process.env.HOME_MOVIES ?? 2000);
const SHOWS = Number(process.env.HOME_SHOWS ?? 400);
const EPISODES = 35; // per show: 14 000 for 400 shows
const PR = "pr_01kav9ft00b9d5mpjtb9d5mpjt";
let k: Awaited<ReturnType<typeof videoKit>>;
let v: Viewer;
let screens: ReturnType<typeof createScreens>;
let make: (catalog: ScreenDeps["catalog"]) => ReturnType<typeof createScreens>;
let statements = 0;
/** Statements that read every title (the screen's shared read). */
let allTitleReads = 0;

beforeAll(async () => {
  k = await videoKit({ schema: { person, profile, subtitleMode, playState, playEvent, homeRows } });
  const de = await k.library("de", "de");
  const it = await k.library("it", "it");
  const x = (q: ReturnType<typeof sql>) => k.db.db.execute(q);
  const titles = MOVIES + SHOWS;
  // Title g: a film for g <= MOVIES, else a show; in the German library, every third also in the Italian one.
  await x(sql`insert into genre (id, names) select g, jsonb_build_object('de', 'Genre ' || g, 'en', 'Genre ' || g)
    from generate_series(1, 19) g`);
  await x(sql`insert into title (id, kind, original_language, original_name, year, genre_ids, ratings, added_at,
      refreshed_at, libraries)
    select 'ti_' || lpad(g::text, 16, '0'), (case when g <= ${MOVIES} then 'movie' else 'series' end)::title_kind,
      'en', 'Title ' || g, 1950 + g % 75, jsonb_build_array(1 + g % 19, 1 + (g * 7) % 19), '{}',
      now() - (g % 900) * interval '1 day', now(),
      case when g % 3 = 0 then jsonb_build_array(${de.id}::text, ${it.id}::text) else jsonb_build_array(${de.id}::text) end
    from generate_series(1, ${titles}::int) g`);
  await x(sql`insert into text_i18n (owner, lang, name, overview, checked)
    select 'ti_' || lpad(g::text, 16, '0'), l, 'Titel ' || g || ' ' || l, repeat('Eine lange Geschichte. ', 20), now()
    from generate_series(1, ${titles}::int) g, unnest(array['de', 'en', 'it', 'fr', 'es']) l`);
  // As TMDB gives them: a dozen posters and backdrops per title in several languages, a few logos.
  await x(sql`insert into image (owner, kind, lang, path, width, height, rank)
    select 'ti_' || lpad(g::text, 16, '0'), k::image_kind, (array[null, 'de', 'en', 'it', 'fr'])[1 + n % 5],
      '/' || k || g || '_' || n || '.jpg', 1000, 1500, n
    from generate_series(1, ${titles}::int) g, unnest(array['poster', 'backdrop', 'logo']) k, generate_series(1, 12) n
    where k <> 'logo' or n <= 4`);
  await x(sql`insert into alias (title_id, lang, kind, name, normalised)
    select 'ti_' || lpad(g::text, 16, '0'), l, 'translation', 'Titel ' || g || ' ' || l, 'titel ' || g || ' ' || l
    from generate_series(1, ${titles}::int) g, unnest(array['fr', 'es', 'it', 'ja', 'pt']) l`);
  await x(sql`insert into title_language (title_id, lang, items)
    select 'ti_' || lpad(g::text, 16, '0'), 'de', 1 from generate_series(1, ${titles}::int) g
    union all select 'ti_' || lpad(g::text, 16, '0'), 'it', 1 from generate_series(3, ${titles}::int, 3) g`);
  await x(sql`insert into external_id (owner, source, value)
    select 'ti_' || lpad(g::text, 16, '0'), 'imdb', 'tt' || g from generate_series(1, ${titles}::int) g`);
  await x(sql`insert into rating (imdb_id, value, votes, updated_at)
    select 'tt' || g, 5 + (g % 45) / 10.0, 1000, now() from generate_series(1, ${titles}::int) g`);
  await x(sql`insert into collection (id) select 'co_' || g from generate_series(1, 60) g`);
  await x(sql`insert into collection_entry (collection_id, title_id, "order")
    select 'co_' || (1 + g % 60), 'ti_' || lpad(g::text, 16, '0'), g from generate_series(1, 240) g`);
  await x(sql`insert into text_i18n (owner, lang, name, checked) select 'co_' || g, 'de', 'Reihe ' || g, now()
    from generate_series(1, 60) g`);
  // Items: one per film; EPISODES per show in two seasons. One file per item.
  await x(sql`insert into item (id, title_id, kind, runtime_ms, added_at)
    select 'it_' || lpad(g::text, 16, '0'), 'ti_' || lpad(g::text, 16, '0'), 'movie', 6000000, now() - (g % 900) * interval '1 day'
    from generate_series(1, ${MOVIES}::int) g`);
  await x(sql`insert into season (id, title_id, number)
    select 'se_' || g || '_' || s, 'ti_' || lpad(g::text, 16, '0'), s
    from generate_series(${MOVIES + 1}::int, ${titles}::int) g, generate_series(1, 2) s`);
  await x(sql`insert into item (id, title_id, season_id, kind, number, runtime_ms, added_at)
    select 'it_' || g || '_' || e, 'ti_' || lpad(g::text, 16, '0'), 'se_' || g || '_' || (1 + e / 18), 'episode',
      e, 2400000, now() - (g % 900) * interval '1 day' + e * interval '1 hour'
    from generate_series(${MOVIES + 1}::int, ${titles}::int) g, generate_series(1, ${EPISODES}::int) e`);
  await x(sql`insert into media_file (id, library_id, path, size, mtime, dev, inode, fp_quick, item_id, duration_ms,
      added_at, seen_at)
    select 'mf_' || i.id, ${de.id}, '/media/de/' || i.id || '.mkv', 1, now(), 1, i.id, md5(i.id), i.id, 6000000,
      now(), now() from item i`);
  await x(sql`insert into item_language (item_id, lang, via) select id, 'de', 'library' from item`);
  const me = k.me();
  await k.db.db.insert(person).values({ id: me.person.id, name: "Me", language: "de", createdAt: new Date() });
  await k.db.db.insert(profile).values({
    id: PR,
    personId: me.person.id,
    name: "Me",
    audioLanguages: ["de", "en"],
    subtitleLanguages: [],
    subtitleMode: "foreign",
    chips: [],
    createdAt: new Date(),
  });
  // The profile watched every fifth film and the first episodes of every fourth show; a few are half-way.
  await x(sql`insert into play_state (profile_id, item_id, position_ms, duration_ms, watched, play_count, finished_at,
      updated_at)
    select ${PR}, 'it_' || lpad(g::text, 16, '0'), 0, 6000000, true, 1, now() - g * interval '1 hour',
      now() - g * interval '1 hour'
    from generate_series(5, ${MOVIES}::int, 5) g
    union all
    select ${PR}, 'it_' || g || '_' || e, 0, 2400000, true, 1, now() - (g + e) * interval '1 hour',
      now() - (g + e) * interval '1 hour'
    from generate_series(${MOVIES + 4}::int, ${titles}::int, 4) g, generate_series(1, 10) e
    union all
    select ${PR}, 'it_' || lpad(g::text, 16, '0'), 1200000, 6000000, false, 0, null, now() - g * interval '1 minute'
    from generate_series(3, 300, 7) g where g % 5 <> 0`);
  await x(sql`analyze`);
  v = await k.catalog.viewer(me, "tv");
  const db = k.db.db;
  const episodes = (profileId: string | null, ids: string[]) => episodeCounts(db, profileId, ids);
  k.catalog.countEpisodesWith(episodes);
  const state = createState({
    db: k.db,
    events: { emit: async () => {} },
    catalog: k.catalog,
    profiles: { languages: async () => ({ audioLanguages: ["de"], subtitleLanguages: [], subtitleMode: "foreign" }) },
    version: (id) => k.files.version(id),
  });
  // Wired as video.screens wires them (index.ts).
  make = (catalog) =>
    createScreens({
      catalog,
      watched: (p) => watchedTitles(db, p),
      arrived: async () => [],
      nextUp: (vv, p, limit) => state.nextUp(vv, p, limit),
      newEpisodes: (p) => seriesWithNewEpisodes(db, p),
      episodes,
      lastWatched: (p, limit) => lastWatchedTitles(db, p, limit),
      released: (today) => releaseDates(db, today),
      rows: createHomeRows(db),
    });
  screens = make(k.catalog);
  (k.db.sql.options as { debug?: unknown }).debug = (_c: unknown, q: string) => {
    statements++;
    if (/from "title"$/.test(q)) allTitleReads++;
  };
}, 300_000);
afterAll(async () => {
  await k?.close();
});

const count = async (run: () => Promise<unknown>) => {
  statements = 0;
  allTitleReads = 0;
  await run();
  return statements;
};

test("home on a household-size library: every section filled, the titles read once, statements bounded", async () => {
  const home = await screens.home(v, PR);
  expect(home.hero.length).toBe(3);
  expect(home.recent.length).toBe(20);
  expect(home.continue.length).toBe(20);
  expect(home.genrePanels.length).toBe(2);
  expect(home.collections.length).toBeGreaterThan(10);
  // The same screen as reading every row on its own.
  expect(await make({ ...k.catalog, shared: undefined }).home(v, PR)).toEqual(home);
  // Continue watching reads its items in one go (up to 40 entries): more entries add no statement.
  const before = await count(() => screens.home(v, PR));
  expect(before).toBeLessThan(150);
  // The shared read is settled once: a drizzle query re-runs on every await, and the memo handed the query itself to
  // each row, so every row read all titles again (10 times per Home, 28 Nov).
  expect(allTitleReads).toBe(1);
  await k.db.db.execute(sql`update play_state set position_ms = 600000, watched = false, updated_at = now()
    where profile_id = ${PR} and item_id in (select id from item where kind = 'episode' and number = 11 limit 20)`);
  expect(await count(() => screens.home(v, PR))).toBeLessThanOrEqual(before);
});

test("nothing to continue: the landing title comes with Home, for at most a few statements more", async () => {
  expect((await screens.home(v, PR)).landing).toBeNull();
  const fresh = "pr_01kav9ft00b9d5mpjtb9d5mpzz"; // no play state at all
  const home = await screens.home(v, fresh);
  expect(home.continue).toEqual([]);
  expect(home.landing?.id).toBe(home.recent[0]?.id ?? "");
  expect(await count(() => screens.home(v, fresh))).toBeLessThan(150);
  expect(allTitleReads).toBe(1);
});

test("releaseDates: a film's release date, a show's last episode aired by today, else its first air date", async () => {
  const film = "ti_0000000000000001";
  const show = `ti_${String(MOVIES + 1).padStart(16, "0")}`;
  const bare = `ti_${String(MOVIES + 2).padStart(16, "0")}`;
  const x = (q: ReturnType<typeof sql>) => k.db.db.execute(q);
  await x(sql`update title set released = '2001-05-04' where id in (${film}, ${show}, ${bare})`);
  await x(sql`update item set air_date = date '2026-01-01' + number where title_id = ${show}`);
  const dates = await releaseDates(k.db.db, "2026-01-20");
  expect(dates.get(film)).toBe("2001-05-04");
  // Episode 19 aired on the 20th; later ones are not out yet.
  expect(dates.get(show)).toBe("2026-01-20");
  expect(dates.get(bare)).toBe("2001-05-04");
  expect(dates.has("ti_0000000000000003")).toBe(false);
});
