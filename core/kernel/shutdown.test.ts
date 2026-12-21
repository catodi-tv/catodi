// The clean stop (shutdown.ts) in a real process: exit 0 within the limit with a stream open, also when `close` hangs.
import { expect, test } from "bun:test";
import { join } from "node:path";

const script = (close: string) => `
  import { stopOnSignal } from ${JSON.stringify(join(import.meta.dir, "shutdown.ts"))};
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(new ReadableStream({
    start: (c) => c.enqueue(new TextEncoder().encode(": connected\\n\\n")),
  })) });
  stopOnSignal(server, ${close}, (_l, msg) => console.log(msg));
  console.log("port " + server.port);
`;

test.each([
  ["SIGTERM", "async () => console.log('closed')", ["stopping", "closed", "stopped"], 1900],
  ["SIGINT", "() => new Promise(() => {})", ["stopping", "stopped before everything had ended"], 3500],
] as const)("%s ends an open stream and exits 0", async (signal, close, said, withinMs) => {
  const p = Bun.spawn(["bun", "-e", script(close)], { stdout: "pipe", stderr: "inherit" });
  const out = p.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  while (!text.includes("\n")) text += (await out.read()).value ?? "";
  const res = await fetch(`http://127.0.0.1:${/port (\d+)/.exec(text)?.[1]}`);
  await res.body?.getReader().read();
  const t0 = performance.now();
  p.kill(signal);
  expect(await p.exited).toBe(0);
  expect(performance.now() - t0).toBeLessThan(withinMs);
  for (let r = await out.read(); !r.done; r = await out.read()) text += r.value;
  expect(text.trim().split("\n").slice(1)).toEqual([...said]);
});
