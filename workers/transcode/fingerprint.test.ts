// The fingerprint job on generated episodes (real ffmpeg when it is on PATH): two episodes share an intro after cold
// opens of different lengths and the same credits; the shared stretches come out within 2 s of where they are.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frameMs, HOP, RATE, shared } from "@catodi/fingerprint";
import { music } from "@catodi/fingerprint/testkit";
import { FingerprintResult, FingerprintSpec, fingerprintWindows } from "@catodi/transcode";
import { type Attempt, offThread, pcmArgv, runJob } from "./jobs.ts";

const dir = mkdtempSync(join(tmpdir(), "catodi-fp-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("the decode reads one audio track as mono PCM at the fingerprint rate, seeking only for the tail", () => {
  expect(pcmArgv("ffmpeg", "/m/a.mkv", 1, 0, 600, "/o/head.pcm").join(" ")).toBe(
    `ffmpeg -nostdin -hide_banner -v error -y -i /m/a.mkv -map 0:a:1 -t 600 -vn -sn -dn -ac 1 -ar ${RATE} -f s16le /o/head.pcm`,
  );
  expect(pcmArgv("ffmpeg", "/m/a.mkv", 0, 2400.5, 300, "/o/tail.pcm")).toContain("2400.500");
});

test("the windows stop at half a short episode and the tail is empty without a duration", () => {
  expect(fingerprintWindows(2700, 600, 300)).toEqual({ headS: 600, tailFromS: 2400, tailS: 300 });
  expect(fingerprintWindows(480, 600, 300)).toEqual({ headS: 240, tailFromS: 240, tailS: 240 });
  expect(fingerprintWindows(200, 600, 300)).toEqual({ headS: 100, tailFromS: 100, tailS: 100 });
  expect(fingerprintWindows(0, 600, 300)).toEqual({ headS: 600, tailFromS: 0, tailS: 0 });
});

const SR = 22050;
const wav = (pcm: Int16Array) => {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.byteLength, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SR, 24);
  h.writeUInt32LE(SR * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]);
};
const concat = (...p: Int16Array[]) => {
  const o = new Int16Array(p.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of p) {
    o.set(x, at);
    at += x.length;
  }
  return o;
};

const ffmpeg = Bun.which("ffmpeg");
const ffprobe = Bun.which("ffprobe");
test.skipIf(!ffmpeg || !ffprobe)(
  "generated episodes with a shared intro and credits get both stretches within 2 s",
  async () => {
    const intro = music(100, 35, SR);
    const credits = music(200, 25, SR);
    // Episode n: cold open, intro, body, credits. Cold opens 12.4 s and 31.1 s.
    const eps = [
      { cold: 12.4, seed: 1 },
      { cold: 31.1, seed: 2 },
    ];
    const files = eps.map((e, n) => {
      const pcm = concat(music(e.seed * 10, e.cold, SR), intro, music(e.seed * 10 + 1, 50, SR), credits);
      const w = join(dir, `e${n}.wav`);
      const mkv = join(dir, `e${n}.mkv`);
      writeFileSync(w, wav(pcm));
      const seconds = pcm.length / SR;
      const r = Bun.spawnSync([
        ffmpeg as string,
        ...["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=black:s=64x36:r=5:d=${seconds}`, "-i", w],
        ...["-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-b:a", "128k", "-shortest", mkv],
      ]);
      expect(r.exitCode).toBe(0);
      return { mkv, seconds };
    });
    const results: FingerprintResult[] = [];
    for (const [n, f] of files.entries()) {
      const out = join(dir, `out${n}`);
      mkdirSync(out);
      const spec = FingerprintSpec.parse({ kind: "fingerprint", source: { path: f.mkv }, headS: 120, tailS: 60 });
      const att: Attempt = {
        job: { jobId: `jb_${n}`, attempt: 1, kind: "fingerprint", spec, leaseMs: 60_000 },
        signal: new AbortController().signal,
        dir: out,
        publish: async () => {},
        attach: () => {},
        takeRestart: () => undefined,
      };
      const o = await runJob(
        { backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: dir },
        att,
      );
      expect(o.ok).toBe(true);
      // The tuner's rate: the windows' share of the file (tune.ts BY_BYTES), at most the whole file.
      const size = Bun.file(f.mkv).size;
      const share = Math.min(f.seconds, 180) / f.seconds;
      expect(att.facts?.bytes as number).toBeGreaterThan(size * share * 0.9);
      expect(att.facts?.bytes as number).toBeLessThanOrEqual(size);
      results.push(FingerprintResult.parse((o as { result: unknown }).result));
    }
    const [a, b] = results as [FingerprintResult, FingerprintResult];
    const min = Math.round((15 * RATE) / HOP);
    const head = shared(a.head, b.head, min);
    expect(head).not.toBeNull();
    const near = (ms: number, s: number) => expect(Math.abs(ms - s * 1000)).toBeLessThan(2000);
    near(frameMs(head?.a[0] ?? 0), 12.4);
    near(frameMs(head?.a[1] ?? 0), 47.4);
    near(frameMs(head?.b[0] ?? 0), 31.1);
    near(frameMs(head?.b[1] ?? 0), 66.1);
    const tail = shared(a.tail, b.tail, min);
    expect(tail).not.toBeNull();
    for (const [r, f, s] of [
      [a, files[0], tail?.a],
      [b, files[1], tail?.b],
    ] as const) {
      near(r.tailStartMs + frameMs(s?.[0] ?? 0), (f?.seconds ?? 0) - 25);
      near(r.tailStartMs + frameMs(s?.[1] ?? 0), f?.seconds ?? 0);
    }
  },
  60_000,
);

test("a CPU step off the main thread answers, and one that dies, hangs or is aborted fails instead of holding the attempt", async () => {
  const pcm = music(5, 7, SR);
  const fp = (o: Parameters<typeof offThread>[1] = {}) => offThread<number[]>({ op: "fingerprint", pcm }, o);
  expect((await fp()).length).toBeGreaterThan(0);
  expect(await offThread({ op: "keyframes", csv: "0.5\n0.5,0.5,K__\n2.5,2.5,K__\n3,3,__\n" })).toEqual([0, 2000]);
  expect(await offThread({ op: "index", input: join(dir, "missing.mkv"), timeoutMs: 1000 })).toBeNull();
  const w = (name: string, body: string) => {
    const p = join(dir, name);
    writeFileSync(p, body);
    return p;
  };
  await expect(fp({ script: w("exit.ts", "process.exit(1);\n") })).rejects.toThrow(/without an answer/);
  await expect(
    fp({ script: w("throw.ts", "self.onmessage = () => { throw new Error('boom'); };\n") }),
  ).rejects.toThrow();
  const hang = w("hang.ts", "self.onmessage = () => {};\n");
  await expect(fp({ script: hang, timeoutMs: 200 })).rejects.toThrow(/took over 200 ms/);
  await expect(fp({ script: hang, signal: AbortSignal.timeout(100) })).rejects.toThrow(/aborted/);
});
