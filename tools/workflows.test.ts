// The workflows' safety rules: this repository is public, so anyone's pull request may start what listens to one.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Job = {
  "runs-on"?: string;
  strategy?: { matrix: { machine?: string[] } };
  uses?: string;
  needs?: string[];
  permissions?: unknown;
};
type Workflow = { on: Record<string, unknown>; permissions?: unknown; jobs: Record<string, Job> };

const dir = join(import.meta.dir, "../.github/workflows");
const workflows = readdirSync(dir).map((file) => {
  const text = readFileSync(join(dir, file), "utf8");
  return { file, text, ...(Bun.YAML.parse(text) as Workflow) };
});

test("every job runs on GitHub's own runners, never on a self-hosted one", () => {
  for (const { file, jobs } of workflows)
    for (const [id, job] of Object.entries(jobs))
      for (const on of job.strategy?.matrix.machine ?? [job["runs-on"] ?? job.uses])
        expect(on, `${file} ${id}`).toMatch(/^(ubuntu-latest|ubuntu-24\.04-arm|\.\/\.github\/workflows\/.+)$/);
});

test("a pull request's code gets no secret and no write token", () => {
  const onPull = workflows.filter((w) => "pull_request" in w.on);
  expect(onPull.map((w) => w.file)).toEqual(["tests.yml"]);
  for (const { text, permissions, jobs } of onPull) {
    expect(text).not.toMatch(/secrets[.:[]|github\.token/);
    expect(permissions).toEqual({ contents: "read" });
    for (const job of Object.values(jobs)) expect(job.permissions).toBeUndefined();
  }
  // pull_request_target has a write token: it must never fetch the pull request's code.
  for (const { on, text } of workflows)
    if ("pull_request_target" in on) expect(text).not.toMatch(/actions\/checkout|gh pr checkout|git (clone|fetch)/);
});

test("nothing is released without the tests", () => {
  const jobs = workflows.find((w) => w.file === "release.yml")?.jobs;
  expect(jobs?.tests?.uses).toBe("./.github/workflows/tests.yml");
  expect(jobs?.release?.needs).toContain("tests");
});

// Bun 1.4.5 closed connections without saying so, and ffmpeg 8 then lost the start of a film: only tests on the images'
// own Bun can see such a thing.
test("the tests, the apps and the images use one Bun", () => {
  const root = join(import.meta.dir, "..");
  const images = ["servers/catodi", "servers/music", "workers/transcode"].map((d) =>
    readFileSync(join(root, d, "Dockerfile"), "utf8"),
  );
  const found = [...workflows.map((w) => w.text), ...images].flatMap((t) =>
    [...t.matchAll(/\bbun[@:](\d+\.\d+\.\d+)/g)].map((m) => m[1]),
  );
  expect(found.length).toBeGreaterThan(5);
  expect([...new Set(found)]).toHaveLength(1);
});
