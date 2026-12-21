import { expect, test } from "bun:test";
import { type ApiError, errorKey, refused } from "./api.ts";

const problem = (status: number, body: string) => refused(new Response(body, { status })).catch((e: ApiError) => e);

test("a refused call keeps the problem's code and params, and the screens translate it", async () => {
  const e = await problem(409, JSON.stringify({ code: "files.name-taken", params: { name: "de" } }));
  expect([e.status, e.code, e.params]).toEqual([409, "files.name-taken", { name: "de" }]);
  expect(errorKey(e)).toBe("files.name-taken");
  expect(errorKey(await problem(500, JSON.stringify({ code: "server.internal-error" })))).toBe("server.internal-error");
});

test("only an answer without a known code, or none at all, says the server cannot be reached", async () => {
  const html = await problem(502, "<html>bad gateway</html>");
  expect([html.status, html.code]).toEqual([502, ""]);
  expect(errorKey(html)).toBe("network");
  const lost = { code: "playback.unreadable", params: { code: "probe.file-not-found" } };
  expect(errorKey(await problem(422, JSON.stringify(lost)))).toBe("probe.file-not-found");
  expect(errorKey(await problem(400, JSON.stringify({ code: "only.a-newer-server" })))).toBe("network");
  expect(errorKey(new TypeError("Failed to fetch"))).toBe("network");
  expect(errorKey(undefined)).toBe("network");
});
