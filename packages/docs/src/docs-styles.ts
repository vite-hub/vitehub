import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"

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
  const packageNames = dependencyNames.filter(name => name.startsWith("comark-") && name !== "comark-time").map(name => name.slice("comark-".length))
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

function stripNonMarkdownFences(markdown: string): string {
  const lines = markdown.split("\n")
  const kept: string[] = []
  let fenceChar = ""
  let fenceLength = 0
  let keepFence = false
  for (const line of lines) {
    if (fenceChar) {
      const trimmed = line.trim()
      if (trimmed.length >= fenceLength && [...trimmed].every(char => char === fenceChar)) {
        fenceChar = ""
        fenceLength = 0
        keepFence = false
        continue
      }
      if (keepFence) kept.push(line)
      continue
    }
    const open = /^\s*(`{3,}|~{3,})\s*([^\s`~]*)/.exec(line)
    if (open) {
      fenceChar = open[1]![0]!
      fenceLength = open[1]!.length
      keepFence = markdownFenceLanguages.has((open[2] ?? "").toLowerCase())
      continue
    }
    kept.push(line)
  }
  return kept.join("\n")
}

function splitShorthandClasses(token: string): string[] {
  const start = token.startsWith(".") ? 0 : token.startsWith("#") ? token.indexOf(".") : -1
  if (start === -1) return []
  const classes: string[] = []
  let bracketDepth = 0
  let current = ""
  for (let index = start + 1; index < token.length; index++) {
    const char = token[index]!
    if (char === "[") bracketDepth++
    else if (char === "]" && bracketDepth > 0) bracketDepth--
    if (char === "." && bracketDepth === 0) {
      const next = token[index + 1]
      if (next && /[A-Za-z_![-]/.test(next)) {
        if (current) classes.push(current)
        current = ""
        continue
      }
    }
    current += char
  }
  if (current) classes.push(current)
  return classes
}

const classTokenPattern = /^[!-~]+$/

function addClassTokens(target: Set<string>, value: string): void {
  for (const token of value.split(/\s+/)) {
    if (token && classTokenPattern.test(token) && !/[.,;]$/.test(token)) target.add(token)
  }
}

/** Extracts CSS class tokens written in Markdown HTML tags, MDC attribute blocks, and YAML props. */
export function extractDocsContentClasses(markdowns: Iterable<string>): string[] {
  const classes = new Set<string>()
  for (const markdown of markdowns) {
    const body = stripNonMarkdownFences(markdown)
    for (const match of body.matchAll(/(?:^|[\s{<]):?class\s*=\s*(?:"([^"]+)"|'([^']+)')/g)) {
      const raw = match[1] ?? match[2] ?? ""
      if (match[0].includes(":class")) {
        for (const literal of raw.matchAll(/'([^']+)'|"([^"]+)"/g)) {
          addClassTokens(classes, literal[1] ?? literal[2] ?? "")
        }
      }
      else {
        addClassTokens(classes, raw)
      }
    }
    for (const match of body.matchAll(/\{([^{}\n]+)\}/g)) {
      const unquoted = match[1]!.replace(/"[^"]*"|'[^']*'/g, " ")
      for (const token of unquoted.split(/\s+/)) {
        for (const name of splitShorthandClasses(token)) addClassTokens(classes, name)
      }
    }
    for (const match of body.matchAll(/^[ \t]*class:[ \t]*(?:"([^"]+)"|'([^']+)'|([^\s#][^#\n]*))$/gm)) {
      addClassTokens(classes, match[1] ?? match[2] ?? match[3] ?? "")
    }
  }
  return [...classes].sort()
}
