// Home's scroll jank on an emulator, from Android's own frame stats (dumpsys gfxinfo): the app must be installed,
// signed in and showing Home. Each run goes back to the top, resets the stats, scrolls a fixed script (phone: 10
// swipes up, then 5 sideways in the rail under the finger; TV: D-pad down through the rows and right along them) and
// reads the stats. Prints each run and the medians; same emulator, same cores, same script = comparable numbers.
//
//   bun tools/emu-tour/jank.ts <emulator container> [phone|tv] [runs=3]
//   JANK_MAX=<percent>       exit 1 when the median janky-frame share is above it (a tour gate)
//
// The emulator renders on the host GPU (dev.sh up), so the numbers are this machine's, not a phone's: compare
// before/after on the same box, never across machines.

export type Gfx = {
  frames: number;
  jankyPct: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  slowUi: number;
  slowBitmap: number;
  slowDraw: number;
  deadlineMissed: number;
  /** Android views alive after the script (dumpsys meminfo): how much of Home is mounted. Not from gfxinfo. */
  views?: number;
  /** CPU time (ms) the script cost the UI, render and JavaScript threads (/proc): the work a slower phone feels. */
  uiMs?: number;
  renderMs?: number;
  jsMs?: number;
};

/** CPU ticks (utime + stime) per thread name, from the concatenated /proc/<pid>/task/<tid>/stat lines. */
export function threadTicks(stats: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of stats.split("\n")) {
    const m = l.match(/^\d+ \((.*)\) \S+ (.*)$/);
    if (!m) continue;
    const f = (m[2] as string).split(" ").map(Number);
    out[m[1] as string] = (out[m[1] as string] ?? 0) + (f[10] ?? 0) + (f[11] ?? 0);
  }
  return out;
}

/** The numbers out of `dumpsys gfxinfo <pkg>` (the first, app-wide block; NaN-free: a missing line reads 0). */
export function parseGfx(out: string): Gfx {
  const n = (re: RegExp) => Number(out.match(re)?.[1] ?? 0);
  return {
    frames: n(/Total frames rendered: (\d+)/),
    jankyPct: n(/Janky frames: \d+ \(([\d.]+)%\)/),
    p50: n(/50th percentile: (\d+)ms/),
    p90: n(/90th percentile: (\d+)ms/),
    p95: n(/95th percentile: (\d+)ms/),
    p99: n(/99th percentile: (\d+)ms/),
    slowUi: n(/Number Slow UI thread: (\d+)/),
    slowBitmap: n(/Number Slow bitmap uploads: (\d+)/),
    slowDraw: n(/Number Slow issue draw commands: (\d+)/),
    deadlineMissed: n(/Number Frame deadline missed: (\d+)/),
  };
}

export const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

/** The field-wise medians of the runs. */
export const medians = (runs: Gfx[]): Gfx =>
  Object.fromEntries(
    Object.keys(runs[0] as Gfx).map((k) => [k, median(runs.map((r) => r[k as keyof Gfx] ?? Number.NaN))]),
  ) as Gfx;

export const line = (g: Gfx) =>
  `frames ${g.frames}, janky ${g.jankyPct}%, p50 ${g.p50} ms, p90 ${g.p90} ms, p95 ${g.p95} ms, p99 ${g.p99} ms, ` +
  `slow UI thread ${g.slowUi}, slow bitmap uploads ${g.slowBitmap}, slow draw ${g.slowDraw}, deadline missed ${g.deadlineMissed}` +
  (g.views === undefined ? "" : `, views ${g.views}`) +
  (g.jsMs === undefined ? "" : `; CPU ui ${g.uiMs} ms, render ${g.renderMs} ms, js ${g.jsMs} ms`);

if (import.meta.main) {
  const [ctr, device = "phone", runsArg = "3"] = process.argv.slice(2);
  if (!ctr) throw new Error("usage: bun tools/emu-tour/jank.ts <emulator container> [phone|tv] [runs]");
  const PKG = "tv.catodi.app";
  const adb = (...a: string[]) => {
    const p = Bun.spawnSync(["docker", "exec", ctr, "adb", ...a], { stdout: "pipe", stderr: "pipe" });
    if (p.exitCode !== 0) throw new Error(`adb ${a.join(" ")}: ${p.stderr.toString()}`);
    return p.stdout.toString();
  };
  const sleep = (ms: number) => Bun.sleep(ms);
  const swipe = async (x1: number, y1: number, x2: number, y2: number, ms = 300, pause = 700) => {
    adb("shell", "input", "swipe", String(x1), String(y1), String(x2), String(y2), String(ms));
    await sleep(pause);
  };
  const key = async (k: string, times: number, pause = 400) => {
    for (let i = 0; i < times; i++) {
      adb("shell", "input", "keyevent", k);
      await sleep(pause);
    }
  };
  const [w, h] = (
    adb("shell", "wm", "size")
      .match(/(\d+)x(\d+)/)
      ?.slice(1) ?? ["1080", "2400"]
  ).map(Number) as [number, number];
  const x = Math.round(w / 2);
  const runs: Gfx[] = [];
  for (let r = 0; r < Number(runsArg); r++) {
    // Back to the top, unmeasured, and let it settle.
    if (device === "tv") await key("KEYCODE_DPAD_UP", 14, 150);
    else for (let i = 0; i < 6; i++) await swipe(x, Math.round(h * 0.25), x, Math.round(h * 0.85), 100, 150);
    await sleep(2000);
    const pid = adb("shell", "pidof", PKG).trim();
    // A glob in adb's shell: each thread's stat line (100 ticks a second on the emulator's kernel).
    const ticks = () => threadTicks(adb("shell", `cat /proc/${pid}/task/*/stat`));
    const before = ticks();
    adb("shell", "dumpsys", "gfxinfo", PKG, "reset");
    if (device === "tv") {
      for (let row = 0; row < 6; row++) {
        await key("KEYCODE_DPAD_DOWN", 1);
        await key("KEYCODE_DPAD_RIGHT", 6, 250);
      }
    } else {
      for (let i = 0; i < 10; i++) await swipe(x, Math.round(h * 0.75), x, Math.round(h * 0.25));
      // Sideways in whatever rail sits at half height (the same one each run: the script and the layout are fixed).
      for (let i = 0; i < 5; i++)
        await swipe(Math.round(w * 0.85), Math.round(h / 2), Math.round(w * 0.15), Math.round(h / 2));
    }
    await sleep(1000);
    const g = parseGfx(adb("shell", "dumpsys", "gfxinfo", PKG));
    const after = ticks();
    const ms = (...names: string[]) => names.reduce((n, t) => n + ((after[t] ?? 0) - (before[t] ?? 0)) * 10, 0);
    g.uiMs = ms(PKG);
    g.renderMs = ms("RenderThread");
    g.jsMs = ms("mqt_v_js", "mqt_js");
    g.views = Number(adb("shell", "dumpsys", "meminfo", PKG).match(/Views:\s+(\d+)/)?.[1] ?? 0);
    runs.push(g);
    console.log(`run ${r + 1}: ${line(g)}`);
  }
  const m = medians(runs);
  console.log(`median: ${line(m)}`);
  const max = Number(process.env.JANK_MAX);
  if (max > 0 && m.jankyPct > max) {
    console.error(`✗ janky frames ${m.jankyPct}% over ${max}%`);
    process.exit(1);
  }
}
