/** Marker geometry and painting for the overlay and isolated frames. The factory has no module dependencies. */
export const inkTools = ["marker", "pen", "arrow", "text"] as const
export type MarkerTip = typeof inkTools[number]

/** Ink colors. The marker's ink is see-through and multiplies, so the words under it stay dark. */
export const markerColors = { pink: "#ec4899", amber: "#f59e0b", blue: "#2563eb", green: "#16a34a" } as const
export type MarkerColor = keyof typeof markerColors

/** A stroke or a label, in viewport pixels. A stroke without a tip is a marker's. */
export interface MarkerStroke {
  tip?: MarkerTip
  width?: number
  color: string
  points: Array<[number, number]>
  /** An arrow drawn with Shift: its shaft does not bow. */
  straight?: boolean
  /** A label's words. Its one point is the middle of its left edge. */
  text?: string
}

export interface MarkerBox {
  left: number
  top: number
  width: number
  height: number
}

type Point = [number, number]

/** Ink stored relative to an area, with the original width of each tool in pixels. */
export interface Ink {
  w: number
  h: number
  strokes: Array<Omit<MarkerStroke, "tip"> & { tool: MarkerTip, width: number }>
}

type Stroke = MarkerStroke | Ink["strokes"][number]

/** Create a renderer in the frame that owns the drawing surface. */
export function createCommentInk() {
  /** Marker tips: each one's key and width in CSS pixels, a stroke's width or a label's font size. */
  const markerTips = {
    marker: { label: "Marker", key: "B", width: 14 },
    pen: { label: "Pen", key: "P", width: 3 },
    arrow: { label: "Arrow", key: "A", width: 3 },
    text: { label: "Text", key: "T", width: 20 },
  } as const

  const widths = new Map(Object.entries(markerTips).map(([tip, settings]) => [tip, settings.width]))
  const svgNamespace = "http://www.w3.org/2000/svg"
  const tipOf = (stroke: Stroke): MarkerTip => "tool" in stroke ? stroke.tool : stroke.tip ?? "marker"
  const widthOf = (stroke: Stroke): number => stroke.width ?? widths.get(tipOf(stroke))!
  const labelFont = (size: number) => `600 ${size}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`
  const labelShadow = "0 1px 1.5px rgb(0 0 0 / 30%)"

  const point = ([x, y]: Point) => `${x.toFixed(1)} ${y.toFixed(1)}`

  /** A smooth path through the points: quadratic curves through their midpoints. */
  function markerPath(points: ReadonlyArray<Point>): string {
    const [first, ...rest] = points
    if (!first) return ""
    if (rest.length === 0) return `M${point(first)}l0.1 0`
    let path = `M${point(first)}`
    for (let index = 1; index < points.length - 1; index++) {
      const here = points[index]!
      const next = points[index + 1]!
      path += `Q${point(here)} ${point([(here[0] + next[0]) / 2, (here[1] + next[1]) / 2])}`
    }
    return `${path}L${point(points[points.length - 1]!)}`
  }

  function arrowParts(from: Point, to: Point, width: number, straight = false) {
    const dx = to[0] - from[0]
    const dy = to[1] - from[1]
    const length = Math.hypot(dx, dy) || 1
    const bow = straight ? 0 : Math.min(18, length * 0.08)
    const control: Point = [(from[0] + to[0]) / 2 - (dy / length) * bow, (from[1] + to[1]) / 2 + (dx / length) * bow]
    const angle = Math.atan2(to[1] - control[1], to[0] - control[0])
    const head = Math.min(14, length * 0.4) + width
    const side = (turn: number): Point => [to[0] - head * Math.cos(angle + turn), to[1] - head * Math.sin(angle + turn)]
    return { control, left: side(-0.5), right: side(0.5) }
  }

  /** The path of a marker, pen, or arrow stroke. */
  function strokePath(stroke: Stroke): string {
    if (tipOf(stroke) !== "arrow") return markerPath(stroke.points)
    const from = stroke.points[0]
    const to = stroke.points[stroke.points.length - 1]
    if (!from || !to) return ""
    const { control, left, right } = arrowParts(from, to, widthOf(stroke), stroke.straight)
    return `M${point(from)}Q${point(control)} ${point(to)}M${point(left)}L${point(to)}L${point(right)}`
  }

  let measurer: CanvasRenderingContext2D | null | undefined
  function textWidth(text: string, size: number): number {
    measurer ??= document.createElement("canvas").getContext("2d")
    if (!measurer) return text.length * size * 0.55
    measurer.font = labelFont(size)
    return measurer.measureText(text).width
  }

  /**
   * The pill of a label: its box in viewport pixels, the padding before its words, and its corner radius. Labels are
   * measured on a canvas, so the SVG on the page and the screenshot agree.
   */
  function labelBox(stroke: Stroke): MarkerBox & { padding: number, radius: number } {
    const size = stroke.width ?? markerTips.text.width
    const padding = Math.round(size * 0.45)
    const height = Math.round(size * 1.5)
    const [x, y] = stroke.points[0] ?? [0, 0]
    return { left: x, top: y - height / 2, width: Math.ceil(textWidth(stroke.text ?? "", size)) + padding * 2, height, padding, radius: Math.round(size * 0.35) }
  }

  /** The color of a label's words: near-black or white, whichever reads on its ink. */
  function labelInk(hex: string): string {
    function channel(index: number) {
      const value = Number.parseInt(hex.slice(index, index + 2), 16) / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) > 0.4 ? "#0a0a0a" : "#ffffff"
  }

  /** The box around the ink, with half a stroke's width on each side and an arrow's bow and head, or `undefined` without ink. */
  function markerBox(strokes: readonly Stroke[]): MarkerBox | undefined {
    const boxes = strokes.flatMap((stroke): MarkerBox[] => {
      if (tipOf(stroke) === "text") {
        const box = labelBox(stroke)
        return [{ left: box.left, top: box.top, width: box.width, height: box.height + 2 }]
      }
      const half = widthOf(stroke) / 2
      let points: Point[] = stroke.points
      const from = stroke.points[0]
      const to = stroke.points[stroke.points.length - 1]
      if (tipOf(stroke) === "arrow" && from && to) {
        const { control, left, right } = arrowParts(from, to, widthOf(stroke), stroke.straight)
        points = [from, control, to, left, right]
      }
      return points.map(([x, y]) => ({ left: x - half, top: y - half, width: half * 2, height: half * 2 }))
    })
    if (boxes.length === 0) return undefined
    const left = Math.min(...boxes.map(box => box.left))
    const top = Math.min(...boxes.map(box => box.top))
    const right = Math.max(...boxes.map(box => box.left + box.width))
    const bottom = Math.max(...boxes.map(box => box.top + box.height))
    return { left, top, width: right - left, height: bottom - top }
  }

  function tipCursor(tip: MarkerTip, color: string, width: number = widths.get(tip)!): string {
    if (tip === "arrow") return "crosshair"
    if (tip === "text") return "text"
    const size = Math.max(8, Math.ceil(width) + 4)
    const svg = `<svg xmlns="${svgNamespace}" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${Math.max(2, width / 2)}" fill="${color}" fill-opacity="${tip === "marker" ? 0.4 : 0.9}" stroke="#0a0a0a" stroke-opacity=".55"/></svg>`
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${size / 2} ${size / 2}, crosshair`
  }

  function paintLabel(group: SVGGElement, stroke: Stroke) {
    const box = labelBox(stroke)
    const rect = document.createElementNS(svgNamespace, "rect")
    const text = document.createElementNS(svgNamespace, "text")
    for (const [name, value] of Object.entries({ x: box.left, y: box.top, width: box.width, height: box.height, rx: box.radius })) rect.setAttribute(name, String(value))
    rect.setAttribute("fill", stroke.color)
    text.setAttribute("x", String(box.left + box.padding))
    text.setAttribute("y", String(stroke.points[0]![1]))
    text.setAttribute("dominant-baseline", "central")
    text.setAttribute("fill", labelInk(stroke.color))
    text.setAttribute("style", `font: ${labelFont(widthOf(stroke))}; white-space: pre;`)
    text.textContent = stroke.text ?? ""
    group.replaceChildren(rect, text)
  }

  function drawStroke(stroke: Stroke, svg: SVGSVGElement): SVGElement {
    if (tipOf(stroke) === "text") {
      const group = document.createElementNS(svgNamespace, "g")
      group.setAttribute("class", "label")
      group.setAttribute("filter", `drop-shadow(${labelShadow})`)
      paintLabel(group, stroke)
      svg.append(group)
      return group
    }
    const path = document.createElementNS(svgNamespace, "path")
    const tip = tipOf(stroke)
    path.setAttribute("class", tip)
    path.setAttribute("fill", "none")
    path.setAttribute("stroke-linecap", tip === "marker" ? "butt" : "round")
    path.setAttribute("stroke-linejoin", "round")
    if (tip === "marker") {
      path.setAttribute("stroke-opacity", "0.4")
      path.style.mixBlendMode = "multiply"
    }
    path.setAttribute("stroke", stroke.color)
    path.setAttribute("stroke-width", String(widthOf(stroke)))
    path.setAttribute("d", strokePath(stroke))
    svg.append(path)
    return path
  }

  /** Draws the ink on a canvas in viewport pixels, as the layer shows it. */
  function drawInk(context: CanvasRenderingContext2D, strokes: readonly Stroke[]): void {
    for (const stroke of strokes) {
      context.save()
      if (tipOf(stroke) === "text") {
        const box = labelBox(stroke)
        const scale = context.getTransform().a
        context.shadowColor = "rgb(0 0 0 / 30%)"
        context.shadowBlur = 1.5 * scale
        context.shadowOffsetY = scale
        context.fillStyle = stroke.color
        context.beginPath()
        context.roundRect(box.left, box.top, box.width, box.height, box.radius)
        context.fill()
        context.shadowColor = "transparent"
        context.font = labelFont(widthOf(stroke))
        context.textBaseline = "middle"
        context.fillStyle = labelInk(stroke.color)
        context.fillText(stroke.text ?? "", box.left + box.padding, stroke.points[0]![1])
      }
      else {
        const marker = tipOf(stroke) === "marker"
        context.globalAlpha = marker ? 0.4 : 1
        context.globalCompositeOperation = marker ? "multiply" : "source-over"
        context.strokeStyle = stroke.color
        context.lineWidth = widthOf(stroke)
        context.lineCap = marker ? "butt" : "round"
        context.lineJoin = "round"
        context.stroke(new Path2D(strokePath(stroke)))
      }
      context.restore()
    }
  }

  /** Shift locks a marker horizontally and keeps pens and arrows straight. */
  function extendStroke(stroke: Stroke, next: Point, shift: boolean) {
    const first = stroke.points[0]!
    const tip = tipOf(stroke)
    if (tip === "arrow" || shift) {
      if (shift) stroke.straight = true
      else delete stroke.straight
      stroke.points = [first, tip === "marker" && shift ? [next[0], first[1]] : next]
    }
    else {
      const last = stroke.points[stroke.points.length - 1]!
      if (Math.hypot(next[0] - last[0], next[1] - last[1]) > 2) stroke.points.push(next)
    }
  }

  function shortArrow(stroke: Stroke) {
    const from = stroke.points[0]!
    const to = stroke.points[stroke.points.length - 1]!
    return tipOf(stroke) === "arrow" && Math.hypot(to[0] - from[0], to[1] - from[1]) < 10
  }

  /** Keep only drawing data, relative to the box that will be restored on the page. */
  function capture(strokes: readonly Stroke[], box: MarkerBox): Ink | undefined {
    let count = 0
    if (!strokes.length || strokes.length > maxStrokes) return
    const saved: Ink["strokes"] = []
    for (const stroke of strokes) {
      const tool = tipOf(stroke)
      const source = tool === "arrow" ? [stroke.points[0]!, stroke.points[stroke.points.length - 1]!] : stroke.points
      count += source.length
      if (count > maxPoints) return
      const points = source.map(([x, y]): Point => [Math.round((x - box.left) * 10) / 10, Math.round((y - box.top) * 10) / 10])
      saved.push({ tool, points, color: stroke.color, width: widthOf(stroke), ...(stroke.straight ? { straight: true } : {}), ...(tool === "text" ? { text: stroke.text } : {}) })
    }
    return { w: Math.max(1, box.width), h: Math.max(1, box.height), strokes: saved }
  }

  /** Scale tips by the narrower side while the drawing follows the anchor in both dimensions. */
  function replay(ink: Ink, svg: SVGSVGElement, width: number, height: number) {
    const sx = width / ink.w
    const sy = height / ink.h
    for (const stroke of ink.strokes) {
      const points = stroke.points.map(([x, y]): Point => [x * sx, y * sy])
      drawStroke({ ...stroke, width: stroke.width * Math.min(sx, sy), points }, svg)
    }
  }

  const maxStrokes = 60
  const maxPoints = 6000
  return { capture, replay, maxStrokes, maxPoints, markerTips, markerPath, markerBox, strokePath, tipOf, tipCursor, labelFont, labelShadow, labelBox, labelInk, paintLabel, drawStroke, drawInk, extendStroke, shortArrow }
}

export const commentInk = createCommentInk()
export const { markerTips } = commentInk
