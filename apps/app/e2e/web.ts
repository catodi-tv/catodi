// The M1 web flows end to end (roadmap W1.8) against a throwaway server (e2e/serve.ts), in Chromium through
// agent-browser, with a screenshot and an axe run of every screen at 390, 768, 1024, 1440 and TV 1920 px:
//   setup with the code from the log → home → admin (people, invite, sign-in, devices, agents, one person, secret
//   page) → two-step sign-in on → consent page → an agent's Tier 2 call approved on the approval page → a second person joins by invite →
//   approves a TV code, which the TV then collects → profile picker after signing in again → recovery link →
//   not found.
//
//   (cd apps/app && bun run export:web) && bun apps/app/e2e/web.ts [out dir, default .shots]
//
// Exits 1 when a step fails, axe reports a violation, or a page scrolls sideways. One browser per person; widths
// change the viewport only (no screen here has a pointer-specific layout yet).
import { writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { strings } from "@catodi/i18n";
import { browser } from "./browser.ts";
import { start } from "./serve.ts";

const out = resolve(process.argv[2] ?? ".shots");
// The authenticator codes, as tools/e2e/signin.ts makes them (a dynamic import keeps it out of the app's typecheck).
const { authenticator } = (await import(resolve(import.meta.dir, "../../../tools/e2e/signin.ts"))) as {
  authenticator: (secret: string) => () => Promise<string>;
};
const de = strings.de;
const en = strings.en;
const it = strings.it;
const { ab, see, press, tap, menu, choose, find, type, js, fetchJson, shoot, problems } = browser(
  `w18-e2e-${process.pid}`,
  out,
);

const server = await start();
const url = (path: string) => server.url + path;
let failed: unknown = null;
try {
  // First run: the admin, in German (the longest labels, ui-rules §1.5).
  await ab("anna", "open", url(`/setup#code=${server.setupCode}`));
  await see("anna", en.setupCode);
  await shoot("anna", "setup-code");
  await press("anna", en.continue);
  await see("anna", en.yourName);
  await type("anna", en.yourName, "Anna");
  await type("anna", en.password, "a good password");
  await press("anna", `${en.language}:`);
  await ab("anna", "wait", "[role=menuitemradio]");
  await ab("anna", "find", "role", "menuitemradio", "click", "--name", "Deutsch");
  await choose("anna", "checkbox", "movies, Language not recognised");
  await shoot("anna", "setup");
  await press("anna", en.setupFinish);
  await see("anna", de.homeWelcome.replace("{{name}}", "Anna"));
  if ((await ab("anna", "get", "url")).includes("#")) problems.push("setup: the code stayed in the address bar");
  await shoot("anna", "home");

  // An https install reached over plain http on the LAN (W8b.4): the session survives a reload. 127.0.0.1 counts as
  // a secure origin to Chromium, so this needs the machine's LAN address; skipped where there is none.
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((a) => a?.family === "IPv4" && !a.internal)?.address;
  if (lan) {
    const pub = { values: { "server.publicUrl": "https://media.example.org" } };
    await fetchJson("anna", "PATCH", "/api/v1/settings", pub);
    await ab("dora", "open", `http://${lan}:${new URL(server.url).port}/`);
    await see("dora", en.signInOther);
    await type("dora", en.name, "Anna");
    await type("dora", en.password, "a good password");
    await press("dora", en.signIn, true);
    await see("dora", de.homeWelcome.replace("{{name}}", "Anna"));
    await ab("dora", "reload");
    await see("dora", de.homeWelcome.replace("{{name}}", "Anna"));
    // Back to what setup filled in from its own request.
    await fetchJson("anna", "PATCH", "/api/v1/settings", { values: { "server.publicUrl": server.url } });
    console.log("✓ lan-http-sign-in");
  } else console.log("- lan-http-sign-in skipped: no LAN address");

  // Admin shell.
  await menu("anna", de.profileMenu.replace("{{name}}", "Anna"), de.adminTitle);
  await see("anna", de.inviteSomeone);
  await shoot("anna", "admin-people");
  await press("anna", de.inviteSomeone);
  await press("anna", de.inviteMake);
  await see("anna", de.linkOnce);
  const invite = await ab("anna", "get", "text", '[data-testid="once-link"]');
  if (!invite.includes("/join#t=")) throw new Error(`no invite link: ${invite}`);
  await shoot("anna", "admin-invite");
  // Below 1024 the admin sections are a menu beside Back (W8.10), not links.
  const section = async (current: string, next: string) => {
    await press("anna", de.sectionPick.replace("{{name}}", current));
    await find("anna", "role", "menuitemradio", "click", "--name", next);
  };
  await section(de.adminUsers, de.adminSignIn);
  await see("anna", de.passwordModeLabel);
  await shoot("anna", "admin-sign-in");
  await section(de.adminSignIn, de.adminDevices);
  await see("anna", "Anna");
  await shoot("anna", "admin-devices");
  await ab("anna", "open", url("/settings/secrets/auth.oidcClientSecret"));
  await see("anna", de.secretNotSet);
  await shoot("anna", "secret");

  // Two-step sign-in first: an agent token with admin.write needs TOTP on and a code (auth spec §13).
  await ab("anna", "open", url("/settings/security"));
  await see("anna", de.totpStart);
  await press("anna", de.totpStart);
  await ab("anna", "wait", '[data-testid="totp-secret"]');
  const totp = authenticator(await ab("anna", "get", "text", '[data-testid="totp-secret"]'));
  await type("anna", de.totpCode, await totp());
  await press("anna", de.totpTurnOn);
  await ab("anna", "wait", '[data-testid="recovery-codes"]');
  await press("anna", de.done);

  // Consent page: an agent token that may change things, then its Tier 2 call waits for the approval page.
  await ab("anna", "open", url("/settings"));
  await see("anna", de.devicesTitle);
  await shoot("anna", "settings");
  await ab("anna", "open", url("/settings/agents"));
  await see("anna", de.agentNew);
  await type("anna", de.agentName, "Claude");
  await choose("anna", "checkbox", de.scopeAdminWrite);
  await shoot("anna", "agents");
  await press("anna", de.agentMake);
  await see("anna", de.stepUpAsk);
  await type("anna", de.totpCode, await totp());
  await press("anna", de.continue);
  await see("anna", de.agentTokenOnce);
  const agentToken = await ab("anna", "get", "text", '[data-testid="agent-token"]');
  const rpc = await fetch(url("/mcp"), {
    method: "POST",
    headers: { authorization: `Bearer ${agentToken}`, "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "invites", arguments: { action: "create", role: "manager" } },
    }),
  }).then((r) => r.json() as Promise<{ result?: { content?: { text: string }[] } }>);
  const approvalUrl = (JSON.parse(rpc.result?.content?.[0]?.text ?? "{}") as { approval?: { url?: string } }).approval
    ?.url;
  if (!approvalUrl) throw new Error(`no approval: ${JSON.stringify(rpc)}`);
  await ab("anna", "open", url(new URL(approvalUrl).pathname));
  await see("anna", de.approvalAgent.replace("{{agent}}", "Claude"));
  await shoot("anna", "approval");
  await press("anna", de.approve);
  await see("anna", de.approvalApproved);
  await ab("anna", "open", url("/admin/agents"));
  await see("anna", "Claude");
  await shoot("anna", "admin-agents");

  // A second person joins by the invite, in Italian, and approves a TV.
  await ab("bruno", "open", invite);
  await see("bruno", "Anna");
  await shoot("bruno", "join");
  await type("bruno", strings.en.yourName, "Bruno");
  await press("bruno", `${en.language}:`);
  await ab("bruno", "wait", "[role=menuitemradio]");
  await ab("bruno", "find", "role", "menuitemradio", "click", "--name", "Italiano");
  await press("bruno", strings.en.joinButton);
  await see("bruno", it.homeWelcome.replace("{{name}}", "Bruno"));
  const tv = await fetch(url("/api/v1/device-codes"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ device: { name: "Living room TV", platform: "webos", appVersion: "0.1.0" } }),
  }).then((r) => r.json() as Promise<{ code: string; pollToken: string }>);
  await menu("bruno", it.profileMenu.replace("{{name}}", "Bruno"), it.approveTvTitle);
  await see("bruno", it.approveTvCodeLabel);
  await shoot("bruno", "approve-tv");
  await type("bruno", it.approveTvCodeLabel, `${tv.code.slice(0, 4)} ${tv.code.slice(4)}`);
  await press("bruno", it.continue);
  await see("bruno", "Living room TV");
  await shoot("bruno", "approve-tv-confirm");
  await press("bruno", it.approve);
  await see("bruno", it.approveTvDone);
  const polled = await fetch(url("/api/v1/device-codes/poll"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pollToken: tv.pollToken }),
  }).then((r) => r.json() as Promise<{ state: string; signedIn?: { me: { person: { name: string } } } }>);
  if (polled.state !== "approved" || polled.signedIn?.me.person.name !== "Bruno")
    throw new Error(`the TV did not get Bruno's session: ${JSON.stringify(polled)}`);

  // Admin view of one person, now that there are two.
  await ab("anna", "open", url("/admin"));
  await see("anna", "Bruno");
  await tap("anna", "Bruno");
  await see("anna", de.userRecoveryMake);
  await shoot("anna", "admin-person");
  await press("anna", de.userRecoveryMake);
  await see("anna", de.linkOnce);
  const recovery = await ab("anna", "get", "text", '[data-testid="once-link"]');

  // Sign out and in again with a second profile: the picker comes first.
  await fetchJson("anna", "POST", "/api/v1/profiles", { name: "Kids", kidsMaxAge: 6 });
  await ab("anna", "open", url("/"));
  await see("anna", de.homeWelcome.replace("{{name}}", "Anna"));
  await menu("anna", de.profileMenu.replace("{{name}}", "Anna"), de.signOut);
  // Signed out, the page follows the browser's language again.
  await see("anna", en.signInOther);
  await shoot("anna", "sign-in");
  await type("anna", en.name, "Anna");
  await type("anna", en.password, "a good password");
  await press("anna", en.signIn, true);
  // Two-step sign-in is on since the agent token: the code is asked next.
  await see("anna", en.totpSignIn);
  await type("anna", en.totpSignIn, await totp());
  await press("anna", en.signIn, true);
  await see("anna", de.profilesTitle);
  await see("anna", "Kids");
  await shoot("anna", "profiles");
  // Right after the sign-in the picker must be passed first: no way to the editor yet.
  if (await js("anna", `document.body.innerText.includes(${JSON.stringify(de.profilesManage)})`))
    throw new Error("profiles: 'Profile verwalten' shown while a pick is due");
  await tap("anna", "Anna");
  await see("anna", de.homeWelcome.replace("{{name}}", "Anna"));
  // Opened later, the picker leads to the profile editor.
  await ab("anna", "open", url("/profiles"));
  await press("anna", de.profilesManage);
  await see("anna", de.profilesManageIntro);
  await ab("anna", "open", url("/profiles"));
  await see("anna", "Kids");
  await tap("anna", "Kids");
  await see("anna", de.homeWelcome.replace("{{name}}", "Anna"));

  // Bruno lost his phone: the recovery link signs a new browser in.
  await ab("carla", "open", recovery);
  await see("carla", strings.en.recoverIntro);
  await shoot("carla", "recover");
  await press("carla", strings.en.recoverButton);
  await see("carla", it.homeWelcome.replace("{{name}}", "Bruno"));

  await ab("carla", "open", url("/no-such-page"));
  await see("carla", it.notFoundTitle);
  await shoot("carla", "not-found");
} catch (e) {
  failed = e;
  for (const who of ["anna", "bruno", "carla", "dora"])
    await ab(who, "screenshot", join(out, `failed-${who}.png`)).catch(() => {});
} finally {
  for (const who of ["anna", "bruno", "carla", "dora"]) await ab(who, "close").catch(() => {});
  await server.stop();
}

writeFileSync(join(out, "axe.txt"), problems.length ? `${problems.join("\n")}\n` : "no violations\n");
if (failed) console.error(`✗ ${failed instanceof Error ? failed.message : failed}`);
if (problems.length) console.error(problems.join("\n"));
process.exit(failed || problems.length ? 1 : 0);
