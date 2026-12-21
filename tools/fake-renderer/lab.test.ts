// The emulated speaker lab, for real: three fake renderers in containers on their own docker network, found by SSDP
// from a probe on that network, then driven. Needs docker, so it runs only when CATODI_LAB=1 (`bun run lab:test`);
// ssdp.test.ts covers the responder everywhere else.
import { afterAll, expect, test } from "bun:test";

const on = process.env.CATODI_LAB === "1";
const lab = (cmd: string) => {
  const r = Bun.spawnSync([`${import.meta.dir}/lab.sh`, cmd], { stderr: "pipe" });
  if (!r.success) throw new Error(`lab.sh ${cmd}: ${r.stderr.toString()}`);
  return r.stdout.toString();
};
afterAll(() => {
  if (on) lab("down");
});

test.skipIf(!on)(
  "the probe finds three speakers by SSDP and plays a track on each",
  () => {
    lab("up");
    const found = JSON.parse(lab("discover")) as { udn: string; name: string }[];
    expect(found).toHaveLength(3);
    expect(new Set(found.map((f) => f.udn)).size).toBe(3);
    const played = JSON.parse(lab("drive")) as { name: string; transport: string; itemId: string }[];
    expect(played).toHaveLength(3);
    for (const p of played) {
      expect(p.transport).toBe("playing");
      expect(p.itemId).toBe("lab-1");
    }
    // MUSIC-5: the music app's own search finds and reports the same three.
    const app = JSON.parse(lab("find-app")) as { found: string[]; reported: { id: string; profile: string }[] };
    expect(new Set(app.found)).toEqual(new Set(found.map((f) => f.udn)));
    expect(app.reported.map((r) => r.id).sort()).toEqual([...app.found].sort());
  },
  120_000,
);
