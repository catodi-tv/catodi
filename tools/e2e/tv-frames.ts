// tv-web Home's frame timing while the D-pad walks the rows, in a browser that renders on the GPU, with the CPU slowed
// to the C1 stand-in (tv-budget.ts's calibration). Attaches over CDP to a browser that already shows a signed-in
// tv-web Home, so it works against any server: start one with tv-budget's KEEP mode, then run this.
//
//   docker run -d --name catodi-<branch>-gpu --device /dev/dri --gpus all -e NVIDIA_DRIVER_CAPABILITIES=all \
//     --network container:$(hostname) --cpuset-cpus 16-19 --entrypoint /ms-playwright/chromium-1248/chrome-linux64/chrome \
//     mcr.microsoft.com/playwright:v1.64.0-noble --headless=new --no-sandbox --remote-debugging-port=9333 \
//     --window-size=1920,1080 --ignore-gpu-blocklist --enable-gpu-rasterization --use-angle=vulkan \
//     --enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan --disable-vulkan-surface about:blank
//   CDP=9333 KEEP=1 bun tools/e2e/tv-budget.ts        (signs tv-web in on that browser, keeps it on Home)
//   bun tools/e2e/tv-frames.ts [cdp port=9333] [runs=3]
//   FRAMES_MAX_P95=<ms>                                 exit 1 when the median p95 frame is longer (a tour gate)
//
// Per run: reload (lands on Home's first card), then one key every KEY_MS: down a row and right along it, six times,
// and back up. Frames are requestAnimationFrame deltas in the page; layers come from CDP LayerTree (the most layers
// and the largest painted layer seen). Refuses a CPU renderer (SwiftShader, llvmpipe): that measures the CPU.
import { C1_LOOP_MS, CALIBRATION, median, nextRate, p90 } from "./tv-budget.ts";

export const KEY_MS = 300;
export const BUDGET = 1000 / 60;

export type Frames = { frames: number; p50: number; p95: number; max: number; over16: number; over33: number };

/** Frame-time stats of rAF deltas (ms): over16 / over33 count frames that missed one / two vsyncs at 60 Hz. */
export function frameStats(deltas: number[]): Frames {
  const s = [...deltas].sort((a, b) => a - b);
  const at = (q: number) => s[Math.max(0, Math.ceil(s.length * q) - 1)] ?? 0;
  return {
    frames: s.length,
    p50: Math.round(at(0.5) * 10) / 10,
    p95: Math.round(at(0.95) * 10) / 10,
    max: Math.round((s.at(-1) ?? 0) * 10) / 10,
    over16: s.filter((d) => d > BUDGET * 1.5).length,
    over33: s.filter((d) => d > BUDGET * 2.5).length,
  };
}

type Layer = { layerId: string; width: number; height: number; drawsContent: boolean };
/** Layer count and the largest painted layer (megapixels) of one LayerTree snapshot. */
export function layerStats(layers: Layer[]) {
  const painted = layers.filter((l) => l.drawsContent);
  const big = Math.max(0, ...painted.map((l) => l.width * l.height));
  return { layers: layers.length, painted: painted.length, largestMp: Math.round(big / 1e4) / 100 };
}

type TraceEvent = { name: string; ph: string; dur?: number };
/** Raster (tiles, on the raster threads) and paint (main thread) time in a trace, ms: what a layer change costs. */
export function work(events: TraceEvent[]) {
  const sum = (re: RegExp) =>
    Math.round(events.filter((e) => e.ph === "X" && re.test(e.name)).reduce((n, e) => n + (e.dur ?? 0), 0) / 1000);
  return { rasterMs: sum(/^RasterTask$/), paintMs: sum(/^Paint$/) };
}

const KEYS: Record<string, number> = { ArrowDown: 40, ArrowUp: 38, ArrowRight: 39, ArrowLeft: 37 };

if (import.meta.main) {
  const port = process.argv[2] ?? "9333";
  const runs = Number(process.argv[3] ?? 3);
  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as {
    webSocketDebuggerUrl: string;
  };
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = fail;
  });
  let n = 0;
  const listeners: ((m: { method?: string; params?: Record<string, unknown> }) => void)[] = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data));
    for (const l of listeners) l(m);
  });
  let session: string | undefined;
  const send = (method: string, params: object = {}) =>
    new Promise<Record<string, unknown>>((ok, fail) => {
      const id = ++n;
      const on = (m: { id?: number; error?: unknown; result?: Record<string, unknown> }) => {
        if (m.id !== id) return;
        listeners.splice(listeners.indexOf(on as never), 1);
        if (m.error) fail(new Error(JSON.stringify(m.error)));
        else ok(m.result ?? {});
      };
      listeners.push(on as never);
      ws.send(JSON.stringify({ id, method, params, sessionId: session }));
    });
  const { targetInfos } = (await send("Target.getTargets")) as { targetInfos: { targetId: string; type: string }[] };
  const target = targetInfos.find((t) => t.type === "page");
  if (!target) throw new Error("no page in that browser");
  session = (
    (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true })) as { sessionId: string }
  ).sessionId;
  const evaluate = async (expression: string) =>
    (
      (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })) as {
        result: { value: unknown };
      }
    ).result.value;
  const sleep = (ms: number) => Bun.sleep(ms);
  const until = async (what: string, js: string, ms = 30_000) => {
    for (const end = Date.now() + ms; ; await sleep(100)) {
      if (await evaluate(js)) return;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    }
  };

  const gl = String(
    await evaluate(
      `(function(){var g=document.createElement("canvas").getContext("webgl");if(!g)return "none";var e=g.getExtension("WEBGL_debug_renderer_info");return g.getParameter(e?e.UNMASKED_RENDERER_WEBGL:g.RENDERER)})()`,
    ),
  );
  if (/swiftshader|llvmpipe|softpipe|none/i.test(gl)) throw new Error(`not on the GPU: ${gl}`);
  console.log(`renderer: ${gl}`);

  // The CPU slowed until the calibration loop takes the C1's time (tv-budget.ts explains the target).
  await send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const cal = async () => {
    const r: number[] = [];
    for (let i = 0; i < 5; i++) r.push(Number(await evaluate(CALIBRATION)));
    return median(r);
  };
  const here = await cal();
  const target1 = C1_LOOP_MS / here;
  let rate = Math.max(1, Math.round(target1));
  let best = { rate: 1, ms: here };
  for (let i = 0; i < 6 && target1 > 1; i++) {
    await send("Emulation.setCPUThrottlingRate", { rate });
    const ms = await cal();
    if (Math.abs(ms - C1_LOOP_MS) < Math.abs(best.ms - C1_LOOP_MS)) best = { rate, ms };
    const next = nextRate(rate, ms / here, target1);
    if (next === rate) break;
    rate = next;
  }
  await send("Emulation.setCPUThrottlingRate", { rate: best.rate });
  console.log(`calibration loop ${here} ms, ${best.ms} ms at CDP rate ${best.rate} (C1 target ${C1_LOOP_MS} ms)`);

  let layers = { layers: 0, painted: 0, largestMp: 0 };
  let trace: TraceEvent[] = [];
  listeners.push((m) => {
    if (m.method === "Tracing.dataCollected") trace.push(...((m.params?.value as TraceEvent[]) ?? []));
  });
  listeners.push((m) => {
    if (m.method !== "LayerTree.layerTreeDidChange" || !m.params?.layers) return;
    const s = layerStats(m.params.layers as Layer[]);
    layers = {
      layers: Math.max(layers.layers, s.layers),
      painted: Math.max(layers.painted, s.painted),
      largestMp: Math.max(layers.largestMp, s.largestMp),
    };
  });
  const press = async (key: string) => {
    const k = { key, code: key, windowsVirtualKeyCode: KEYS[key], nativeVirtualKeyCode: KEYS[key] };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...k });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...k });
    await sleep(KEY_MS);
  };
  const all: (Frames & typeof layers & ReturnType<typeof work>)[] = [];
  for (let r = 0; r < runs; r++) {
    await send("Page.reload");
    await until("the first card", "window.catodiFirstCard > 0");
    await until("Home", "!!document.querySelector('.tvhome .rows')");
    await sleep(2000);
    layers = { layers: 0, painted: 0, largestMp: 0 };
    await send("LayerTree.enable");
    trace = [];
    await send("Tracing.start", { categories: "cc,devtools.timeline", transferMode: "ReportEvents" });
    await evaluate(
      "(function(){window.__fr=[];var last=0;function f(t){if(last)window.__fr.push(t-last);last=t;if(window.__fr)requestAnimationFrame(f)}requestAnimationFrame(f);return 1})()",
    );
    for (let row = 0; row < 6; row++) {
      await press("ArrowDown");
      for (let i = 0; i < 6; i++) await press("ArrowRight");
    }
    for (let row = 0; row < 6; row++) await press("ArrowUp");
    const deltas = (await evaluate("(function(){var d=window.__fr;window.__fr=null;return d})()")) as number[];
    await send("LayerTree.disable");
    const done = new Promise((ok) => listeners.push((m) => m.method === "Tracing.tracingComplete" && ok(0)));
    await send("Tracing.end");
    await done;
    const s = { ...frameStats(deltas), ...layers, ...work(trace) };
    all.push(s);
    console.log(
      `run ${r + 1}: ${s.frames} frames, p50 ${s.p50} ms, p95 ${s.p95} ms, max ${s.max} ms, >1 vsync missed ${s.over16}, >2 missed ${s.over33}; layers ${s.layers} (${s.painted} painted), largest ${s.largestMp} MP; raster ${s.rasterMs} ms, paint ${s.paintMs} ms`,
    );
  }
  const med = (k: keyof (typeof all)[number]) => median(all.map((s) => s[k]));
  console.log(
    `median: p50 ${med("p50")} ms, p95 ${med("p95")} ms, max ${med("max")} ms, >1 vsync missed ${med("over16")}, >2 missed ${med("over33")}, layers ${med("layers")}, largest ${med("largestMp")} MP, raster ${med("rasterMs")} ms, paint ${med("paintMs")} ms (p90 of p95 ${p90(all.map((s) => s.p95))} ms)`,
  );
  await send("Emulation.setCPUThrottlingRate", { rate: 1 });
  ws.close();
  const max = Number(process.env.FRAMES_MAX_P95);
  if (max > 0 && med("p95") > max) {
    console.error(`✗ p95 frame ${med("p95")} ms over ${max} ms`);
    process.exit(1);
  }
}
