// The tiny runtime the design boards (docs/design/catodi/screens/*.dc.html) expect as `support.js`, so
// `tools/screenshots.ts --design` can show them: it runs the board's `renderVals()` and expands `<sc-for>`,
// `<sc-if>` and `{{path}}` inside `<x-dc>`, and moves `<helmet>` styles into the head. The page is parsed again
// from its source with the loops as `<template>`, because the HTML parser moves unknown tags out of tables. Written fresh for the boards'
// own small template syntax; nothing else of the design tool is needed.
window.DCLogic = class {};

const get = (scope, expr) => {
  const e = expr.trim();
  if (e === "true") return true;
  if (e === "false") return false;
  return e.split(".").reduce((v, k) => (v == null ? undefined : v[k]), scope);
};
const fill = (text, scope) =>
  text.replace(/{{([^}]+)}}/g, (_, e) => {
    const v = get(scope, e);
    return v == null || v === false ? "" : String(v);
  });
const value = (attr, scope) => {
  const m = /^{{([^}]+)}}$/.exec((attr || "").trim());
  return m ? get(scope, m[1]) : attr;
};

function expand(node, scope) {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      if (child.nodeValue.includes("{{")) child.nodeValue = fill(child.nodeValue, scope);
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const tag = child.tagName.toLowerCase();
    if (tag === "template") {
      const body = child.content;
      if (child.hasAttribute("data-for")) {
        const list = value(child.getAttribute("list"), scope) || [];
        const as = child.getAttribute("as");
        const out = document.createDocumentFragment();
        for (const item of list) {
          const copy = body.cloneNode(true);
          expand(copy, { ...scope, [as]: item });
          out.append(copy);
        }
        child.replaceWith(out);
      } else if (value(child.getAttribute("value"), scope)) {
        expand(body, scope);
        child.replaceWith(body);
      } else child.remove();
    } else if (tag === "sc-for") {
      const list = value(child.getAttribute("list"), scope) || [];
      const as = child.getAttribute("as");
      const out = document.createDocumentFragment();
      for (const item of list) {
        const copy = child.cloneNode(true);
        expand(copy, { ...scope, [as]: item });
        out.append(...copy.childNodes);
      }
      child.replaceWith(out);
    } else if (tag === "sc-if") {
      if (value(child.getAttribute("value"), scope)) {
        expand(child, scope);
        child.replaceWith(...child.childNodes);
      } else child.remove();
    } else {
      for (const a of Array.from(child.attributes)) if (a.value.includes("{{")) a.value = fill(a.value, scope);
      expand(child, scope);
    }
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  const source = await (await fetch(location.href)).text();
  const parsed = new DOMParser().parseFromString(
    source
      .replace(/<sc-for\b/g, "<template data-for")
      .replace(/<\/sc-for>/g, "</template>")
      .replace(/<sc-if\b/g, "<template data-if")
      .replace(/<\/sc-if>/g, "</template>"),
    "text/html",
  );
  document.body.replaceWith(document.adoptNode(parsed.body));
  const script = document.querySelector('script[type="text/x-dc"]');
  // biome-ignore lint/security/noGlobalEval: the board's own class, from our docs snapshot, in a throwaway browser
  const Component = script ? window.eval(`(${script.textContent.trim()})`) : null;
  const scope = Component?.prototype.renderVals ? Component.prototype.renderVals.call({}) : {};
  for (const helmet of document.querySelectorAll("helmet")) {
    document.head.append(...helmet.childNodes);
    helmet.remove();
  }
  for (const root of document.querySelectorAll("x-dc")) {
    expand(root, scope);
    root.replaceWith(...root.childNodes);
  }
});
