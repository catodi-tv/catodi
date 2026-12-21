// CATODI_TMDB_BASE (tests only): the built image reaches tools/fake-tmdb, API under /3 and images under /t/p.
import { expect, test } from "bun:test";
import { TMDB_API, TMDB_IMAGES, tmdbHosts } from "./index.ts";

test("empty or unset: TMDB's own hosts", () => {
  expect(tmdbHosts(undefined)).toEqual({ api: TMDB_API, images: TMDB_IMAGES });
  expect(tmdbHosts("  ")).toEqual({ api: TMDB_API, images: TMDB_IMAGES });
});

test("an origin serves both; a trailing slash is dropped", () => {
  expect(tmdbHosts("http://127.0.0.1:7357/")).toEqual({
    api: "http://127.0.0.1:7357",
    images: "http://127.0.0.1:7357/t/p",
  });
});

test("anything but an http(s) origin stops the start", () => {
  for (const bad of ["127.0.0.1:7357", "ftp://x", "http://x/3", "file:///etc"]) expect(() => tmdbHosts(bad)).toThrow();
});
