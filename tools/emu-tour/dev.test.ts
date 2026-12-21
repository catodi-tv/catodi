// dev.sh talks to its own emulator: the adb server in an emulator container also finds the other emulator in this
// network namespace, and a bare adb then failed with "more than one device/emulator"; picking the first "device" put a
// TV install on the phone when both were authorised. `up` writes the container's own serial; every adb call uses it.
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("dev.sh points adb at its own container's emulator, not the first one listed", () => {
  const dir = mkdtempSync(join(tmpdir(), "dev-sh-"));
  const bin = join(dir, "bin");
  const log = join(dir, "exec.log");
  mkdirSync(bin);
  // `docker exec <name> adb devices` lists both emulators; every other exec is recorded with its environment flags.
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/sh
case "$*" in
  "exec catodi-dev-tv-emu adb devices") printf 'List of devices attached\\nemulator-5554\\tdevice\\nemulator-5560\\tdevice\\n' ;;
  "exec catodi-dev-tv-emu cat /tmp/serial") echo emulator-5560 ;;
  *) echo "$*" >> "${log}" ;;
esac
`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  const r = Bun.spawnSync(["sh", join(import.meta.dir, "dev.sh"), "adb", "catodi-dev-tv-emu", "--", "shell", "true"], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  expect(r.exitCode).toBe(0);
  expect(readFileSync(log, "utf8").trim()).toBe(
    "exec -e ANDROID_SERIAL=emulator-5560 catodi-dev-tv-emu adb shell true",
  );
});

// INFRA-31: `expo start` (dev.sh metro) writes expo-env.d.ts and upserts its block into the app's .gitignore. The
// file is untracked and the block is committed in Expo's own form, so Metro leaves the worktree clean.
for (const app of ["app", "music"])
  test(`expo start leaves apps/${app}/.gitignore as committed and expo-env.d.ts untracked`, () => {
    const root = join(import.meta.dir, "../..");
    // @expo/cli is expo's own dependency: resolve it from where the app's expo lives.
    const expo = require.resolve("expo/package.json", { paths: [join(root, "apps", app)] });
    const merge = require(require.resolve("@expo/cli/build/src/utils/mergeGitIgnorePaths.js", { paths: [expo] })) as {
      upsertGitIgnoreContents: (path: string, contents: string) => { didMerge?: boolean } | null;
    };
    const copy = join(mkdtempSync(join(tmpdir(), "gitignore-")), ".gitignore");
    const committed = readFileSync(join(root, "apps", app, ".gitignore"), "utf8");
    writeFileSync(copy, committed);
    merge.upsertGitIgnoreContents(copy, "expo-env.d.ts");
    expect(readFileSync(copy, "utf8")).toBe(committed);
    const tracked = Bun.spawnSync(["git", "ls-files", `apps/${app}/expo-env.d.ts`], { cwd: root }).stdout.toString();
    expect(tracked).toBe("");
  });
