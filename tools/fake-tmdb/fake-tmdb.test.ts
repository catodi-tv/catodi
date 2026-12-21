import { expect, test } from "bun:test";
import { artSize, artStyle, createArt, STYLES } from "./art.ts";
import { createFakeTmdb, FAKE_TMDB_TOKEN } from "./index.ts";

// biome-ignore lint/suspicious/noExplicitAny: the tests read arbitrary TMDB JSON
type Json = any;
const auth = { headers: { authorization: `Bearer ${FAKE_TMDB_TOKEN}` } };

test("refuses a wrong token like TMDB (401, status_code 7)", async () => {
  const fake = createFakeTmdb();
  const res = await fake.fetch("http://tmdb/3/movie/238");
  expect(res.status).toBe(401);
  expect(await res.json()).toMatchObject({ status_code: 7 });
});

test("a movie with appended translations and images filtered by language", async () => {
  const fake = createFakeTmdb();
  const m: Json = await (
    await fake.fetch(
      "http://tmdb/3/movie/238?append_to_response=translations,images,release_dates&include_image_language=de,null",
      auth,
    )
  ).json();
  expect(m.translations.translations.map((t: { iso_639_1: string }) => t.iso_639_1)).toEqual(["en", "de", "it"]);
  expect(m.images.posters.map((p: { iso_639_1: string | null }) => p.iso_639_1)).toEqual(["de", null]);
  expect(m.release_dates.results[0]).toMatchObject({ iso_3166_1: "US" });
});

test("Grand Voyage numbers on across seasons and has an absolute group", async () => {
  const fake = createFakeTmdb();
  const s14: Json = await (await fake.fetch("http://tmdb/3/tv/30001/season/14", auth)).json();
  expect(s14.episodes[0].episode_number).toBe(523);
  const g: Json = await (await fake.fetch("http://tmdb/3/tv/episode_group/abs-30001", auth)).json();
  expect(g.groups[0].episodes[575]).toMatchObject({ season_number: 14, episode_number: 576 });
});

test("failNext answers once with Retry-After", async () => {
  const fake = createFakeTmdb();
  fake.failNext(429, 2);
  const r = await fake.fetch("http://tmdb/3/movie/603", auth);
  expect([r.status, r.headers.get("retry-after")]).toEqual([429, "2"]);
  expect((await fake.fetch("http://tmdb/3/movie/603", auth)).status).toBe(200);
});

test("generated art: the fixture titles get the hard looks, sizes follow TMDB's widths and shapes", () => {
  expect([artStyle("/gf-bd.jpg"), artStyle("mx-bd.jpg"), artStyle("fr-bd.jpg"), artStyle("int-de.jpg")]).toEqual([
    "bright",
    "busy",
    "saturated",
    "dark",
  ]);
  expect(STYLES).toContain(artStyle("season-1668-1.jpg"));
  expect(artSize("w1280", "gf-bd.jpg")).toEqual([1280, 720]);
  expect(artSize("w342", "/fr.jpg")).toEqual([342, 513]);
  expect(artSize("w300", "still-1668-1-1.jpg")).toEqual([300, 169]);
  expect(artSize("w780", "gf-logo.png")).toEqual([780, 195]);
});

const ffmpeg = Bun.which("ffmpeg", {
  PATH: [`${import.meta.dir}/../../.local/tools`, process.env.PATH].join(":"),
});
test.skipIf(!ffmpeg)("generated art: a real JPEG at the asked size, cached", () => {
  const art = createArt(ffmpeg as string);
  const b = art.bytes("w185", "gf-bd.jpg");
  expect([b[0], b[1]]).toEqual([0xff, 0xd8]);
  expect(art.bytes("w185", "gf-bd.jpg")).toBe(b);
  art.dispose();
});

test("a person with combined credits from the titles and outside them, and biographies per language", async () => {
  const fake = createFakeTmdb();
  const p: Json = await (
    await fake.fetch("http://tmdb/3/person/3084?append_to_response=combined_credits,translations", auth)
  ).json();
  expect(p).toMatchObject({ name: "Marlon Brando", birthday: "1924-04-03", profile_path: "/brando.jpg" });
  expect(p.combined_credits.cast.map((c: { id: number }) => c.id)).toEqual([238, 28, 702, 9001]);
  expect(p.translations.translations.map((t: { iso_639_1: string }) => t.iso_639_1)).toEqual(["en", "de"]);
  const coppola: Json = await (
    await fake.fetch("http://tmdb/3/person/1776?append_to_response=combined_credits", auth)
  ).json();
  expect(coppola.combined_credits.crew.map((c: { job: string }) => c.job)).toEqual([
    "Director",
    "Screenplay",
    "Director",
    "Director",
  ]);
  expect((await fake.fetch("http://tmdb/3/person/42", auth)).status).toBe(404);
});
