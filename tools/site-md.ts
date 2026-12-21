// `bun run site-md`: docs.catodi.tv for AI agents (llmstxt.org). The HTML pages in sites/docs.catodi.tv/public are the
// source; this writes a Markdown copy next to every page in the sitemap (install/index.html -> install/index.md) and
// llms.txt, their index. site-md.test.ts fails when they are stale. _headers points agents from a page to both
// (Link: rel=alternate, rel=describedby). catodi.tv has its own repo (catodi-tv/catodi.tv) and its own copy of this.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SITE = "https://catodi.tv";
const DOCS = "https://docs.catodi.tv";

const entities: Record<string, string> = { lt: "<", gt: ">", quot: '"', nbsp: " ", amp: "&" };
const decode = (s: string) => s.replace(/&(lt|gt|quot|nbsp|amp);/g, (_, e) => entities[e] ?? "");
const strip = (s: string) => s.replace(/<[^>]+>/g, "");

/** A link as an agent should follow it: absolute, a page of ours as its Markdown copy. */
function link(href: string, origin: string): string {
  if (href.startsWith("#")) return href; // on the same page
  const url = new URL(href, `${origin}/`);
  if ((url.origin === SITE || url.origin === DOCS) && url.pathname.endsWith("/"))
    // The docs root redirects to Install.
    url.pathname = url.origin === DOCS && url.pathname === "/" ? "/install/index.md" : `${url.pathname}index.md`;
  return url.href;
}

/**
 * The page's <main> as Markdown. shortcut: regexes for the plain, hand-written markup of this site (no tables, no
 * nested lists); use a real HTML parser once a page needs either.
 */
export function toMarkdown(html: string, origin: string): string {
  const main = html.match(/<main[^>]*>([\s\S]*)<\/main>/)?.[1];
  if (!main) throw new Error("no <main>");
  const blocks: string[] = [];
  const md = main
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/g, (_, code) => {
      blocks.push(`\`\`\`\n${decode(strip(code)).trim()}\n\`\`\``);
      return `<p>@@${blocks.length - 1}@@</p>`;
    })
    // A section the page links to keeps its anchor.
    .replace(/<section id="([^"]+)">/g, (tag, id) => {
      if (!main.includes(`href="#${id}"`)) return tag;
      blocks.push(`<a id="${id}"></a>`);
      return `<p>@@${blocks.length - 1}@@</p>${tag}`;
    })
    .replace(/\s+/g, " ")
    .replace(/<!--.*?-->|<svg.*?<\/svg>|<figure.*?<\/figure>|<picture.*?<\/picture>|<nav.*?<\/nav>/g, "")
    .replace(/<p class="(caption crumb|num)".*?<\/p>|<a class="next".*?<\/a>/g, "")
    // A numbered step: its number goes into its heading.
    .replace(/<span class="num"[^>]*>(\d+)<\/span> ?<div> ?<h2[^>]*>/g, '<h2 class="h2">$1. ')
    .replace(/<span class="sub">/g, " ")
    .replace(/<a [^>]*?href="([^"]+)"[^>]*>(.*?)<\/a>/g, (_, href, text) => `[${text.trim()}](${link(href, origin)})`)
    .replace(/<\/?code>/g, "`")
    .replace(/<h2 class="h3"[^>]*>(.*?)<\/h2>|<dt[^>]*>(.*?)<\/dt>/g, "\n\n### $1$2\n\n")
    .replace(/<h([1-6])[^>]*>(.*?)<\/h\1>/g, (_, n, text) => `\n\n${"#".repeat(n)} ${text}\n\n`)
    .replace(/<ul[^>]*>(.*?)<\/ul>/g, (_, items) => `\n\n${items.replace(/ ?<li[^>]*>/g, "\n- ")}\n\n`)
    .replace(/<\/?(p|div|section|aside|ol|li|dl|dd)\b[^>]*>/g, (tag) => (tag === "</li>" ? "" : "\n\n"));
  return `${decode(strip(md))
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .replace(/@@(\d+)@@/g, (_, n) => blocks[n] ?? "")}\n`;
}

/** Every generated file, by path from the repo root. */
export function siteMarkdown(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const pub = "sites/docs.catodi.tv/public";
  const read = (path: string) => readFileSync(join(root, pub, path), "utf8");
  const items = new Map<string, string>();
  for (const [, url] of read("sitemap.xml").matchAll(/<loc>(.*?)<\/loc>/g)) {
    const path = new URL(url as string).pathname;
    const html = read(`${path}index.html`);
    out.set(`${pub}${path}index.md`, toMarkdown(html, DOCS));
    const title = html.match(/<title>(.*?)(?: · Catodi(?: Docs)?)?<\/title>/)?.[1];
    const about = html.match(/<meta name="description" content="(.*?)">/)?.[1];
    if (!title || !about) throw new Error(`${url}: no title or description`);
    items.set(url as string, `- [${decode(title)}](${url}index.md): ${decode(about)}`);
  }
  // The docs' own menu gives the sections and their order.
  const menu = read("install/index.html").match(/<nav class="pages"[\s\S]*?<\/nav>/)?.[0] ?? "";
  const sections = [...menu.matchAll(/<h2[^>]*>(.*?)<\/h2>\s*<ul>([\s\S]*?)<\/ul>/g)].map(([, name, list]) => {
    const urls = [...(list ?? "").matchAll(/href="(.*?)"/g)].map(([, href]) => `${DOCS}${href}`);
    return [`## Docs: ${name}`, "", ...urls.map((u) => take(items, u))].join("\n");
  });
  if (items.size) throw new Error(`not in the docs menu: ${[...items.keys()].join(", ")}`);
  const llms = `# Catodi

> Catodi is a free, self-hosted media server for a household's own films and series; Catodi Music is its sister server for music and podcasts. Both run with Docker Compose and have apps for phones, tablets, TVs and browsers.

- The server images are public on ghcr.io. The apps are in private beta (TestFlight, closed testing on Google Play) and not in the stores yet; every browser works right away.
- Every admin task is also an MCP tool on the household's own server, at \`/mcp\`, with a token its admin makes. There is no hosted Catodi service and no central account.
- Every page below is Markdown; its HTML page is the same address without \`index.md\`.

${sections.join("\n\n")}

## Files the docs use

- [compose.yaml](${DOCS}/compose.yaml): Catodi: the server, its transcoding worker and the database
- [compose.music.yaml](${DOCS}/compose.music.yaml): Catodi Music and its database
- [requests.example.yaml](${DOCS}/requests.example.yaml): the request service with Radarr and Sonarr
- [requests-tidarr.example.yaml](${DOCS}/requests-tidarr.example.yaml): the request service with Tidarr

## About Catodi

- [catodi.tv](${SITE}/llms.txt): what it is, features, privacy, support
`;
  out.set(`${pub}/llms.txt`, llms);
  return out;
}

function take(items: Map<string, string>, url: string): string {
  const item = items.get(url);
  if (!item) throw new Error(`${url} is not in the sitemap`);
  items.delete(url);
  return item;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const files = siteMarkdown(root);
  for (const [path, body] of files) writeFileSync(join(root, path), body);
  console.log(`Wrote ${files.size} files for agents (llms.txt and the pages as Markdown).`);
}
