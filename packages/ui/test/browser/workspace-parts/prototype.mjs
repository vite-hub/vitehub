export const viewport = { height: 760, width: 1280 }

export const sizes = {
  bar: 44,
  head: 32,
  status: 24,
  files: 225,
  guideColumn: 360,
}

export const sections = {
  side: {
    code: { x: 0, y: 44, w: 640, h: 716 },
    separator: { x: 640, y: 44, w: 1, h: 716 },
    output: { x: 641, y: 44, w: 639, h: 716 },
    editor: { x: 225, y: 44, w: 415, h: 716 },
    status: { x: 225, y: 736, w: 415, h: 24 },
  },
  "guide-top": {
    column: { x: 0, y: 44, w: 691.19, h: 716 },
    guide: { x: 0, y: 44, w: 691.19, h: 329.36 },
    guideSeparator: { x: 0, y: 373.36, w: 691.19, h: 1 },
    code: { x: 0, y: 374.36, w: 691.19, h: 385.64 },
    separator: { x: 691.19, y: 44, w: 1, h: 716 },
    output: { x: 692.19, y: 44, w: 587.81, h: 716 },
    editor: { x: 225, y: 374.36, w: 466.19, h: 385.64 },
    status: { x: 225, y: 736, w: 466.19, h: 24 },
  },
  "guide-side": {
    guide: { x: 0, y: 44, w: 360, h: 716 },
    output: { x: 360, y: 44, w: 920, h: 286.39 },
    code: { x: 360, y: 330.39, w: 920, h: 429.61 },
    editor: { x: 585, y: 330.39, w: 695, h: 429.61 },
    status: { x: 585, y: 736, w: 695, h: 24 },
  },
}
