import { expect, test } from "bun:test";
import { NOTICES_PATH, SOURCE_URL, sourceLinks } from "./core/system.ts";

test("a stamped build links the export tag of its commit, once the source is public", () => {
  expect(sourceLinks("0123456789abcdef", true)).toEqual({
    commit: "0123456789abcdef",
    source: `${SOURCE_URL}/tree/src-0123456789ab`,
    notices: NOTICES_PATH,
  });
});

test("a dev build or none links the repository", () => {
  for (const build of [undefined, "", "dev"])
    expect(sourceLinks(build, true)).toEqual({ commit: "dev", source: SOURCE_URL, notices: NOTICES_PATH });
});

test("while the source is private there is no source link, only the server's own licences", () => {
  expect(sourceLinks("0123456789ab", false)).toEqual({ commit: "0123456789ab", notices: NOTICES_PATH });
});
