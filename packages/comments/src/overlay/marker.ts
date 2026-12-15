/** Marker interaction and screenshot capture for the overlay. Geometry and painting are shared with embedded frames. */
import { commentInk, markerTips } from "../ink.ts"
import type { MarkerStroke, MarkerTip } from "../ink.ts"

export { markerColors, markerTips } from "../ink.ts"
export type { MarkerBox, MarkerColor, MarkerStroke, MarkerTip } from "../ink.ts"
export const { markerPath, markerBox, strokePath, labelBox, labelInk, drawInk } = commentInk

const { tipOf, tipCursor, labelFont, labelShadow, paintLabel, drawStroke, extendStroke, shortArrow } = commentInk
const svgNamespace = "http://www.w3.org/2000/svg"
type Point = [number, number]

const styles = `:host{position:absolute;left:0;top:0;width:0;height:0;z-index:2147482999}
:host([frozen]){z-index:2147482998}
.layer{position:fixed;inset:0;touch-action:none}
.layer[data-frozen]{position:absolute;pointer-events:none}
svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
path{fill:none;stroke-linecap:round;stroke-linejoin:round}
path.marker{stroke-opacity:.4;stroke-linecap:butt;mix-blend-mode:multiply}
input{position:fixed;z-index:1;box-sizing:border-box;margin:0;border:0;outline:0;font:${labelFont(markerTips.text.width)};caret-color:currentColor;box-shadow:${labelShadow},0 0 0 2px rgb(255 255 255 / 90%)}`

export interface MarkerOptions {
  tip: () => MarkerTip
  color: () => string
  /** Runs after each stroke, each label put down or emptied, and each undo. */
  onChange: () => void
  /** Cmd or Ctrl Enter in a label: the label goes down, and this finishes the Marker. */
  onSubmit?: () => void
}

export interface MarkerSession {
  strokes: () => readonly MarkerStroke[]
  /** Follows a new tip or color: the pointer, and the label being typed takes the color. */
  restyle: () => void
  /** Puts down the label being typed, if any. */
  commit: () => void
  undo: () => void
  /** Stops taking ink and keeps it on the page, where it was drawn, as the page scrolls. */
  freeze: () => void
  remove: () => void
}

type Inked = MarkerStroke & { element: SVGElement }

/**
 * Covers the screen with a layer that takes ink. The page under it gets no pointer events and does not scroll with the
 * wheel or a touch, so the ink stays on what it marks. Shift keeps a marker stroke on its line, takes a pen from point
 * to point, and draws an arrow straight. The text tip types a label where it is clicked; with it, a click on a label
 * edits it and a drag moves it.
 */
export function startMarker(options: MarkerOptions): MarkerSession {
  const host = document.createElement("vitehub-marker")
  host.setAttribute("data-comments-ui", "")
  const shadow = host.attachShadow({ mode: "open" })
  const style = document.createElement("style")
  style.textContent = styles
  const layer = document.createElement("div")
  layer.className = "layer"
  const svg = document.createElementNS(svgNamespace, "svg")
  layer.append(svg)
  shadow.append(style, layer)
  document.documentElement.append(host)

  const strokes: Inked[] = []
  let current: Inked | undefined
  /** A press with the text tip: on a label it may become a move, elsewhere it places a new one. */
  let press: { label?: Inked, from: Point, at?: Point, moved: boolean, color: string } | undefined
  let editor: { input: HTMLInputElement, stroke: MarkerStroke, label?: Inked } | undefined

  const fitEditor = () => {
    if (!editor) return
    const { input, stroke } = editor
    const box = labelBox({ ...stroke, text: input.value || " " })
    const set = (name: string, value: string) => input.style.setProperty(name, value)
    set("left", `${box.left}px`)
    set("top", `${box.top}px`)
    set("width", `${box.width + 2}px`)
    set("height", `${box.height}px`)
    set("padding", `0 ${box.padding}px`)
    set("border-radius", `${box.radius}px`)
    set("background", stroke.color)
    set("color", labelInk(stroke.color))
  }
  /** Puts the label down: a new one joins the ink when it has words, and an emptied one goes. */
  const commit = () => {
    if (!editor) return
    const { input, stroke, label } = editor
    editor = undefined
    const text = input.value.trim()
    input.remove()
    if (!label) {
      if (!text) return
      strokes.push({ ...stroke, text, element: drawStroke({ ...stroke, text }, svg) })
    }
    else if (!text) strokes.splice(strokes.indexOf(label), 1)[0]?.element.remove()
    else {
      label.text = text
      label.color = stroke.color
      paintLabel(label.element as SVGGElement, label)
      label.element.removeAttribute("visibility")
    }
    options.onChange()
  }
  const edit = (stroke: MarkerStroke, label?: Inked) => {
    const input = document.createElement("input")
    input.type = "text"
    input.maxLength = 200
    input.spellcheck = false
    input.value = stroke.text ?? ""
    input.setAttribute("aria-label", "Label")
    input.setAttribute("enterkeyhint", "done")
    editor = { input, stroke: { ...stroke }, label }
    fitEditor()
    label?.element.setAttribute("visibility", "hidden")
    input.addEventListener("input", fitEditor)
    input.addEventListener("blur", commit)
    layer.append(input)
    input.focus({ preventScroll: true })
    if (label) input.select()
  }
  const labelKey = (event: KeyboardEvent) => {
    if (!editor || event.composedPath()[0] !== editor.input) return
    event.stopPropagation()
    if (event.isComposing) return
    if (event.key === "PageUp" || event.key === "PageDown") event.preventDefault()
    if (event.key !== "Enter" && event.key !== "Escape") return
    event.preventDefault()
    commit()
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) options.onSubmit?.()
  }
  addEventListener("keydown", labelKey, true)

  const labelAt = (x: number, y: number) => strokes.findLast((stroke) => {
    if (tipOf(stroke) !== "text") return false
    const box = labelBox(stroke)
    return x >= box.left - 4 && x <= box.left + box.width + 4 && y >= box.top - 4 && y <= box.top + box.height + 4
  })
  const restyle = () => {
    layer.style.cursor = tipCursor(options.tip(), options.color())
    if (!editor || editor.stroke.color === options.color()) return
    editor.stroke.color = options.color()
    fitEditor()
  }
  restyle()

  layer.addEventListener("pointerdown", (event) => {
    if (editor && event.composedPath().includes(editor.input)) return
    if (event.button !== 0 || layer.hasAttribute("data-frozen")) return
    event.preventDefault()
    if (editor) return commit()
    layer.setPointerCapture(event.pointerId)
    const tip = options.tip()
    const color = options.color()
    if (tip === "text") {
      const label = labelAt(event.clientX, event.clientY)
      press = { label, from: [event.clientX, event.clientY], at: label?.points[0], moved: false, color }
      return
    }
    const stroke = { tip, color, points: [[event.clientX, event.clientY]] as Point[] }
    current = { ...stroke, element: drawStroke(stroke, svg) }
  })
  layer.addEventListener("pointermove", (event) => {
    if (press) {
      const { label, from, at } = press
      if (!label || !at) return
      const dx = event.clientX - from[0]
      const dy = event.clientY - from[1]
      if (!press.moved && Math.hypot(dx, dy) < 3) return
      press.moved = true
      label.points = [[at[0] + dx, at[1] + dy]]
      paintLabel(label.element as SVGGElement, label)
      return
    }
    if (!current) return
    extendStroke(current, [event.clientX, event.clientY], event.shiftKey)
    current.element.setAttribute("d", strokePath(current))
  })
  const end = (event: PointerEvent) => {
    if (press) {
      const { label, from, moved, color } = press
      press = undefined
      if (event.type === "pointercancel") return
      if (label) {
        if (moved) options.onChange()
        else edit(label, label)
        return
      }
      return edit({ tip: "text", color, points: [[from[0] - Math.round(markerTips.text.width * 0.45), from[1]]], text: "" })
    }
    if (!current) return
    const stroke = current
    current = undefined
    if (shortArrow(stroke)) return stroke.element.remove()
    strokes.push(stroke)
    options.onChange()
  }
  layer.addEventListener("pointerup", end)
  layer.addEventListener("pointercancel", end)
  for (const type of ["wheel", "touchmove"]) layer.addEventListener(type, event => event.preventDefault(), { passive: false })

  return {
    strokes: () => strokes.map((inked) => {
      const stroke: MarkerStroke = { tip: inked.tip, color: inked.color, points: inked.points.map(([x, y]): Point => [x, y]) }
      if (inked.straight) stroke.straight = true
      if (inked.text !== undefined) stroke.text = inked.text
      return stroke
    }),
    restyle,
    commit,
    undo() {
      commit()
      strokes.pop()?.element.remove()
      options.onChange()
    },
    freeze() {
      commit()
      host.setAttribute("frozen", "")
      layer.setAttribute("data-frozen", "")
      Object.assign(layer.style, { left: `${scrollX}px`, top: `${scrollY}px`, width: `${innerWidth}px`, height: `${innerHeight}px`, cursor: "" })
    },
    remove() {
      removeEventListener("keydown", labelKey, true)
      if (editor) {
        editor.input.removeEventListener("blur", commit)
        editor = undefined
      }
      host.remove()
    },
  }
}

function pageBackground(): string {
  for (const element of [document.documentElement, document.body]) {
    const color = element ? getComputedStyle(element).backgroundColor : ""
    if (color && color !== "transparent" && !/^rgba\(.*,\s*0\)$/.test(color)) return color
  }
  return "#ffffff"
}

function containsAbsolute(style: CSSStyleDeclaration): boolean {
  return style.position !== "static" || style.transform !== "none" || style.filter !== "none" || style.perspective !== "none"
    || /paint|layout|strict|content/.test(style.contain) || /transform|perspective|filter/.test(style.willChange)
}

function containerOf(element: Element): Element | undefined {
  for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
    if (containsAbsolute(getComputedStyle(node))) return node
    const parent = node.parentElement
    if (parent && (parent.scrollTop || parent.scrollLeft)) return node
  }
  return undefined
}

interface Pin {
  element: HTMLElement
  sticky: boolean
  rect: DOMRect
  from?: DOMRect
  left?: number
  top?: number
}

function pinScreen(skip: (node: Node) => boolean) {
  const attribute = "data-vitehub-pin"
  const pins: Pin[] = []
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof HTMLElement) || skip(node)) continue
    const style = getComputedStyle(node)
    if ((style.position !== "fixed" && style.position !== "sticky") || style.visibility === "hidden") continue
    const rect = node.getBoundingClientRect()
    if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) continue
    pins.push({ element: node, sticky: style.position === "sticky", rect })
  }
  for (const pin of pins.filter(pin => pin.sticky)) {
    const saved = pin.element.getAttribute("style")
    pin.element.style.setProperty("position", "static", "important")
    pin.from = pin.element.getBoundingClientRect()
    pin.element.style.removeProperty("position")
    if (pin.element.getAttribute("style") !== saved) {
      if (saved === null) pin.element.removeAttribute("style")
      else pin.element.setAttribute("style", saved)
    }
  }
  pins.forEach((pin, index) => {
    if (!pin.sticky) {
      const box = containerOf(pin.element)
      const at = box?.getBoundingClientRect()
      const parent = pin.element.parentElement
      pin.left = pin.rect.left - (box && at ? at.left + box.clientLeft : 0) + (parent?.scrollLeft ?? 0)
      pin.top = pin.rect.top - (box && at ? at.top + box.clientTop : 0) + (parent?.scrollTop ?? 0)
    }
    pin.element.setAttribute(attribute, String(index))
  })
  return {
    apply(copy: Node) {
      if (!(copy instanceof HTMLElement) || !copy.hasAttribute(attribute)) return
      const pin = pins[Number(copy.getAttribute(attribute))]
      copy.removeAttribute(attribute)
      if (!pin) return
      const set = (name: string, value: string) => copy.style.setProperty(name, value, "important")
      for (const name of ["inset", "right", "bottom", "margin-block-start", "margin-block-end", "margin-inline-start", "margin-inline-end"]) copy.style.removeProperty(name)
      if (pin.sticky && pin.from) {
        set("position", "relative")
        set("left", `${pin.rect.left - pin.from.left}px`)
        set("top", `${pin.rect.top - pin.from.top}px`)
        return
      }
      set("position", "absolute")
      set("left", `${pin.left}px`)
      set("top", `${pin.top}px`)
      set("width", `${pin.rect.width}px`)
      set("height", `${pin.rect.height}px`)
      set("margin", "0")
      set("box-sizing", "border-box")
      for (const name of ["transform", "translate", "rotate", "scale"]) set(name, "none")
    },
    release() {
      for (const pin of pins) pin.element.removeAttribute(attribute)
    },
  }
}

/**
 * modern-screenshot writes each copied element's computed style on it, about 1 KB per element, and Chromium keeps each
 * SVG image that it decodes until the tab closes: on a page of 3,000 rows, 34 MB per picture. As in Drop's capture, each
 * distinct style becomes one `!important` class in a sheet of the SVG, so the picture is the same and the SVG small.
 */
export function shareStyles(svg: SVGSVGElement): void {
  const names = new Map<string, string | undefined>()
  let rules = ""
  for (const node of svg.querySelectorAll<HTMLElement>("[style]")) {
    if (node.namespaceURI !== "http://www.w3.org/1999/xhtml" || node.closest("defs, symbol")) continue
    const text = node.getAttribute("style")!
    let name = names.get(text)
    if (!names.has(text)) {
      let body: string | undefined = ""
      for (let index = 0; index < node.style.length; index++) {
        const property = node.style.item(index)
        const value = node.style.getPropertyValue(property)
        if (!value) {
          body = undefined
          break
        }
        body += `${property}:${value}!important;`
      }
      name = body === undefined ? undefined : `_s${names.size.toString(36)}`
      names.set(text, name)
      if (name) rules += `.${name}{${body}}\n`
    }
    if (!name) continue
    node.removeAttribute("style")
    node.classList.add(name)
  }
  const first = svg.firstElementChild
  const sheet = first?.localName === "style" ? first : svg.insertBefore(document.createElement("style"), first)
  sheet.append(rules)
}

/**
 * A screenshot of the screen as the person sees it, without `skip` (the comment UI and the page tools), with the ink
 * drawn on it. Fixed and sticky parts of the page stay where they are on screen. modern-screenshot loads on the first
 * use, in a chunk of its own. Resolves with `undefined` when the page cannot be drawn, for example when an image of
 * another origin blocks the canvas.
 */
export async function captureMarked(strokes: readonly MarkerStroke[], skip: (node: Node) => boolean): Promise<Blob | undefined> {
  const pins = pinScreen(skip)
  try {
    const { domToCanvas } = await import("modern-screenshot")
    const scale = Math.min(devicePixelRatio || 1, 2)
    const canvas = await domToCanvas(document.documentElement, {
      width: innerWidth,
      height: innerHeight,
      scale,
      backgroundColor: pageBackground(),
      filter: node => !skip(node),
      features: { restoreScrollPosition: true },
      onCloneEachNode: copy => pins.apply(copy),
      onCreateForeignObjectSvg: shareStyles,
      timeout: 3000,
    })
    const context = canvas.getContext("2d")
    if (!context) return undefined
    context.setTransform(scale, 0, 0, scale, 0, 0)
    drawInk(context, strokes)
    return await new Promise<Blob | undefined>(resolve => canvas.toBlob(blob => resolve(blob ?? undefined), "image/webp", 0.85))
  }
  catch {
    return undefined
  }
  finally {
    pins.release()
  }
}
