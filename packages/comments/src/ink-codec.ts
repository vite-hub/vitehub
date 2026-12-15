/** Compact, bounded representation of a drawing in a comment metadata field. */
import * as v from "valibot"

import { commentInk, inkTools, type Ink } from "./ink.ts"

const { maxStrokes, maxPoints } = commentInk
const inkCoordinate = v.pipe(v.number(), v.minValue(-100_000), v.maxValue(100_000))

export const InkSchema = v.pipe(
  v.object({
    w: v.pipe(v.number(), v.minValue(1), v.maxValue(100_000)),
    h: v.pipe(v.number(), v.minValue(1), v.maxValue(100_000)),
    strokes: v.pipe(
      v.array(
        v.object({
          tool: v.picklist(inkTools),
          color: v.pipe(v.string(), v.regex(/^#[0-9a-f]{6}$/i)),
          width: v.pipe(v.number(), v.minValue(1), v.maxValue(64)),
          points: v.pipe(v.array(v.tuple([inkCoordinate, inkCoordinate])), v.minLength(1), v.maxLength(maxPoints)),
          straight: v.optional(v.boolean()),
          text: v.optional(v.pipe(v.string(), v.maxLength(200))),
        }),
      ),
      v.minLength(1),
      v.maxLength(maxStrokes),
    ),
  }),
  v.check(
    (ink) => ink.strokes.reduce((sum, stroke) => sum + stroke.points.length, 0) <= maxPoints,
    `The Marker's strokes hold at most ${maxPoints} points.`,
  ),
) satisfies v.GenericSchema<Ink>

const MAX_INK_CHARS = 4000

type Point = [number, number]

function simplify(points: Point[], tolerance: number): Point[] {
  if (points.length < 3 || tolerance <= 0) return points
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length) {
    const [first, last] = stack.pop()!
    const [ax, ay] = points[first]!
    const [bx, by] = points[last]!
    const length = Math.hypot(bx - ax, by - ay)
    let farthest = -1
    let distance = tolerance
    for (let i = first + 1; i < last; i++) {
      const [px, py] = points[i]!
      const off = length === 0 ? Math.hypot(px - ax, py - ay) : Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / length
      if (off > distance) [farthest, distance] = [i, off]
    }
    if (farthest < 0) continue
    keep[farthest] = 1
    stack.push([first, farthest], [farthest, last])
  }
  return points.filter((_, i) => keep[i])
}

function encodeWith(ink: Ink, tolerance: number) {
  const strokes = ink.strokes.map((stroke) => {
    const points = simplify(
      stroke.points.map(([x, y]): Point => [Math.round(x), Math.round(y)]),
      stroke.tool === "text" ? 0 : tolerance,
    )
    const steps = points.flatMap(([x, y], i) => (i ? [x - points[i - 1]![0], y - points[i - 1]![1]] : [x, y]))
    return [stroke.tool, stroke.color, stroke.width, stroke.straight ? 1 : 0, stroke.text ?? "", steps]
  })
  return JSON.stringify([Math.round(ink.w), Math.round(ink.h), strokes])
}

/** Store a drawing in one metadata value. Simplify long paths before giving up. */
export function encodeInk(ink: Ink): string | null {
  for (const tolerance of [0, 0.5, 1, 2, 4, 8]) {
    const text = encodeWith(ink, tolerance)
    if (text.length <= MAX_INK_CHARS) return text
  }
  return null
}

const Encoded = v.tuple([
  v.number(),
  v.number(),
  v.array(v.tuple([v.string(), v.string(), v.number(), v.number(), v.string(), v.array(v.number())])),
])

/** Decode delta coordinates and validate the resulting drawing before rendering it. */
export function decodeInk(text: string | null | undefined): Ink | null {
  if (!text || text.length > MAX_INK_CHARS) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  }
  catch {
    return null
  }
  const parsed = v.safeParse(Encoded, raw)
  if (!parsed.success) return null
  const [w, h, list] = parsed.output
  if (list.some(([, , , , , steps]) => steps.length % 2 !== 0)) return null
  const strokes = list.map(([tool, color, width, straight, label, steps]) => {
    const points: Point[] = []
    for (let i = 0; i + 1 < steps.length; i += 2) {
      const last = points.at(-1) ?? [0, 0]
      points.push([last[0] + steps[i]!, last[1] + steps[i + 1]!])
    }
    return { tool, color, width, points, ...(straight ? { straight: true } : {}), ...(label ? { text: label } : {}) }
  })
  const ink = v.safeParse(InkSchema, { w, h, strokes })
  return ink.success ? ink.output : null
}
