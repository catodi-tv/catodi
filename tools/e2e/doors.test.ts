// The W1.10 security review as tests, against the real composition (servers/catodi buildApp) on a throwaway schema:
// every admin route refuses an anonymous caller, a viewer and an admin on a kids profile; CORS is open only where
// tv-web needs it and never with credentials; a cookie write from another origin is refused; agent tokens and
// session tokens open only their own doors; the proxy header counts nowhere but the proxy routes.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { strings } from "@catodi/i18n";
import { fromBase32, hotp, notePeer, stepAt } from "@catodi/identity";
import { createLogger } from "@catodi/kernel";
import { buildApp } from "@catodi/server/app.ts";

const data = mkdtempSync(join(tmpdir(), "catodi-doors-"));
for (const d of ["movies", "old"]) mkdirSync(join(data, "media", d), { recursive: true });
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `w1_10_doors_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = new Bun.SQL(DB, { max: 1 });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const lines: string[] = [];
const { app, close } = await buildApp({
  env: { CATODI_DATA: data, CATODI_MEDIA: join(data, "media"), DATABASE_URL: `${DB}?search_path=${schema}` },
  log: createLogger("warn", (l) => lines.push(l)),
});
afterAll(async () => {
  await close();
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.close();
  rmSync(data, { recursive: true, force: true });
  // Closing the composition and dropping the schema took over the default 5 s on a busy box (the full check).
}, 30_000);

const ORIGIN = "http://catodi.local:7787";
let ip = 0;
type Opts = { token?: string; body?: unknown; headers?: Record<string, string> };
async function call(method: string, path: string, o: Opts = {}) {
  const req = new Request(ORIGIN + path, {
    method,
    redirect: "manual",
    headers: {
      ...(o.body === undefined ? {} : { "content-type": "application/json" }),
      ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
      ...o.headers,
    },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  notePeer(req, `198.51.100.${++ip % 250}`); // a new address each call: the throttles stay out of the way
  return app.fetch(req);
}
// biome-ignore lint/suspicious/noExplicitAny: bodies are checked by the assertions
const json = async (r: Response): Promise<any> => r.json();
const phone = { name: "Phone", platform: "ios", appVersion: "0.1.0" };

// The household: Anna (admin) by setup, Bruno (viewer) by invite, a second session of Anna on a kids profile.
const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
const setup = await json(
  await call("POST", "/api/v1/setup", {
    body: { code, name: "Anna", password: "a good password", language: "en", libraries: [], device: phone },
  }),
);
const anna: string = setup.token;
const annaId: string = setup.me.person.id;
const invite = await json(await call("POST", "/api/v1/invites", { token: anna, body: { role: "viewer" } }));
const joined = await json(
  await call("POST", "/api/v1/invites/accept", {
    body: { token: invite.link.url.split("#t=")[1], name: "Bruno", language: "en", device: phone },
  }),
);
const bruno: string = joined.token;
const brunoId: string = joined.me.person.id;
const kidsProfile = await json(
  await call("POST", "/api/v1/profiles", { token: anna, body: { name: "Kids", kidsMaxAge: 6 } }),
);
const signIn = { name: "Anna", password: "a good password", device: phone };
const kids: string = (await json(await call("POST", "/api/v1/auth/password", { body: signIn }))).token;
expect((await call("POST", `/api/v1/profiles/${kidsProfile.id}/select`, { token: kids, body: {} })).status).toBe(200);

const library = await json(
  await call("POST", "/api/v1/libraries", {
    token: anna,
    body: { name: "Movies", language: null, paths: [join(data, "media/movies")] },
  }),
);

/** A valid call for every admin route; a new admin route without one here fails the first test. */
const flags = { request: true, autoApprove: false, download: true, manageCollections: false };
const ADMIN: Record<string, { path: string; body?: unknown }> = {
  listActivity: { path: "/api/v1/activity" },
  getSettings: { path: "/api/v1/settings" },
  updateSettings: { path: "/api/v1/settings", body: { values: { "server.name": "Pwned" } } },
  setSecret: { path: "/api/v1/settings/secrets/auth.oidcClientSecret", body: { value: "x".repeat(40) } },
  clearSecret: { path: "/api/v1/settings/secrets/auth.oidcClientSecret" },
  setUserAccess: {
    path: `/api/v1/users/${brunoId}/access`,
    body: { role: "admin", flags, libraries: null, disabled: false },
  },
  testMail: { path: "/api/v1/mail/test", body: { to: "x@example.com" } },
  listLibraries: { path: "/api/v1/libraries" },
  createLibrary: { path: "/api/v1/libraries", body: { name: "X", language: null, paths: [join(data, "media")] } },
  listFolders: { path: "/api/v1/libraries/folders" },
  updateLibrary: { path: `/api/v1/libraries/${library.id}`, body: { name: "Pwned" } },
  deleteLibrary: { path: `/api/v1/libraries/${library.id}` },
  listUsers: { path: "/api/v1/users" },
  createUser: {
    path: "/api/v1/users",
    body: { name: "Mallory", language: "en", access: { role: "admin", flags, libraries: null } },
  },
  getUser: { path: `/api/v1/users/${annaId}` },
  updateUser: { path: `/api/v1/users/${brunoId}`, body: { name: "Pwned" } },
  deleteUser: { path: `/api/v1/users/${brunoId}` },
  listUserDevices: { path: `/api/v1/users/${annaId}/devices` },
  revokeUserDevice: { path: `/api/v1/users/${annaId}/devices/dv_00000000000000000000000000` },
  listInvites: { path: "/api/v1/invites" },
  createInvite: { path: "/api/v1/invites", body: { role: "manager" } },
  revokeInvite: { path: `/api/v1/invites/${invite.invite.id}` },
  createRecoveryLink: { path: `/api/v1/users/${annaId}/recovery-link` },
  resetUserTotp: { path: `/api/v1/users/${brunoId}/totp` },
  testOidc: { path: "/api/v1/auth/oidc/test" },
  // Owner-or-admin routes: everyone's list, and someone else's token.
  listAgentTokens: { path: "/api/v1/agent-tokens?all=true" },
  revokeAgentToken: { path: "/api/v1/agent-tokens/ag_00000000000000000000000000" },
  listBackups: { path: "/api/v1/backups" },
  runBackup: { path: "/api/v1/backups" },
  listJobs: { path: "/api/v1/jobs" },
  runJobNow: { path: "/api/v1/jobs/jb_00000000000000000000000000/run-now" },
  cancelJob: { path: "/api/v1/jobs/jb_00000000000000000000000000/cancel" },
  listWorkers: { path: "/api/v1/workers" },
  approveWorkerEnrolment: { path: "/api/v1/workers/enrolments/approve", body: { userCode: "1234 5678" } },
  revokeWorker: { path: "/api/v1/workers/wk_00000000000000000000000000" },
  listPlaybackSessions: { path: "/api/v1/playback-sessions" },
  stopPlaybackSession: { path: "/api/v1/playback-sessions/ps_00000000000000000000000000/stop" },
  listPlaybackReports: { path: "/api/v1/playback-reports" },
  getPlaybackReport: { path: "/api/v1/playback-reports/rp_00000000000000000000000000" },
  resolvePlaybackReport: {
    path: "/api/v1/playback-reports/rp_00000000000000000000000000/resolve",
    body: { resolution: "Pwned" },
  },
  diagnosePlayback: { path: "/api/v1/playback-diagnoses", body: { itemId: "it_0000000000000000", platform: "webos" } },
  listSelftests: { path: "/api/v1/playback/selftests" },
  createRequestTarget: {
    path: "/api/v1/request-targets",
    body: { name: "Films", kind: "movie", language: null, url: "http://evil.test" },
  },
  updateRequestTarget: {
    path: "/api/v1/request-targets/tg_00000000000000000000000000",
    body: { url: "http://evil.test" },
  },
  deleteRequestTarget: { path: "/api/v1/request-targets/tg_00000000000000000000000000" },
  setRequestTargetSecret: {
    path: "/api/v1/request-targets/tg_00000000000000000000000000/secret",
    body: { value: "x" },
  },
  connectRequestTargetHook: { path: "/api/v1/request-targets/tg_00000000000000000000000000/hook" },
  disconnectRequestTargetHook: { path: "/api/v1/request-targets/tg_00000000000000000000000000/hook" },
  testRequestTarget: { path: "/api/v1/request-targets/test", body: { targetId: "tg_00000000000000000000000000" } },
  startScan: { path: `/api/v1/libraries/${library.id}/scans` },
  getLibraryScan: { path: `/api/v1/libraries/${library.id}/scan` },
  listDuplicates: { path: `/api/v1/libraries/${library.id}/duplicates` },
  dismissDuplicate: {
    path: "/api/v1/duplicates/dismiss",
    body: { a: "mf_0000000000000000", b: "mf_1111111111111111" },
  },
  getLibraryHealth: { path: "/api/v1/library-health" },
  listHealthIssues: { path: "/api/v1/library-health/issues?kind=missing" },
  retryUnreadable: { path: "/api/v1/library-health/retry-unreadable" },
  forgetMissing: { path: "/api/v1/library-health/forget-missing", body: { files: ["mf_0000000000000000"] } },
  getDiscFilms: { path: "/api/v1/library-health/discs/mf_0000000000000000" },
  repackDisc: { path: "/api/v1/library-health/discs/mf_0000000000000000/repack", body: {} },
  cancelRepackDisc: { path: "/api/v1/library-health/discs/mf_0000000000000000/repack" },
  listTrash: { path: "/api/v1/trash" },
  listTrashTitles: { path: "/api/v1/trash/titles" },
  getTitleFiles: { path: "/api/v1/titles/ti_0000000000000000/files" },
  planFileChange: {
    path: "/api/v1/library-files/plan",
    body: { change: { action: "trash", file: "mf_0000000000000000" } },
  },
  startFileChange: {
    path: "/api/v1/library-files/changes",
    body: { change: { action: "trash", file: "mf_0000000000000000" }, plan: "x" },
  },
  listFileChanges: { path: "/api/v1/library-files/changes" },
  cancelFileChange: { path: "/api/v1/library-files/changes/jb_00000000000000000000000000" },
  listContentReports: { path: "/api/v1/content-reports" },
  resolveContentReport: {
    path: "/api/v1/content-reports/cr_00000000000000000000000000/resolve",
    body: { state: "fixed", resolution: "x" },
  },
  listUnmatchedTitles: { path: "/api/v1/unmatched-titles" },
  findMatchCandidates: { path: "/api/v1/titles/ti_0000000000000000/candidates" },
  identifyTitle: { path: "/api/v1/titles/ti_0000000000000000/identify", body: { tmdb: { kind: "movie", id: 238 } } },
  editTitle: { path: "/api/v1/titles/ti_0000000000000000", body: { language: "de", name: "Pwned" } },
  refreshTitle: { path: "/api/v1/titles/ti_0000000000000000/refresh" },
  fixEpisode: { path: "/api/v1/versions/mf_0000000000000000/episode", body: { season: 1, episode: 2 } },
};

type Op = { method: string; path: string; id: string };
const doc = JSON.parse(readFileSync(resolve(import.meta.dir, "../../servers/catodi/openapi.json"), "utf8"));
const adminOps: Op[] = Object.entries(doc.paths as Record<string, Record<string, Record<string, unknown>>>).flatMap(
  ([path, item]) =>
    Object.entries(item)
      .filter(([, op]) => op["x-catodi-admin"])
      .map(([method, op]) => ({ method: method.toUpperCase(), path, id: String(op.operationId) })),
);

test("every admin route has a sample call here", () => {
  expect(adminOps.length).toBeGreaterThan(20);
  expect(adminOps.map((o) => o.id).filter((id) => !ADMIN[id])).toEqual([]);
});

test("every admin route refuses: nobody 401, a viewer 403, an admin on a kids profile 403 kids-profile", async () => {
  const seen: string[] = [];
  const wrong: string[] = [];
  for (const op of adminOps) {
    const s = ADMIN[op.id];
    if (!s) continue;
    const anon = await call(op.method, s.path, { body: s.body });
    const viewer = await call(op.method, s.path, { token: bruno, body: s.body });
    const child = await call(op.method, s.path, { token: kids, body: s.body });
    // revokeAgentToken looks the token up first: an unknown one is 404 for everyone signed in.
    const signedInRefusal = op.id === "revokeAgentToken" ? [404] : [403];
    seen.push(
      `${op.id} ${anon.status} ${viewer.status} ${child.status} ${op.id === "revokeAgentToken" ? "" : (await json(child)).code}`,
    );
    if (anon.status !== 401 || !signedInRefusal.includes(viewer.status) || !signedInRefusal.includes(child.status))
      wrong.push(seen.at(-1) ?? "");
  }
  expect(wrong).toEqual([]);
  for (const line of seen.filter((l) => !l.startsWith("revokeAgentToken")))
    expect(line).toEndWith("access.kids-profile");
  // Nothing changed: Bruno is still a viewer called Bruno, the library and the invite are still there.
  const users = await json(await call("GET", "/api/v1/users", { token: anna }));
  expect(users.items.map((u: { name: string; access: { role: string } }) => [u.name, u.access.role])).toEqual([
    ["Anna", "admin"],
    ["Bruno", "viewer"],
  ]);
  expect((await json(await call("GET", "/api/v1/libraries", { token: anna }))).items).toHaveLength(1);
  expect((await json(await call("GET", "/api/v1/invites", { token: anna }))).items).toHaveLength(0); // used by Bruno
});

test("a kids profile makes no agent token, approves no TV and changes no password", async () => {
  const token = await call("POST", "/api/v1/agent-tokens", {
    token: kids,
    body: { name: "x", scopes: ["admin.write"], expiresInDays: 30 },
  });
  expect([token.status, (await json(token)).code]).toEqual([403, "access.kids-profile"]);
  const tv = await json(
    await call("POST", "/api/v1/device-codes", { body: { device: { ...phone, name: "TV", platform: "webos" } } }),
  );
  const approve = await call("POST", `/api/v1/device-codes/${tv.code}/approve`, { token: kids, body: {} });
  expect([approve.status, (await json(approve)).code]).toEqual([403, "access.kids-profile"]);
  const pw = await call("PUT", "/api/v1/me/password", { token: kids, body: { password: "another good one" } });
  expect([pw.status, (await json(pw)).code]).toEqual([403, "access.kids-profile"]);
  // The /link page does not take a kids session as its sign-in either.
  const link = await call("GET", `/link?code=${tv.code}`, { token: kids });
  expect(link.status).toBe(200);
  expect(await link.text()).toContain('name="password"');
});

test("CORS: open without credentials on discovery and tv-web's routes only; nowhere on admin routes", async () => {
  const evil = "http://evil.example";
  for (const path of ["/api/v1/hello", "/api/v1/health", "/api/v1/me", "/api/v1/profiles", "/api/v1/device-codes"]) {
    const pre = await call("OPTIONS", path, {
      headers: {
        origin: evil,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
    expect(pre.headers.get("access-control-allow-credentials")).toBeNull();
  }
  for (const path of ["/api/v1/users", "/api/v1/settings", "/api/v1/invites", "/api/v1/agent-tokens", "/mcp"]) {
    const r = await call("GET", path, { token: anna, headers: { origin: evil } });
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
  }
});

test("a cookie write from another origin, or without one, is refused; the same origin works", async () => {
  const web = await call("POST", "/api/v1/auth/password", {
    body: { ...signIn, device: { ...phone, platform: "web" } },
  });
  const cookie = (web.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  expect(cookie).toMatch(/^catodi_session=ctk_s_/);
  expect(web.headers.get("set-cookie")).toContain("HttpOnly");
  const body = { name: "Guest" };
  for (const headers of <Record<string, string>[]>[{ cookie, origin: "http://evil.example" }, { cookie }]) {
    const r = await call("POST", "/api/v1/profiles", { body, headers });
    expect([r.status, (await json(r)).code]).toEqual([403, "auth.origin-refused"]);
  }
  expect((await call("POST", "/api/v1/profiles", { body, headers: { cookie, origin: ORIGIN } })).status).toBe(201);
});

test("tokens open only their own doors; the proxy header counts nowhere but the proxy routes", async () => {
  const made = await json(
    await call("POST", "/api/v1/agent-tokens", {
      token: anna,
      body: { name: "Agent", scopes: ["admin.read"], expiresInDays: 30 },
    }),
  );
  const rpc = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  expect((await call("POST", "/mcp", { token: made.token, body: rpc })).status).toBe(200);
  expect((await call("POST", "/mcp", { token: anna, body: rpc })).status).toBe(401);
  expect((await call("POST", "/mcp", { body: rpc })).status).toBe(401);
  expect((await call("GET", "/api/v1/me", { token: made.token })).status).toBe(401);
  const cross = await call("POST", "/mcp", {
    token: made.token,
    body: rpc,
    headers: { origin: "http://evil.example" },
  });
  expect(cross.status).toBe(403);

  const header = { "x-auth-request-email": "anna@example.com", "x-catodi-proxy-secret": "x".repeat(40) };
  expect((await call("GET", "/api/v1/me", { headers: header })).status).toBe(401);
  expect((await call("GET", "/api/v1/users", { headers: header })).status).toBe(401);
  // Proxy sign-in is off (no trusted proxy): the generic refusal.
  const proxy = await call("POST", "/api/v1/auth/proxy", { body: { device: phone }, headers: header });
  expect([proxy.status, (await json(proxy)).code]).toEqual([401, "auth.sign-in-failed"]);
});

test("unauthenticated token doors give nothing away for a wrong token", async () => {
  const wrong = "A".repeat(43);
  const inspect = await call("POST", "/api/v1/invites/inspect", { body: { token: wrong } });
  expect([inspect.status, (await json(inspect)).code]).toEqual([404, "invite.invalid"]);
  const redeem = await call("POST", "/api/v1/auth/recovery/redeem", { body: { token: wrong, device: phone } });
  expect(redeem.status).toBe(404);
  const poll = await call("POST", "/api/v1/device-codes/poll", { body: { pollToken: `ctk_d_${wrong}` } });
  expect(await json(poll)).toEqual({ state: "expired" });
  const again = await call("POST", "/api/v1/setup", {
    body: { code, name: "M", password: "a good password", language: "en", libraries: [], device: phone },
  });
  expect([again.status, (await json(again)).code]).toEqual([404, "setup.done"]);
  // Hello names the server and nothing else.
  expect(Object.keys(await json(await call("GET", "/api/v1/hello"))).sort()).toEqual(["id", "name", "product"]);
});

test("MCP: a recovery link waits for approval and only the approver sees it; removing a library is confirmed", async () => {
  // admin.write needs Anna's TOTP and a code (auth spec §13): this test acts as her authenticator app. The previous
  // step confirms the enrolment, the next one makes the token, so no step is used twice.
  const scopes = ["admin.read", "admin.write"];
  const refused = await call("POST", "/api/v1/agent-tokens", {
    token: anna,
    body: { name: "Helper", scopes, expiresInDays: 30 },
  });
  expect([refused.status, (await json(refused)).code]).toEqual([403, "auth.second-factor-required"]);
  const key = fromBase32((await json(await call("POST", "/api/v1/me/totp", { token: anna, body: {} }))).secret);
  const at = (d: number) => hotp(key, stepAt(Date.now()) + d);
  expect((await call("POST", "/api/v1/me/totp/confirm", { token: anna, body: { code: at(-1) } })).status).toBe(200);
  const made = await json(
    await call("POST", "/api/v1/agent-tokens", {
      token: anna,
      body: { name: "Helper", scopes, expiresInDays: 30, totpCode: at(1) },
    }),
  );
  let n = 0;
  const tool = async (name: string, args: object) => {
    const body = { jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name, arguments: args } };
    return JSON.parse((await json(await call("POST", "/mcp", { token: made.token, body }))).result.content[0].text);
  };

  const asked = await tool("user_recovery_link", { user: brunoId });
  expect(asked.status).toBe("approval-required");
  expect(JSON.stringify(asked)).not.toContain("/recover#");
  const ap = asked.approvalId as string;
  expect((await tool("user_recovery_link", { user: brunoId, approvalId: ap })).code).toBe("mcp.approval-pending");
  expect((await call("POST", `/api/v1/approvals/${ap}/approve`, { token: kids, body: {} })).status).toBe(403);
  expect((await call("POST", `/api/v1/approvals/${ap}/approve`, { token: anna, body: {} })).status).toBe(200);
  const done = await tool("user_recovery_link", { user: brunoId, approvalId: ap });
  expect(done.shownToApprover).toBe(true);
  expect(JSON.stringify(done)).not.toContain("/recover#");
  const page = await json(await call("GET", `/api/v1/approvals/${ap}`, { token: anna }));
  expect(page.result.url).toMatch(/\/recover#t=/);
  // Shown once.
  expect((await json(await call("GET", `/api/v1/approvals/${ap}`, { token: anna }))).result).toBeUndefined();

  const lib = await json(
    await call("POST", "/api/v1/libraries", {
      token: anna,
      body: { name: "Old", language: null, paths: [join(data, "media/old")] },
    }),
  );
  const confirm = await tool("library_manage", { action: "delete", library: lib.id });
  expect(confirm.status).toBe("confirmation-required");
  expect(confirm.summary).toContain('"Old"');
  const removed = await tool("library_manage", {
    action: "delete",
    library: lib.id,
    confirmToken: confirm.confirmToken,
  });
  expect(removed).toEqual({ removed: lib.id });
});

// --- W5.6: the wave 5 doors (OIDC callback, OAuth endpoints, TOTP), against the real composition ---

const publicUrl = (url: string) =>
  call("PATCH", "/api/v1/settings", { token: anna, body: { values: { "server.publicUrl": url } } });

test("W5.6: without a public URL the OAuth doors are 404 and OIDC is off with a translated page, never a redirect", async () => {
  // Setup recorded the address its browser used; a household behind a proxy may clear it.
  expect((await publicUrl("")).status).toBe(200);
  for (const p of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/mcp"])
    expect((await call("GET", p)).status).toBe(404);
  expect((await call("GET", "/oauth/authorize?client_id=x")).status).toBe(404);
  expect((await call("POST", "/oauth/register", { body: { redirect_uris: ["https://a.example/cb"] } })).status).toBe(
    404,
  );
  const start = await call("GET", "/api/v1/auth/oidc/start", { headers: { "accept-language": "de" } });
  expect(start.status).toBe(404);
  expect(start.headers.get("location")).toBeNull();
  expect(start.headers.get("x-frame-options")).toBe("DENY");
  expect(await start.text()).toContain(strings.de["oidc.off"]);
  // A callback nobody started: refused back to the sign-in screen with a code the app translates, nothing signed in.
  const cb = await call("GET", "/api/v1/auth/oidc/callback?state=x&code=y");
  expect(cb.status).toBe(303);
  expect(cb.headers.get("location")).toBe("/sign-in?error=oidc.off");
  expect(cb.headers.get("set-cookie") ?? "").not.toContain("catodi_session=ctk");
});

test("W5.6: the OAuth dance on the real composition; its token opens /mcp only; a kids profile approves nothing", async () => {
  expect((await publicUrl(ORIGIN)).status).toBe(200);
  const meta = await json(await call("GET", "/.well-known/oauth-authorization-server"));
  expect(meta.issuer).toBe(ORIGIN);
  const discovery = await call("GET", "/.well-known/oauth-protected-resource/mcp", {
    headers: { origin: "https://x" },
  });
  expect(discovery.headers.get("access-control-allow-origin")).toBe("*");
  expect(discovery.headers.get("access-control-allow-credentials")).toBeNull();

  const redirect = "http://127.0.0.1:9/cb";
  const reg = await json(
    await call("POST", "/oauth/register", { body: { client_name: "Doors", redirect_uris: [redirect] } }),
  );
  const verifier = "v".repeat(43);
  const challenge = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({
    response_type: "code",
    client_id: reg.client_id,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "s1",
    scope: "read",
  });
  const consent = async () =>
    (await call("GET", `/oauth/authorize?${q}`)).headers.get("location")?.split("#cs=")[1] ?? "";
  // A redirect that is not registered: the HTML page, never a redirect to it.
  const bad = await call(
    "GET",
    `/oauth/authorize?${q}`.replace(encodeURIComponent(redirect), encodeURIComponent("https://evil.example/cb")),
  );
  expect([bad.status, bad.headers.get("location")]).toEqual([400, null]);

  const forKids = await consent();
  const kidsApprove = await call("POST", `/api/v1/oauth/consents/${forKids}/approve`, {
    token: kids,
    body: { scopes: ["read"], name: "Doors" },
  });
  expect([kidsApprove.status, (await json(kidsApprove)).code]).toEqual([403, "access.kids-profile"]);
  // Bruno cannot take a consent Anna looked at first.
  const cs = await consent();
  expect((await call("GET", `/api/v1/oauth/consents/${cs}`, { token: anna })).status).toBe(200);
  expect((await call("GET", `/api/v1/oauth/consents/${cs}`, { token: bruno })).status).toBe(404);
  const approved = await json(
    await call("POST", `/api/v1/oauth/consents/${cs}/approve`, {
      token: anna,
      body: { scopes: ["read"], name: "Doors" },
    }),
  );
  const back = new URL(approved.redirectUrl);
  expect([back.origin + back.pathname, back.searchParams.get("state"), back.searchParams.get("iss")]).toEqual([
    redirect,
    "s1",
    ORIGIN,
  ]);
  const form = (body: Record<string, string>) =>
    app.fetch(
      new Request(`${ORIGIN}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body).toString(),
      }),
    );
  const tok = await json(
    await form({
      grant_type: "authorization_code",
      code: back.searchParams.get("code") ?? "",
      redirect_uri: redirect,
      client_id: reg.client_id,
      code_verifier: verifier,
    }),
  );
  expect(tok.scope).toBe("read");
  // Rule 8: an OAuth access token is an agent token: /mcp only.
  expect((await call("GET", "/api/v1/me", { token: tok.access_token })).status).toBe(401);
  const list = await call("POST", "/mcp", {
    token: tok.access_token,
    body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  });
  expect(list.status).toBe(200);
  // The refresh token opens nothing either.
  expect((await call("POST", "/mcp", { token: tok.refresh_token, body: {} })).status).toBe(401);
  expect((await call("GET", "/api/v1/me", { token: tok.refresh_token })).status).toBe(401);
});

// These bodies carry no Content-Length, so the body limit reads them into a new Request: the peer must go with it, or
// every such client shares one key (found in W5.6).
test("W5.6: register is throttled per address on the real composition (10 an hour)", async () => {
  const asPeer = (path: string, body?: unknown) => {
    const req = new Request(ORIGIN + path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    notePeer(req, "192.0.2.77");
    return app.fetch(req);
  };
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++)
    statuses.push((await asPeer("/oauth/register", { redirect_uris: ["https://a.example/cb"] })).status);
  expect(statuses).toEqual([...Array(10).fill(201), 429]);
});
