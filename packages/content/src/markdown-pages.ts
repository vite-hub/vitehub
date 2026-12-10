import { htmlToMarkdown } from "@mdream/js"
import { filterPlugin, isolateMainPlugin } from "@mdream/js/plugins"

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

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13
}

function skipWhitespace(input: string, index: number): number {
  while (index < input.length && isAsciiWhitespace(input.charCodeAt(index))) index++
  return index
}

function parseMetaRobotsContent(html: string, start: number): { content: string | undefined, next: number } {
  let index = start
  let name: string | undefined
  let content: string | undefined
  while (index < html.length) {
    index = skipWhitespace(html, index)
    if (index >= html.length) return { content: undefined, next: index }
    const char = html[index]
    if (char === ">") {
      const value = name?.trim().toLowerCase() === "robots" ? content?.trim() || undefined : undefined
      return { content: value, next: index + 1 }
    }
    if (char === "/") {
      index++
      continue
    }
    const nameStart = index
    while (index < html.length) {
      const code = html.charCodeAt(index)
      if (isAsciiWhitespace(code) || code === 61 || code === 62 || code === 47) break
      index++
    }
    const attrName = html.slice(nameStart, index).toLowerCase()
    index = skipWhitespace(html, index)
    let attrValue = ""
    if (html[index] === "=") {
      index = skipWhitespace(html, index + 1)
      const quote = html[index]
      if (quote === "\"" || quote === "'") {
        index++
        const valueStart = index
        const endQuote = html.indexOf(quote, index)
        if (endQuote === -1) return { content: undefined, next: html.length }
        attrValue = html.slice(valueStart, endQuote)
        index = endQuote + 1
      }
      else {
        const valueStart = index
        while (index < html.length) {
          const code = html.charCodeAt(index)
          if (isAsciiWhitespace(code) || code === 62 || (code === 47 && html.charCodeAt(index + 1) === 62)) break
          index++
        }
        attrValue = html.slice(valueStart, index)
      }
    }
    if (attrName === "name" && name === undefined) name = attrValue
    else if (attrName === "content" && content === undefined) content = attrValue
  }
  return { content: undefined, next: index }
}

/** The `content` of the `<meta name="robots">` tags of a page, such as `noindex`, or undefined without one. */
export function robotsMeta(html: string): string | undefined {
  const values: string[] = []
  let index = 0
  while (index < html.length) {
    const lt = html.indexOf("<", index)
    if (lt === -1) break
    if (html.startsWith("<!--", lt)) {
      const commentEnd = html.indexOf("-->", lt + 4)
      index = commentEnd === -1 ? html.length : commentEnd + 3
      continue
    }
    if (
      html.slice(lt + 1, lt + 5).toLowerCase() === "meta"
      && lt + 5 < html.length
      && (isAsciiWhitespace(html.charCodeAt(lt + 5)) || html[lt + 5] === "/")
    ) {
      const parsed = parseMetaRobotsContent(html, lt + 5)
      if (parsed.content) values.push(parsed.content)
      index = parsed.next
      continue
    }
    index = lt + 1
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
