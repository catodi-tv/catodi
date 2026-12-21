// `bun tools/release <version> [--report matrix-report.json] [--skip <row>=<reason>]... [--push]`
// Tags HEAD as v<version> only when matrix-report.json is green for exactly this commit (architecture §16,
// principle 4). A row that did not pass blocks the release unless the owner skips it with a written reason; the reasons
// go into the tag message, which is the release notes. With --push it pushes the tag and adds the version tag to
// the images CI pushed as :<sha>. Nothing is tagged or uploaded when a check fails.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { judge, loadExpected, type Report, type Row } from "@catodi/matrix/matrix.ts";

const REGISTRY = "ghcr.io/catodi-tv";
const IMAGES = ["catodi", "catodi-worker"];

/** Why this report may not release this commit; empty when it may. */
export function problems(
  report: Report | undefined,
  expected: Record<string, Row>,
  sha: string,
  skips: Record<string, string>,
): string[] {
  if (!report) return ["no matrix-report.json: run the release matrix (release.yml) for this commit first"];
  const out: string[] = [];
  if (report.sha !== sha) out.push(`the report is for ${report.sha}, not for ${sha}`);
  for (const [id, reason] of Object.entries(skips)) {
    if (!expected[id]) out.push(`--skip ${id}: no such row`);
    if (!reason.trim()) out.push(`--skip ${id}: a skipped row needs a written reason`);
  }
  for (const [id, row] of Object.entries(expected)) {
    if (skips[id]?.trim()) continue;
    const r = report.rows.find((x) => x.id === id);
    if (!r) out.push(`${id}: missing from the report`);
    else if (r.status !== "pass") out.push(`${id}: ${r.status}${r.detail ? ` (${r.detail.split("\n")[0]})` : ""}`);
    // Judged again against today's expectations, in case matrix/expected.yaml changed after the run.
    else if (row.cases && judge(row, r.cases ?? {}) !== "pass") {
      out.push(`${id}: its cases no longer match matrix/expected.yaml`);
    }
  }
  return out;
}

export function notes(version: string, sha: string, skips: Record<string, string>): string {
  const skipped = Object.entries(skips).map(([id, reason]) => `- ${id}: ${reason.trim()}`);
  return [
    `Catodi v${version}`,
    "",
    `Release matrix green for ${sha}.`,
    ...(skipped.length ? ["", "Rows skipped by the owner:", ...skipped] : []),
  ].join("\n");
}

type Run = (argv: string[]) => { code: number; out: string };
const runLocal =
  (cwd: string): Run =>
  (argv) => {
    const r = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe" });
    return { code: r.exitCode ?? 1, out: r.stdout.toString() + r.stderr.toString() };
  };

/** The whole command; returns the exit code. `run` is injected by the tests. */
export function release(args: string[], cwd: string, run: Run = runLocal(cwd), log = console.log): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      report: { type: "string", default: "matrix-report.json" },
      skip: { type: "string", multiple: true, default: [] },
      push: { type: "boolean", default: false },
      expected: { type: "string" },
    },
  });
  const version = positionals[0] ?? "";
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) {
    log("usage: bun tools/release <version, e.g. 0.1.0> [--report <file>] [--skip row=reason]... [--push]");
    return 2;
  }
  const skips: Record<string, string> = {};
  for (const s of values.skip) {
    const at = s.indexOf("=");
    skips[at < 0 ? s : s.slice(0, at)] = at < 0 ? "" : s.slice(at + 1);
  }
  const sha = run(["git", "rev-parse", "HEAD"]).out.trim();
  const path = join(cwd, values.report);
  const report = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Report) : undefined;
  const found = problems(report, loadExpected(values.expected), sha, skips);
  if (found.length) {
    log(`✗ not releasing v${version}:`);
    for (const p of found) log(`  - ${p}`);
    return 1;
  }
  const tag = `v${version}`;
  for (const argv of [
    ["git", "tag", "-a", tag, "-m", notes(version, sha, skips), sha],
    ...(values.push
      ? [
          ["git", "push", "origin", tag],
          ...IMAGES.map((i) => [
            "docker",
            "buildx",
            "imagetools",
            "create",
            "-t",
            `${REGISTRY}/${i}:${version}`,
            `${REGISTRY}/${i}:${sha}`,
          ]),
        ]
      : []),
  ]) {
    const r = run(argv);
    if (r.code !== 0) {
      log(`✗ ${argv.slice(0, 3).join(" ")} failed: ${r.out.trim()}`);
      return 1;
    }
  }
  log(`✓ tagged ${tag} at ${sha}${values.push ? ", pushed the tag and the image tags" : ""}`);
  return 0;
}

if (import.meta.main) process.exit(release(Bun.argv.slice(2), process.cwd()));
