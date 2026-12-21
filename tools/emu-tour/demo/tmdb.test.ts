import { expect, test } from "bun:test";
import { rewriteMovie } from "./tmdb.ts";

test("a demo film gets only our art; cast photos go everywhere", () => {
  const body = {
    poster_path: "/x.jpg",
    images: {
      posters: [{ file_path: "/x.jpg" }],
      backdrops: [{ file_path: "/y.jpg" }],
      logos: [{ file_path: "/z.png" }],
    },
    credits: { cast: [{ profile_path: "/p.jpg" }], crew: [{ profile_path: "/q.jpg" }] },
  };
  const out = rewriteMovie("/3/movie/653", structuredClone(body));
  expect(out.images.posters.map((i: { file_path: string }) => i.file_path)).toEqual([
    "/catodidemo-nosferatu-poster.jpg",
  ]);
  expect(out.images.backdrops[0].file_path).toBe("/catodidemo-nosferatu-backdrop.jpg");
  expect(out.images.logos).toEqual([]);
  expect(out.credits.cast[0].profile_path).toBeNull();
  const other = rewriteMovie("/3/movie/1", structuredClone(body));
  expect(other.images.posters[0].file_path).toBe("/x.jpg"); // unchanged; its image fetch answers 404
  expect(other.credits.crew[0].profile_path).toBeNull();
  expect(rewriteMovie("/3/person/5", { profile_path: "/a.jpg" }).profile_path).toBeNull();
});

test("a demo series gets its art too", () => {
  const out = rewriteMovie("/3/tv/327121", { poster_path: "/x.jpg" });
  expect(out.poster_path).toBe("/catodidemo-vampires-poster.jpg");
  expect(out.images.backdrops[0].file_path).toBe("/catodidemo-vampires-backdrop.jpg");
});
