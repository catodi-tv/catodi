// `bun run dev`: everything a developer needs, with one command from a clean clone (after `bun install`):
//   1. Postgres from deploy/compose.dev.yaml, waited on until healthy (it keeps running after Ctrl-C);
//   2. the video fixtures in ./.fixtures, generated once when ffmpeg is on PATH;
//   3. every piece that exists in this checkout, each with DATABASE_URL pointing at the dev Postgres:
//      the server and the CPU worker through their own "dev" script (servers/catodi, workers/transcode),
//      a fake Radarr and Sonarr (tools/fake-arr) and the request service in front of them (tools/dev/requests.dev.yaml).
// Ctrl-C stops the pieces. `docker compose -f deploy/compose.dev.yaml down -v` removes Postgres and its data.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const DEV_DATABASE_URL = "postgres://catodi:catodi@127.0.0.1:54329/catodi";

export type Piece = { name: string; cmd: string[]; cwd: string };

const hasDevScript = (dir: string) => {
  const file = join(dir, "package.json");
  return existsSync(file) && Boolean(JSON.parse(readFileSync(file, "utf8")).scripts?.dev);
};

/** The long-running pieces present in this checkout; a missing one is skipped. */
export function pieces(root: string): Piece[] {
  const out: Piece[] = [];
  for (const [name, dir] of [
    ["server", "servers/catodi"],
    ["worker", "workers/transcode"],
  ] as const)
    if (hasDevScript(join(root, dir))) out.push({ name, cmd: ["bun", "run", "dev"], cwd: join(root, dir) });
  if (existsSync(join(root, "tools/fake-arr/serve.ts")))
    for (const kind of ["radarr", "sonarr"])
      out.push({ name: kind, cmd: ["bun", "tools/fake-arr/serve.ts", kind], cwd: root });
  if (existsSync(join(root, "servers/requests/main.ts")))
    out.push({ name: "requests", cmd: ["bun", "servers/requests/main.ts", "tools/dev/requests.dev.yaml"], cwd: root });
  return out;
}

async function prefixed(name: string, stream: ReadableStream<Uint8Array>, write: (s: string) => void) {
  let rest = "";
  const text = new TextDecoder();
  for await (const chunk of stream) {
    const lines = (rest + text.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) write(`[${name}] ${line}\n`);
  }
  if (rest) write(`[${name}] ${rest}\n`);
}

async function main(root: string) {
  const compose = ["docker", "compose", "-f", join(root, "deploy/compose.dev.yaml")];
  console.log("▶ Postgres (deploy/compose.dev.yaml)");
  if (Bun.spawnSync([...compose, "up", "-d", "--wait"], { stdout: "inherit", stderr: "inherit" }).exitCode !== 0)
    throw new Error("the dev Postgres did not come up; is Docker running?");

  if (!existsSync(join(root, ".fixtures"))) {
    if (Bun.which("ffmpeg")) {
      console.log("▶ fixtures (first run only)");
      Bun.spawnSync(["bun", "run", "fixtures"], { cwd: root, stdout: "inherit", stderr: "inherit" });
    } else console.log("· fixtures skipped: ffmpeg 7 is not on PATH (see tools/fixtures/README.md)");
  }

  const env = { ...process.env, DATABASE_URL: process.env.DATABASE_URL || DEV_DATABASE_URL };
  const running = pieces(root).map((p) => {
    console.log(`▶ ${p.name}: ${p.cmd.join(" ")}`);
    const proc = Bun.spawn(p.cmd, { cwd: p.cwd, env, stdout: "pipe", stderr: "pipe" });
    prefixed(p.name, proc.stdout, (s) => process.stdout.write(s));
    prefixed(p.name, proc.stderr, (s) => process.stderr.write(s));
    return proc;
  });
  const stop = () => {
    for (const p of running) p.kill();
    console.log(`\nPostgres keeps running; stop it with: ${compose.join(" ")} down`);
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await Promise.all(running.map((p) => p.exited));
}

if (import.meta.main) await main(resolve(import.meta.dir, "../.."));
