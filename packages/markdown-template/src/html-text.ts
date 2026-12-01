import { renderMarkdown } from "comark/render"
import { Parser } from "htmlparser2"

import type { ElementNode, Node } from "comark"

const droppedTags = new Set(["head", "link", "meta", "noscript", "script", "style", "template", "title"])
const blockWrapperTags = new Set(["address", "article", "aside", "body", "caption", "center", "col", "colgroup", "dd", "details", "dir", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "header", "hgroup", "html", "main", "menu", "nav", "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr"])
const markdownTags = new Map([["a", "a"], ["b", "strong"], ["blockquote", "blockquote"], ["br", "br"], ["code", "code"], ["del", "del"], ["em", "em"], ["h1", "h1"], ["h2", "h2"], ["h3", "h3"], ["h4", "h4"], ["h5", "h5"], ["h6", "h6"], ["hr", "hr"], ["i", "em"], ["img", "img"], ["li", "li"], ["ol", "ol"], ["p", "p"], ["s", "del"], ["strike", "del"], ["strong", "strong"], ["ul", "ul"]])
const blockTags = new Set(["blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "ol", "p", "pre", "ul"])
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
  const markdownTag = markdownTags.get(tag)
  if (!markdownTag) return content
  const props = Object.fromEntries((textAttributes.get(markdownTag) ?? []).filter(key => Object.hasOwn(attrs, key)).map(key => [key, attrs[key]]))
  return [[markdownTag, props, ...content]]
}

/**
 * The plain text fallback of an HTML email, written as Markdown: the same text format as a Markdown template. Layout
 * wrappers such as `div` and `table` are unwrapped, and `head`, `style`, and `script` are left out.
 */
export async function htmlToMarkdownText(source: string): Promise<string> {
  const nodes = asBlocks(parseHtml(source).flatMap(node => textNodes(node)))
  return (await renderMarkdown({ nodes })).trim()
}
