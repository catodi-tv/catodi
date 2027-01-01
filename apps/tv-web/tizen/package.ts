// Packages dist/web as a Samsung Tizen .wgt in dist/: stages dist/tizen (the build, config.xml, the icon, and
// Samsung's webapis.js loaded before main.js), then signs and zips it with Samsung's `tizen` CLI (Tizen Studio web
// CLI, from Samsung's public docs). Run it in the image of ./Dockerfile, which carries the CLI.
// Signing: a throwaway author certificate made on every run (random password, never kept) plus Tizen Studio's
// bundled public distributor certificate. That proves the package is well formed and signable; a retail TV
// installs only with a Samsung-issued certificate tied to its DUID (it needs a Samsung account).
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Samsung's Product API loader, served by the TV itself at $WEBAPIS; webOS has no such path, so only here. */
export const WEBAPIS = '<script src="$WEBAPIS/webapis/webapis.js"></script>';

/** index.html with webapis.js loaded before the app script (discover.ts reads `webapis` at start). */
export function tizenHtml(html: string): string {
  const at = html.indexOf('<script src="./main.js"');
  if (at < 0) throw new Error("index.html: main.js script tag not found");
  return `${html.slice(0, at)}${WEBAPIS}\n    ${html.slice(at)}`;
}

/**
 * A Tizen signing profile: our author key, then Tizen Studio's public default distributor (`<tools>` is the SDK's
 * tools folder; the distributor password is the public one Tizen Studio ships for that key).
 */
export function profilesXml(name: string, authorP12: string, authorPw: string, tools: string): string {
  const d = `${tools}/certificate-generator/certificates/distributor`;
  const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<profiles active="${attr(name)}" version="3.1">
<profile name="${attr(name)}">
<profileitem ca="" distributor="0" key="${attr(authorP12)}" password="${attr(authorPw)}" rootca=""/>
<profileitem ca="${attr(`${d}/tizen-distributor-ca.cer`)}" distributor="1" key="${attr(`${d}/tizen-distributor-signer.p12`)}" password="tizenpkcs12passfordsigner" rootca=""/>
<profileitem ca="" distributor="2" key="" password="" rootca=""/>
</profile>
</profiles>
`;
}

if (import.meta.main) {
  const app = join(import.meta.dir, "..");
  const dist = join(app, "dist");
  const stage = join(dist, "tizen");
  rmSync(stage, { recursive: true, force: true });
  cpSync(join(dist, "web"), stage, { recursive: true });
  cpSync(join(import.meta.dir, "config.xml"), join(stage, "config.xml"));
  cpSync(join(import.meta.dir, "icon.png"), join(stage, "icon.png"));
  writeFileSync(join(stage, "index.html"), tizenHtml(readFileSync(join(stage, "index.html"), "utf8")));

  if (!Bun.which("tizen")) {
    console.error("tizen CLI not found: run this in the image of apps/tv-web/tizen/Dockerfile. Staged in dist/tizen.");
    process.exit(1);
  }
  const run = (...args: string[]) => {
    const r = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
    const out = r.stdout.toString() + r.stderr.toString();
    // The CLI exits 0 on some failures, so its own error words count too.
    if (r.exitCode !== 0 || /\b(ERROR|Failed|failed)\b/.test(out)) {
      console.error(out);
      console.error(`✗ ${args.slice(0, 2).join(" ")} failed`);
      process.exit(1);
    }
    return out;
  };
  const sdk = join(Bun.which("tizen") as string, "../../../.."); // <sdk>/tools/ide/bin/tizen
  const keys = mkdtempSync(join(tmpdir(), "catodi-tizen-"));
  const pw = crypto.randomUUID();
  const p12 = join(keys, "author.p12");
  // Not `tizen certificate`: it signs with a CA of Tizen Studio's that ended on 1 January 2027.
  const key = ["-genkeypair", "-alias", "catodi", "-keyalg", "RSA", "-keysize", "2048", "-validity", "30"];
  const store = ["-storetype", "PKCS12", "-keystore", p12, "-storepass", pw, "-keypass", pw];
  run(join(sdk, "jdk/bin/keytool"), ...key, "-dname", "CN=Catodi CI", ...store);
  // The profile is written by hand: `tizen security-profiles add` stores passwords in files only the IDE's keyring
  // writes, so the CLI then fails with "Invalid password" in a container. Plain values are fine in a throwaway one.
  const data = /TIZEN_SDK_DATA_PATH=(.+)/.exec(readFileSync(join(sdk, "sdk.info"), "utf8"));
  if (!data) throw new Error("sdk.info: no TIZEN_SDK_DATA_PATH");
  const profiles = join((data[1] as string).trim(), "profile/profiles.xml");
  mkdirSync(dirname(profiles), { recursive: true });
  writeFileSync(profiles, profilesXml("catodi-ci", p12, pw, join(sdk, "tools")));
  run("tizen", "package", "-t", "wgt", "-s", "catodi-ci", "--", stage);
  rmSync(profiles);
  rmSync(keys, { recursive: true, force: true });
  const wgt = readdirSync(stage).find((f) => f.endsWith(".wgt"));
  if (!wgt) {
    console.error("✗ tizen package wrote no .wgt");
    process.exit(1);
  }
  // An unsigned package is written with only a warning, so the signatures are checked here.
  const names = Bun.spawnSync(["unzip", "-Z1", join(stage, wgt)])
    .stdout.toString()
    .split("\n");
  if (names.indexOf("author-signature.xml") < 0 || names.indexOf("signature1.xml") < 0) {
    console.error("✗ the .wgt is not signed (author-signature.xml or signature1.xml missing)");
    process.exit(1);
  }
  renameSync(join(stage, wgt), join(dist, wgt));
  console.log(`tv-web: dist/${wgt}`);
}
