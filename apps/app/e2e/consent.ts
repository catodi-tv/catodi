// The OAuth consent page around two-step sign-in and an answered request (staging, 28 Nov 2026): Anna turns TOTP on,
// a client registers and the browser opens /oauth/authorize, as Claude Code does.
//   1. Same session as before TOTP: the consent shows and Allow goes back to the client. The cs leaves the address
//      bar, so Back, a reload and `/` never show the answered request again ("Done" above "expired" was the bug).
//   2. Signed out with TOTP on: the consent page signs in with the code and comes back to the same request.
//   3. A request that is gone: only the message, no button, and `/` is Home again.
//
//   (cd apps/app && bun run export:web) && bun apps/app/e2e/consent.ts [out dir, default .shots]
import { resolve } from "node:path";
import { strings } from "@catodi/i18n";
import { browser } from "./browser.ts";
import { start } from "./serve.ts";

const { authenticator } = (await import(resolve(import.meta.dir, "../../../tools/e2e/signin.ts"))) as {
  authenticator: (secret: string) => () => Promise<string>;
};
const en = strings.en;
const { ab, see, press, type, choose, js, fetchJson, problems } = browser(
  `consent-e2e-${process.pid}`,
  resolve(process.argv[2] ?? ".shots"),
);
const server = await start();
const url = (path: string) => server.url + path;
const REDIRECT = "http://127.0.0.1:9/cb";
const gone = en["oauth.consent-not-found"];
const text = async () => String(JSON.parse(await ab("anna", "eval", "document.body.innerText")));
const check = (ok: boolean, what: string) => {
  if (!ok) problems.push(what);
};

/** A registered client's authorize URL. */
async function authorize() {
  const reg = (await (
    await fetch(url("/oauth/register"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Probe", redirect_uris: [REDIRECT] }),
    })
  ).json()) as { client_id: string };
  const q = new URLSearchParams({
    response_type: "code",
    client_id: reg.client_id,
    redirect_uri: REDIRECT,
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    state: "st",
  });
  return url(`/oauth/authorize?${q}`);
}
/** Waits for the address bar to lose the cs (the page clears it right after reading it). */
async function noCsInUrl(step: string) {
  for (let i = 0; i < 20 && (await ab("anna", "get", "url")).includes("cs="); i++) await Bun.sleep(100);
  check(!(await ab("anna", "get", "url")).includes("cs="), `${step}: the cs stayed in the address bar`);
}
/** The answered request never shows as "Done" above "expired": a plain done text, nothing to press. */
async function notStale(step: string) {
  await Bun.sleep(1500);
  const t = await text();
  check(!t.includes(gone), `${step}: the answered request showed as expired`);
  check(t.includes(en.consentClosed), `${step}: no "${en.consentClosed}" in ${JSON.stringify(t.slice(0, 300))}`);
  const buttons = await js("anna", "document.querySelectorAll('[role=button],button').length");
  check(buttons === 0, `${step}: ${buttons} buttons next to the done text`);
}

let failed: unknown = null;
try {
  await ab("anna", "open", url(`/setup#code=${server.setupCode}`));
  await see("anna", en.setupCode);
  await press("anna", en.continue);
  await see("anna", en.yourName);
  await type("anna", en.yourName, "Anna");
  await type("anna", en.password, "a good password");
  await choose("anna", "checkbox", "movies, Language not recognised");
  await press("anna", en.setupFinish);
  await see("anna", en.homeWelcome.replace("{{name}}", "Anna"));
  await fetchJson("anna", "PATCH", "/api/v1/settings", { values: { "server.publicUrl": server.url } });
  const started = await fetchJson("anna", "POST", "/api/v1/me/totp", {});
  const totp = authenticator(started.secret);
  await fetchJson("anna", "POST", "/api/v1/me/totp/confirm", { code: await totp() });

  // 1. The session from before TOTP: consent, Allow, then Back, reload and `/`.
  await ab("anna", "open", await authorize());
  await see("anna", en.consentAllow);
  await noCsInUrl("consent");
  await press("anna", en.consentAllow);
  // Port 9 is closed, so Chromium shows its error page naming the address it was sent to.
  const leftFor = async () => (await text().catch(() => "")).includes(`${REDIRECT}?code=`);
  for (let i = 0; i < 50 && !(await leftFor()); i++) await Bun.sleep(100);
  check(await leftFor(), "allow: not back at the client with a code");
  await ab("anna", "back");
  await notStale("back");
  await ab("anna", "reload");
  await notStale("reload");
  await ab("anna", "open", url("/"));
  await see("anna", en.homeWelcome.replace("{{name}}", "Anna"));
  console.log("✓ consent-answered");

  // 2. Signed out with TOTP on: sign in with the code on the consent page, back to the same request.
  await fetchJson("anna", "POST", "/api/v1/auth/sign-out", {});
  await ab("anna", "open", await authorize());
  await see("anna", en.signInOther);
  await type("anna", en.name, "Anna");
  await type("anna", en.password, "a good password");
  await press("anna", en.signIn, true);
  await see("anna", en.totpSignIn);
  await type("anna", en.totpSignIn, await totp());
  await press("anna", en.signIn, true);
  await see("anna", en.consentAllow);
  check((await ab("anna", "get", "url")).endsWith("/oauth/consent"), "two-step sign-in: not back on the consent");
  console.log("✓ consent-after-two-step");

  // 3. Gone (here: refused in another tab's place, the server forgets it): only the message, and `/` is Home.
  await press("anna", en.deny);
  await Bun.sleep(1000);
  await ab("anna", "open", url(`/oauth/consent#cs=${"x".repeat(43)}`));
  await see("anna", gone);
  const buttons = await js("anna", "document.querySelectorAll('[role=button],button').length");
  check(buttons === 0, `gone: ${buttons} buttons next to the message`);
  await ab("anna", "open", url("/"));
  await see("anna", en.homeWelcome.replace("{{name}}", "Anna"));
  console.log("✓ consent-gone");
} catch (e) {
  failed = e;
} finally {
  await ab("anna", "close").catch(() => {});
  await server.stop();
}
for (const p of problems) console.error(`✗ ${p}`);
if (failed) console.error(failed);
process.exit(failed || problems.length ? 1 : 0);
