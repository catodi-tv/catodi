// The line icons of the Catodi design system, copied from the `.i-*` mask images in
// docs/design/catodi/system/components/bundle.css (the designer's own Lucide-style drawings on a 24px grid; no
// Lucide code). `stroke` is the line width; without it the icon is filled (play, pause, skip, more). `cut` is a region
// cut out of every shape but the last (a knockout, see heartOffActive).
// icons.test.ts checks that every `i-*` a Catodi board uses is here and that the paths match the stylesheet.

export type Shape =
  | ["path", { d: string }]
  | ["circle", { cx: number; cy: number; r: number }]
  | ["rect", { x: number; y: number; width: number; height: number; rx?: number }];

export const icons = {
  play: { shapes: [["path", { d: "M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" }]] },
  pause: {
    shapes: [
      ["rect", { x: 6, y: 4, width: 4, height: 16, rx: 1.5 }],
      ["rect", { x: 14, y: 4, width: 4, height: 16, rx: 1.5 }],
    ],
  },
  plus: { stroke: 2.2, shapes: [["path", { d: "M12 5v14M5 12h14" }]] },
  check: { stroke: 2.6, shapes: [["path", { d: "M5 12.5l4.5 4.5L19 7.5" }]] },
  up: { stroke: 2.2, shapes: [["path", { d: "M6 15l6-6 6 6" }]] },
  shuffle: {
    stroke: 2,
    shapes: [
      [
        "path",
        {
          d: "M3 7h3c5 0 7 10 12 10h3M3 17h3c1.6 0 2.9-1 4.1-2.4M13.9 9.4C15.1 8 16.4 7 18 7h3M18 4l3 3-3 3M18 14l3 3-3 3",
        },
      ],
    ],
  },
  search: {
    stroke: 2.2,
    shapes: [
      ["circle", { cx: 11, cy: 11, r: 6.5 }],
      ["path", { d: "M16 16l4.5 4.5" }],
    ],
  },
  back: { stroke: 2.2, shapes: [["path", { d: "M15 5l-7 7 7 7" }]] },
  next: { stroke: 2.2, shapes: [["path", { d: "M9 5l7 7-7 7" }]] },
  down: { stroke: 2.2, shapes: [["path", { d: "M6 9l6 6 6-6" }]] },
  more: {
    shapes: [
      ["circle", { cx: 5, cy: 12, r: 2 }],
      ["circle", { cx: 12, cy: 12, r: 2 }],
      ["circle", { cx: 19, cy: 12, r: 2 }],
    ],
  },
  share: { stroke: 2, shapes: [["path", { d: "M12 3v12M7 8l5-5 5 5M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" }]] },
  flag: { stroke: 2, shapes: [["path", { d: "M5 21V4h11l-1.5 4L16 12H5" }]] },
  sub: {
    stroke: 2,
    shapes: [
      ["rect", { x: 3, y: 5, width: 18, height: 14, rx: 3 }],
      ["path", { d: "M7 15h4M13 15h4M7 11h10" }],
    ],
  },
  sound: { stroke: 2, shapes: [["path", { d: "M4 10v4h4l5 4V6L8 10zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11" }]] },
  rew: { stroke: 2, shapes: [["path", { d: "M4 12a8 8 0 1 0 3-6.2M4 4v5h5" }]] },
  fwd: { stroke: 2, shapes: [["path", { d: "M20 12a8 8 0 1 1-3-6.2M20 4v5h-5" }]] },
  skip: {
    shapes: [
      ["path", { d: "M5 5.5v13a1 1 0 0 0 1.5.86l10-6.5a1 1 0 0 0 0-1.72l-10-6.5A1 1 0 0 0 5 5.5z" }],
      ["rect", { x: 17, y: 5, width: 3, height: 14, rx: 1.2 }],
    ],
  },
  info: {
    stroke: 2,
    shapes: [
      ["circle", { cx: 12, cy: 12, r: 9 }],
      ["path", { d: "M12 11v6M12 7.5v.5" }],
    ],
  },
  full: { stroke: 2, shapes: [["path", { d: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" }]] },
  close: { stroke: 2.2, shapes: [["path", { d: "M6 6l12 12M18 6L6 18" }]] },
  home: { stroke: 2, shapes: [["path", { d: "M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z" }]] },
  film: {
    stroke: 2,
    shapes: [
      ["rect", { x: 4, y: 3, width: 16, height: 18, rx: 2 }],
      ["path", { d: "M8 3v18M16 3v18M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4" }],
    ],
  },
  tv: {
    stroke: 2,
    shapes: [
      ["rect", { x: 3, y: 7, width: 18, height: 13, rx: 3 }],
      ["path", { d: "M8 3l4 4 4-4" }],
    ],
  },
  list: { stroke: 2, shapes: [["path", { d: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" }]] },
  wish: {
    stroke: 2,
    shapes: [["path", { d: "M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z" }]],
  },
  filter: { stroke: 2, shapes: [["path", { d: "M4 7h16M7 12h10M10 17h4" }]] },
  cast: {
    stroke: 2,
    shapes: [
      ["path", { d: "M5 17l7-6 7 6z" }],
      ["path", { d: "M8 20h8M4 14V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8" }],
    ],
  },
  gear: {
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
  user: {
    stroke: 2,
    shapes: [
      ["circle", { cx: 12, cy: 8, r: 4 }],
      ["path", { d: "M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" }],
    ],
  },
  folder: {
    stroke: 2,
    shapes: [["path", { d: "M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" }]],
  },
  lock: {
    stroke: 2,
    shapes: [
      ["rect", { x: 5, y: 10, width: 14, height: 10, rx: 2 }],
      ["path", { d: "M8 10V7a4 4 0 0 1 8 0v3" }],
    ],
  },
  device: {
    stroke: 2,
    shapes: [
      ["rect", { x: 7, y: 3, width: 10, height: 18, rx: 2 }],
      ["path", { d: "M11 18h2" }],
    ],
  },
  // A laptop: the screen over a wider base ("This browser", MUS-18).
  computer: {
    stroke: 2,
    shapes: [
      ["rect", { x: 4, y: 5, width: 16, height: 11, rx: 2 }],
      ["path", { d: "M2 19.5h20" }],
    ],
  },
  bot: {
    stroke: 2,
    shapes: [
      ["rect", { x: 4, y: 8, width: 16, height: 12, rx: 3 }],
      ["path", { d: "M12 4v4M9 14h.01M15 14h.01" }],
    ],
  },
  cpu: {
    stroke: 2,
    shapes: [
      ["rect", { x: 6, y: 6, width: 12, height: 12, rx: 2 }],
      ["path", { d: "M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" }],
    ],
  },
  pulse: { stroke: 2, shapes: [["path", { d: "M3 12h4l3-7 4 14 3-7h4" }]] },
  edit: { stroke: 2, shapes: [["path", { d: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4" }]] },
  trash: { stroke: 2, shapes: [["path", { d: "M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13" }]] },
  link: {
    stroke: 2,
    shapes: [
      [
        "path",
        { d: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" },
      ],
    ],
  },
  copy: {
    stroke: 2,
    shapes: [
      ["rect", { x: 8, y: 8, width: 12, height: 12, rx: 2 }],
      ["path", { d: "M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" }],
    ],
  },
  qr: {
    stroke: 2,
    shapes: [
      ["rect", { x: 4, y: 4, width: 6, height: 6 }],
      ["rect", { x: 14, y: 4, width: 6, height: 6 }],
      ["rect", { x: 4, y: 14, width: 6, height: 6 }],
      ["path", { d: "M14 14h2v2M20 14v6h-6" }],
    ],
  },
  wifi: {
    stroke: 2,
    shapes: [["path", { d: "M3 9a14 14 0 0 1 18 0M6 12.5a9 9 0 0 1 12 0M9 16a4 4 0 0 1 6 0M12 19.5h.01" }]],
  },
  // Catodi Music (W8.9): favourite, repeat, the queue's grip, lyrics, the queue, sleep timer, history.
  heart: { shapes: [["path", { d: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" }]] },
  repeat: {
    stroke: 2,
    shapes: [["path", { d: "M4 11V9a3 3 0 0 1 3-3h12M16 3l3 3-3 3M20 13v2a3 3 0 0 1-3 3H5M8 21l-3-3 3-3" }]],
  },
  download: {
    stroke: 2,
    shapes: [
      ["path", { d: "M12 4v11" }],
      ["path", { d: "M7 10l5 5 5-5" }],
      ["path", { d: "M5 19h14" }],
    ],
  },
  grip: { stroke: 2, shapes: [["path", { d: "M5 9h14M5 15h14" }]] },
  lyrics: { stroke: 2, shapes: [["path", { d: "M5 5h14v11H10l-5 4zM9 9h6M9 12h4" }]] },
  queue: { stroke: 2, shapes: [["path", { d: "M4 6h16M4 12h10M4 18h10M17 13.5l4 2.5-4 2.5z" }]] },
  moon: { stroke: 2, shapes: [["path", { d: "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" }]] },
  history: { stroke: 2, shapes: [["path", { d: "M4 12a8 8 0 1 0 3-6.2M4 4v5h5M12 8v4l3 2" }]] },
  // The player redesign (player-v1-spec): the heart off, its dislike (idle and on), add to a playlist, repeat one.
  heartOutline: {
    stroke: 2,
    shapes: [["path", { d: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" }]],
  },
  heartOff: {
    stroke: 2,
    shapes: [
      ["path", { d: "M9.5 6.3A4 4 0 0 1 12 7.4a4 4 0 0 1 7 2.6c0 2.3-.9 4.3-2.2 6" }],
      ["path", { d: "M14.5 18.2C13.3 19.2 12 20 12 20s-7-4.4-7-10c0-1 .3-1.9.8-2.6" }],
      ["path", { d: "M3 3l18 18" }],
    ],
  },
  // Filled, with the slash cut out of the heart (`cut`, a 4.2 wide band) and drawn again 2 wide: a knockout that
  // shows whatever ground is behind, so it works in every theme.
  heartOffActive: {
    cut: "M1.5 4.5l18 18a2.1 2.1 0 0 0 3-3l-18-18a2.1 2.1 0 0 0-3 3z",
    shapes: [
      ["path", { d: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" }],
      ["path", { d: "M2.3 3.7l18 18a1 1 0 0 0 1.4-1.4l-18-18a1 1 0 0 0-1.4 1.4z" }],
    ],
  },
  playlistAdd: { stroke: 2, shapes: [["path", { d: "M4 6h16M4 12h10M4 18h8M18 13v6M15 16h6" }]] },
  repeatOne: {
    stroke: 2,
    shapes: [
      ["path", { d: "M4 11V9a3 3 0 0 1 3-3h12M16 3l3 3-3 3M20 13v2a3 3 0 0 1-3 3H5M8 21l-3-3 3-3" }],
      ["path", { d: "M11 10.5l1.5-1V15" }],
    ],
  },
  // Player v1 spec (round 3): the transport's outline skip (`skip` stays the filled one of the menus) and the radio of
  // "Radio starten".
  skipLine: {
    stroke: 2,
    shapes: [
      ["path", { d: "M6 5.5v13l10-6.5z" }],
      ["path", { d: "M19 5v14" }],
    ],
  },
  radio: {
    stroke: 2,
    shapes: [
      ["circle", { cx: 12, cy: 12, r: 2 }],
      [
        "path",
        { d: "M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8" },
      ],
    ],
  },
  // "Zum Album" in the ⋯ menus (player v1 spec).
  disc: {
    stroke: 2,
    shapes: [
      ["circle", { cx: 12, cy: 12, r: 10 }],
      ["circle", { cx: 12, cy: 12, r: 2 }],
    ],
  },
  // Discover's tab.
  compass: {
    stroke: 2,
    shapes: [
      ["circle", { cx: 12, cy: 12, r: 9 }],
      ["path", { d: "M15.5 8.5l-2 5-5 2 2-5z" }],
    ],
  },
} satisfies Record<string, { stroke?: number; cut?: string; shapes: Shape[] }>;

export type IconName = keyof typeof icons;
