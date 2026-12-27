/** Text quote capture and matching for the client and standalone frames. Keep the factory self-contained. */
import type { TextAnchor } from "./client-types.ts"

type Quote = Pick<TextAnchor, "exact" | "prefix" | "suffix">

interface SearchOptions {
  skip?: string
  rendered?: boolean
  fallback?: Element
}

/** Captures and resolves quotes, including in an isolated frame with its own document. */
export function createCommentText() {
  function isText(node: Node): node is Text {
    return node.nodeType === 3
  }

  function isElement(node: Node): node is Element {
    return node.nodeType === 1
  }

  function textNodes(node: Node, skip?: string, into: Text[] = []): Text[] {
    for (const child of node.childNodes) {
      if (isText(child)) into.push(child)
      else if (isElement(child) && (!skip || !child.matches(skip))) textNodes(child, skip, into)
    }
    return into
  }

  const FOLLOWING = 4

  function textOffset(nodes: Text[], container: Node, offset: number): number {
    let total = 0
    const next = container.nodeType === 3 ? undefined : container.childNodes[offset]
    for (const node of nodes) {
      if (container.nodeType === 3) {
        if (node === container) return total + offset
      } else if (next ? node === next || next.compareDocumentPosition(node) & FOLLOWING : !container.contains(node) && container.compareDocumentPosition(node) & FOLLOWING) {
        break
      }
      total += node.data.length
    }
    return total
  }

  interface QuoteMatch {
    ambiguous: boolean
    start: number
    end: number
    score: number
  }

  const minimumContext = 4

  function findQuote(text: string, anchor: Quote, accepts?: (offset: number) => boolean): QuoteMatch | undefined {
    if (!anchor.exact) return
    let best: QuoteMatch | undefined
    let count = 0
    for (let at = text.indexOf(anchor.exact); at !== -1; at = text.indexOf(anchor.exact, at + 1)) {
      if (accepts && !accepts(at)) continue
      let score = 0
      while (score < anchor.prefix.length && text[at - 1 - score] === anchor.prefix.at(-1 - score)) score++
      let tail = 0
      while (tail < anchor.suffix.length && text[at + anchor.exact.length + tail] === anchor.suffix[tail]) tail++
      count++
      score += tail
      if (!best || score > best.score) best = { start: at, end: at + anchor.exact.length, score, ambiguous: false }
      else if (score === best.score) best.ambiguous = true
    }
    if (!best || count === 1) return best
    const needed = Math.min(minimumContext, anchor.prefix.length + anchor.suffix.length)
    return needed && best.score >= needed ? best : undefined
  }

  function capture(element: Element, range: Range, { context = 32, skip, trim, selectedText, maxLength }: {
    context?: number
    skip?: string
    trim?: boolean
    selectedText?: string
    maxLength?: number
  } = {}): Quote {
    const nodes = textNodes(element, skip)
    let start = textOffset(nodes, range.startContainer, range.startOffset)
    let end = textOffset(nodes, range.endContainer, range.endOffset)
    const text = nodes.map(node => node.data).join("")
    if (trim) {
      while (start < end && /\s/.test(text[start]!)) start++
      while (end > start && /\s/.test(text[end - 1]!)) end--
    }
    const selected = selectedText ?? text.slice(start, end)
    const exact = selected.slice(0, maxLength)
    const suffix = (selected.slice(exact.length) + text.slice(end, end + context)).slice(0, context)
    return { exact, prefix: text.slice(Math.max(0, start - context), start), suffix }
  }

  const plain = (value: string) => value.normalize("NFKC").replace(/\s+/g, "")

  interface TextIndex {
    nodes: Text[]
    offsets: number[]
    text: string
    folded?: FoldedText
  }

  interface FoldedText {
    text: string
    starts: number[]
    ends: number[]
  }

  function indexOf(element: Element, skip?: string): TextIndex {
    const nodes = textNodes(element, skip)
    const offsets: number[] = []
    let total = 0
    for (const node of nodes) {
      offsets.push(total)
      total += node.data.length
    }
    return { nodes, offsets, text: nodes.map(node => node.data).join("") }
  }

  function fold({ nodes }: TextIndex): FoldedText {
    const starts: number[] = []
    const ends: number[] = []
    let text = ""
    let offset = 0
    for (const node of nodes) {
      for (const char of node.data) {
        const folded = plain(char)
        for (let i = 0; i < folded.length; i++) {
          starts.push(offset)
          ends.push(offset + char.length)
        }
        text += folded
        offset += char.length
      }
    }
    return { text, starts, ends }
  }

  function boundary({ nodes, offsets, text }: TextIndex, offset: number, end: boolean): { node: Text, offset: number } | undefined {
    let low = 0
    let high = nodes.length - 1
    let found = -1
    while (low <= high) {
      const mid = (low + high) >> 1
      if (end ? offsets[mid]! < offset : offsets[mid]! <= offset) {
        found = mid
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    const node = nodes[found]
    if (node) {
      const next = offsets[found]! + node.data.length
      if (end ? offset <= next : offset < next) return { node, offset: offset - offsets[found]! }
    }
    const last = nodes.at(-1)
    return last && offset === text.length ? { node: last, offset: last.data.length } : undefined
  }

  /** Rendered MathML can turn k into 𝑘. A plain k in nearby prose must never take its place. */
  function renderedMatch(index: TextIndex, anchor: Quote) {
    const required = new Map<number, string>()
    let exact = ""
    for (const char of anchor.exact) {
      const folded = plain(char)
      if (char !== folded && folded) required.set(exact.length, char)
      exact += folded
    }
    if (!exact) return
    const { text, starts, ends } = index.folded ??= fold(index)
    const proseAt = (position: number) => {
      const from = starts[position]!
      return boundary(index, from, false)?.node.parentElement?.closest("math") ? undefined : index.text.slice(from, ends[position])
    }
    const match = findQuote(text, { exact, prefix: plain(anchor.prefix), suffix: plain(anchor.suffix) }, (at) => {
      for (const [offset, original] of required) {
        const char = proseAt(at + offset)
        if (char && char !== original) return false
      }
      return true
    })
    if (match) return { ...match, start: starts[match.start]!, end: ends[match.start + exact.length - 1]! }
  }

  function matchIn(index: TextIndex, element: Element, anchor: Quote, rendered?: boolean) {
    const match = rendered ? renderedMatch(index, anchor) : findQuote(index.text, anchor)
    if (!match) return
    const from = boundary(index, match.start, false)
    const to = boundary(index, match.end, true)
    if (!from || !to) return
    const range = element.ownerDocument.createRange()
    range.setStart(from.node, from.offset)
    range.setEnd(to.node, to.offset)
    return { range, score: match.score, ambiguous: match.ambiguous }
  }

  /**
   * Resolves quotes like `locate()`, and reads the text of each element once. It does not see later changes of the
   * DOM, so create one for each pass over the page and drop it after.
   */
  function locator() {
    const indexes = new Map<Element, Map<string, TextIndex>>()
    function search(element: Element, anchor: Quote, { skip, rendered }: SearchOptions) {
      let byElement = indexes.get(element)
      if (!byElement) indexes.set(element, byElement = new Map())
      let index = byElement.get(skip ?? "")
      if (!index) byElement.set(skip ?? "", index = indexOf(element, skip))
      return matchIn(index, element, anchor, rendered)
    }
    return function locate(element: Element | null, anchor: Quote, options: SearchOptions = {}) {
      const local = element ? search(element, anchor, options) : undefined
      const { fallback, rendered } = options
      if (!fallback || fallback === element) return local
      const context = anchor.prefix + anchor.suffix
      if (local && local.score >= (rendered ? plain(context) : context).length) return local
      const moved = search(fallback, anchor, options)
      return moved && (!local || moved.score > local.score) ? moved : local
    }
  }

  const locate: ReturnType<typeof locator> = (element, anchor, options) => locator()(element, anchor, options)

  return { capture, locate, locator }
}

export const commentText = createCommentText()
