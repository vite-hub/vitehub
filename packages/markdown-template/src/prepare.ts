import { createMarkdownParser } from "comark/core"
import type { Node } from "comark"
import { markdownTemplateErrorDiagnostics as diagnostics } from "./error-diagnostics.ts"
import { htmlPlugins, literalHtmlTags, templatePlugins } from "./parser.ts"

const directiveLinePattern = /^([\t ]*)(:[^\r\n]*)$/gm
const hasDirectiveLinePattern = /^[\t ]*:/m
const literalIndicatorPattern = /```|~~~|\t| {4}|<(?:code|pre|script|style|textarea|kbd|samp|var)(?:[\s/>]|$)|:{1,2}(?:code|pre|script|style|textarea|kbd|samp|var)(?:[\s[{]|$)/i
const backtickSyntaxPattern = /(?:[\\<]|\]\(|(?<!\{)\{(?!\{))/

let prepareParser: ReturnType<typeof createMarkdownParser> | undefined

function getPrepareParser() {
  prepareParser ??= createMarkdownParser({ autoUnwrap: false, plugins: templatePlugins(...htmlPlugins) })
  return prepareParser
}

const identity = (rendered: string) => rendered

function hasBalancedLineBackticks(line: string): boolean {
  let cursor = 0
  while (cursor < line.length) {
    const start = line.indexOf("`", cursor)
    if (start === -1) return true
    let end = start + 1
    while (end < line.length && line.charCodeAt(end) === 96) end++
    const runLength = end - start
    let search = end
    let matched = false
    while (search < line.length) {
      const next = line.indexOf("`", search)
      if (next === -1) break
      let nextEnd = next + 1
      while (nextEnd < line.length && line.charCodeAt(nextEnd) === 96) nextEnd++
      if (nextEnd - next === runLength) {
        cursor = nextEnd
        matched = true
        break
      }
      search = nextEnd
    }
    if (!matched) return false
  }
  return true
}

export function mayContainLiteralContext(source: string): boolean {
  if (literalIndicatorPattern.test(source)) return true
  if (!source.includes("`")) return false
  for (const line of source.split(/\r\n|[\r\n\u2028\u2029]/)) {
    if (!line.includes("`")) continue
    if (backtickSyntaxPattern.test(line) || !hasBalancedLineBackticks(line)) return true
  }
  return false
}

export async function prepareTemplate(source: string) {
  if (!hasDirectiveLinePattern.test(source) || !mayContainLiteralContext(source)) {
    if (source.includes("::")) validateBranches(source)
    return { template: source, restore: identity }
  }
  const prefix = `VITEHUBCODE${crypto.randomUUID().replaceAll("-", "")}`
  const lines: string[] = []
  const masked = source.replace(directiveLinePattern, (_match, indent: string, line: string) =>
    `${indent}${prefix}${lines.push(line) - 1}END`)
  const pattern = new RegExp(`${prefix}(\\d+)END`, "g")
  const inCode = new Set<number>()
  const visit = (nodes: Node[], literal = false) => {
    for (const node of nodes) {
      if (typeof node === "string") {
        if (literal) for (const match of node.matchAll(pattern)) inCode.add(Number(match[1]))
      }
      // SAFETY: Comark element tuple entries after the tag and attributes are child nodes.
      else visit(node.slice(2) as Node[], literal || (node[0] !== null && literalHtmlTags.has(node[0])))
    }
  }
  visit((await getPrepareParser()(masked)).nodes)
  if (!inCode.size) {
    if (source.includes("::")) validateBranches(source)
    return { template: source, restore: identity }
  }
  const template = masked.replace(pattern, (token, index: string) => inCode.has(Number(index)) ? token : lines[Number(index)]!)
  validateBranches(template)
  return { template, restore: (rendered: string) => rendered.replace(pattern, (_token, index: string) => lines[Number(index)]!) }
}

function validateBranches(template: string): void {
  const stack: Array<{ tag: string, sawElse: boolean }> = []
  for (const line of template.split(/\r\n|[\r\n]/)) {
    if (/^\s*::\s*$/.test(line)) { stack.pop(); continue }
    const match = line.match(/^\s*::([\w-]+)(?:\{(.*)\})?\s*$/)
    if (!match) continue
    const tag = match[1]!
    if (tag !== "else" && tag !== "else-if") { stack.push({ tag, sawElse: false }); continue }
    const current = stack.at(-1)
    if (current?.tag === "else") {
      throw diagnostics.MARKDOWN_TEMPLATE_R0026({ message: `[vitehub] Markdown template ${tag} block cannot follow else.` })
    }
    if (current?.tag !== "if" && current?.tag !== "else-if") {
      throw diagnostics.MARKDOWN_TEMPLATE_R0025({ message: `[vitehub] Markdown template ${tag} block must follow an if block.` })
    }
    if (current.sawElse) {
      throw diagnostics.MARKDOWN_TEMPLATE_R0026({ message: `[vitehub] Markdown template ${tag} block cannot follow else.` })
    }
    if (tag === "else") {
      if (match[2]?.trim()) throw diagnostics.MARKDOWN_TEMPLATE_R0027({ message: "[vitehub] Markdown template else block does not accept a condition." })
      current.sawElse = true
    }
    stack.push({ tag, sawElse: false })
  }
  if (stack.some(entry => entry.tag === "if" || entry.tag === "else-if" || entry.tag === "else")) {
    throw diagnostics.MARKDOWN_TEMPLATE_R0029({ message: "[vitehub] Markdown template if block is missing a closing :: line." })
  }
}
