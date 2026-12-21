// The one shell of the pages the servers render themselves (no app, no JavaScript): the TV approval fallback /link,
// the proxy and OIDC sign-in error pages and Catodi Music's privacy page. The apps' tokens (Cinema, or Paper when
// the system is light; page.test.ts checks them against tokens.json), Atkinson from the server's own /fonts/ with the
// system font behind it, the cat glyph inline, the card panel of the account boards. Callers translate; every value
// they put into `body` is escaped with `esc`.

/** HTML-escapes a value for text and attributes. */
export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

/** docs/design/catodi/system/logos/catodi-glyph.svg and catodi-glyph-paper.svg, as they are. */
export const GLYPH =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="14 7 72 90" width="72" height="90"><path d="M30 34 L32 14 L44 25 Q50 23.5 56 25 L68 14 L70 34 Q72 56 50 56 Q28 56 30 34 Z" fill="#F6ECDD" stroke="#F6ECDD" stroke-width="3" stroke-linejoin="round"></path><ellipse cx="42" cy="35" rx="3" ry="4" fill="#1E1206"></ellipse><ellipse cx="58" cy="35" rx="3" ry="4" fill="#1E1206"></ellipse><rect x="20" y="44" width="60" height="48" rx="10" fill="#16110D" stroke="#F6ECDD" stroke-width="5"></rect><path d="M34 51 Q50 48.5 66 51 Q72 51 72 57 Q74.5 67.5 72 78 Q72 84 66 84 Q50 86.5 34 84 Q28 84 28 78 Q25.5 67.5 28 57 Q28 51 34 51 Z" fill="#F6B648"></path><path d="M31 71 H69 M31 76 H69" stroke="#1E1206" stroke-opacity="0.18" stroke-width="1.3"></path></svg>';
export const GLYPH_PAPER =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="14 7 72 90" width="72" height="90"><path d="M30 34 L32 14 L44 25 Q50 23.5 56 25 L68 14 L70 34 Q72 56 50 56 Q28 56 30 34 Z" fill="#1A140F" stroke="#1A140F" stroke-width="3" stroke-linejoin="round"></path><ellipse cx="42" cy="35" rx="3" ry="4" fill="#FBF7F1"></ellipse><ellipse cx="58" cy="35" rx="3" ry="4" fill="#FBF7F1"></ellipse><rect x="20" y="44" width="60" height="48" rx="10" fill="#FBF7F1" stroke="#1A140F" stroke-width="5"></rect><path d="M34 51 Q50 48.5 66 51 Q72 51 72 57 Q74.5 67.5 72 78 Q72 84 66 84 Q50 86.5 34 84 Q28 84 28 78 Q25.5 67.5 28 57 Q28 51 34 51 Z" fill="#E39A1F"></path><path d="M31 71 H69 M31 76 H69" stroke="#1E1206" stroke-opacity="0.18" stroke-width="1.3"></path></svg>';

/** The tokens the pages use, by tokens.json name: Cinema, then Paper. */
export const PAGE_TOKENS = {
  "ink-000": ["#0b0908", "#fbf7f1"],
  "ink-200": ["#1b1713", "#ede5d9"],
  "ink-300": ["#262019", "#e2d8ca"],
  line: ["#3b3128", "#a89a88"],
  cream: ["#f6ecdd", "#1a140f"],
  sand: ["#cdbda8", "#4a3f33"],
  glow: ["#f6b648", "#805000"],
  "glow-hot": ["#ffdfa3", "#6b4000"],
  "on-glow": ["#1e1206", "#ffffff"],
  danger: ["#ffa08f", "#b3261e"],
} as const;

const vars = (i: 0 | 1) =>
  Object.entries(PAGE_TOKENS)
    .map(([k, v]) => `--${k}:${v[i]}`)
    .join(";");
const face = (family: string, file: string) =>
  `@font-face{font-family:${family};src:url(/fonts/${file}) format("truetype");font-display:swap}`;

const STYLE = [
  face("Atkinson", "AtkinsonHyperlegibleNext_400Regular.ttf"),
  face("Atkinson-800", "AtkinsonHyperlegibleNext_800ExtraBold.ttf"),
  `:root{color-scheme:dark light;${vars(0)}}`,
  "*{box-sizing:border-box}",
  "body{margin:0;background:var(--ink-000);color:var(--cream);font:17px/1.55 Atkinson,system-ui,sans-serif}",
  "main{max-width:30rem;margin:0 auto;padding:48px 16px}main.wide{max-width:42rem}",
  ".brand{display:flex;align-items:center;gap:10px;margin:0 0 24px;color:var(--cream);text-decoration:none}",
  ".brand svg{width:26px;height:33px}.g-paper{display:none}",
  ".word{font:800 22px/1.2 Atkinson-800,Atkinson,system-ui,sans-serif;letter-spacing:-.01em}.word b{color:var(--glow);font-weight:inherit}",
  ".server{margin-left:auto;color:var(--sand)}",
  ".card{background:var(--ink-200);border-radius:24px;padding:32px}",
  "@media (max-width:767px){.card{padding:24px}main{padding-top:24px}}",
  "h1{font:800 26px/1.2 Atkinson-800,Atkinson,system-ui,sans-serif;margin:0 0 16px}h2{font-size:20px;margin:28px 0 8px}",
  "p{margin:0 0 12px}a{color:var(--glow)}",
  "a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid var(--glow);outline-offset:3px}",
  "label{display:block;color:var(--sand);font-size:15px}",
  "input{display:block;width:100%;min-height:48px;margin-top:6px;padding:0 16px;border:1.5px solid var(--line);border-radius:10px;background:var(--ink-000);color:var(--cream);font:inherit}",
  "button{min-height:52px;padding:0 24px;border:0;border-radius:9999px;background:var(--glow);color:var(--on-glow);font:800 17px Atkinson-800,Atkinson,system-ui,sans-serif;cursor:pointer}",
  "button:hover{background:var(--glow-hot)}",
  '[role="alert"]{color:var(--danger)}',
  "nav{display:flex;gap:14px;overflow-x:auto;font-size:15px}nav a{padding:11px 0;white-space:nowrap}",
  "nav a[aria-current]{color:var(--cream);font-weight:700;text-decoration:none}",
  // Last, so the light theme's glyph swap wins over the defaults above.
  `@media (prefers-color-scheme:light){:root{${vars(1)}}.g-dark{display:none}.g-paper{display:inline}}`,
].join("");

/**
 * A whole page: the brand row (glyph, the `product`'s wordmark, the household's `server` name on the right), then
 * `body` in the card (`card: false`: on the page itself, for long text). The tab reads `title · product`. `body` is
 * HTML the caller escaped.
 */
export function htmlPage(p: {
  lang: string;
  title: string;
  body: string;
  /** The product's name (Product.name): "Catodi" or "Catodi Music". */
  product: string;
  server?: string;
  card?: boolean;
}): string {
  // The wordmark lights "Cat" of Catodi; what follows it ("Music") is set after it.
  const product = esc(p.product.replace(/^Catodi/, ""));
  const server = p.server ? `<span class="server">${esc(p.server)}</span>` : "";
  const brand = `<a class="brand" href="/"><span class="g-dark" aria-hidden="true">${GLYPH}</span><span class="g-paper" aria-hidden="true">${GLYPH_PAPER}</span><span class="word"><b>Cat</b>odi${product}</span>${server}</a>`;
  const content = p.card === false ? p.body : `<div class="card">${p.body}</div>`;
  return `<!doctype html><html lang="${esc(p.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(p.title)} · ${esc(p.product)}</title><style>${STYLE}</style></head><body><main${p.card === false ? ' class="wide"' : ""}>${brand}${content}</main></body></html>`;
}

/** The headers every such page sends: inline style only, fonts from this server, no framing, nothing cached. */
export const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;
