import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindAddress, fakeTmdbOverride, household } from "./image.ts";

test("bindAddress: loopback outside a container, the default gateway inside one", () => {
  const route = "Iface\tDestination\tGateway \tFlags\neth0\t000017AC\t00000000\t0001\neth0\t00000000\t010017AC\t0003\n";
  expect(bindAddress(route, false)).toBe("127.0.0.1");
  expect(bindAddress(route, true)).toBe("172.23.0.1");
  expect(() => bindAddress("Iface\tDestination\n", true)).toThrow("no default gateway");
});

test("household: four roots × de/en/it, trash, scripts, a hidden folder and one empty language folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "catodi-image-test-"));
  try {
    writeFileSync(join(dir, "clip.mp4"), "x");
    const media = household(join(dir, "m"), join(dir, "clip.mp4"));
    expect(readdirSync(join(dir, "m")).sort()).toEqual(["movies-nas", "movies-one18T", "tv-nas", "tv-one18T"]);
    expect(readdirSync(join(dir, "m/movies-nas")).sort()).toEqual([".stfolder", "de", "en", "it", "scripts", "trash"]);
    expect(readdirSync(join(dir, "m/tv-one18T/it"))).toEqual([]);
    expect(media).toHaveLength(11);
    expect(media.some((p) => p.includes("trash"))).toBe(false);
    expect(media).toContain("tv-nas/de/Harbour Lights/Season 01/Harbour Lights - S01E01.mp4");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fakeTmdbOverride: the fake on the server image, the server pointed at it by CATODI_TMDB_BASE", () => {
  const o = fakeTmdbOverride("/repo/tools/fake-tmdb", "img:local", "tok");
  const doc = Bun.YAML.parse(`services:\n  catodi:\n    image: x\n${o.env}  worker:\n    image: y\n${o.service}`) as {
    services: Record<string, { image?: string; environment?: Record<string, string>; volumes?: string[] }>;
  };
  expect(doc.services.catodi).toEqual({
    image: "x",
    environment: { CATODI_TMDB_TOKEN: "tok", CATODI_TMDB_BASE: "http://fake-tmdb:7357" },
  });
  expect(doc.services["fake-tmdb"]?.image).toBe("img:local");
  expect(doc.services["fake-tmdb"]?.volumes).toEqual(["/repo/tools/fake-tmdb:/fake:ro"]);
});
