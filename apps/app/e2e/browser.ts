// Chromium through agent-browser for the web flows (web.ts, library.ts): one session per person, a screenshot and an
// axe run of the current page at every width, and the problems found on the way.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export const WIDTHS = [390, 768, 1024, 1440, 1920];

export function browser(tag: string, out: string) {
  mkdirSync(out, { recursive: true });
  const problems: string[] = [];

  /** agent-browser in this run's session `who`; resolves with stdout, rejects on a failed command. */
  async function ab(who: string, ...cmd: string[]): Promise<string> {
    const p = Bun.spawn(["agent-browser", "--session", `${tag}-${who}`, ...cmd], { stdout: "pipe", stderr: "pipe" });
    const [text, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    if (code !== 0) throw new Error(`${who}: agent-browser ${cmd.join(" ")}: ${err.trim() || text.trim()}`);
    return text.trim();
  }
  const see = (who: string, text: string, ms = 10000) => ab(who, "wait", "--text", text, "--timeout", String(ms));
  /**
   * `find` that waits up to 10 s for its element. Text alone is no sign the element is usable: on a full page load the
   * screens render behind the inert loading cover (app/_layout.tsx) and remount when the person's language arrives,
   * so `see` can match text that is gone or not yet reachable a moment later (slow CI runners hit that gap). A button
   * also shows before its data does and stays disabled until then (My list's toggle, W8b.8).
   */
  async function find(who: string, ...args: string[]) {
    for (let i = 0; ; i++) {
      try {
        return await ab(who, "find", ...args);
      } catch (e) {
        if (i === 20 || !/No element found|none match name|is covered by|is disabled/.test(String(e))) throw e;
        await Bun.sleep(500);
      }
    }
  }
  /** `exact`: "Sign in" would otherwise also match "Sign in with a code from another device". */
  const press = (who: string, name: string, exact = false) =>
    find(who, "role", "button", "click", "--name", name, ...(exact ? ["--exact"] : []));
  /** Clicks the element showing `text`. */
  const tap = (who: string, text: string) => find(who, "text", text, "click");
  const choose = (who: string, role: "radio" | "checkbox" | "link" | "menuitem", name: string) =>
    find(who, "role", role, "click", "--name", name);
  /** An entry of the avatar's menu (W6.0: Admin, "Sign in a TV" and Sign out live there); `label` is its name. */
  async function menu(who: string, label: string, item: string) {
    await press(who, label);
    await choose(who, "menuitem", item);
  }
  const type = (who: string, label: string, value: string) =>
    find(who, "role", "textbox", "fill", value, "--name", label);
  const js = async (who: string, code: string) => JSON.parse((await ab(who, "eval", code)) || "null");
  /** A same-origin API call from the page, with its session cookie (writes need the Origin, which the page sends). */
  const fetchJson = (who: string, method: string, path: string, body?: unknown) =>
    js(
      who,
      `fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { "content-type": "application/json" }${
        body ? `, body: ${JSON.stringify(JSON.stringify(body))}` : ""
      } }).then((r) => r.status === 204 ? null : r.json())`,
    );

  /** Screenshot and axe of the current page at every width. */
  async function shoot(who: string, name: string) {
    for (const width of WIDTHS) {
      await ab(who, "set", "viewport", String(width), width === 1920 ? "1080" : "900");
      await ab(who, "wait", "300");
      const shot = `${name}-${width}.png`;
      await ab(who, "screenshot", "--full", join(out, shot));
      const a11y = JSON.parse((await ab(who, "a11y", "--json")) || "{}");
      for (const v of a11y?.data?.violations ?? [])
        problems.push(`${shot}: axe ${v.id} (${v.impact}) on ${v.nodeCount ?? v.nodes?.length ?? "?"} nodes`);
      const sideways = Number(await ab(who, "eval", "document.documentElement.scrollWidth - innerWidth")) || 0;
      if (sideways > 0) problems.push(`${shot}: scrolls sideways by ${sideways} px`);
    }
    await ab(who, "set", "viewport", "390", "900");
    await ab(who, "wait", "300"); // let the layout settle, or the next click lands where a button was a moment ago
    console.log(`✓ ${name}`);
  }

  return { ab, see, press, tap, menu, choose, find, type, js, fetchJson, shoot, problems };
}
