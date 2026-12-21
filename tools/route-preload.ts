// After `expo export -p web` (each app's `postexport:web`): writes into dist/index.html a tiny script that, on the
// first load, preloads the layout and page chunks of the opened URL next to the entry bundle. Expo Router's async
// routes otherwise fetch them one after the other once the entry has run (APP-52: ~0.6 s of empty page per round
// trip on Fast 3G). The map comes from the entry bundle of the same export, so its hashed names cannot drift; when
// the bundle's shape changes (an Expo upgrade), the export fails here instead of shipping a silent no-op.
//   bun tools/route-preload.ts <dist>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Route file (relative to app/, e.g. `title/[ti].tsx`) → its chunk URL, read from Metro's lazy require.context. */
export function routeChunks(bundle: string): Map<string, string> {
  // Each route is a getter `"./x.tsx":{enumerable:!0,get:()=>r(d[1])(d[N],d.paths)}`, N indexing the module's
  // dependency map `{"0":761,…,"paths":{"761":"/_expo/…js"}}` that follows the module's factory.
  const getter = /"\.\/([^"]+)":\{enumerable:!0,get:\(\)=>\w+\(\w+\[\d+\]\)\(\w+\[(\d+)\],\w+\.paths\)\}/g;
  const found = [...bundle.matchAll(getter)];
  if (found.length === 0) return new Map();
  const last = found[found.length - 1];
  const start = bundle.indexOf('{"0":', (last?.index ?? 0) + (last?.[0].length ?? 0));
  let depth = 0;
  let end = start;
  for (; end < bundle.length; end++) {
    if (bundle[end] === "{") depth++;
    else if (bundle[end] === "}" && --depth === 0) break;
  }
  const deps = JSON.parse(bundle.slice(start, end + 1)) as Record<string, number> & { paths: Record<string, string> };
  const out = new Map<string, string>();
  for (const [, file, n] of found) {
    const chunk = deps.paths[String(deps[n as string])];
    if (file && chunk) out.set(file, chunk);
  }
  return out;
}

/** URL patterns (`*` one segment, `**` the rest) with their chunks (layouts outside in, then the page), static first. */
export function routeTable(chunks: Map<string, string>): [string, string[]][] {
  const rows: [string[], string[]][] = [];
  for (const [file, page] of chunks) {
    const parts = file.replace(/\.[jt]sx?$/, "").split("/");
    const name = parts[parts.length - 1] ?? "";
    if (name === "_layout" || name.startsWith("+")) continue;
    const dirs = parts.slice(0, -1);
    const layouts = dirs
      .map((_, i) => dirs.slice(0, i + 1).join("/"))
      .map((d) => chunks.get(`${d}/_layout.tsx`))
      .filter((c): c is string => !!c);
    const root = chunks.get("_layout.tsx");
    const segs = [...dirs, name]
      .filter((s) => !/^\(.*\)$/.test(s) && s !== "index")
      .map((s) => (s.startsWith("[...") ? "**" : s.startsWith("[") ? "*" : s));
    rows.push([segs, [...(root ? [root] : []), ...layouts, page]]);
  }
  const rank = (s: string | undefined) => (s === undefined ? -1 : s === "**" ? 2 : s === "*" ? 1 : 0);
  rows.sort(([a], [b]) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = rank(a[i]) - rank(b[i]);
      if (d) return d;
    }
    return 0;
  });
  return rows.map(([segs, files]) => [segs.join("/"), files]);
}

/**
 * The chunks to preload for `path`, or none. Runs in the page as written (its source goes into the inline script),
 * so it stays plain ES2017: no types the transpiler would leave behind, no newer syntax.
 */
export function pick(table: [string, string[]][], path: string): string[] {
  let segs: string[];
  try {
    segs = path.split("/").filter(Boolean).map(decodeURIComponent);
  } catch (_) {
    return [];
  }
  for (let r = 0; r < table.length; r++) {
    const row = table[r] as [string, string[]];
    const p = row[0] ? row[0].split("/") : [];
    let ok = true;
    for (let i = 0; ok && i < Math.max(p.length, segs.length); i++) {
      if (p[i] === "**") return i < segs.length ? row[1] : [];
      ok = i < p.length && i < segs.length && (p[i] === "*" || p[i] === segs[i]);
    }
    if (ok) return row[1];
  }
  return [];
}

/** The inline script for index.html: preload links for the opened path's chunks, as plain (classic) scripts. */
export function preloadScript(table: [string, string[]][]): string {
  const files = [...new Set(table.flatMap(([, f]) => f))];
  const dir = "/_expo/static/js/web/";
  if (files.some((x) => !x.startsWith(dir) || !x.endsWith(".js")))
    throw new Error(`route-preload: a chunk outside ${dir}`);
  const rows = table.map(([p, f]) => [p, f.map((x) => files.indexOf(x))]);
  const names = files.map((x) => x.slice(dir.length, -3));
  return `<script>(function(){var f=${JSON.stringify(names)},t=${JSON.stringify(rows)}.map(function(r){return [r[0],r[1].map(function(i){return "${dir}"+f[i]+".js"})]});var pick=${pick.toString()};pick(t,location.pathname).forEach(function(h){var l=document.createElement("link");l.rel="preload";l.as="script";l.href=h;document.head.appendChild(l)})})()</script>`;
}

if (import.meta.main) {
  const dist = process.argv[2];
  if (!dist) throw new Error("usage: bun tools/route-preload.ts <dist>");
  const index = join(dist, "index.html");
  const html = readFileSync(index, "utf8").replace(/<script>\(function\(\)\{var f=[\s\S]*?<\/script>/, "");
  const chunks = new Map<string, string>();
  for (const [, src] of html.matchAll(/<script src="([^"]+)"/g))
    for (const [k, v] of routeChunks(readFileSync(join(dist, src as string), "utf8"))) chunks.set(k, v);
  const table = routeTable(chunks);
  if (table.length === 0) throw new Error(`route-preload: no async routes found in ${dist}'s bundles (Expo changed?)`);
  writeFileSync(index, html.replace("</head>", `${preloadScript(table)}</head>`));
  console.log(`route-preload: ${table.length} routes, ${chunks.size} chunks → ${index}`);
}
