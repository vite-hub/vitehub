import { renderMarkdown } from "comark/render"
import { Parser } from "htmlparser2"

import type { ElementNode, Node } from "comark"

const droppedTags = new Set(["head", "link", "meta", "noscript", "script", "style", "template", "title"])
const blockWrapperTags = new Set(["article", "aside", "body", "caption", "center", "col", "colgroup", "div", "figcaption", "figure", "footer", "header", "html", "main", "nav", "section", "table", "tbody", "td", "tfoot", "th", "thead", "tr"])
const inlineWrapperTags = new Set(["font", "label", "span"])
const blockTags = new Set(["blockquote", "dl", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "ol", "p", "pre", "ul"])
const textAttributes = new Map([["a", ["href", "title"]], ["img", ["src", "alt", "title"]], ["ol", ["start"]]])

function parseHtml(source: string): Node[] {
  const nodes: Node[] = []
  const open: Array<Node[] | ElementNode> = [nodes]
  const parser = new Parser({
    onopentag(name, attributes) {
      const element: ElementNode = [name, attributes]
      open.at(-1)!.push(element)
      open.push(element)
    },
    ontext(text) {
      const parent = open.at(-1)!
      const last = parent.at(-1)
      if (typeof last === "string") parent[parent.length - 1] = last + text
      else parent.push(text)
    },
    onclosetag() {
      open.pop()
    },
  })
  parser.end(source)
  return nodes
}

function textContent(node: Node): string {
  if (typeof node === "string") return node
  if (node[0] === null) return ""
  const [, , ...children] = node
  return children.map(child => textContent(child)).join("")
}

function asBlocks(nodes: Node[]): ElementNode[] {
  const blocks: ElementNode[] = []
  let inline: Node[] = []
  const flush = () => {
    const first = inline[0]
    if (typeof first === "string") inline[0] = first.trimStart()
    const last = inline.at(-1)
    if (typeof last === "string") inline[inline.length - 1] = last.trimEnd()
    if (inline.some(node => typeof node !== "string" || node.trim())) blocks.push(["p", {}, ...inline])
    inline = []
  }
  for (const node of nodes) {
    if (typeof node !== "string" && node[0] !== null && blockTags.has(node[0])) {
      flush()
      blocks.push(node)
    }
    else inline.push(node)
  }
  flush()
  return blocks
}

function textNodes(node: Node): Node[] {
  if (typeof node === "string") return [node.replace(/\s+/g, " ")]
  if (node[0] === null) return []
  const [rawTag, attrs, ...children] = node
  const tag = rawTag.toLowerCase()
  if (droppedTags.has(tag)) return []
  if (tag === "pre") return [["pre", {}, textContent(node)]]
  const content = children.flatMap(child => textNodes(child))
  if (blockWrapperTags.has(tag)) return asBlocks(content)
  if (inlineWrapperTags.has(tag)) return content
  const props = Object.fromEntries((textAttributes.get(tag) ?? []).filter(key => Object.hasOwn(attrs, key)).map(key => [key, attrs[key]]))
  return [[tag, props, ...content]]
}

/**
 * The plain text fallback of an HTML email, written as Markdown: the same text format as a Markdown template. Layout
 * wrappers such as `div` and `table` are unwrapped, and `head`, `style`, and `script` are left out.
 */
export async function htmlToMarkdownText(source: string): Promise<string> {
  const nodes = asBlocks(parseHtml(source).flatMap(node => textNodes(node)))
  return (await renderMarkdown({ nodes })).trim()
}
