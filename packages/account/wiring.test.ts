// Both apps must wire every shared account flow (W14.0): each flow below is used by name in the app's own files or
// in a packages/account-ui screen the app imports (the screens both apps share), and neither app talks to these
// routes itself (a second implementation would drift); each app's routes mount the shared screens (SCREENS). Add a
// flow or screen here when the package gets one; a new app lists its folder in APPS.
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createAccount } from "./flows.ts";

const root = join(import.meta.dir, "../../apps");
const APPS = ["app", "music"];
/** Account flows that have no screen in an app yet; empty means every app has every flow. */
const NOT_YET: Record<string, string[]> = {};
/** Flows an app reaches through a shared helper rather than by name. */
const VIA: Record<string, string> = {
  "account.oidc.connect": "oidcStep(",
  "account.oidc.reauth": "oidcStep(",
  "account.oidc.disconnect": "oidcStep(",
  "account.signIn.password": "submitPassword(",
  "account.signIn.reconfirm": "submitPassword(",
};

const sources = (app: string, dirs = ["app", "src"].map((d) => join(root, app, d))) => {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (f === "node_modules" || f === "e2e") continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(f) && !f.endsWith(".test.ts") && !p.endsWith("src/api.ts"))
        out.push(readFileSync(p, "utf8"));
    }
  };
  for (const d of dirs) walk(d);
  return out.join("\n");
};

/** Each route file under app/ and the account-ui screen it must mount. */
const SCREENS: Record<string, string> = {
  "sign-in.tsx": "SignInScreen",
  "join.tsx": "Join",
  "setup.tsx": "Setup",
  "recover.tsx": "Recover",
  "connect.tsx": "Connect",
  "approve-tv.tsx": "ApproveCode",
  "approve/[ap].tsx": "Approve",
  "oauth/consent.tsx": "ConsentPage",
};

const flows = Object.entries(createAccount(() => ({}) as never)).flatMap(([group, fns]) =>
  Object.keys(fns).map((fn) => `account.${group}.${fn}`),
);

const uiDir = join(import.meta.dir, "../account-ui");
const ui = readdirSync(uiDir)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts") && f !== "index.ts")
  .map((f) => {
    const text = readFileSync(join(uiDir, f), "utf8");
    return {
      file: f,
      text,
      exports: [...text.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm)].map((m) => m[1] as string),
      imports: [...text.matchAll(/from "\.\/([\w-]+\.tsx?)"/g)].map((m) => m[1] as string),
    };
  });

/** The account-ui files an app really uses: those whose exports its own files import, and what those import. */
const usedUi = (src: string) => {
  const names = new Set(
    [...src.matchAll(/(?:import|export) (?:type )?\{([^}]*)\} from "@catodi\/account-ui"/g)].flatMap((m) =>
      (m[1] as string).split(",").map(
        (n) =>
          n
            .trim()
            .replace(/^type /, "")
            .split(" ")[0] as string,
      ),
    ),
  );
  const used = new Set(ui.filter((u) => u.exports.some((e) => names.has(e))).map((u) => u.file));
  for (const f of used) for (const i of ui.find((u) => u.file === f)?.imports ?? []) used.add(i);
  return ui.filter((u) => used.has(u.file)).map((u) => u.text);
};

for (const app of APPS) {
  test(`${app} uses every shared account flow, in its own files or in account-ui screens its routes import`, () => {
    const src = [sources(app), ...usedUi(sources(app))].join("\n");
    const missing = flows.filter(
      (f) => !src.includes(f) && !(VIA[f] && src.includes(VIA[f])) && !NOT_YET[app]?.includes(f),
    );
    expect(missing).toEqual([]);
  });

  test(`${app} mounts every shared account screen from its routes`, () => {
    const unwired = Object.entries(SCREENS).filter(([route, screen]) => {
      const file = join(root, app, "app", route);
      const text = existsSync(file) ? readFileSync(file, "utf8") : "";
      return ![...text.matchAll(/\{([^}]*)\} from "@catodi\/account-ui"/g)].some((m) =>
        (m[1] as string).split(",").some((n) => n.trim().split(" ")[0] === screen),
      );
    });
    expect(unwired).toEqual([]);
  });

  test(`${app} has no private copy of the account routes`, () => {
    const src = sources(app);
    const own = [
      "/api/v1/agent-tokens",
      "/api/v1/auth/password",
      "/api/v1/auth/recovery",
      "/api/v1/invites",
      "/api/v1/me/totp",
      "/api/v1/me/devices",
      "/api/v1/me/password",
      "/api/v1/me/reconfirm",
      "/api/v1/me/oidc",
      "/api/v1/oauth/consents",
      "/api/v1/users",
    ].filter((r) => src.includes(`"${r}`));
    expect(own).toEqual([]);
  });
}
