// The fake OIDC provider on a local port, for running the server by hand:
//   bun tools/fake-oidc/serve.ts [port]     (default 9400; client ID and secret in index.ts)
// POST /_user with a JSON user (sub, email, email_verified, name, groups…) picks who the next sign-in is;
// POST /_knobs with JSON knobs breaks one thing (index.ts). GET /_calls lists the requests it got.
import { createFakeOidc, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET } from "./index.ts";

const port = Number(process.argv[2] ?? 9400);
const fake = await createFakeOidc({ issuer: `http://127.0.0.1:${port}` });

Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch: async (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/_calls") return Response.json(fake.calls);
    if (path === "/_user" && req.method === "POST") fake.user = (await req.json()) as typeof fake.user;
    else if (path === "/_knobs" && req.method === "POST") fake.knobs = (await req.json()) as typeof fake.knobs;
    else return fake.handle(req);
    return new Response(null, { status: 204 });
  },
});
console.log(`fake OIDC on http://127.0.0.1:${port} (client ${FAKE_CLIENT_ID}, secret ${FAKE_CLIENT_SECRET})`);
