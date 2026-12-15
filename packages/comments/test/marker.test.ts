// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"

import { createCommentInk, decodeInk, encodeInk, type Ink } from "../src/anchor.ts"
import { labelBox, labelInk, markerBox, markerColors, shareStyles, strokePath } from "../src/overlay/marker.ts"

describe("the Marker's ink", () => {
  it("keeps a stroke from before tips a marker", () => {
    expect(markerBox([{ color: "#ec4899", points: [[100, 100], [200, 100]] }])).toEqual({ left: 93, top: 93, width: 114, height: 14 })
  })

  it("boxes an arrow with its bow and head, and a pen with half its width", () => {
    const arrow = markerBox([{ tip: "arrow", color: "#2563eb", points: [[100, 100], [200, 100]] }])!
    expect(arrow.left).toBe(98.5)
    expect(arrow.left + arrow.width).toBe(201.5)
    expect(arrow.top).toBeCloseTo(92.81, 1)
    expect(arrow.top + arrow.height).toBeCloseTo(111.92, 1)
    expect(markerBox([{ tip: "pen", color: "#2563eb", points: [[100, 100], [200, 100]] }])).toEqual({ left: 98.5, top: 98.5, width: 103, height: 3 })
  })

  it("bows an arrow unless it is straight", () => {
    const bowed = strokePath({ tip: "arrow", color: "#2563eb", points: [[0, 0], [100, 0]] })
    expect(bowed).toBe("M0.0 0.0Q50.0 8.0 100.0 0.0M86.6 10.4L100.0 0.0L84.0 -5.7")
    expect(strokePath({ tip: "arrow", color: "#2563eb", points: [[0, 0], [100, 0]], straight: true })).toMatch(/^M0\.0 0\.0Q50\.0 0\.0 100\.0 0\.0M/)
  })

  it("boxes a label from its left middle point, with room for its shadow", () => {
    const label = { tip: "text" as const, color: "#2563eb", points: [[100, 100]] as Array<[number, number]>, text: "Hi" }
    const box = labelBox(label)
    expect(box).toMatchObject({ left: 100, top: 85, height: 30, padding: 9, radius: 7 })
    expect(markerBox([label])).toEqual({ left: 100, top: 85, width: box.width, height: 32 })
  })

  it("writes a label's words in the color that reads on its ink", () => {
    expect(Object.fromEntries(Object.entries(markerColors).map(([name, hex]) => [name, labelInk(hex)]))).toEqual({
      pink: "#ffffff",
      amber: "#0a0a0a",
      blue: "#ffffff",
      green: "#ffffff",
    })
  })
})

describe("the screenshot's SVG", () => {
  it("turns each distinct inline style into one shared class", () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
    const object = document.createElementNS("http://www.w3.org/2000/svg", "foreignObject")
    svg.append(object)
    const rows = Array.from({ length: 3 }, () => {
      const row = document.createElement("div")
      row.setAttribute("style", "color: red; margin-top: 4px;")
      object.append(row)
      return row
    })
    const other = document.createElement("span")
    other.setAttribute("style", "color: blue;")
    object.append(other)

    shareStyles(svg)
    expect(svg.querySelectorAll("[style]")).toHaveLength(0)
    expect(new Set(rows.map(row => row.className))).toEqual(new Set(["_s0"]))
    expect(other.className).toBe("_s1")
    expect(svg.firstElementChild?.localName).toBe("style")
    expect(svg.firstElementChild?.textContent).toBe("._s0{color:red!important;margin-top:4px!important;}\n._s1{color:blue!important;}\n")
  })
})

describe("standalone ink", () => {
  it("draws and replays strokes without overlay styles", () => {
    const renderer = createCommentInk()
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
    const pen: Ink["strokes"][number] = { tool: "pen", width: 3, color: "#2563eb", points: [[0, 0], [10, 10], [0, 10], [0, 0]] }
    const path = renderer.drawStroke(pen, svg)
    expect(path.getAttribute("fill")).toBe("none")
    expect(path.getAttribute("stroke-linecap")).toBe("round")
    expect(path.getAttribute("stroke-linejoin")).toBe("round")
    renderer.replay({ w: 10, h: 10, strokes: [{ ...pen, tool: "marker" }] }, svg, 10, 10)
    const marker = svg.querySelector("path.marker")!
    expect(marker.getAttribute("stroke-linecap")).toBe("butt")
    expect(marker.getAttribute("stroke-opacity")).toBe("0.4")
    expect(marker.getAttribute("style")).toContain("multiply")
  })

  it("uses the chosen width on the page and keeps Shift strokes horizontal", () => {
    const renderer = new Function(`return (${createCommentInk.toString()})()`)() as ReturnType<typeof createCommentInk>
    const stroke: Ink["strokes"][number] = { tool: "marker", width: 32, color: "#ec4899", points: [[10, 20]] }
    renderer.extendStroke(stroke, [20, 35], true)
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
    const path = renderer.drawStroke(stroke, svg)
    expect(path.getAttribute("stroke-width")).toBe("32")
    expect(path.getAttribute("d")).toBe("M10.0 20.0L20.0 20.0")
    expect(renderer.labelBox({ ...stroke, tool: "text", width: 36, text: "Note" }).height).toBe(54)
    const saved = renderer.capture([stroke], { left: 5, top: 5, width: 40, height: 40 })!
    expect(saved.strokes[0]?.points).toEqual([[5, 15], [15, 15]])
    renderer.replay(saved, svg, 20, 80)
    expect(svg.lastElementChild?.getAttribute("stroke-width")).toBe("16")
    expect(svg.lastElementChild?.getAttribute("d")).toBe("M2.5 30.0L7.5 30.0")
  })

  it("reads existing delta encoded ink and rejects incomplete or invalid strokes", () => {
    const encoded = '[100,50,[["arrow","#2563eb",8,1,"",[5,4,50,-2]],["text","#ec4899",20,0,"Hi",[4,4]]]]'
    const ink = decodeInk(encoded)!
    expect(ink.strokes[0]?.points).toEqual([[5, 4], [55, 2]])
    expect(encodeInk(ink)).toBe(encoded)
    expect(decodeInk(encoded.replace(",50,-2", ",50"))).toBeNull()
    expect(decodeInk(encoded.replace("#2563eb", "bad"))).toBeNull()
    expect(decodeInk("{")).toBeNull()
  })

  it("preserves a closed loop when simplifying long strokes", () => {
    const points = Array.from({ length: 2001 }, (_, i): [number, number] => {
      const angle = Math.PI * i / 1000
      return [100 + 100 * Math.cos(angle), 100 + 100 * Math.sin(angle)]
    })
    const encoded = encodeInk({ w: 200, h: 200, strokes: [{ tool: "pen", width: 3, color: "#2563eb", points }] })
    const loop = decodeInk(encoded)?.strokes[0]?.points
    expect(loop?.[0]).toEqual([200, 100])
    expect(loop?.at(-1)).toEqual([200, 100])
    expect(loop?.some(([x]) => x === 0)).toBe(true)
  })

  it("simplifies long paths to fit a metadata value without moving the ends", () => {
    const points = Array.from({ length: 2000 }, (_, i): [number, number] => [i, i])
    const encoded = encodeInk({ w: 2000, h: 2000, strokes: [{ tool: "pen", width: 3, color: "#2563eb", points }] })
    expect(decodeInk(encoded)?.strokes[0]?.points).toEqual([[0, 0], [1999, 1999]])
  })
})
