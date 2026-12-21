// Generated artwork for the fake TMDB image host: posters, backdrops, stills and logos drawn by ffmpeg's lavfi
// sources at the size asked for (never downloaded, never real posters). The design run serves these so contrast and
// veil problems over real pictures show up locally: four looks, and the fixture titles get the hard ones on purpose.
//   bright     near-white sky fading into snow (the bottom rows are white: hard edges and hairlines show)
//   busy       high-frequency colour pattern (text over it needs a real veil)
//   saturated  vivid four-colour gradient
//   dark       calm dark gradient (what the boards' placeholder art looks like)
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type ArtStyle = "bright" | "busy" | "saturated" | "dark";
export const STYLES: ArtStyle[] = ["bright", "busy", "saturated", "dark"];

/** The hard cases by file stem; any other file gets a look from its name. */
const BY_STEM: Record<string, ArtStyle> = {
  "gf-bd": "bright",
  "gf-en": "bright",
  "gf-de": "bright",
  "gf-null": "bright",
  "mx-bd": "busy",
  mx: "busy",
  "int-bd": "dark",
  "int-de": "dark",
  "fr-bd": "saturated",
  fr: "saturated",
};

export function artStyle(file: string): ArtStyle {
  const stem = file.replace(/^\//, "").replace(/\.\w+$/, "");
  const known = BY_STEM[stem];
  if (known) return known;
  let h = 0;
  for (const c of stem) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return STYLES[h % STYLES.length] as ArtStyle;
}

/** Pixel size for a TMDB size key (`w780`) and file: posters, seasons and faces 2:3, logos 4:1, the rest 16:9. */
export function artSize(size: string, file: string): [number, number] {
  const w = Number(size.slice(1)) || 342;
  const f = file.replace(/^\//, "");
  if (/logo/.test(f)) return [w, Math.round(w / 4)];
  if (/-bd|still|backdrop/.test(f)) return [w, Math.round((w * 9) / 16)];
  return [w, Math.round(w * 1.5)];
}

/** The lavfi source for one picture. */
export function artFilter(style: ArtStyle, w: number, h: number): string {
  const s = `s=${w}x${h}`;
  switch (style) {
    case "bright":
      return `gradients=${s}:c0=0xcfe6ff:c1=0xffffff:x0=0:y0=0:x1=0:y1=${Math.round(h * 0.55)}:nb_colors=2,format=yuv420p,noise=alls=6:allf=t`;
    case "busy":
      return `nullsrc=${s},geq=r='128+127*sin(X/2.1)*cos(Y/3.3)':g='128+127*sin((X+Y)/2.7)':b='128+127*cos(X/1.7)'`;
    case "saturated":
      return `gradients=${s}:c0=0xff0040:c1=0xffd000:c2=0x00e0ff:c3=0x8000ff:nb_colors=4:type=radial`;
    case "dark":
      return `gradients=${s}:c0=0x0b0908:c1=0x2b2233:x0=0:y0=0:x1=${w}:y1=${h}:nb_colors=2`;
  }
}

/** A fake image host: `handle(size, file)` answers a generated JPEG (PNG for logos), cached per size and file. */
export function createArt(ffmpeg: string) {
  const work = mkdtempSync(join(tmpdir(), "catodi-fake-art-"));
  const cache = new Map<string, Uint8Array>();
  function bytes(size: string, file: string): Uint8Array {
    const key = `${size}/${file}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const [w, h] = artSize(size, file);
    const png = file.endsWith(".png");
    const out = join(work, `${cache.size}.${png ? "png" : "jpg"}`);
    const run = Bun.spawnSync([
      ffmpeg,
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      artFilter(artStyle(file), w, h),
      "-frames:v",
      "1",
      ...(png ? [] : ["-q:v", "4"]),
      out,
    ]);
    if (run.exitCode !== 0) throw new Error(`ffmpeg art ${key}: ${run.stderr.toString()}`);
    const b = new Uint8Array(readFileSync(out));
    cache.set(key, b);
    return b;
  }
  return {
    /** `/t/p/{size}/{file}` on the image host. */
    handle(req: Request): Response {
      const [, , , size = "w342", file = "x.jpg"] = new URL(req.url).pathname.split("/");
      return new Response(bytes(size, file), {
        headers: { "content-type": file.endsWith(".png") ? "image/png" : "image/jpeg" },
      });
    },
    bytes,
    dispose: () => rmSync(work, { recursive: true, force: true }),
  };
}
