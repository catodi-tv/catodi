// The Now playing window tints towards the cover (README answer 32: always, in Cinema and Paper, never in Contrast).
// The tint is the cover's average colour mixed into the theme's own background, so text keeps its contrast.

const hex = (c: string) => [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16));

/** `seed` (#RRGGBB) at `weight` (0..1) over `base` (#RRGGBB), as "#rrggbb". */
export function mix(seed: string, base: string, weight: number): string {
  const [a, b] = [hex(seed), hex(base)];
  return `#${a
    .map((v, i) =>
      Math.round(v * weight + (b[i] ?? 0) * (1 - weight))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** The page's background for a cover: a gradient from the tint at the top to the ground at 70%; the plain ground when there is no tint. */
export function coverGround(seed: string | null | undefined, ground: string, contrast: boolean): string {
  if (!seed || contrast || !/^#[0-9a-f]{6}$/i.test(seed)) return ground;
  return `linear-gradient(180deg, ${mix(seed, ground, 0.32)} 0%, ${ground} 70%)`;
}
