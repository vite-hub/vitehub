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
    weak?: boolean
    context: "whole-side" | "local" | undefined
    start: number
    end: number
    score: number
  }

  const minimumContext = 4

  function hasContext(value: string) {
    return value.replace(/\s/g, "").length >= minimumContext
  }

  function samePassage(index: TextIndex, end: number, start: number) {
    const left = boundary(index, end, true)?.node
    const right = boundary(index, start, false)?.node
    if (left === right) return true
    const blocks = "p,li,div,section,article,blockquote,pre,td,th,dt,dd,h1,h2,h3,h4,h5,h6"
    return left?.parentElement?.closest(blocks) === right?.parentElement?.closest(blocks)
  }

  function findQuote(index: TextIndex, anchor: Quote, folded?: FoldedText, accepts?: (offset: number) => boolean): QuoteMatch | undefined {
    if (!anchor.exact) return
    const text = folded?.text ?? index.text
    let best: QuoteMatch | undefined
    let count = 0
    let duplicate: QuoteMatch | undefined
    const word = /^[\p{L}\p{N}]+$/u.test(anchor.exact)
    let repeatedEnd = -1
    const intact: QuoteMatch[] = []
    for (let at = text.indexOf(anchor.exact); at !== -1; at = text.indexOf(anchor.exact, at + 1)) {
      if (accepts && !accepts(at)) continue
      let head = 0
      while (head < anchor.prefix.length && text[at - 1 - head] === anchor.prefix.at(-1 - head)) head++
      let tail = 0
      while (tail < anchor.suffix.length && text[at + anchor.exact.length + tail] === anchor.suffix[tail]) tail++
      const start = folded?.starts[at] ?? at
      const end = folded?.ends[at + anchor.exact.length - 1] ?? at + anchor.exact.length
      const insideLeft = word && /[\p{L}\p{N}]$/u.test(index.text.slice(Math.max(0, start - 2), start)) && samePassage(index, start, start)
      const insideRight = word && /^[\p{L}\p{N}]/u.test(index.text.slice(end, end + 2)) && samePassage(index, end, end)
      const standalone = !insideLeft && !insideRight
      const repeated = standalone && repeatedEnd >= 0 && at >= repeatedEnd && !text.slice(repeatedEnd, at).trim()
        && samePassage(index, folded?.ends[repeatedEnd - 1] ?? repeatedEnd, start)
      if (repeated && tail === anchor.suffix.length && (anchor.prefix || anchor.suffix)) {
        duplicate = { start: at, end: at + anchor.exact.length, score: anchor.prefix.length + tail - 0.5, ambiguous: true, context: "whole-side" }
      }
      if (repeated && !anchor.suffix && intact.at(-1)?.end === repeatedEnd) intact.pop()
      repeatedEnd = standalone && (repeated || head === anchor.prefix.length) ? at + anchor.exact.length : -1
      count++
      const score = head + tail
      if ((!anchor.prefix || !anchor.suffix) && score && score === anchor.prefix.length + anchor.suffix.length && !repeated) {
        intact.push({ start: at, end: at + anchor.exact.length, score, ambiguous: false, context: "whole-side" })
      }
      if (!best || score > best.score) {
        const wholeSide = (head === anchor.prefix.length && hasContext(anchor.prefix))
          || (tail === anchor.suffix.length && hasContext(anchor.suffix))
        const bothSides = head >= minimumContext && tail >= minimumContext
        const context = wholeSide ? "whole-side" : bothSides ? "local" : undefined
        best = { start: at, end: at + anchor.exact.length, score, ambiguous: false, context }
      } else if (score === best.score) best.ambiguous = true
    }
    if (!best) return
    if (duplicate && (!anchor.prefix || !anchor.suffix)) {
      return intact.length ? { ...intact[0]!, ambiguous: intact.length > 1 } : duplicate
    }
    if (duplicate && duplicate.score > best.score) return duplicate
    if (count === 1) {
      if (!best.context && !hasContext(anchor.prefix) && !hasContext(anchor.suffix)) {
        const before = text.slice(0, best.start)
        const after = text.slice(best.end)
        if ((anchor.prefix.trim() && before.endsWith(anchor.prefix)) || (anchor.suffix.trim() && after.startsWith(anchor.suffix))) best.context = "local"
      }
      return best
    }
    if (best.ambiguous && (!anchor.prefix || !anchor.suffix)) {
      const shared = anchor.prefix ? anchor.prefix.slice(anchor.prefix.length - best.score) : anchor.suffix.slice(0, best.score)
      if (/[\p{L}\p{N}]/u.test(shared)) return best
    }
    const needed = Math.min(minimumContext, anchor.prefix.length + anchor.suffix.length)
    if (needed && best.score >= needed) return best
    if (needed && (!anchor.prefix || !anchor.suffix)) return { ...best, weak: true }
  }

  function similarQuote(before: string, after: string) {
    const length = Math.min(before.length, after.length)
    let start = 0
    while (start < length && before[start] === after[start]) start++
    let end = 0
    while (end < length - start && before.at(-1 - end) === after.at(-1 - end)) end++
    return start + end >= Math.max(minimumContext, Math.ceil(before.length / 2))
  }

  function editedQuote(text: string, { exact, prefix, suffix }: Quote): QuoteMatch | undefined {
    if (!exact || !prefix || !suffix) return
    const drift = Math.max(minimumContext, Math.floor(exact.length / 4))
    const shortest = Math.max(1, exact.length - drift)
    const longest = exact.length + drift
    let match: QuoteMatch | undefined
    let containsExact = false
    for (let at = text.indexOf(prefix); at !== -1; at = text.indexOf(prefix, at + 1)) {
      const start = at + prefix.length
      const window = text.slice(start + shortest, start + longest + suffix.length)
      for (let tail = window.indexOf(suffix); tail !== -1; tail = window.indexOf(suffix, tail + 1)) {
        const end = start + shortest + tail
        if (end - start < exact.length && (text.startsWith(exact, start) || text.endsWith(exact, end))) continue
        const candidate = text.slice(start, end)
        const offset = candidate.indexOf(exact)
        if (offset < 0 && !similarQuote(exact, candidate)) continue
        const ambiguous = offset >= 0 && candidate.lastIndexOf(exact) !== offset
        const from = offset < 0 ? start : start + offset
        const to = offset < 0 ? end : from + exact.length
        if (containsExact && offset < 0) continue
        if (match && containsExact === (offset >= 0)) {
          if (ambiguous || match.start !== from || match.end !== to) match.ambiguous = true
          continue
        }
        containsExact = offset >= 0
        const editPenalty = 0.5
        match = { start: from, end: to, score: prefix.length + suffix.length - editPenalty, ambiguous, context: "whole-side" }
      }
    }
    return match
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
      const forms = new Map<string, string>()
      for (const char of node.data) {
        let folded = forms.get(char)
        if (folded === undefined) {
          folded = plain(char)
          forms.set(char, folded)
        }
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
  function renderedMatch(index: TextIndex, anchor: Quote, edited: boolean) {
    const required = new Map<number, string>()
    let exact = ""
    for (const char of anchor.exact) {
      const folded = plain(char)
      if (char !== folded && folded) required.set(exact.length, char)
      exact += folded
    }
    if (!exact || (edited && required.size)) return
    const { text, starts, ends } = index.folded ??= fold(index)
    const proseAt = (position: number) => {
      const from = starts[position]!
      return boundary(index, from, false)?.node.parentElement?.closest("math") ? undefined : index.text.slice(from, ends[position])
    }
    const quote = { exact, prefix: plain(anchor.prefix), suffix: plain(anchor.suffix) }
    const match = edited ? editedQuote(text, quote) : findQuote(index, quote, index.folded, (at) => {
      for (const [offset, original] of required) {
        const char = proseAt(at + offset)
        if (char && char !== original) return false
      }
      return true
    })
    if (match) return { ...match, start: starts[match.start]!, end: ends[match.end - 1]! }
  }

  function matchIn(index: TextIndex, element: Element, anchor: Quote, rendered: boolean, edited: boolean) {
    const match = rendered ? renderedMatch(index, anchor, edited) : edited ? editedQuote(index.text, anchor) : findQuote(index, anchor)
    if (!match) return
    const from = boundary(index, match.start, false)
    const to = boundary(index, match.end, true)
    if (!from || !to) return
    const range = element.ownerDocument.createRange()
    range.setStart(from.node, from.offset)
    range.setEnd(to.node, to.offset)
    return { result: { range, score: match.score, ambiguous: match.ambiguous }, context: match.context, weak: match.weak }
  }

  /**
   * Resolves quotes like `locate()`, and reads the text of each element once. It does not see later changes of the
   * DOM, so create one for each pass over the page and drop it after.
   */
  function locator() {
    const indexes = new Map<Element, Map<string, TextIndex>>()
    function search(element: Element, anchor: Quote, { skip, rendered = false }: SearchOptions, edited = false) {
      if (edited) {
        const minimum = rendered ? 3 : minimumContext
        const length = (side: string) => rendered ? plain(side).length : side.length
        if (length(anchor.prefix) < minimum || length(anchor.suffix) < minimum) return
      }
      let byElement = indexes.get(element)
      if (!byElement) indexes.set(element, byElement = new Map())
      let index = byElement.get(skip ?? "")
      if (!index) byElement.set(skip ?? "", index = indexOf(element, skip))
      return matchIn(index, element, anchor, rendered, edited)
    }
    return function locate(element: Element | null, anchor: Quote, options: SearchOptions = {}) {
      const { fallback, rendered } = options
      const scope = fallback ?? element
      if (!scope) return undefined

      const prefix = rendered ? plain(anchor.prefix) : anchor.prefix
      const suffix = rendered ? plain(anchor.suffix) : anchor.suffix
      const contextLength = prefix.length + suffix.length
      const exact = search(scope, anchor, options)
      const contextual = exact?.result.score === contextLength ? exact : search(scope, anchor, options, true)
      if (contextual) {
        if (fallback && contextLength && !hasContext(prefix) && !hasContext(suffix)) {
          const { range } = contextual.result
          if (!element?.contains(range.startContainer) || !element.contains(range.endContainer)) return undefined
        }
        if (exact?.result.ambiguous && exact.result.score === contextual.result.score) return exact.result
        return contextual.result
      }

      if (!fallback) return exact?.weak ? undefined : exact?.result
      if (exact?.result.ambiguous) {
        if (!rendered || !element || (prefix && suffix) || !exact.result.score || exact.result.score >= minimumContext) return undefined
        const local = search(element, anchor, options)
        if (!local || local.result.ambiguous || local.result.score !== exact.result.score) return undefined
        const literal = search(scope, { exact: anchor.exact, prefix: "", suffix: "" }, { skip: options.skip })
        if (!literal) return undefined
        const { range } = local.result
        const other = literal.result.range
        if (range.startContainer === other.startContainer && range.startOffset === other.startOffset
          && range.endContainer === other.endContainer && range.endOffset === other.endOffset) return local.result
        return undefined
      }
      if (contextLength && (!prefix || !suffix)) {
        if (!exact) return undefined
        const shared = prefix ? prefix.slice(prefix.length - exact.result.score) : suffix.slice(0, exact.result.score)
        return hasContext(shared) ? exact.result : undefined
      }

      if (!exact?.context) return undefined
      if (exact.context === "whole-side") return exact.result

      const { range } = exact.result
      if (element?.contains(range.startContainer) && element.contains(range.endContainer)) return exact.result
      return undefined
    }
  }

  const locate: ReturnType<typeof locator> = (element, anchor, options) => locator()(element, anchor, options)

  return { capture, locate, locator }
}

export const commentText = createCommentText()
