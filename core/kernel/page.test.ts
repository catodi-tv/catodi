// The server-page shell carries the apps' design tokens and logo files as they are.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { esc, GLYPH, GLYPH_PAPER, htmlPage, PAGE_HEADERS, PAGE_TOKENS } from "./page.ts";

const design = join(import.meta.dir, "../../docs/design/catodi/system");
const tokens = JSON.parse(readFileSync(join(design, "tokens.json"), "utf8")) as {
  color: { tokens: { name: string; value: Record<string, string> }[] };
};

test("every colour is tokens.json's Cinema and Paper value; the glyphs are the logo files", () => {
  for (const [name, [cinema, paper]] of Object.entries(PAGE_TOKENS)) {
    const tk = tokens.color.tokens.find((t) => t.name === name);
    expect(tk?.value, name).toMatchObject({ cinema, paper });
  }
  expect(GLYPH).toBe(readFileSync(join(design, "logos/catodi-glyph.svg"), "utf8").trim());
  expect(GLYPH_PAPER).toBe(readFileSync(join(design, "logos/catodi-glyph-paper.svg"), "utf8").trim());
});

test("a page: language, escaped title and brand, the card, light mode, no script; the CSP allows no script", () => {
  const html = htmlPage({
    lang: "de",
    title: "<Titel>",
    body: "<p>x</p>",
    product: "Catodi Music",
    server: "Casa & Co",
  });
  expect(html).toStartWith('<!doctype html><html lang="de">');
  expect(html).toContain("<title>&lt;Titel&gt; · Catodi Music</title>");
  expect(html).toContain('<span class="word"><b>Cat</b>odi Music</span><span class="server">Casa &amp; Co</span>');
  expect(html).toContain('<div class="card"><p>x</p></div>');
  // The light theme comes last, so its glyph swap is not overridden by the default `.g-paper{display:none}`.
  expect(html.indexOf("prefers-color-scheme:light")).toBeGreaterThan(html.lastIndexOf(".g-paper{display:none}"));
  expect(html).not.toContain("<script");
  const plain = htmlPage({ lang: "en", title: "t", body: "b", product: "Catodi", card: false });
  expect(plain).toContain('<main class="wide">');
  expect(plain).toContain('<span class="word"><b>Cat</b>odi</span>');
  expect(plain).toContain("<title>t · Catodi</title>");
  expect(PAGE_HEADERS["content-security-policy"]).toStartWith("default-src 'none'");
  expect(PAGE_HEADERS["content-security-policy"]).not.toContain("script-src");
  expect(esc(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
});
