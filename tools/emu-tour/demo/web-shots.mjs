// Web screenshots of the demo library at desktop width, in the GPU browser (run by web-shots.sh, which starts the
// Playwright image). Needs the demo servers up: DEMO_LIBRARY=.local/demo-library bun tools/emu-tour/server.ts and
// music-server.ts (ports 18097 and 18098, Anna). Writes <out>/video-*.png and <out>/music-*.png.
//   node web-shots.mjs <out dir> [video|music]
// HERO=<title>@<seconds> shows that film at that point in video-player.png (the site's hero); default Nosferatu.
import { chromium } from "playwright";

const [out, only] = process.argv.slice(2);
const ARGS = [
  "--enable-gpu",
  "--ignore-gpu-blocklist",
  "--use-angle=vulkan",
  "--enable-features=Vulkan",
  "--autoplay-policy=no-user-gesture-required",
];
const NAME = "Anna";
const PASSWORD = "a good password";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function token(base) {
  const r = await fetch(`${base}/api/v1/auth/password`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({
      name: NAME,
      password: PASSWORD,
      device: { name: "web-shots", platform: "other", appVersion: "0.0.1" },
    }),
  });
  return (await r.json()).token;
}
const get = async (base, tok, path) =>
  (await fetch(base + path, { headers: { authorization: `Bearer ${tok}`, origin: base } })).json();

async function session(base, fn) {
  const browser = await chromium.launch({ args: ARGS, channel: "chromium" });
  const ctx = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    locale: "en-US",
    timezoneId: "Europe/Zurich",
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(`pageerror ${e}`));
  await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
  await sleep(2500);
  // The sign-in form: name, then password (one or two steps).
  await page.locator("input").first().fill(NAME);
  if (!(await page.locator("input[type=password]").count())) await page.keyboard.press("Enter");
  await page.locator("input[type=password]").fill(PASSWORD);
  await page.keyboard.press("Enter");
  await sleep(5000);
  const shot = async (name, path, waitMs = 4000) => {
    if (path) await page.goto(base + path, { waitUntil: "domcontentloaded" });
    await sleep(waitMs);
    await page.mouse.move(1900, 1070); // no hover state
    await page.screenshot({ path: `${out}/${name}.png` });
    console.log(`shot ${name}`);
  };
  try {
    await fn(page, shot);
  } finally {
    await browser.close();
  }
}

if (only !== "music") {
  const base = "http://127.0.0.1:18097";
  const tok = await token(base);
  const titles = (await get(base, tok, "/api/v1/titles?limit=200")).items;
  const nos = titles.find((t) => /nosferatu/i.test(t.name));
  const [heroName, heroAt] = (process.env.HERO || "Nosferatu@0").split("@");
  const hero = titles.find((t) => t.name.toLowerCase() === heroName.toLowerCase());
  if (!hero) throw new Error(`no title ${heroName}`);
  const copy = (await get(base, tok, `/api/v1/screens/title/${hero.id}`)).copies[0];
  await session(base, async (page, shot) => {
    await shot("video-home", "/", 6000);
    await shot("video-title", `/title/${nos.id}`, 5000);
    await shot("video-search", "/search", 2000);
    await page.keyboard.type("the", { delay: 120 });
    await shot("video-search-query", null, 3000);
    if (process.env.HERO) {
      // A chosen frame: once playing from there, it runs at 1/16 speed, so the shot lands within half a second of it.
      await page.goto(`${base}/play/${copy.itemId}?start=${Math.round(Number(heroAt) * 1000)}`);
      await page.waitForFunction(() => document.querySelector("video")?.currentTime > 0, null, { timeout: 30000 });
      await page.evaluate(() => {
        document.querySelector("video").playbackRate = 0.0625;
      });
      await shot("video-player", null, 6000);
    } else await shot("video-player", `/play/${copy.itemId}`, 10000); // Orlok on deck from 8 s in
  });
}
if (only !== "video") {
  const base = "http://127.0.0.1:18098";
  const tok = await token(base);
  const albums = (await get(base, tok, "/api/v1/albums?limit=50")).items;
  const peer = albums.find((a) => /peer gynt/i.test(a.title ?? a.name));
  await session(base, async (page, shot) => {
    await shot("music-home", "/", 5000);
    await shot("music-album", `/album/${peer.id}`, 4000);
    await page.getByRole("button", { name: "Play", exact: true }).first().click();
    await sleep(6000);
    await shot("music-album-playing", null, 1000);
    await shot("music-playing", "/playing", 4000);
    await shot("music-home-after", "/", 4000);
  });
}
