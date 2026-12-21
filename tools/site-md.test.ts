import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { siteMarkdown, toMarkdown } from "./site-md.ts";

const root = resolve(import.meta.dir, "..");

test("the docs' Markdown and llms.txt match the HTML pages (else: bun run site-md)", () => {
  const stale = [...siteMarkdown(root)]
    .filter(([path, body]) => !existsSync(join(root, path)) || readFileSync(join(root, path), "utf8") !== body)
    .map(([path]) => path);
  expect(stale).toEqual([]);
});

test("a page's steps, code, links and notes become Markdown; decoration goes", () => {
  const html = `<nav>menu</nav><main id="main"><p class="caption crumb">A / B</p><h1 class="display">Install</h1>
    <ol class="steps"><li><span class="num" aria-hidden="true">1</span><div><h2 class="h2">Mount</h2><p>Use <code>a&lt;b</code>, see
    <a href="/tv/">TV</a>.</p><pre class="code"><code>volumes:
<mark>  - /srv:/media:ro</mark></code></pre><p><a class="btn" href="/compose.yaml" download><svg><path d="M1"/></svg>Get it</a></p></div></li></ol>
    <aside class="note"><h2 class="h3">Note</h2><ul><li>one</li> <li><a href="#two">two</a></li></ul></aside><section id="two"><h2>Two</h2></section><section id="three"><h2>Three</h2></section><a class="next" href="/x/">Next</a></main>`;
  expect(toMarkdown(html, "https://docs.catodi.tv")).toBe(`# Install

## 1. Mount

Use \`a<b\`, see [TV](https://docs.catodi.tv/tv/index.md).

\`\`\`
volumes:
  - /srv:/media:ro
\`\`\`

[Get it](https://docs.catodi.tv/compose.yaml)

### Note

- one
- [two](#two)

<a id="two"></a>

## Two

## Three
`);
});
