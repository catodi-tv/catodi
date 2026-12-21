import { expect, test } from "bun:test";
import { join } from "node:path";

// A child that registers the cleanup, says "ready" and waits; the signal must run the cleanup once, then exit.
const child = (body: string) =>
  Bun.spawn(
    [
      "bun",
      "-e",
      `import { cleanupOnSignal } from ${JSON.stringify(join(import.meta.dir, "signals.ts"))};
       const run = cleanupOnSignal(async () => { await Bun.sleep(20); console.log("cleaned"); });
       ${body}
       console.log("ready");
       setInterval(() => {}, 1000);`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );

async function untilReady(p: ReturnType<typeof child>) {
  const reader = p.stdout.getReader();
  let out = "";
  while (!out.includes("ready")) {
    const { value, done } = await reader.read();
    if (done) break;
    out += new TextDecoder().decode(value);
  }
  return async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return out;
      out += new TextDecoder().decode(value);
    }
  };
}

for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)
  test(`${signal} mid-run runs the cleanup once, then exits ${code}`, async () => {
    const p = child("");
    const rest = await untilReady(p);
    p.kill(signal);
    expect(await p.exited).toBe(code);
    expect((await rest()).match(/cleaned/g)).toHaveLength(1);
  });

test("a cleanup already run from finally does not run again on a signal", async () => {
  const p = child("await run(); await run();");
  const rest = await untilReady(p);
  p.kill("SIGINT");
  expect(await p.exited).toBe(130);
  expect((await rest()).match(/cleaned/g)).toHaveLength(1);
});

test("two cleanups (the flow's, then serve.ts's) both run on a signal, the newest first, before the exit", async () => {
  const p = child(`cleanupOnSignal(async () => { await Bun.sleep(50); console.log("flow"); });`);
  const rest = await untilReady(p);
  p.kill("SIGTERM");
  expect(await p.exited).toBe(143);
  const out = await rest();
  expect(out.match(/flow|cleaned/g)).toEqual(["flow", "cleaned"]);
});

test("a flow that is done and waiting (exitCode set) still cleans up on Ctrl-C but exits with its own result", async () => {
  for (const code of [0, 1]) {
    const p = child(`process.exitCode = ${code};`);
    const rest = await untilReady(p);
    p.kill("SIGINT");
    expect(await p.exited).toBe(code);
    expect((await rest()).match(/cleaned/g)).toHaveLength(1);
  }
});
