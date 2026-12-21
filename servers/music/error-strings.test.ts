// Every error code a person can meet has a client string (packages/i18n), so the apps never fall back to "Something
// went wrong" for a refusal the server explains (MUS-17). Codes only agents, workers or services meet are listed.
import { expect, test } from "bun:test";
import { registry } from "@catodi/kernel";
import { strings } from "../../packages/i18n/index.ts";
import { MODULES } from "./app.ts";

/** Codes no app screen shows: MCP agents, transcode workers, job leases and arr webhooks read the title instead. */
const MACHINE_ONLY = /^(mcp|worker|job)\.|^request\.hook-/;

test("every server error code a person can meet has a string in packages/i18n", () => {
  const missing = registry(MODULES)
    .errors.map((e) => e.code)
    .filter((code) => !MACHINE_ONLY.test(code) && !(code in strings.en));
  expect(missing).toEqual([]);
});
