// CSS the C1's Chromium 79 cannot read (build.ts): `inset` (Chromium 87) is expanded back to its four sides, and
// what cannot be rewritten is reported so the build fails: flex `gap` (84), `overflow-wrap: anywhere` (80), `aspect-ratio` (88), `:is()`/`:where()`
// (88), `:focus-visible` (86), `color-mix()` (111), `backdrop-filter` (76, but README "TV rules": no blur on TV), the
// single-axis `translate`/`scale`/`rotate` properties (104).

/** `inset: a b c d` (1 to 4 values, CSS shorthand order) as top, right, bottom and left. */
export function chromium79Css(css: string): string {
  return css.replace(/(^|[;{])inset:([^;}]+)/g, (_, pre: string, v: string) => {
    const p = v.trim().split(/\s+/);
    const [t, r = t, b = t, l = r] = p as [string, string?, string?, string?];
    return `${pre}top:${t};right:${r};bottom:${b};left:${l}`;
  });
}

/** One line per rule that still uses something newer than Chromium 79. */
export function c79Problems(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const [sel, body] = [(m[1] as string).trim(), m[2] as string];
    const decl = (p: string) => new RegExp(`(^|;)\\s*${p}\\s*:`).test(body);
    if (decl("inset")) out.push(`${sel}: inset`);
    if (decl("gap") && /display:\s*(inline-)?flex/.test(body)) out.push(`${sel}: flex gap`);
    if (/overflow-wrap:\s*anywhere/.test(body)) out.push(`${sel}: overflow-wrap: anywhere`);
    if (decl("aspect-ratio")) out.push(`${sel}: aspect-ratio`);
    for (const p of ["translate", "scale", "rotate"]) if (decl(p)) out.push(`${sel}: ${p} property`);
    if (/:(is|where)\(/.test(sel)) out.push(`${sel}: :is()/:where()`);
    if (/:focus-visible/.test(sel)) out.push(`${sel}: :focus-visible`);
    if (/color-mix\(/.test(body)) out.push(`${sel}: color-mix()`);
    if (decl("(-webkit-)?backdrop-filter")) out.push(`${sel}: backdrop-filter`);
  }
  return out;
}
