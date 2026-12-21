// tools/replay-report (replay.ts): reads one playback report through the admin API and writes its two failing tests.
//   bun tools/replay-report rp_… [--url http://localhost:8080] [--token-file <path>]
// The token (an admin session or an agent token with admin.read) is read from --token-file or $CATODI_TOKEN and
// never printed. Writes into this checkout: packages/playback-decision/replays/, workers/transcode/replays/.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { argvTest, decisionTest, type ReplayInput } from "./replay.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { url: { type: "string", default: "http://localhost:8080" }, "token-file": { type: "string" } },
});
const rp = positionals[0];
if (!rp || !/^rp_[0-9a-z]{26}$/.test(rp)) {
  console.error("usage: bun tools/replay-report rp_… [--url <server>] [--token-file <path>]");
  process.exit(2);
}
const token = values["token-file"] ? readFileSync(values["token-file"], "utf8").trim() : process.env.CATODI_TOKEN;
if (!token) {
  console.error("no token: pass --token-file or set CATODI_TOKEN (admin.read)");
  process.exit(2);
}
const res = await fetch(new URL(`/api/v1/playback-reports/${rp}`, values.url), {
  headers: { authorization: `Bearer ${token}` },
});
if (!res.ok) {
  console.error(`GET report: ${res.status} ${await res.text()}`);
  process.exit(1);
}
const report = (await res.json()) as ReplayInput;
const root = resolve(import.meta.dir, "../..");
const write = (dir: string, text: string) => {
  mkdirSync(join(root, dir), { recursive: true });
  const path = join(dir, `${rp}.test.ts`);
  writeFileSync(join(root, path), text);
  console.log(path);
};
write("packages/playback-decision/replays", decisionTest(report));
const argv = argvTest(report);
if (argv) write("workers/transcode/replays", argv);
else console.error("no worker capture in this report: no buildArgv case");
