import { expect, test } from "bun:test";
import { leaks } from "./music.ts";

test("leaks names the secrets a log holds, and ignores ones too short to mean anything", () => {
  const log = '{"msg":"request","path":"/api/v1/me"}\nBearer ctk_s_abcdefgh1234 was here';
  expect(leaks(log, ["ctk_s_abcdefgh1234", "ctk_a_zzzzzzzzzzzz", "me", ""])).toEqual(["ctk_s_abcdefgh1234"]);
});
