/** DOM client adapter for selectors, element geometry and text quote resolution. */
import { commentsClientDiagnostics } from "./client-diagnostics.ts"
import { commentText } from "./text.ts"
import { createBoxAnchor, targets } from "./targets.ts"
import type { AreaAnchor, CommentAnchor, ElementAnchor, ImageAnchor, TextAnchor } from "./client-types.ts"

/** A point in client (viewport) coordinates, such as `event.clientX` and `event.clientY`. */
export interface AnchorPoint {
  x: number
  y: number
}

export interface AnchorRect {
  left: number
  top: number
  width: number
  height: number
}

export type AnchorTarget = Element | Range | Selection | AnchorPoint | "page"

export interface CreateAnchorOptions {
  /** Where selectors are looked up. Defaults to the document of the target. */
  root?: ParentNode
  /** For an element target: where the click landed, in client coordinates. Defaults to the middle. */
  point?: AnchorPoint
  /** For an element target: a rectangle in client coordinates. It makes an `area` anchor, or an `image` area on an image. */
  area?: AnchorRect
  /** Skip elements that are not the page, such as the comment layer. */
  ignore?: (element: Element) => boolean
  /** How many characters of text to keep before and after a quote. Default 32. */
  context?: number
}

export interface ResolvedAnchor {
  detached: false
  /** A scroll container or an `overflow: hidden` ancestor cuts the spot off. Hide the pin. */
  clipped: boolean
  kind: CommentAnchor["kind"]
  /** The pin position in client coordinates. For a `page` anchor it is `0, 0`. */
  x: number
  y: number
  /** The size of an area or a quote in pixels. `0` for a point. */
  width: number
  height: number
  /** Missing for a `page` anchor. */
  element?: Element
}

export interface DetachedAnchor {
  detached: true
}

export type AnchorPosition = ResolvedAnchor | DetachedAnchor

const clamp = (value: number): number => Math.min(1000, Math.max(0, value))

function thousandths(value: number, size: number): number {
  return size > 0 ? clamp(Math.round(value / size * 1000)) : 0
}

function ownerDocument(node: Node): Document | null {
  return node.nodeType === 9 ? node as Document : node.ownerDocument
}

function defaultRoot(node: Node): ParentNode {
  const root = node.getRootNode()
  return root.nodeType === 11 ? root as ShadowRoot : ownerDocument(node) ?? document
}

function selectorForRoot(root: Element): string {
  return `:scope${targets.viewSelector(root, root) ?? ""}`
}

function lookup(root: ParentNode, selector: string, selectors?: Map<string, Element[]>): Element[] {
  const cached = selectors?.get(selector)
  if (cached) return cached
  const element = elementOfNode(root)
  let found: Element[]
  if (element && (selector === ":scope" || selector === selectorForRoot(element))) found = [element]
  else {
    try {
      found = [...root.querySelectorAll(selector)]
    } catch {
      found = []
    }
  }
  selectors?.set(selector, found)
  return found
}

function isOnly(root: ParentNode, selector: string, element: Element): boolean {
  const found = lookup(root, selector)
  return found.length === 1 && found[0] === element
}

/**
 * The shortest selector that names the element: a stable attribute, else a path from the nearest stable
 * ancestor or from the top of the page, cut as soon as it is unique.
 */
export function selectorFor(element: Element, root: ParentNode = defaultRoot(element)): string {
  if (element === root) return selectorForRoot(element)
  const view = targets.viewSelector(element, root)
  if (view) return view
  const own = targets.stableSelector(element, root)
  if (own) return own
  const parts: string[] = []
  let node: Element | null = element
  while (node && node !== root) {
    const stable = node === element ? undefined : targets.stableSelector(node, root)
    parts.unshift(stable ?? targets.segment(node))
    const path = parts.join(" > ")
    if (stable || isOnly(root, path, element)) return path
    node = node.parentElement
  }
  return parts.join(" > ")
}

function boxOf(element: Element, pass?: ResolvePass): AnchorRect {
  const cached = pass?.boxes.get(element)
  if (cached) return cached
  const { left, top, width, height } = element.getBoundingClientRect()
  const box = { left, top, width, height }
  pass?.boxes.set(element, box)
  return box
}

function pointTarget(point: AnchorPoint, options: CreateAnchorOptions): Element | undefined {
  const node: Node | undefined = options.root
  const scope: DocumentOrShadowRoot = node?.nodeType === 11 ? node as ShadowRoot : (node && ownerDocument(node)) || document
  const stack = typeof scope.elementsFromPoint === "function"
    ? scope.elementsFromPoint(point.x, point.y)
    : [scope.elementFromPoint(point.x, point.y)]
  return stack.find((element): element is Element => element !== null && (!node || node.contains(element)) && !options.ignore?.(element))
}

function rangeOf(target: Range | Selection): Range | undefined {
  if ("rangeCount" in target) return target.rangeCount > 0 && !target.isCollapsed ? target.getRangeAt(0) : undefined
  return target.collapsed ? undefined : target
}

function elementOfNode(node: Node): Element | null {
  return node.nodeType === 1 ? node as Element : node.parentElement
}

function textAnchor(target: Range | Selection, options: CreateAnchorOptions): TextAnchor {
  const range = rangeOf(target)
  const exact = range?.toString() ?? ""
  const container = range && elementOfNode(range.commonAncestorContainer)
  if (!range || !container || exact === "") throw commentsClientDiagnostics.COMMENTS_R0001({ target: "an empty selection" })
  const element = ignoreUp(container, options) ?? container
  if (options.root && (!options.root.contains(range.startContainer) || !options.root.contains(range.endContainer) || !options.root.contains(element))) {
    throw commentsClientDiagnostics.COMMENTS_R0001({ target: "a selection outside the configured root" })
  }
  return {
    kind: "text",
    selector: selectorFor(element, options.root ?? defaultRoot(element)),
    ...commentText.capture(element, range, { context: options.context }),
  }
}

function ignoreUp(element: Element, options: CreateAnchorOptions): Element | undefined {
  let node: Element | null = element
  while (node && options.ignore?.(node)) node = node.parentElement
  return node ?? undefined
}

function isImage(element: Element): boolean {
  return element.localName === "img"
}

function boxAnchor(element: Element, options: CreateAnchorOptions, point: AnchorPoint | undefined): ElementAnchor | AreaAnchor | ImageAnchor {
  if (options.root && !options.root.contains(element)) throw commentsClientDiagnostics.COMMENTS_R0001({ target: "an element outside the configured root" })
  const box = boxOf(element)
  const selector = selectorFor(element, options.root ?? defaultRoot(element))
  const image = isImage(element) ? { image: true, imageKey: targets.imageKey(element) } : undefined
  if (options.area) {
    const x = thousandths(options.area.left - box.left, box.width)
    const y = thousandths(options.area.top - box.top, box.height)
    const area = {
      selector,
      x,
      y,
      width: Math.max(0, thousandths(options.area.left + options.area.width - box.left, box.width) - x),
      height: Math.max(0, thousandths(options.area.top + options.area.height - box.top, box.height) - y),
    }
    if (area.width > 0 && area.height > 0) return createBoxAnchor({ ...image, ...area })
  }
  const x = point ? thousandths(point.x - box.left, box.width) : 500
  const y = point ? thousandths(point.y - box.top, box.height) : 500
  return createBoxAnchor({ ...image, selector, x, y })
}

/**
 * Describes a spot of the page so it can be found again: an element with an offset, a text quote, an area,
 * a point on an image, or the whole page. Selectors and offsets survive layout changes, because offsets are
 * thousandths of the element box.
 */
export function createAnchor(target: AnchorTarget, options: CreateAnchorOptions = {}): CommentAnchor {
  if (target === "page") return { kind: "page" }
  if ("nodeType" in target) return boxAnchor(target, options, options.point)
  if ("rangeCount" in target || "startContainer" in target) return textAnchor(target, options)
  const element = pointTarget(target, options)
  if (!element) throw commentsClientDiagnostics.COMMENTS_R0001({ target: `the point ${Math.round(target.x)}, ${Math.round(target.y)}` })
  return boxAnchor(element, options, target)
}

function visible(rect: AnchorRect): boolean {
  return rect.width > 0 || rect.height > 0
}

interface TextResolution {
  ambiguous: boolean
  position: ResolvedAnchor
  score: number
}

interface ResolvePass {
  locate: Locate
  selectors: Map<string, Element[]>
  boxes: WeakMap<Element, AnchorRect>
  styles: WeakMap<Element, CSSStyleDeclaration>
  clipBoxes: WeakMap<Element, readonly AnchorRect[]>
  blockBoxes: WeakMap<Element, AnchorRect>
}

const emptyRects: readonly AnchorRect[] = []

function styleOf(element: Element, view: Window, pass?: ResolvePass): CSSStyleDeclaration {
  const cached = pass?.styles.get(element)
  if (cached) return cached
  const style = view.getComputedStyle(element)
  pass?.styles.set(element, style)
  return style
}

function blockBoxOf(element: Element, pass?: ResolvePass): AnchorRect {
  const cached = pass?.blockBoxes.get(element)
  if (cached) return cached
  const view = ownerDocument(element)?.defaultView
  if (!pass) {
    for (let node: Element | null = element; node; node = node.parentElement) {
      const display = view?.getComputedStyle(node).display ?? "block"
      if (!display.startsWith("inline") && display !== "contents") return boxOf(node)
    }
    return boxOf(element)
  }
  const visited: Element[] = []
  let block: Element | undefined
  for (let node: Element | null = element; node; node = node.parentElement) {
    const hit = pass.blockBoxes.get(node)
    if (hit) {
      for (const seen of visited) pass.blockBoxes.set(seen, hit)
      return hit
    }
    visited.push(node)
    const display = view ? styleOf(node, view, pass).display : "block"
    if (!display.startsWith("inline") && display !== "contents") {
      block = node
      break
    }
  }
  const box = boxOf(block ?? element, pass)
  if (block) {
    for (const seen of visited) pass.blockBoxes.set(seen, box)
  }
  else pass.blockBoxes.set(element, box)
  return box
}

type Locate = ReturnType<typeof commentText.locator>

const PIN_GUTTER = 8
const PIN_ROOM = 28 + 2

function resolveText(anchor: TextAnchor, element: Element, locate: Locate, pass?: ResolvePass): TextResolution | undefined {
  const match = locate(element, anchor)
  if (!match) return undefined
  const { range } = match
  let rect: AnchorRect | undefined
  if (typeof range.getBoundingClientRect === "function") {
    const { left, top, width, height } = range.getBoundingClientRect()
    if (visible({ left, top, width, height })) rect = { left, top, width, height }
  }
  rect ??= boxOf(element, pass)
  const lines = typeof range.getClientRects === "function" ? [...range.getClientRects()].filter(visible) : []
  const last = lines.at(-1) ?? rect
  if (!visible(rect)) return undefined
  const view = ownerDocument(element)?.defaultView
  const block = blockBoxOf(element, pass)
  const x = Math.min(Math.max(block.left + block.width, last.left + last.width) + PIN_GUTTER, (view?.innerWidth ?? Infinity) - PIN_ROOM)
  const y = last.top + last.height / 2
  return {
    position: { clipped: isClipped(element, last.left + Math.max(0, last.width - 1), y, pass), detached: false, kind: "text", x, y, width: rect.width, height: rect.height, element },
    score: match.score,
    ambiguous: match.ambiguous,
  }
}

function composedParent(element: Element): Element | null {
  if (element.parentElement) return element.parentElement
  const root = element.getRootNode()
  return root instanceof ShadowRoot ? root.host : null
}

function clipsOverflow(style: CSSStyleDeclaration): boolean {
  const { overflow, overflowX, overflowY } = style
  return (overflow !== "" && overflow !== "visible")
    || (overflowX !== "" && overflowX !== "visible")
    || (overflowY !== "" && overflowY !== "visible")
}

function clipBoxesOf(start: Element | null, view: Window, pass: ResolvePass): readonly AnchorRect[] {
  if (!start) return emptyRects
  const hit = pass.clipBoxes.get(start)
  if (hit) return hit
  const chain: Element[] = []
  let base: readonly AnchorRect[] = emptyRects
  for (let node: Element | null = start; node; node = composedParent(node)) {
    const cached = pass.clipBoxes.get(node)
    if (cached) {
      base = cached
      break
    }
    chain.push(node)
  }
  let current = base
  for (let index = chain.length - 1; index >= 0; index--) {
    const node = chain[index]!
    if (clipsOverflow(styleOf(node, view, pass))) {
      const box = boxOf(node, pass)
      if (visible(box)) current = current.length ? [...current, box] : [box]
    }
    pass.clipBoxes.set(node, current)
  }
  return current
}

function isClipped(element: Element, x: number, y: number, pass?: ResolvePass): boolean {
  const view = element.ownerDocument.defaultView
  if (!view) return false
  if (pass) {
    for (const box of clipBoxesOf(composedParent(element), view, pass)) {
      if (x < box.left - 1 || x > box.left + box.width + 1 || y < box.top - 1 || y > box.top + box.height + 1) return true
    }
    return false
  }
  for (let node = composedParent(element); node; node = composedParent(node)) {
    if (!clipsOverflow(view.getComputedStyle(node))) continue
    const box = boxOf(node)
    if (!visible(box)) continue
    if (x < box.left - 1 || x > box.left + box.width + 1 || y < box.top - 1 || y > box.top + box.height + 1) return true
  }
  return false
}

/**
 * The range of the quote of a text anchor on the page, for a highlight. It finds the quote as `resolveAnchor()` does,
 * and returns `undefined` when that would detach the anchor.
 */
export function anchorRange(anchor: TextAnchor, root: ParentNode = document): Range | undefined {
  return rangeWith(anchor, root, commentText.locate)
}

/** Share the text of each element for one highlight update. Start a new pass after a DOM change. */
export function createRangeResolver(root: ParentNode = document) {
  const locate = commentText.locator()
  const selectors = new Map<string, Element[]>()
  return (anchor: TextAnchor) => rangeWith(anchor, root, locate, selectors)
}

function rangeWith(anchor: TextAnchor, root: ParentNode, locate: Locate, selectors?: Map<string, Element[]>) {
  let best: { range: Range, score: number, ambiguous: boolean } | undefined
  for (const element of lookup(root, anchor.selector, selectors)) {
    const match = locate(element, anchor)
    if (!match) continue
    if (!best || match.score > best.score) best = match
    else if (match.score === best.score) best.ambiguous = true
  }
  return best && !best.ambiguous ? best.range : undefined
}

/**
 * Finds an anchor on the page again. It returns the pin position in client coordinates, or `{ detached: true }`
 * when the element is gone, hidden, ambiguous, or no longer holds the quote. A selector that names more than one
 * element is ambiguous, so a pin never lands on the wrong one. A text anchor tries every match and takes the one
 * that holds the quote best.
 */
export function resolveAnchor(anchor: CommentAnchor, root: ParentNode = document): AnchorPosition {
  return resolveWith(anchor, root, commentText.locate)
}

/**
 * Finds many anchors in one pass, as `resolveAnchor()` does for each one. It reads the text of the page once, so a
 * long page with many text comments costs one scan, not one per comment. Call it again after the page changes.
 */
export function resolveAnchors<Key>(anchors: Iterable<readonly [Key, CommentAnchor]>, root: ParentNode = document): Map<Key, AnchorPosition> {
  const pass: ResolvePass = {
    locate: commentText.locator(),
    selectors: new Map(),
    boxes: new WeakMap(),
    styles: new WeakMap(),
    clipBoxes: new WeakMap(),
    blockBoxes: new WeakMap(),
  }
  const positions = new Map<Key, AnchorPosition>()
  for (const [key, anchor] of anchors) positions.set(key, resolveWith(anchor, root, pass.locate, pass))
  return positions
}

function resolveWith(anchor: CommentAnchor, root: ParentNode, locate: Locate, pass?: ResolvePass): AnchorPosition {
  if (anchor.kind === "page") return { clipped: false, detached: false, kind: "page", x: 0, y: 0, width: 0, height: 0 }
  const found = lookup(root, anchor.selector, pass?.selectors)
  if (anchor.kind === "text") {
    let best: TextResolution | undefined
    for (const element of found) {
      const resolution = resolveText(anchor, element, locate, pass)
      if (resolution && (!best || resolution.score > best.score)) best = resolution
      else if (resolution && best && resolution.score === best.score) best.ambiguous = true
    }
    return best && !best.ambiguous ? best.position : { detached: true }
  }
  const element = found.length === 1 ? found[0] : undefined
  if (!element || (anchor.kind === "image" && !targets.matchesImage(element, anchor.imageKey))) return { detached: true }
  const box = boxOf(element, pass)
  if (!visible(box)) return { detached: true }
  const width = "width" in anchor && anchor.width ? anchor.width / 1000 * box.width : 0
  const height = "height" in anchor && anchor.height ? anchor.height / 1000 * box.height : 0
  const x = box.left + anchor.x / 1000 * box.width
  const y = box.top + anchor.y / 1000 * box.height
  return { clipped: isClipped(element, x, y, pass), detached: false, kind: anchor.kind, x, y, width, height, element }
}
