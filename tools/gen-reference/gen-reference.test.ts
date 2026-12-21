import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineModule, defineSetting, registry } from "@catodi/kernel";
import { z } from "zod";
import { MODULES, render, stale } from "./index.ts";

test("docs/reference matches the code (run `bun run reference` after changing a setting, env var or error)", () => {
  expect(stale(MODULES)).toEqual([]);
});

test("changing a setting without regenerating is caught", () => {
  const dir = mkdtempSync(join(tmpdir(), "gen-reference-"));
  const setting = {
    key: "backup.folder",
    schema: z.string(),
    default: "/data/backups",
    reason: "Backups belong on another disk than the database.",
    effect: "Where the nightly backup is written.",
  };
  const before = [defineModule({ id: "core.backup", settings: [defineSetting(setting)] })];
  for (const [name, body] of Object.entries(render(registry(before)))) writeFileSync(join(dir, name), body);
  expect(stale(before, dir)).toEqual([]);
  const after = [defineModule({ id: "core.backup", settings: [defineSetting({ ...setting, default: "/backups" })] })];
  expect(stale(after, dir)).toEqual(["settings.md"]);
});

test("settings render with reason, effect and schema; secrets hide their default", () => {
  const out = render(
    registry([
      defineModule({
        id: "core.mail",
        settings: [
          defineSetting({
            key: "mail.password",
            schema: z.string(),
            default: "",
            reason: "r | x",
            effect: "e",
            secret: true,
          }),
        ],
      }),
    ]),
  )["settings.md"];
  expect(out).toContain("## `mail.password`");
  expect(out).toContain('- Schema: `{"type":"string"}`');
  expect(out).toContain("not set (secret");
});

test("MCP tools render with scope, input and covered routes", () => {
  const out = render(
    registry([
      defineModule({
        id: "core.libraries",
        mcpTools: [
          {
            name: "libraries",
            description: "Lists and changes libraries.",
            scope: "admin.write",
            input: z.object({ id: z.string() }),
            covers: ["createLibrary"],
            run: async () => ({}),
          },
        ],
      }),
    ]),
  )["mcp-tools.md"];
  expect(out).toContain("## `libraries`\n\n- Scope: `admin.write`");
  expect(out).toContain('"required":["id"]');
  expect(out).toContain("- Covers: `createLibrary`");
});
