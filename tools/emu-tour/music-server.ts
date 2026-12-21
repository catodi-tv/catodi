// The local Catodi Music the phone emulator tours against (MUSIC-7): servers/music on a throwaway Postgres schema with
// the generated fixture library (never real media) and the account Anna, then writes <state file> (url, port, name,
// password) and runs until killed. Not app code; `bun tools/emu-tour/tour.ts music` starts and stops it.
// With it a fake renderer (tools/fake-renderer, generic) answers SSDP on this container's own network, so the app's
// search (MUSIC-5) has a speaker to find through the emulator's NAT and the tour can cast to it. That network is the
// agent container's bridge, never the house LAN: no real speaker hears the search.
//
//   bun tools/emu-tour/music-server.ts <state.json>     (PORT, default 18098, on all interfaces: the emulator is 10.0.2.2)
//   EMU_SSDP_PORT=<udp port>                           the emulator's NAT carries no multicast: also answer the
//                                                      search `dev.sh ssdp` bridges here by unicast, the speaker
//                                                      named at the phone's own address (state: speakerPort)
//   DEMO_LIBRARY=<dir>                                 the public-domain demo albums (demo/fetch.ts, usually
//                                                      .local/demo-library) instead of the fixtures, read in place;
//                                                      no lookups leave the server (enrich.enabled off); also serves
//                                                      the web app (apps/music/dist) when it is built
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { notePeer } from "../../core/identity/index.ts";
import { createLogger } from "../../core/kernel/index.ts";
import { copyFixtures, library } from "../../products/music/scan/fixtures.ts";
import { buildApp } from "../../servers/music/app.ts";
import { firstDir, webFiles } from "../../servers/music/web.ts";
import { startFakeRenderer } from "../fake-renderer/index.ts";
import { startSsdp } from "../fake-renderer/ssdp.ts";
import { ALBUMS } from "./demo/sources.ts";

const root = resolve(import.meta.dir, "../..");
process.env.PATH = [resolve(root, ".local/tools"), resolve(root, "../../.local/tools"), process.env.PATH].join(
  delimiter,
);
const stateFile = resolve(process.argv[2] ?? "state.json");
const data = mkdtempSync(join(tmpdir(), "catodi-emu-music-"));
const demo = process.env.DEMO_LIBRARY ? resolve(process.env.DEMO_LIBRARY) : null;
const media = demo ? join(demo, "media") : join(data, "media");
if (!demo) copyFixtures(join(media, "music"));
// The fixture tracks last 2 s: too short to see play, pause, the position and a seek on a device. One album of
// four-minute tones (one MP3, one FLAC, one Opus: a direct play and what may be transcoded) for the hand and tour checks.
const LONG = ["mp3", "flac", "opus"].map((ext, i) => ({ ext, title: `Long ${i + 1}`, hz: 330 + 110 * i }));
for (const t of demo ? [] : LONG) {
  const out = join(media, "music", "Emu Band", "Long Player", `0${LONG.indexOf(t) + 1} - ${t.title}.${t.ext}`);
  mkdirSync(join(out, ".."), { recursive: true });
  const tags = { title: t.title, artist: "Emu Band", album_artist: "Emu Band", album: "Long Player", date: "2026" };
  const ff = Bun.spawnSync([
    "ffmpeg",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${t.hz}:duration=240`,
    ...Object.entries({ ...tags, track: `${LONG.indexOf(t) + 1}/3` }).flatMap(([k, v]) => ["-metadata", `${k}=${v}`]),
    out,
  ]);
  if (ff.exitCode !== 0) throw new Error(`ffmpeg: ${ff.stderr.toString()}`);
}
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `emu_music_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = new Bun.SQL(DB, { max: 1 });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const lines: string[] = [];
// The emulator reaches this container's address through its NAT; so do the renderer's stream URLs.
const here =
  Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal)?.address ?? "127.0.0.1";
const PORT = Number(process.env.PORT ?? 18098);
const built = await buildApp({
  env: {
    CATODI_DATA: data,
    CATODI_MEDIA: media,
    DATABASE_URL: `${DB}?search_path=${schema}`,
    CATODI_PUBLIC_URL: `http://${here}:${PORT}`,
  },
  log: createLogger("warn", (l: string) => {
    lines.push(l);
    // A 500 leaves its stack on stderr, not only in memory (an unexplained tour 500 left no trace).
    if (l.includes(`"level":"error"`)) console.error(l);
  }),
});
const web = webFiles(demo ? firstDir(join(root, "apps/music/dist")) : undefined);
const server = Bun.serve({
  hostname: "0.0.0.0",
  port: PORT,
  fetch(req, srv) {
    notePeer(req, srv.requestIP(req)?.address);
    return web(req) ?? built.app.fetch(req);
  },
});
const url = `http://127.0.0.1:${server.port}`;
const speaker = await startFakeRenderer({ profile: "generic", hostname: "0.0.0.0", advertise: here, trackMs: 60_000 });
const ssdp = await startSsdp(
  { udn: speaker.udn, rendererUdn: speaker.rendererUdn, location: () => speaker.location },
  { multicast: true },
);
// The search the emulator's bridge passes on (EMU_SSDP_PORT, `dev.sh ssdp`): a plain-port copy of the speaker's SSDP
// whose LOCATION names the phone's own address (EMU_SSDP_HOST, the emulator's 10.0.2.16), where the bridge's nc
// forwards the speaker's port: the app keeps an answer only from the address its LOCATION names (parseSsdp).
const unicast = Number(process.env.EMU_SSDP_PORT) || 0;
const guestSsdp = unicast
  ? await startSsdp(
      {
        udn: speaker.udn,
        rendererUdn: speaker.rendererUdn,
        location: () => speaker.location.replace(`//${here}:`, `//${process.env.EMU_SSDP_HOST ?? "10.0.2.16"}:`),
      },
      { port: unicast, bind: "0.0.0.0" },
    )
  : null;
const stop = async () => {
  await guestSsdp?.stop();
  await ssdp.stop();
  await speaker.stop();
  server.stop(true);
  await built.close();
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.close();
  rmSync(data, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

const name = "Anna";
const password = "a good password";
const api = async (method: string, path: string, body?: unknown, token = "") => {
  const res = await fetch(url + path, {
    method,
    headers: {
      "content-type": "application/json",
      origin: url,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: (text.startsWith("{") ? JSON.parse(text) : {}) as Record<string, unknown> };
};
const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
const setup = await api("POST", "/api/v1/setup", {
  code,
  name,
  password,
  language: "en",
  libraries: [{ name: "Music", language: null, paths: [join(media, "music")] }],
  device: { name: "emu tour", platform: "other", appVersion: "0.0.1" },
});
if (setup.status !== 200) throw new Error(`setup: ${setup.status} ${JSON.stringify(setup.json)}`);
const token = String(setup.json.token);
// Demo: no MusicBrainz or Wikipedia text and images in the screenshots.
if (demo) {
  const off = await api("PATCH", "/api/v1/settings", { values: { "enrich.enabled": false } }, token);
  if (off.status !== 200) throw new Error(`enrich off: ${off.status} ${JSON.stringify(off.json)}`);
}
const wantTracks = demo ? ALBUMS.reduce((n, a) => n + a.tracks.length, 0) : library.length + LONG.length;
for (let i = 0; i < 150; i++) {
  const items = (await api("GET", "/api/v1/tracks?limit=200", undefined, token)).json.items as unknown[] | undefined;
  if (items?.length === wantTracks) break;
  await Bun.sleep(200);
}
// The tour reads what the speaker was asked to do (cast) from here.
Bun.serve({
  hostname: "127.0.0.1",
  port: PORT + 1,
  fetch: () =>
    Response.json({ state: speaker.state(), calls: speaker.calls.map((c) => c.action), history: speaker.history }),
});
writeFileSync(
  stateFile,
  JSON.stringify({
    url,
    port: String(server.port),
    name,
    password,
    speaker: `http://127.0.0.1:${PORT + 1}`,
    speakerPort: new URL(speaker.location).port,
    database: `${DB}?search_path=${schema}`,
  }),
);
console.log(`music server ${url} (schema ${schema}), speaker ${speaker.location}`);
