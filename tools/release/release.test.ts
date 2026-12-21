import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadExpected, merge, type RowResult } from "@catodi/matrix/matrix.ts";
import { notes, release } from "./index.ts";

// A throwaway git repo with one commit; the report is written for its HEAD.
const repo = mkdtempSync(join(tmpdir(), "catodi-release-"));
const git = (...args: string[]) =>
  Bun.spawnSync(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" })
    .stdout.toString()
    .trim();
let sha = "";
beforeAll(() => {
  git("init", "-q");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a");
  git("add", ".");
  git("commit", "-qm", "one");
  sha = git("rev-parse", "HEAD");
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

const expected = loadExpected();
const ids = Object.keys(expected);
const now = new Date("2026-11-24T00:00:00Z");
function writeReport(rows: Partial<RowResult>[], forSha = sha) {
  const results = rows.map(
    (r): RowResult => ({ sha: forSha, runner: "main", status: "pass", startedAt: "", seconds: 1, id: "", ...r }),
  );
  writeFileSync(join(repo, "matrix-report.json"), JSON.stringify(merge(expected, results, forSha, now)));
}
const green = () =>
  ids.map((id) => ({
    id,
    cases: Object.fromEntries(
      Object.entries(expected[id]?.cases ?? {}).map(([c, o]) => [c, { outcome: o, seconds: 1 }]),
    ),
  }));
function run(...args: string[]) {
  const lines: string[] = [];
  const code = release(args, repo, undefined, (l) => lines.push(l));
  return { code, out: lines.join("\n"), tags: git("tag", "-l") };
}

test("a planted failure blocks the release and tags nothing", () => {
  writeReport(green().map((r) => (r.id === "cpu" ? { ...r, status: "fail", detail: "h264: planted" } : r)));
  const r = run("0.1.0");
  expect(r.code).toBe(1);
  expect(r.out).toContain("cpu: fail (h264: planted)");
  expect(r.tags).toBe("");
});

test("no report, a report for another commit, or pending rows block it too", () => {
  rmSync(join(repo, "matrix-report.json"), { force: true });
  expect(run("0.1.0").out).toContain("no matrix-report.json");
  writeReport(green(), "0".repeat(40));
  expect(run("0.1.0").out).toContain(`not for ${sha}`);
  writeReport(green().filter((r) => r.id === "install" || r.id === "cpu"));
  const r = run("0.1.0");
  expect(r.code).toBe(1);
  expect(r.out).toContain("nvenc: pending (runner gpu-nvenc: not registered");
  expect(r.tags).toBe("");
});

test("cases that no longer match expected.yaml block it, even when the row says pass", () => {
  writeReport(
    green().map((r) =>
      r.id === "videotoolbox"
        ? { ...r, cases: { "h264-sdr": r.cases["h264-sdr"] ?? { outcome: "pass" as const, seconds: 1 } } }
        : r,
    ),
  );
  expect(run("0.1.0").out).toContain("videotoolbox: its cases no longer match");
});

test("a skip needs a known row and a reason", () => {
  writeReport(green().filter((r) => r.id !== "c1-hello"));
  expect(run("0.1.0", "--skip", "c1-hello").out).toContain("needs a written reason");
  expect(run("0.1.0", "--skip", "c2=because").out).toContain("--skip c2: no such row");
  expect(run("0.1").code).toBe(2);
  expect(git("tag", "-l")).toBe("");
});

test("green (or skipped with a reason) tags HEAD with the release notes", () => {
  writeReport(green().filter((r) => r.id !== "c1-hello"));
  const r = run("0.1.0", "--skip", "c1-hello=C1 Developer Mode expired");
  expect(r.code).toBe(0);
  expect(r.tags).toBe("v0.1.0");
  expect(git("rev-list", "-n", "1", "v0.1.0")).toBe(sha);
  expect(git("tag", "-l", "--format=%(contents)", "v0.1.0")).toBe(
    notes("0.1.0", sha, { "c1-hello": "C1 Developer Mode expired" }),
  );
  expect(notes("0.1.0", sha, { "c1-hello": "x" })).toContain("Rows skipped by the owner:\n- c1-hello: x");
});

test("--push pushes the tag and the version image tags, only after the tag was made", () => {
  writeReport(green());
  const calls: string[] = [];
  const code = release(
    ["0.2.0", "--push"],
    repo,
    (argv) => {
      calls.push(argv.slice(0, 4).join(" "));
      return { code: 0, out: argv[1] === "rev-parse" ? sha : "" };
    },
    () => {},
  );
  expect(code).toBe(0);
  expect(calls).toEqual([
    "git rev-parse HEAD",
    "git tag -a v0.2.0",
    "git push origin v0.2.0",
    "docker buildx imagetools create",
    "docker buildx imagetools create",
  ]);
});
