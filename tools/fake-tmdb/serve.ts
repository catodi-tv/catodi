// The fake TMDB and AniList on a local port, for running the server by hand:
//   bun tools/fake-tmdb/serve.ts [port] [host]    (default 7357 on 127.0.0.1; token: FAKE_TMDB_TOKEN; AniList at
//   POST /anilist). A server reaches it with CATODI_TMDB_BASE=http://<host>:<port> (tests only).
// GET /_calls lists the requests it got.
import { createFakeTmdb, FAKE_TMDB_TOKEN } from "./index.ts";

const port = Number(process.argv[2] ?? 7357);
const fake = createFakeTmdb();
Bun.serve({
  hostname: process.argv[3] ?? "127.0.0.1",
  port,
  fetch: (req) => (new URL(req.url).pathname === "/_calls" ? Response.json(fake.calls) : fake.handle(req)),
});
console.log(`fake TMDB on http://${process.argv[3] ?? "127.0.0.1"}:${port} (Bearer ${FAKE_TMDB_TOKEN})`);
