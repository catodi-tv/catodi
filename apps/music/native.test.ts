// MUSIC-7: the Android project `expo prebuild` makes from app.config.ts (scripts/android.sh): the household server and
// the speakers are plain http on the LAN (cleartext), the SSDP module (modules/catodi-ssdp, MUSIC-5) is linked with its
// permissions, and nothing asks for location or the microphone. iOS casts with AirPlay only (D33). Runs the real prebuild, so it rewrites android/.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = import.meta.dir;

test("the Android build allows plain http, links the SSDP module and asks for no location", () => {
  const run = Bun.spawnSync(
    ["node", "node_modules/expo/bin/cli", "prebuild", "-p", "android", "--clean", "--no-install"],
    {
      cwd: root,
      env: { ...process.env, CI: "1" },
    },
  );
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  const m = readFileSync(join(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
  expect(m).toContain('android:usesCleartextTraffic="true"');
  expect(m).toContain('android:name="android.intent.category.LAUNCHER"');
  expect(m).not.toMatch(/ACCESS_(FINE|COARSE)_LOCATION|RECORD_AUDIO/);
  // Deep links: catodi-music:// (the sign-in return address catodi-music://auth) opens Music; catodi:// is the video
  // app's and must not offer Music. The QR scanner's camera is asked for but optional.
  const schemes = [...m.matchAll(/<data android:scheme="([^"]+)"\/>/g)].map((x) => x[1]);
  expect(schemes).toContain("catodi-music");
  expect(schemes).not.toContain("catodi");
  expect(m).toContain('android:name="android.permission.CAMERA"');
  expect(m).toMatch(/android:name="android.hardware.camera" android:required="false"/);
  expect(readFileSync(join(root, "android/app/build.gradle"), "utf8")).toContain("applicationId 'tv.catodi.music'");
  // Autolinking finds the local module; its manifest (multicast lock, network state) merges at build time.
  const linked = Bun.spawnSync(["node", "node_modules/expo/bin/autolinking", "resolve", "-p", "android", "--json"], {
    cwd: root,
  });
  const modules = JSON.parse(linked.stdout.toString()).modules as { packageName: string }[];
  expect(modules.map((x) => x.packageName)).toContain("catodi-ssdp");
}, 60_000);

test("iOS links the AirPlay button and no SSDP module (AirPlay only, D33)", () => {
  const linked = Bun.spawnSync(["node", "node_modules/expo/bin/autolinking", "resolve", "-p", "apple", "--json"], {
    cwd: root,
  });
  const modules = JSON.parse(linked.stdout.toString()).modules as { packageName: string; modules?: unknown[] }[];
  expect(modules.map((x) => x.packageName)).not.toContain("catodi-ssdp");
  expect(modules.map((x) => x.packageName)).toContain("catodi-airplay");
}, 60_000);
