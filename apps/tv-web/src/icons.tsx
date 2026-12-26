// The shell's line icons, 32px on TV, in currentColor. They are the design system's own drawings: the `.i-*` mask
// images in docs/design/catodi/system/components/bundle.css, the same data as packages/ui-core/icons.ts (no Lucide
// code). `signout`, `profiles` and `chapter` have no `.i-*` yet; they are drawn here in the same style (24px grid,
// round caps; the first two built from the `user` figure). Without `stroke` an icon is filled (play).
type Shape =
  | ["path", { d: string }]
  | ["circle", { cx: number; cy: number; r: number }]
  | ["rect", { x: number; y: number; width: number; height: number; rx?: number }];

export const ICONS = {
  play: { shapes: [["path", { d: "M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" }]] },
  info: {
    stroke: 2,
    shapes: [
      ["circle", { cx: 12, cy: 12, r: 9 }],
      ["path", { d: "M12 11v6M12 7.5v.5" }],
    ],
  },
  close: { stroke: 2.2, shapes: [["path", { d: "M6 6l12 12M18 6L6 18" }]] },
  plus: { stroke: 2.2, shapes: [["path", { d: "M12 5v14M5 12h14" }]] },
  check: { stroke: 2.6, shapes: [["path", { d: "M5 12.5l4.5 4.5L19 7.5" }]] },
  search: {
    stroke: 2.2,
    shapes: [
      ["circle", { cx: 11, cy: 11, r: 6.5 }],
      ["path", { d: "M16 16l4.5 4.5" }],
    ],
  },
  settings: {
    stroke: 2,
    shapes: [
      ["circle", { cx: 12, cy: 12, r: 3 }],
      [
        "path",
        {
          d: "M9.62 5.1L9.92 2.22L14.08 2.22L14.38 5.1L16.79 6.49L19.43 5.31L21.51 8.91L19.17 10.61L19.17 13.39L21.51 15.09L19.43 18.69L16.79 17.51L14.38 18.9L14.08 21.78L9.92 21.78L9.62 18.9L7.21 17.51L4.57 18.69L2.49 15.09L4.83 13.39L4.83 10.61L2.49 8.91L4.57 5.31L7.21 6.49z",
        },
      ],
    ],
  },
  // Two `user` figures, the second one half hidden behind the first.
  profiles: {
    stroke: 2,
    shapes: [
      ["circle", { cx: 9, cy: 8, r: 3.5 }],
      ["path", { d: "M2.5 20c1.3-3.5 3.7-5.2 6.5-5.2s5.2 1.7 6.5 5.2" }],
      ["path", { d: "M15 4.7a3.5 3.5 0 0 1 0 6.6M17.6 15.3c1.7.6 3 2.2 3.9 4.7" }],
    ],
  },
  // An open door frame with an arrow walking out of it.
  signout: { stroke: 2, shapes: [["path", { d: "M10 4H5v16h5M14.5 8l4 4-4 4M18.5 12H9" }]] },
  film: {
    stroke: 2,
    shapes: [
      ["rect", { x: 4, y: 3, width: 16, height: 18, rx: 2 }],
      ["path", { d: "M8 3v18M16 3v18M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4" }],
    ],
  },
  // The player's and the title page's (W9.5).
  pause: {
    shapes: [
      ["rect", { x: 6, y: 4, width: 4, height: 16, rx: 1.5 }],
      ["rect", { x: 14, y: 4, width: 4, height: 16, rx: 1.5 }],
    ],
  },
  sound: { stroke: 2, shapes: [["path", { d: "M4 10v4h4l5 4V6L8 10zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11" }]] },
  sub: {
    stroke: 2,
    shapes: [
      ["rect", { x: 3, y: 5, width: 18, height: 14, rx: 3 }],
      ["path", { d: "M7 15h4M13 15h4M7 11h10" }],
    ],
  },
  flag: { stroke: 2, shapes: [["path", { d: "M5 21V4h11l-1.5 4L16 12H5" }]] },
  skip: {
    shapes: [
      ["path", { d: "M5 5.5v13a1 1 0 0 0 1.5.86l10-6.5a1 1 0 0 0 0-1.72l-10-6.5A1 1 0 0 0 5 5.5z" }],
      ["rect", { x: 17, y: 5, width: 3, height: 14, rx: 1.2 }],
    ],
  },
  // The chapter buttons' mark (owner, 6 Dec): an arrow into a bookmark, so it never reads as the next episode (skip).
  // No `.i-*` yet; drawn here in the same style. The previous chapter's is mirrored (`.flip`).
  chapter: { stroke: 2, shapes: [["path", { d: "M14 4h6v16l-3-2.6-3 2.6zM3 12h7.5M7.5 8.5l3.5 3.5-3.5 3.5" }]] },
  rew: { stroke: 2, shapes: [["path", { d: "M4 12a8 8 0 1 0 3-6.2M4 4v5h5" }]] },
  up: { stroke: 2.2, shapes: [["path", { d: "M6 15l6-6 6 6" }]] },
  down: { stroke: 2.2, shapes: [["path", { d: "M6 9l6 6 6-6" }]] },
} satisfies Record<string, { stroke?: number; shapes: Shape[] }>;
export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 32 }: { name: IconName; size?: number }) {
  const icon: { stroke?: number; shapes: Shape[] } = ICONS[name];
  return (
    <svg
      class="ico"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      fill={icon.stroke ? "none" : "currentColor"}
      stroke={icon.stroke ? "currentColor" : "none"}
      stroke-width={icon.stroke}
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      {icon.shapes.map(([tag, attrs], i) => {
        const Tag = tag;
        return <Tag key={i} {...attrs} />;
      })}
    </svg>
  );
}

/** The cat glyph (docs/design/catodi/system/logos/catodi-glyph.svg), inline so the TV loads no file for it. */
export const Logo = ({ width = 34, height = 43 }: { width?: number; height?: number }) => (
  <svg viewBox="14 7 72 90" width={width} height={height} aria-hidden="true">
    <path
      d="M30 34 L32 14 L44 25 Q50 23.5 56 25 L68 14 L70 34 Q72 56 50 56 Q28 56 30 34 Z"
      fill="#F6ECDD"
      stroke="#F6ECDD"
      stroke-width="3"
      stroke-linejoin="round"
    />
    <ellipse cx="42" cy="35" rx="3" ry="4" fill="#1E1206" />
    <ellipse cx="58" cy="35" rx="3" ry="4" fill="#1E1206" />
    <rect x="20" y="44" width="60" height="48" rx="10" fill="#16110D" stroke="#F6ECDD" stroke-width="5" />
    <path
      d="M34 51 Q50 48.5 66 51 Q72 51 72 57 Q74.5 67.5 72 78 Q72 84 66 84 Q50 86.5 34 84 Q28 84 28 78 Q25.5 67.5 28 57 Q28 51 34 51 Z"
      fill="#F6B648"
    />
  </svg>
);

/** The logo with the live wordmark ("Cat" in glow, "odi" in cream). */
export const Brand = ({ label }: { label: string }) => (
  <span class="brandmark" role="img" aria-label={label}>
    <Logo />
    <span class="wordmark" aria-hidden="true">
      <span>Cat</span>odi
    </span>
  </span>
);
