import { expect, test } from "bun:test";
import { noIndex, robotsTxt } from "./robots.ts";

test("robots.txt keeps every crawler out; any response is marked noindex", async () => {
  const robots = robotsTxt(new Request("http://h/robots.txt"));
  expect(await robots?.text()).toBe("User-agent: *\nDisallow: /\n");
  expect(robotsTxt(new Request("http://h/x/robots.txt"))).toBeUndefined();
  expect(noIndex(new Response("{}", { status: 404 })).headers.get("x-robots-tag")).toBe("noindex, nofollow");
  const frozen = Response.redirect("http://h/elsewhere", 302);
  expect(noIndex(frozen).headers.get("x-robots-tag")).toBe("noindex, nofollow");
});
