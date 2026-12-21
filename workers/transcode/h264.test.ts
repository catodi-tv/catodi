// The slice rewrite's edges; keyread.test.ts decodes rewritten files end to end.
import { expect, test } from "bun:test";
import { FullDecode, hasOpenGop, idrSample, idrSlice, nalOf, type ParamSets, rbspOf } from "./h264.ts";

test("emulation prevention comes off and goes back on", () => {
  const rbsp = rbspOf(new Uint8Array([0, 0, 3, 1, 5, 0, 0, 3, 0, 7]));
  expect([...rbsp]).toEqual([0, 0, 1, 5, 0, 0, 0, 7]);
  expect([...nalOf(rbsp)]).toEqual([0, 0, 3, 1, 5, 0, 0, 3, 0, 7]);
  // Runs of zeros (cabac_zero_words at the end) get a 03 every two, the last pair too.
  const zeros = new Uint8Array([9, 0, 0, 0, 0]);
  expect([...nalOf(zeros)]).toEqual([9, 0, 0, 3, 0, 0, 3]);
  expect([...rbspOf(nalOf(zeros))]).toEqual([...zeros]);
});

const sps = { frameNumBits: 4, pocType: 0, pocLsbBits: 4, alwaysZero: false, separateColour: false };
const pps = { sps: 0, cabac: false, bottomPoc: false, slices: false, redundant: false, deblocking: false };
const ps = (frameMbsOnly = true, more: Partial<typeof pps> = {}): ParamSets => ({
  sps: new Map([[0, { ...sps, frameMbsOnly }]]),
  pps: new Map([[0, { ...pps, ...more }]]),
});

test("what cannot become an IDR picture asks for the full decode", () => {
  const fails = (nal: number[], p: ParamSets, msg: RegExp) => {
    expect(() => idrSlice(new Uint8Array(nal), p)).toThrow(msg);
    expect(() => idrSlice(new Uint8Array(nal), p)).toThrow(FullDecode);
  };
  // first_mb 0, slice_type 0 (P), pps 0.
  fails([0x41, 0xe0], ps(), /P or B/);
  // nal_ref_idc 0.
  fails([0x01, 0xb0], ps(), /reference/);
  // I slice, frame_num 0, field_pic_flag 1.
  fails([0x41, 0xb8, 0x60], ps(false), /field/);
  // pps 1 is unknown; slice groups.
  fails([0x41, 0xb4], ps(), /parameter sets/);
  fails([0x41, 0xb8], ps(true, { slices: true }), /slice groups/);
});

test("an I slice becomes an IDR slice: frame_num and POC 0, idr_pic_id, IDR marking, data as it was", () => {
  // first_mb 0 (1), I (011), pps 0 (1), frame_num 5 (0101), poc lsb 9 (1001), adaptive marking 0 (0),
  // qp delta 0 (1), then data bits 1011 and the stop bit.
  const bits = "1" + "011" + "1" + "0101" + "1001" + "0" + "1" + "1011" + "1";
  const nal = [0x41, ...bytes(bits)];
  const out = idrSlice(new Uint8Array(nal), ps());
  expect(out[0]).toBe(0x45);
  // idr_pic_id 0 (1) after frame_num, no_output_of_prior_pics 0, long_term 0.
  expect(str(out.subarray(1))).toBe(pad("1" + "011" + "1" + "0000" + "1" + "0000" + "00" + "1" + "1011" + "1"));
});

test("a P picture flagged as a keyframe goes as it is", () => {
  const sample = new Uint8Array([0, 0, 0, 2, 0x41, 0xe0]);
  expect(idrSample(sample, 4, [4], ps())).toBe(sample);
});

test("open GOP spotted in Annex B: a non-IDR I slice among the keyframes", () => {
  const idr = [0, 0, 1, 0x65, 0xb8];
  const open = [0, 0, 0, 1, 0x41, 0xb8];
  const p = [0, 0, 1, 0x41, 0xe0];
  expect(hasOpenGop(new Uint8Array([...idr, ...open]))).toBe(true);
  expect(hasOpenGop(new Uint8Array([...idr, ...p, ...idr]))).toBe(false);
  expect(hasOpenGop(new Uint8Array())).toBe(false);
});

const pad = (s: string) => s + "0".repeat((8 - (s.length % 8)) % 8);
function bytes(s: string) {
  const b = pad(s);
  return Array.from({ length: b.length / 8 }, (_, i) => Number.parseInt(b.slice(i * 8, i * 8 + 8), 2));
}
const str = (b: Uint8Array) => [...b].map((x) => x.toString(2).padStart(8, "0")).join("");

test("a slice that grows past a short length field asks for the full decode instead of a broken length", () => {
  // The 15-bit header above, 2016 data bits and the stop bit: 254 bytes of RBSP, 255 with the NAL header. The IDR
  // header is 3 bits longer, so the rewritten unit is 256 bytes: too long for a 1-byte length.
  const nal = [0x41, ...bytes("1" + "011" + "1" + "0101" + "1001" + "0" + "1" + "1".repeat(2016) + "1")];
  expect(nal.length).toBe(255);
  const sample = new Uint8Array([255, ...nal]);
  expect(() => idrSample(sample, 1, [1], ps())).toThrow(FullDecode);
  expect(idrSample(new Uint8Array([0, 0, 0, 255, ...nal]), 4, [4], ps()).length).toBe(4 + 256);
});
