import { describe, expect, test } from "bun:test";
import { pick, preloadScript, routeChunks, routeTable } from "./route-preload.ts";

const js = (name: string) => `/_expo/static/js/web/${name}-0123456789abcdef0123456789abcdef.js`;
// The shape Metro writes for expo-router's lazy require.context, minified (one getter per route file).
const files = ["_layout.tsx", "index.tsx", "+not-found.tsx", "title/[ti].tsx", "settings/_layout.tsx"];
const more = ["settings/index.tsx", "settings/secrets/[key].tsx", "lists/index.tsx", "lists/[ls].tsx", "lists/new.tsx"];
const all = [...files, ...more, "(tabs)/library.tsx", "docs/[...rest].tsx"];
const getters = all.map((f, i) => `"./${f}":{enumerable:!0,get:()=>r(d[1])(d[${i + 2}],d.paths)}`).join(",");
const deps = Object.fromEntries(all.map((_, i) => [String(i + 2), 700 + i]));
const paths = Object.fromEntries(all.map((f, i) => [String(700 + i), js(f.replace(/\.tsx$/, ""))]));
const bundle = `__d(function(g,r,i,a,m,e,d){Object.defineProperties(t,{${getters}});m.exports=s},9,${JSON.stringify({ "0": 10, "1": 11, ...deps, paths })});`;

describe("route-preload", () => {
  const table = routeTable(routeChunks(bundle));

  test("reads every route's chunk out of the bundle", () => {
    const chunks = routeChunks(bundle);
    expect(chunks.size).toBe(all.length);
    expect(chunks.get("title/[ti].tsx")).toBe(js("title/[ti]"));
    expect(routeChunks("no context here").size).toBe(0);
  });

  test("a URL gets the root layout, its folders' layouts, then its page", () => {
    expect(pick(table, "/")).toEqual([js("_layout"), js("index")]);
    expect(pick(table, "/title/ti_abc")).toEqual([js("_layout"), js("title/[ti]")]);
    expect(pick(table, "/settings")).toEqual([js("_layout"), js("settings/_layout"), js("settings/index")]);
    expect(pick(table, "/settings/secrets/k%20y/")).toEqual([
      js("_layout"),
      js("settings/_layout"),
      js("settings/secrets/[key]"),
    ]);
  });

  test("static segments win over dynamic ones; groups leave the URL; catch-alls take the rest", () => {
    expect(pick(table, "/lists/new")).toEqual([js("_layout"), js("lists/new")]);
    expect(pick(table, "/lists/ls_1")).toEqual([js("_layout"), js("lists/[ls]")]);
    expect(pick(table, "/library")).toEqual([js("_layout"), js("(tabs)/library")]);
    expect(pick(table, "/docs/a/b")).toEqual([js("_layout"), js("docs/[...rest]")]);
  });

  test("an unknown or broken path preloads nothing", () => {
    expect(pick(table, "/title")).toEqual([]);
    expect(pick(table, "/title/a/b")).toEqual([]);
    expect(pick(table, "/docs")).toEqual([]);
    expect(pick(table, "/nope")).toEqual([]);
    expect(pick(table, "/title/%E0%A4%A")).toEqual([]);
  });

  test("the inline script adds the same preload links in a page", () => {
    const html = preloadScript(table);
    const added: { rel: string; as: string; href: string }[] = [];
    const page = {
      location: { pathname: "/settings/secrets/x" },
      document: { createElement: () => ({}) as never, head: { appendChild: (l: never) => added.push(l) } },
    };
    new Function("location", "document", html.replace(/^<script>|<\/script>$/g, ""))(page.location, page.document);
    expect(added).toEqual(
      pick(table, "/settings/secrets/x").map((href) => ({ rel: "preload", as: "script", href }) as never),
    );
  });
});
