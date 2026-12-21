// The Catodi Music smoke on the built image (roadmap W7.11): the `catodi-music` image from this checkout on a fresh,
// throwaway database, the generated music fixture library bind-mounted read-only, driven over HTTP (the Music app
// follows in wave 8, so there is no browser here):
//   setup from the log's code (a wrong code first) → password sign-in → the first scan through core.files and
//   music.scan → albums, search, cover and lyrics → a rescan → a stream of the original and an Opus transcode by the
//   image's own ffmpeg → a fake UPnP renderer (tools/fake-renderer, in this process) reported, given a signed cast URL
//   by packages/upnp, fetching it and playing to the end, with the room showing who plays → TOTP on, an agent token
//   with admin.write, and Music's own /mcp: server_status, music_search, music_health, music_renderers.
// The server log must hold no session token, agent token or TOTP secret. Everything is removed at the end.
//
//   bun tools/e2e/music.ts                  (bun run e2e:music in tools/e2e)
//   E2E_NO_BUILD=1                           use the image already tagged catodi-smoke/catodi-music:local
//   CATODI_SMOKE_NETNS=<container>           whose network the container shares (default: this one, by hostname)
//   CATODI_SMOKE_KEEP=1                      leave the container and database for a look
//
// Needs Docker with buildx, ffmpeg on PATH (the fixtures; .local/tools in the agent container), the test Postgres
// (TEST_DATABASE_URL) and port 7787 free on loopback. Runnable by hand and before a wave is reported done.
import { rmSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { startFakeRenderer } from "@catodi/fake-renderer";
import { chooseStream, createRenderer, describe as describeDevice, type Fetch, profileFor, soap } from "@catodi/upnp";
import { copyFixtures, hasFfmpeg, library } from "../../products/music/scan/fixtures.ts";
import { sh } from "./image.ts";
import { authenticator } from "./signin.ts";

const root = resolve(import.meta.dir, "../..");
export const MUSIC = "catodi-smoke/catodi-music:local";
const BASE = "http://127.0.0.1:7787";

/** The secrets of `secrets` that appear in `log` (as given, so a hit names what leaked). */
export const leaks = (log: string, secrets: string[]) => secrets.filter((s) => s.length >= 8 && log.includes(s));

async function main() {
  if (!hasFfmpeg) throw new Error("ffmpeg is not on PATH (the fixtures need it)");
  const tag = `catodi-w7-11-wave-run-music-${process.pid}`;
  const work = join(root, ".smoke", tag);
  const netns = process.env.CATODI_SMOKE_NETNS || hostname();
  const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
  const dbName = tag.replaceAll("-", "_");
  const pg = new Bun.SQL(DB, { max: 1 });
  const t0 = Date.now();
  const step = (what: string) => console.log(`✓ ${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${what}`);
  const fake = await startFakeRenderer({ profile: "sonos" });
  // The renderer fetches every URI it starts, as a real one does.
  const fetched: { url: string; status: number; type: string | null; bytes: number }[] = [];
  const seen = new Set<string>();
  const poll = setInterval(() => {
    for (const h of fake.history)
      if (h.startsWith("start ") && !seen.has(h)) {
        seen.add(h);
        const url = h.slice(6);
        void fetch(url).then(async (r) =>
          fetched.push({ url, status: r.status, type: r.headers.get("content-type"), bytes: (await r.bytes()).length }),
        );
      }
  }, 20);
  const log = () => {
    const r = Bun.spawnSync(["docker", "logs", `${tag}-server`]);
    return r.stdout.toString() + r.stderr.toString();
  };
  const until = async <T>(what: string, get: () => Promise<T | undefined> | T | undefined, ms = 30_000) => {
    for (const end = Date.now() + ms; ; await Bun.sleep(200)) {
      const v = await get();
      if (v !== undefined && v !== false) return v;
      if (Date.now() > end) throw new Error(`timed out: ${what}`);
    }
  };

  const teardown = async () => {
    clearInterval(poll);
    await fake.stop();
    if (process.env.CATODI_SMOKE_KEEP === "1")
      return console.log(`· kept: container ${tag}-server, database ${dbName}`);
    Bun.spawnSync(["docker", "rm", "-f", "-v", `${tag}-server`, `${tag}-restored`]);
    Bun.spawnSync(["docker", "volume", "rm", `${tag}-data`]);
    for (const d of [dbName, `${dbName}_restored`]) await pg.unsafe(`DROP DATABASE IF EXISTS "${d}" WITH (FORCE)`);
    await pg.close();
    rmSync(work, { recursive: true, force: true });
  };

  try {
    if (!process.env.E2E_NO_BUILD) {
      sh(
        ["taskset", "-c", "0-7", "docker", "buildx", "build", "--load", "-q"].concat([
          "-f",
          "servers/music/Dockerfile",
          "-t",
          MUSIC,
          ".",
        ]),
      );
      step("image built");
    }
    const size = sh(["docker", "image", "inspect", "-f", "{{.Size}}", MUSIC]).trim();
    const tree = join(work, "media");
    copyFixtures(join(tree, "music"));
    step(`fixture library generated (${library.length} files), image ${Math.round(Number(size) / 1e6)} MB`);

    await pg.unsafe(`CREATE DATABASE "${dbName}"`);
    const dbUrl = DB.replace(/\/[^/]*$/, `/${dbName}`);
    sh(
      ["docker", "run", "-d", "--name", `${tag}-server`, "--network", `container:${netns}`]
        .concat(["-v", `${tag}-data:/data`, "-v", `${tree}:/media:ro`])
        .concat(["-e", `DATABASE_URL=${dbUrl}`, "-e", `CATODI_PUBLIC_URL=${BASE}`, MUSIC]),
    );
    const healthy = () =>
      until("the server's health", async () => (await fetch(`${BASE}/api/v1/health`).catch(() => null))?.ok, 60_000);
    const booted = Date.now();
    await healthy();
    const code = /#code=([0-9a-z]{8})/.exec(log())?.[1];
    if (!code) throw new Error(`no setup link in the log:\n${log()}`);
    step(`server up on a fresh database in ${((Date.now() - booted) / 1000).toFixed(1)} s`);

    const api = async (method: string, path: string, body?: unknown, token?: string) => {
      const res = await fetch(BASE + path, {
        method,
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      // biome-ignore lint/suspicious/noExplicitAny: answers are read field by field
      return { status: res.status, json: (text.startsWith("{") ? JSON.parse(text) : {}) as any };
    };
    const expect = (ok: unknown, what: string) => {
      if (!ok) throw new Error(what);
    };
    const device = { name: "Anna's phone", platform: "android", appVersion: "0.1.0" };

    expect((await api("GET", "/api/v1/auth/methods")).json.setupNeeded === true, "setup is not needed on a fresh db");
    const anna = {
      name: "Anna",
      password: "a good password",
      language: "de",
      libraries: [{ name: "Musik", language: null, paths: ["/media/music"] }],
      device,
    };
    const wrong = await api("POST", "/api/v1/setup", { ...anna, code: code === "a0a0a0a0" ? "b0b0b0b0" : "a0a0a0a0" });
    expect(wrong.status >= 400 && wrong.json.code !== "server.invalid-input", `a wrong code: ${wrong.status}`);
    const setup = await api("POST", "/api/v1/setup", { ...anna, code });
    expect(setup.status === 200, `setup: ${setup.status} ${JSON.stringify(setup.json)}`);
    const again = await api("POST", "/api/v1/setup", { ...anna, code });
    expect(again.status >= 400, "the used setup code worked twice");
    const signIn = await api("POST", "/api/v1/auth/password", { name: "Anna", password: "a good password", device });
    expect(signIn.status === 200, `sign-in: ${signIn.status}`);
    const token = signIn.json.token as string;
    const bad = await api("POST", "/api/v1/auth/password", { name: "Anna", password: "wrong", device });
    expect(bad.status === 401, `a wrong password: ${bad.status}`);
    step(`setup (wrong code refused: ${wrong.json.code}), password sign-in, a wrong password refused`);

    const scanStart = Date.now();
    await until("every fixture track", async () => {
      const page = await api("GET", "/api/v1/tracks?limit=200", undefined, token);
      return page.json.items?.length === library.length || undefined;
    });
    step(`first scan: ${library.length} tracks in ${((Date.now() - scanStart) / 1000).toFixed(1)} s`);
    const albums = (await api("GET", "/api/v1/albums?sort=year&order=desc", undefined, token)).json.items as {
      id: string;
      title: string;
      art: { url: string } | null;
    }[];
    const room = albums.find((a) => a.title === "The Long Room");
    expect(room?.art, `albums: ${albums.map((a) => a.title).join(", ")}`);
    const cover = await fetch(`${BASE}${room?.art?.url}?w=160`);
    expect(cover.status === 200 && cover.headers.get("content-type") === "image/jpeg", `cover: ${cover.status}`);
    const harbour = (await api("GET", "/api/v1/search?q=harbour", undefined, token)).json.tracks?.[0];
    expect(harbour?.title === "Harbour Lights", "search for harbour");
    const lyrics = (await api("GET", `/api/v1/tracks/${harbour.id}/lyrics`, undefined, token)).json;
    expect(lyrics.source === "sidecar", "sidecar lyrics");
    step(`${albums.length} albums, cover (signed, resized), search and sidecar lyrics read`);

    const lb = (await api("GET", "/api/v1/libraries", undefined, token)).json.items?.[0]?.id;
    const rescan = Date.now();
    const scan = await api("POST", `/api/v1/libraries/${lb}/scans`, undefined, token);
    expect(scan.status === 202, `rescan: ${scan.status} ${JSON.stringify(scan.json)}`);
    const done = await until("the rescan", async () => {
      const s = (await api("GET", `/api/v1/libraries/${lb}/scan`, undefined, token)).json;
      return s.jobId === scan.json.jobId && (s.state === "done" || s.state === "failed") ? s : undefined;
    });
    expect(done.state === "done" && done.added === 0 && done.removed === 0, `rescan: ${JSON.stringify(done)}`);
    const after = (await api("GET", "/api/v1/tracks?limit=200", undefined, token)).json.items?.length;
    expect(after === library.length, `tracks after the rescan: ${after}`);
    step(`rescan unchanged in ${((Date.now() - rescan) / 1000).toFixed(1)} s`);

    const original = await api("POST", "/api/v1/music/streams", { trackId: harbour.id }, token);
    const o = await fetch(BASE + original.json.url, { headers: { range: "bytes=0-99" } });
    expect(o.status === 206 && (await o.bytes()).length === 100, `original by range: ${o.status}`);
    const opus = await api("POST", "/api/v1/music/streams", { trackId: harbour.id, format: "opus" }, token);
    const t = await fetch(BASE + opus.json.url);
    const ogg = await t.bytes();
    const oggOk = new TextDecoder().decode(ogg.slice(0, 4)) === "OggS";
    expect(t.status === 200 && oggOk && ogg.length > 1000, `opus: ${t.status}, ${ogg.length} bytes`);
    step(`streams: the original by range, an Opus transcode by the image's ffmpeg (${ogg.length} bytes)`);

    // The phone's part: find the renderer's description, report it, ask for a cast URL and hand it over.
    const f: Fetch = (url, init) => fetch(url, init);
    const desc = await describeDevice(fake.location, { fetch: f });
    const cm = desc.services.find((s) => s.serviceType.includes("ConnectionManager"));
    const profile = profileFor(desc, cm ? String((await soap(f, cm, "GetProtocolInfo", {})).Sink ?? "") : "");
    const reported = await api(
      "PUT",
      `/api/v1/music/renderers/${desc.udn}`,
      {
        friendlyName: desc.friendlyName,
        model: desc.modelName,
        reachable: true,
        reason: null,
        capabilities: profile.capabilities,
      },
      token,
    );
    expect(reported.status === 200, `renderer report: ${reported.status} ${JSON.stringify(reported.json)}`);
    const choice = chooseStream(profile, {
      codec: "flac",
      lossless: true,
      bitDepth: 16,
      sampleRate: 44100,
      bitrateKbps: null,
      channels: 1,
    });
    const tracks = (await api("GET", "/api/v1/tracks?limit=200", undefined, token)).json.items as {
      id: string;
      title: string;
      path?: string;
    }[];
    const short = tracks.find((x) => x.title === "Harbour Lights") ?? tracks[0];
    const cast = await api(
      "POST",
      "/api/v1/music/cast-streams",
      { rendererId: desc.udn, trackId: short?.id, format: choice.format },
      token,
    );
    expect(
      cast.status === 200 && cast.json.absoluteUrl.startsWith(`${BASE}/s/`),
      `cast URL: ${JSON.stringify(cast.json)}`,
    );
    const renderer = createRenderer(desc, { fetch: f, profile, pollMs: 100 });
    await renderer.load(
      {
        itemId: "item-0-queue",
        url: cast.json.absoluteUrl,
        mimeType: cast.json.mimeType,
        title: short?.title ?? "",
        artist: "Ada Vale",
        album: "Fixtures",
        artUrl: cast.json.artUrl,
        durationMs: cast.json.durationMs,
        trackNumber: 1,
      } as never,
      { play: true },
    );
    await api(
      "POST",
      "/api/v1/music/rooms/report",
      { casts: [{ rendererId: desc.udn, trackId: short?.id, playing: true, positionMs: 0 }] },
      token,
    );
    const rooms = (await api("GET", "/api/v1/music/rooms", undefined, token)).json.items ?? [];
    expect(rooms[0]?.rendererId === desc.udn, `rooms: ${JSON.stringify(rooms)}`);
    const got = await until("the renderer's fetch", () => fetched.find((x) => x.url === cast.json.absoluteUrl));
    expect(got.status === 200 && got.bytes > 1000, `the renderer's fetch: ${JSON.stringify(got)}`);
    await until("the track to end on the renderer", () => fake.state().transport === "STOPPED" || undefined, 20_000);
    expect(fake.history.includes("PLAYING"), `renderer history: ${fake.history.join(", ")}`);
    step(`fake renderer (${desc.friendlyName}) played a signed cast URL to the end (${got.type}, ${got.bytes} bytes)`);

    // TOTP on, so an agent token may hold admin.write (auth spec: admin.write needs the second factor).
    const enrol = await api("POST", "/api/v1/me/totp", {}, token);
    expect(enrol.status === 201, `TOTP enrolment: ${enrol.status} ${JSON.stringify(enrol.json)}`);
    const next = authenticator(enrol.json.secret);
    const confirmed = await api("POST", "/api/v1/me/totp/confirm", { code: await next() }, token);
    expect(confirmed.status < 300 && confirmed.json.codes?.length === 10, `TOTP confirm: ${confirmed.status}`);
    const noCode = await api("POST", "/api/v1/auth/password", { name: "Anna", password: "a good password", device });
    expect(noCode.json.code === "auth.totp-required", `a password sign-in without the code: ${noCode.status}`);
    const agent = await api(
      "POST",
      "/api/v1/agent-tokens",
      { name: "claude", scopes: ["read", "admin.read", "admin.write"], expiresInDays: 30, totpCode: await next() },
      token,
    );
    expect(agent.status === 201, `agent token: ${agent.status} ${JSON.stringify(agent.json)}`);
    let id = 0;
    const rpc = async (method: string, params?: unknown) => {
      const res = await fetch(`${BASE}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${agent.json.token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      });
      // biome-ignore lint/suspicious/noExplicitAny: answers are read field by field
      const body = (await res.json()) as { result?: any; error?: unknown };
      if (!body.result || body.result.isError) throw new Error(`${method}: ${JSON.stringify(body)}`);
      return body.result;
    };
    const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
    expect(init.serverInfo?.name === "catodi-music", "the MCP server's name");
    const tools = ((await rpc("tools/list")).tools as { name: string }[]).map((x) => x.name);
    const call = async (name: string, args: unknown = {}) =>
      JSON.parse((await rpc("tools/call", { name, arguments: args })).content[0].text);
    const status = await call("server_status", { modules: true });
    expect(status.modules.includes("music.library"), "server_status lists music.library");
    const found = await call("music_search", { q: "volt" });
    expect(found.artists?.[0]?.name === "Volt/Amp", `music_search: ${JSON.stringify(found)}`);
    const health = await call("music_health");
    expect(health.counts?.untagged === 1, `music_health: ${JSON.stringify(health)}`);
    const known = JSON.stringify(await call("music_renderers", { action: "list" }));
    expect(known.includes(desc.udn), `music_renderers: ${known}`);
    step(`MCP: ${tools.length} tools; server_status, music_search, music_health, music_renderers answered`);

    // The nightly backup on the image's own pg_dump, then a restore with plain pg_restore into an empty database and
    // a second server on it with the same data volume (music spec: "a nightly .dump goes back with pg_restore").
    // A nightly may already be in the folder from the first start: wait for a dump written after the call.
    const asked = new Date(Date.now() - 1000).toISOString();
    await call("backup_now");
    const dump = await until("the backup's .dump", async () => {
      const b = await call("backups");
      const d = (b.files as { name: string; at: string }[]).find((x) => x.name.endsWith(".dump") && x.at >= asked);
      return d && (b.files as { name: string; at: string }[]).some((x) => x.name.endsWith(".json"))
        ? `${b.folder}/${d.name}`
        : undefined;
    });
    const secrets = [token, setup.json.token, agent.json.token, enrol.json.secret.replace(/\s+/g, "")];
    const leaked = leaks(log(), secrets);
    sh(["docker", "stop", `${tag}-server`]);
    const restoredUrl = DB.replace(/\/[^/]*$/, `/${dbName}_restored`);
    await pg.unsafe(`CREATE DATABASE "${dbName}_restored"`);
    sh(
      ["docker", "run", "--rm", "--network", `container:${netns}`, "-v", `${tag}-data:/data:ro`, MUSIC].concat([
        "pg_restore",
        "--no-owner",
        "--exit-on-error",
        "--single-transaction",
        `--dbname=${restoredUrl}`,
        dump,
      ]),
    );
    sh(
      ["docker", "run", "-d", "--name", `${tag}-restored`, "--network", `container:${netns}`]
        .concat(["-v", `${tag}-data:/data`, "-v", `${tree}:/media:ro`])
        .concat(["-e", `DATABASE_URL=${restoredUrl}`, "-e", `CATODI_PUBLIC_URL=${BASE}`, MUSIC]),
    );
    await healthy();
    const withCode = { name: "Anna", password: "a good password", device };
    const noCodeBack = await api("POST", "/api/v1/auth/password", withCode);
    expect(noCodeBack.json.code === "auth.totp-required", `no second factor after the restore: ${noCodeBack.status}`);
    const back = await api("POST", "/api/v1/auth/password", { ...withCode, totpCode: await next() });
    expect(back.status === 200, `sign-in after the restore: ${back.status} ${JSON.stringify(back.json)}`);
    const restoredToken = back.json.token as string;
    const kept = (await api("GET", "/api/v1/tracks?limit=200", undefined, restoredToken)).json.items?.length;
    expect(kept === library.length, `tracks after the restore: ${kept}`);
    const bundle = JSON.parse(sh(["docker", "exec", `${tag}-restored`, "bun", "cli.js", "export", "-"]));
    expect(JSON.stringify(bundle).includes("Anna"), "the exported bundle names Anna");
    step(
      `backup_now (pg_dump on the image) → pg_restore into an empty database → a second server signs Anna in with TOTP, ${kept} tracks, CLI export`,
    );

    expect(leaked.length === 0, `the server log holds ${leaked.length} secret(s)`);
    step("no session token, agent token or TOTP secret in the server log");
    console.log(`\nCatodi Music smoke passed in ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
  } finally {
    await teardown();
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (e) {
    console.error(`✗ music smoke: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
