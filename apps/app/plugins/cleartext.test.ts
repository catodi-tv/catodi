// The Music image installs only Music's packages, so the shared plugin must find expo from the app it configures
// (the Music image build failed with "Cannot find module 'expo/config-plugins'" from apps/app/plugins).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the cleartext plugin takes expo from the configured app's folder", () => {
  const root = mkdtempSync(join(tmpdir(), "cleartext-"));
  try {
    const dir = join(root, "node_modules/expo");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), '{"name":"expo","version":"0.0.0"}');
    writeFileSync(
      join(dir, "config-plugins.js"),
      "exports.withAndroidManifest = (c) => ({ ...c, fromProject: true });",
    );
    const plugin = require("./cleartext.js");
    expect(plugin({ _internal: { projectRoot: root } }).fromProject).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
