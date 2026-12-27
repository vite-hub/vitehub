import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"

import { createMarkdownParser } from "comark/parse"
import { parseFrontmatter } from "comark/plugins/frontmatter"
import { textContent } from "comark/utils"

import type { Node as ComarkNode } from "comark"

const layerOrder = "@layer theme, base, kit, comark, components, utilities;"

const coreComarkPackages = ["links", "code", "github", "tabs", "cards", "details", "steps", "icon"] as const

const markdownFenceLanguages = new Set(["md", "markdown", "mdc", "comark"])

/** A single generated stylesheet under `/_docs/` with its file name, CSS text, and package markers. */
export interface DocsStylesheetPart {
  file: string
  css: string
  names: string[]
}

/** Generated comark-ui stylesheets, split into a core docs tier and an extra widgets tier when possible. */
export interface ComarkStylesheets {
  file: string
  css: string
  names: string[]
  base: DocsStylesheetPart | null
  extra: DocsStylesheetPart | null
}

/** Generated `@vite-hub/kit` scoped stylesheet wrapped in `@layer kit`. */
export interface KitStylesheet {
  file: string
  css: string
}

function hashCss(prefix: string, css: string): string {
  return `${prefix}-${createHash("sha256").update(css).digest("hex").slice(0, 10)}.css`
}

function splitLayerBlocks(css: string): string[] {
  return css.split(/(?=@layer comark\{)/).map(block => block.trim()).filter(Boolean)
}

/** Reads `comark-ui/style.css` and splits out the everyday docs blocks from rich widget blocks. */
export function comarkStylesheets(fromUrl: string = import.meta.url): ComarkStylesheets {
  const require = createRequire(fromUrl)
  let uiPackagePath: string
  try {
    uiPackagePath = require.resolve("comark-ui/package.json")
  }
  catch {
    const file = hashCss("comark", layerOrder)
    return { file, css: layerOrder, names: [], base: null, extra: null }
  }
  const parsed: unknown = JSON.parse(readFileSync(uiPackagePath, "utf8"))
  const dependencyNames = typeof parsed === "object" && parsed !== null && "dependencies" in parsed && typeof parsed.dependencies === "object" && parsed.dependencies !== null
    ? Object.keys(parsed.dependencies)
    : []
  const packageNames = dependencyNames.filter(name => name.startsWith("comark-") && name !== "comark-time" && name !== "comark-chat").map(name => name.slice("comark-".length))
  const allNames = [...packageNames, "mermaid", "issues"]
  const rawCss = readFileSync(require.resolve("comark-ui/style.css"), "utf8")
  const fullCss = `${layerOrder}\n${rawCss}`
  const fullFile = hashCss("comark", fullCss)

  const uiRequire = createRequire(uiPackagePath)
  const coreBlockSet = new Set<string>()
  const resolvedCoreNames: string[] = []
  for (const name of coreComarkPackages) {
    if (!packageNames.includes(name)) continue
    try {
      const stylePath = uiRequire.resolve(`comark-${name}/style.css`)
      const blocks = splitLayerBlocks(readFileSync(stylePath, "utf8"))
      if (!blocks.length) continue
      for (const block of blocks) coreBlockSet.add(block)
      resolvedCoreNames.push(name)
    }
    catch {
      continue
    }
  }

  const allBlocks = splitLayerBlocks(rawCss)
  if (!coreBlockSet.size || allBlocks.length < 2) {
    return { file: fullFile, css: fullCss, names: allNames, base: null, extra: null }
  }

  const coreBlocks: string[] = []
  const extraBlocks: string[] = []
  for (const block of allBlocks) {
    if (coreBlockSet.has(block)) coreBlocks.push(block)
    else extraBlocks.push(block)
  }

  if (!coreBlocks.length || !extraBlocks.length) {
    return { file: fullFile, css: fullCss, names: allNames, base: null, extra: null }
  }

  const coreNameSet = new Set(resolvedCoreNames)
  const extraNames = allNames.filter(name => !coreNameSet.has(name))
  const baseCss = `${layerOrder}\n${coreBlocks.join("\n")}`
  const extraCss = `${layerOrder}\n${extraBlocks.join("\n")}`
  return {
    file: fullFile,
    css: fullCss,
    names: allNames,
    base: { file: hashCss("comark-base", baseCss), css: baseCss, names: resolvedCoreNames },
    extra: { file: hashCss("comark-extra", extraCss), css: extraCss, names: extraNames },
  }
}

/** Reads `@vite-hub/kit/styles/default.scoped.css` and wraps it in `@layer kit`. */
export function kitStylesheet(cssPath: string): KitStylesheet {
  const source = readFileSync(cssPath, "utf8")
  const css = `${layerOrder}\n@layer kit {\n${source}\n}\n`
  return { file: hashCss("kit", css), css }
}

function addClassTokens(target: Set<string>, value: unknown): void {
  if (typeof value === "string") {
    for (const token of value.split(/\s+/)) if (token) target.add(token)
  }
  else if (Array.isArray(value)) {
    for (const part of value) addClassTokens(target, part)
  }
  else if (value && typeof value === "object") {
    for (const [name, enabled] of Object.entries(value)) if (enabled) addClassTokens(target, name)
  }
}

let sharedMarkdownParser: ReturnType<typeof createMarkdownParser> | undefined

function markdownParser() {
  return sharedMarkdownParser ??= createMarkdownParser({ autoClose: true })
}

const maxCachedClassPages = 4096
const pageClassCache = new Map<string, readonly string[]>()

function markdownCacheKey(markdown: string): string {
  return `${markdown.length}:${createHash("sha256").update(markdown).digest("hex")}`
}

async function visitClassNodes(parse: ReturnType<typeof createMarkdownParser>, classes: Set<string>, nodes: readonly ComarkNode[]): Promise<void> {
  for (const node of nodes) {
    if (typeof node === "string" || node[0] === null) continue
    const [tag, attributes, ...children] = node
    if (tag === "pre") {
      if (typeof attributes.language === "string" && markdownFenceLanguages.has(attributes.language)) {
        const previewMarkdown = textContent(node)
        try {
          parseFrontmatter(previewMarkdown)
        }
        catch {
          continue
        }
        const preview = await parse(previewMarkdown)
        await visitClassNodes(parse, classes, preview.nodes)
      }
      continue
    }
    addClassTokens(classes, attributes.class)
    addClassTokens(classes, attributes.className)
    const binding = attributes[":class"]
    if (typeof binding === "string") {
      for (const literal of binding.matchAll(/'([^']+)'|"([^"]+)"/g)) addClassTokens(classes, literal[1] ?? literal[2])
    }
    else addClassTokens(classes, binding)
    if (children.length) await visitClassNodes(parse, classes, children)
  }
}

async function extractMarkdownClasses(markdown: string): Promise<readonly string[]> {
  const key = markdownCacheKey(markdown)
  const cached = pageClassCache.get(key)
  if (cached) {
    pageClassCache.delete(key)
    pageClassCache.set(key, cached)
    return cached
  }
  const parse = markdownParser()
  const classes = new Set<string>()
  const document = await parse(markdown)
  addClassTokens(classes, document.frontmatter.class)
  await visitClassNodes(parse, classes, document.nodes)
  const tokens = [...classes]
  pageClassCache.set(key, tokens)
  if (pageClassCache.size > maxCachedClassPages) {
    const oldest = pageClassCache.keys().next().value
    if (oldest !== undefined) pageClassCache.delete(oldest)
  }
  return tokens
}

/** Extracts class tokens from parsed Markdown attributes, including Markdown previews. */
export async function extractDocsContentClasses(markdowns: Iterable<string>): Promise<string[]> {
  const classes = new Set<string>()
  for (const markdown of markdowns) {
    for (const token of await extractMarkdownClasses(markdown)) classes.add(token)
  }
  return [...classes].sort()
}

/** Incremental per-file class extractor for dev reloads, keeping only unchanged pages memoized by key. */
export function createDocsContentClassesExtractor(): (pages: Iterable<readonly [key: string, markdown: string]>) => Promise<string[]> {
  const byFile = new Map<string, { markdown: string, classes: readonly string[] }>()
  return async (pages) => {
    const active = new Set<string>()
    const classes = new Set<string>()
    for (const [key, markdown] of pages) {
      active.add(key)
      let entry = byFile.get(key)
      if (!entry || entry.markdown !== markdown) {
        entry = { markdown, classes: await extractMarkdownClasses(markdown) }
        byFile.set(key, entry)
      }
      for (const token of entry.classes) classes.add(token)
    }
    for (const key of byFile.keys()) {
      if (!active.has(key)) byFile.delete(key)
    }
    return [...classes].sort()
  }
}
