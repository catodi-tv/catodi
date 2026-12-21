// QR posters for the phone emulator's camera (APP-53): the virtual scene shows a PNG on its wall and its table, and the
// camera reads it like a real code. Against a running server.ts or music-server.ts:
//   bun tools/emu-tour/qr-poster.ts <state.json> <out-prefix>
// then boot with EMU_ARGS="-camera-back virtualscene -virtualscene-poster wall=/work/<prefix>-invite.png
// -virtualscene-poster table=/work/<prefix>-code.png" sh tools/emu-tour/dev.sh up phone (give both the same PNG to be
// sure which one is read; `emu virtualscene-image` at run time did not change what the camera saw), open a scanner,
// and walk the camera to the posters:
// `dev.sh adb -- emu automation play /opt/android/emulator/resources/macros/Walk_to_image_room`.
// Writes <prefix>-invite.png (an invite link) and <prefix>-code.png (a waiting device's approve link), and
// <prefix>-poll.json (the waiting device's code and poll token); prints no password or token.
import { readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import qrcode from "qrcode-generator";

const st = JSON.parse(readFileSync(process.argv[2] as string, "utf8"));
const prefix = process.argv[3] as string;
const emu = (u: string) => u.replace(/\/\/(127\.0\.0\.1|localhost|[0-9.]+)(:\d+)/, "//10.0.2.2$2");
const j = async (method: string, path: string, body?: unknown, token?: string) => {
  const r = await fetch(st.url + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  // biome-ignore lint/suspicious/noExplicitAny: a throwaway harness reading a few fields
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const device = { name: "qr-probe", platform: "other", appVersion: "0.0.1" };
const { body: signin } = await j("POST", "/api/v1/auth/password", { name: st.name, password: st.password, device });
const inv = await j("POST", "/api/v1/invites", { role: "viewer", uses: 1, expiresInDays: 1 }, signin.token);
const dc = await j("POST", "/api/v1/device-codes", {
  device: { ...device, name: "Living room TV", platform: "android-tv" },
});
console.log("invite", inv.status, "code", dc.status, JSON.stringify(Object.keys(dc.body ?? {})));
const inviteUrl = emu(String(inv.body?.link?.url ?? inv.body?.link));
const code = String(dc.body?.code);
const codeUrl = `${emu(st.url)}/approve-tv?code=${code}`;
console.log("invite link host", new URL(inviteUrl).host, "code", code);
writeFileSync(`${prefix}-poll.json`, JSON.stringify({ pollToken: dc.body?.pollToken, code }));

function png(text: string, file: string) {
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const scale = 16;
  const quiet = 4;
  const size = (n + quiet * 2) * scale;
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(size + 1, 255);
    row[0] = 0;
    const my = Math.floor(y / scale) - quiet;
    for (let x = 0; x < size; x++) {
      const mx = Math.floor(x / scale) - quiet;
      if (my >= 0 && my < n && mx >= 0 && mx < n && q.isDark(my, mx)) row[x + 1] = 0;
    }
    rows.push(row);
  }
  const crcTable = Array.from({ length: 256 }, (_, k) => {
    let c = k;
    for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = (crcTable[(c ^ x) & 255] as number) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 8-bit grey
  ihdr[9] = 0;
  writeFileSync(
    file,
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(Buffer.concat(rows))),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}
png(inviteUrl, `${prefix}-invite.png`);
png(codeUrl, `${prefix}-code.png`);
