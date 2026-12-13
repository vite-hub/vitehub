import { ELEMENT_NODE, htmlToMarkdown, NodeEventEnter } from "@mdream/js"
import { parseHtml } from "@mdream/js/parse"
import { filterPlugin, isolateMainPlugin } from "@mdream/js/plugins"
import type { ElementNode } from "@mdream/js"

const excluded = [
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "nav",
  "aside",
  "footer",
  "form",
  "button",
  "dialog",
  "[hidden]",
  "[aria-hidden=\"true\"]",
]

function pageTitle(html: string): string | undefined {
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
  const text = title ? htmlToMarkdown(`<p>${title.replace(/</g, "&lt;")}</p>`).trim() : ""
  return text || undefined
}

/** The `content` of the `<meta name="robots">` tags of a page, such as `noindex`, or undefined without one. */
export function robotsMeta(html: string): string | undefined {
  const values: string[] = []
  for (const { type, node } of parseHtml(html).events) {
    if (type !== NodeEventEnter || node.type !== ELEMENT_NODE) continue
    // SAFETY: mdream emits ElementNode for the ELEMENT_NODE discriminator.
    const element = node as ElementNode
    if (element.name !== "meta" || element.attributes.name?.trim().toLowerCase() !== "robots") continue
    const value = element.attributes.content?.replace(/[\t\n\f\r ]+/g, " ").trim()
    if (value && !Array.from(value).some(character => character === "\0" || character.charCodeAt(0) > 255)) values.push(value)
  }
  return values.length ? values.join(", ") : undefined
}

/**
 * Convert a rendered HTML page to Markdown: the content of `<main>`, or of the part that mdream finds as the main
 * content, without navigation, footers, controls, scripts, and hidden elements. Links and images become absolute URLs
 * of `origin`. When the content has no `# ` heading first, the page `<title>` is the heading.
 */
export function renderPageMarkdown(html: string, options: { origin: string }): string {
  const body = htmlToMarkdown(html, { origin: options.origin, plugins: [isolateMainPlugin(), filterPlugin({ exclude: excluded })] }).trim()
  const title = /^#\s/.test(body) ? undefined : pageTitle(html)
  return `${[title ? `# ${title}` : "", body].filter(Boolean).join("\n\n")}\n`
}
