/**
 * Comment targets for the client and for frames that embed the factory as a script.
 * Keep the factory self-contained. A view can name itself with data-comment-id.
 * An unnamed image keeps a small key instead of its URL or inline data.
 */
import type { AreaAnchor, ElementAnchor, ImageAnchor } from "./client-types.ts"

/** Build an anchor from offsets already measured in thousandths, including areas drawn over images. */
export function createBoxAnchor(input: {
  selector: string
  x: number
  y: number
  width?: number
  height?: number
  image?: boolean
  imageKey?: string
}): AreaAnchor | ElementAnchor | ImageAnchor {
  const { selector, x, y, width, height, imageKey } = input
  const area = width && height ? { width, height } : undefined
  if (input.image || imageKey) return { kind: "image", selector, x, y, ...area, ...(imageKey ? { imageKey } : {}) }
  return area ? { kind: "area", selector, x, y, ...area } : { kind: "element", selector, x, y }
}

/** Capture and resolve targets in the document that owns the annotated elements. */
export function createCommentTargets() {
  const attributes = ["data-comment-id", "src", "srcset", "alt"]
  const keys = new WeakMap<Element, { src: string, srcset: string, alt: string, key: string }>()

  function imageKey(element: Element): string | undefined {
    if (element.localName !== "img" || element.getAttribute("data-comment-id")) return
    const src = element.getAttribute("src") ?? ""
    const srcset = element.getAttribute("srcset") ?? ""
    const alt = element.getAttribute("alt") ?? ""
    if (!src && !srcset && !alt) return
    const cached = keys.get(element)
    if (cached && cached.src === src && cached.srcset === srcset && cached.alt === alt) return cached.key
    let hash = 2166136261
    for (const value of [src, srcset, alt]) {
      hash = Math.imul(hash ^ value.length, 16777619)
      for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619)
    }
    const key = (hash >>> 0).toString(36)
    keys.set(element, { src, srcset, alt, key })
    return key
  }

  function matchesImage(element: Element, key?: string, legacyLabel?: string): boolean {
    if (key) return imageKey(element) === key
    return !legacyLabel?.startsWith('img "') || labelOf(element) === legacyLabel
  }

  function attr(value: string): string {
    return `"${value.replace(/["\\]/g, "\\$&").replace(/[\n\r\f]/g, character => `\\${character.charCodeAt(0).toString(16)} `)}"`
  }

  function segment(element: Element, tableRoot?: Element): string {
    const tag = element.localName
    const parent = element.parentElement
    if (!parent) return tag
    const same = [...parent.children].filter(child => child.localName === tag)
    if (tag === "table" && parent === tableRoot) return `table:nth-child(${same.indexOf(element) + 1} of table)`
    return same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(element) + 1})` : tag
  }

  function unique(root: ParentNode, selector: string): Element | null {
    const found = root.querySelectorAll(selector)
    return found.length === 1 ? found[0]! : null
  }

  const autoIds = [
    /^:[\w-]+:$/,
    /^«[^»]*»$/,
    /^_r_[\w-]+_$/,
    /^radix-/,
    /^headlessui-/,
    /^reka-/,
    /^v-\d/,
    /^data-v-/,
    /^ember\d/,
    /^[\da-f-]{8,}$/i,
  ]

  function isAutoId(id: string): boolean {
    if (autoIds.some(pattern => pattern.test(id))) return true
    const digits = id.replace(/\D/g, "").length
    return id.length >= 6 && digits / id.length > 0.5
  }

  function stableSelector(element: Element, root: ParentNode): string | undefined {
    const candidates: string[] = []
    const id = element.getAttribute("id")
    if (id && !isAutoId(id)) candidates.push(/^[A-Za-z][\w-]*$/.test(id) ? `#${id}` : `[id=${attr(id)}]`)
    const testId = element.getAttribute("data-testid")
    if (testId) candidates.push(`[data-testid=${attr(testId)}]`)
    return candidates.find(candidate => unique(root, candidate) === element)
  }

  function viewSelector(element: Element, root: ParentNode): string | undefined {
    const view = element.closest("[data-comment-id]")
    const id = view?.getAttribute("data-comment-id")
    if (!view || !id || !root.contains(view)) return
    const name = `[data-comment-id=${attr(id)}]`
    const outer = view.parentElement && view !== root && viewSelector(view.parentElement, root)
    const scope = outer ? `${outer} > ${name}` : name
    if (view === element) return scope
    const parts: string[] = []
    for (let node: Element | null = element; node && node !== view; node = node.parentElement) {
      const stable = stableSelector(node, view)
      if (stable) {
        parts.unshift(stable)
        return `${scope} ${parts.join(" > ")}`
      }
      parts.unshift(segment(node))
    }
    return `${scope} > ${parts.join(" > ")}`
  }

  function pathOf(element: Element, tableRoot?: Element, fieldAttribute?: string): string {
    const view = viewSelector(element, element.ownerDocument)
    if (view) return view
    const parts: string[] = []
    for (let node: Element | null = element; node && node !== element.ownerDocument.documentElement && parts.length < 10; node = node.parentElement) {
      const stable = stableSelector(node, element.ownerDocument)
      if (stable) {
        parts.unshift(stable)
        break
      }
      const field = fieldAttribute && node.getAttribute(fieldAttribute)
      if (field) {
        parts.unshift(`[${fieldAttribute}=${attr(field)}]`)
        break
      }
      parts.unshift(segment(node, tableRoot))
    }
    return parts.join(" > ")
  }

  function labelOf(element: Element): string {
    const visible = "innerText" in element && typeof element.innerText === "string" && element.innerText
    const text = (visible || element.getAttribute("alt") || "").trim().replace(/\s+/g, " ")
    const name = element.tagName.toLowerCase()
    return text ? `${name} "${text.length > 40 ? text.slice(0, 40) + "…" : text}"` : name
  }

  function scoped(selector: string): boolean {
    return selector.startsWith("[data-comment-id=")
  }

  function query(selector: string): Element | null {
    if (!selector) return null
    try {
      return scoped(selector) ? unique(document, selector) : document.querySelector(selector)
    } catch {
      return null
    }
  }

  function findTarget({ selector, label, imageKey: key }: { selector: string, label?: string | null, imageKey?: string }): Element | null {
    const tag = label?.split(" ", 1)[0]
    const words = label && /^\S+ "([\s\S]*)"$/.exec(label)?.[1]?.replace(/…$/, "")
    const element = query(selector)
    if (element && matchesImage(element, key) && (!label || (words ? labelOf(element) === label : element.localName === tag))) return element
    if (key || scoped(selector) || !words || !tag) return null
    const first = words.split(" ", 1)[0]!
    const candidates = document.getElementsByTagName(tag)
    if (candidates.length > 5000) return null
    let found: Element | null = null
    for (const candidate of candidates) {
      if (!(candidate.textContent || candidate.getAttribute("alt") || "").includes(first) || labelOf(candidate) !== label) continue
      if (found) return null
      found = candidate
    }
    return found
  }

  function pinnedOf(element: Element): Element | null {
    for (let node: Element | null = element; node && node !== document.documentElement; node = node.parentElement) {
      const position = getComputedStyle(node).position
      if (position !== "fixed" && position !== "sticky") continue
      const box = node.getBoundingClientRect()
      if (position === "fixed" && box.left <= 0 && box.top <= 0 && box.right >= innerWidth - 1 && box.bottom >= innerHeight - 1) continue
      return node
    }
    return null
  }

  /** Remember the view under the first stroke even if it is replaced before the drawing is saved. */
  function strokeTarget(surface: Element, anchor: Element | null, root?: Element, label = labelOf) {
    if (!anchor || (anchor.localName !== "img" && !anchor.closest("[data-comment-id]"))) return
    return { rect: surface.getBoundingClientRect(), selector: pathOf(anchor, root), imageKey: imageKey(anchor), label: label(anchor) }
  }

  function containsArea(box: DOMRect, left: number, top: number, right: number, bottom: number) {
    return left >= box.left - 1 && top >= box.top - 1 && right <= box.right + 1 && bottom <= box.bottom + 1
  }

  function areaTarget(left: number, top: number, right: number, bottom: number, accept: (element: Element) => boolean): Element {
    const under = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2).filter(accept)
    const front = under[0]
    if (!front) return document.body
    function smallest(elements: Element[]) {
      let best: Element | undefined
      let min = Infinity
      for (const element of elements) {
        const box = element.getBoundingClientRect()
        if (box.width < 1 || box.height < 1 || !containsArea(box, left, top, right, bottom)) continue
        if (box.width * box.height >= min) continue
        best = element
        min = box.width * box.height
      }
      return best
    }
    const ancestors = under.filter(element => element !== document.body && element.contains(front))
    const held = smallest(ancestors) ?? smallest(under) ?? front
    const layer = pinnedOf(front)
    if (!layer || layer === held || !held.contains(layer)) return held
    const box = layer.getBoundingClientRect()
    if (box.width >= 1 && box.height >= 1) return layer
    let shown = front
    for (let node: Element | null = front; node && node !== layer; node = node.parentElement) {
      const rect = node.getBoundingClientRect()
      if (rect.width >= 1 && rect.height >= 1) shown = node
    }
    return shown
  }

  return { areaTarget, attr, attributes, containsArea, strokeTarget, findTarget, imageKey, labelOf, matchesImage, pathOf, pinnedOf, query, scoped, segment, stableSelector, viewSelector }
}

export const targets = createCommentTargets()
