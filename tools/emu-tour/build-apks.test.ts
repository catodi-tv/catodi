// INFRA-23: the APK build runs as the checkout's owner, so android/ and .expo are never root-owned while Gradle runs
// (Metro in the same checkout crashed on them). A fake `docker` runs the container's script here, with a fake
// `setpriv` that records who it would run the build as.
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "build-apks.sh");
// A root-owned checkout makes the container script run the real scripts/android.sh (it overwrites
// $HOME/.gradle/gradle.properties): nothing to tell apart there, so the test never spawns it.
const rootOwned = statSync(join(import.meta.dir, "../..")).uid === 0;

test.skipIf(rootOwned)("build-apks runs the build as the checkout's owner, not root", () => {
  const dir = mkdtempSync(join(tmpdir(), "build-apks-"));
  const bin = join(dir, "bin");
  const log = join(dir, "setpriv.log");
  mkdirSync(bin);
  // docker run … <image> sh -c <script> <root> <variants>: cd to -w and run from `sh` on; everything else succeeds.
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/sh
[ "$1" = run ] || exit 0
while [ $# -gt 0 ] && [ "$1" != sh ]; do [ "$1" = -w ] && w=$2; shift; done
cd "$w" && exec "$@"
`,
  );
  writeFileSync(join(bin, "setpriv"), `#!/bin/sh\necho "$@" > "${log}"\n`);
  writeFileSync(join(bin, "bun"), "#!/bin/sh\nexit 0\n"); // patch-check --fix would run a real bun install
  for (const f of ["docker", "setpriv", "bun"]) chmodSync(join(bin, f), 0o755);
  // Its own lock: the checkout's real one is held while a real APK build runs here, and the test would wait on it.
  const lock = join(dir, "lock");
  const r = Bun.spawnSync(["sh", script, "tv"], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, BUILD_APKS_LOCK: lock },
  });
  expect(r.exitCode).toBe(0);
  expect(existsSync(lock)).toBe(true);
  const args = readFileSync(log, "utf8");
  expect(args).toContain(`--reuid=${statSync(join(import.meta.dir, "../..")).uid}`);
  expect(args).toContain("HOME=/tmp/h");
  expect(args).toContain("scripts/android.sh tv");
});

// The build takes cores 4-19 only while no full check holds a slot lock (full-check.sh), else stays on 16-19.
test("build-apks widens to 4-19 only while no full check runs", () => {
  const dir = mkdtempSync(join(tmpdir(), "build-apks-cores-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const f of ["docker", "bun"]) {
    writeFileSync(join(bin, f), "#!/bin/sh\nexit 0\n"); // bun: patch-check --fix would run a real bun install
    chmodSync(join(bin, f), 0o755);
  }
  for (const s of "abcd") writeFileSync(join(dir, `full-check.${s}.lock`), "");
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    BUILD_APKS_LOCK: join(dir, "lock"),
    FULL_CHECK_LOCKS: dir,
    EMU_CORES: "",
  };
  const run = () => Bun.spawnSync(["sh", script, "tv"], { env }).stdout.toString();
  expect(run()).toContain("cores 4-19, 4 Gradle workers");
  const held = Bun.spawn(["flock", join(dir, "full-check.c.lock"), "sleep", "30"]);
  try {
    for (
      let i = 0;
      i < 50 && Bun.spawnSync(["flock", "-n", join(dir, "full-check.c.lock"), "true"]).exitCode === 0;
      i++
    )
      Bun.sleepSync(20);
    expect(run()).toContain("cores 16-19, 2 Gradle workers");
  } finally {
    held.kill();
  }
});
