/**
 * Source masking and createRequire-alias analysis for relocated Deno Deploy bundles.
 *
 * Parses a bundled module once, masks comments and inert string, regex, and template text while preserving source
 * offsets and line breaks, and identifies `createRequire` factories and aliases plus helper predicates used by
 * relocated import validation. Does not execute user modules or touch the filesystem.
 */
import { scanModule, walk } from "./scan-module.ts"
import type { CallExpression, Expression, NewExpression, Node, ScannedModule } from "./scan-module.ts"

export interface LiteralDynamicImport {
  literalEnd: number
  specifier: string
  start: number
}

export interface ImportSourceAnalysis {
  createRequireAliases: Set<string>
  executableSource: string
  literalDynamicImports?: LiteralDynamicImport[]
}

export function isStandaloneCall(source: string, start: number): boolean {
  const immediatePrefix = source[start - 1]
  if (immediatePrefix && /[$_\p{ID_Continue}]/u.test(immediatePrefix))
    return false

  let prefixIndex = start - 1
  while (prefixIndex >= 0 && /\s/.test(source[prefixIndex]!))
    prefixIndex--
  return source[prefixIndex] !== "." && source[prefixIndex] !== "#"
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

const identifierStart = String.raw`(?:[$_\p{ID_Start}]|\\u[\da-fA-F]{4}|\\u\{[\da-fA-F]+\})`
const identifierContinue = String.raw`(?:[$\u200C\u200D\p{ID_Continue}]|\\u[\da-fA-F]{4}|\\u\{[\da-fA-F]+\})`
const bindingIdentifier = `${identifierStart}${identifierContinue}*`

export function collectImportedCreateRequireFactories(source: string): Set<string> {
  const factories = new Set<string>()
  for (const match of source.matchAll(/(?:^|[;\n])[^\S\r\n]*import\s*(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*["'](?:node:)?module["']/gm)) {
    for (const specifier of match[1]!.split(",")) {
      const imported = /^\s*createRequire(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(specifier)
      if (imported) factories.add(imported[1] ?? "createRequire")
    }
  }
  for (const match of source.matchAll(/(?:^|[;\n])[^\S\r\n]*import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?(?:\*\s+as\s+)?([A-Za-z_$][\w$]*)\s+from\s*["'](?:node:)?module["']/gm)) {
    factories.add(`${match[1]}.createRequire`)
  }
  return factories
}

export function collectCreateRequireFactories(source: string): Set<string> {
  const factories = collectImportedCreateRequireFactories(source)
  for (const match of source.matchAll(/\b(?:const|let|var)\s*\{[^}]*\bcreateRequire(?:\s*:\s*([A-Za-z_$][\w$]*))?[^}]*\}\s*=\s*(?:__require|require)\s*\(\s*["'](?:node:)?module["']\s*\)/g)) {
    factories.add(match[1] ?? "createRequire")
  }
  for (const match of source.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:__require|require)\s*\(\s*["'](?:node:)?module["']\s*\)/g)) {
    factories.add(`${match[1]}.createRequire`)
  }
  const dynamicModuleImport = String.raw`await\s+import\s*\(\s*["'](?:node:)?module["']\s*\)`
  const dynamicDestructure = new RegExp(String.raw`\b(?:const|let|var)\s*\{[^}]*\bcreateRequire(?:\s*:\s*(${bindingIdentifier}))?[^}]*\}\s*=\s*${dynamicModuleImport}`, "gu")
  for (const match of source.matchAll(dynamicDestructure)) {
    factories.add(match[1] ?? "createRequire")
  }
  const dynamicNamespace = new RegExp(String.raw`\b(?:const|let|var)\s+(${bindingIdentifier})\s*=\s*${dynamicModuleImport}`, "gu")
  for (const match of source.matchAll(dynamicNamespace)) {
    factories.add(`${match[1]}.createRequire`)
  }
  return factories
}

function collectCreateRequireAliases(source: string): Set<string> {
  const factories = collectCreateRequireFactories(source)
  if (factories.size === 0) return new Set()

  const aliases = new Set<string>()
  const factoryPattern = [...factories].map(escapeRegExp).join("|")
  const declaration = new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*(?:${factoryPattern})\\s*\\(`, "g")
  for (const match of source.matchAll(declaration)) aliases.add(match[1]!)
  return aliases
}

export function analyzeImportSource(source: string): ImportSourceAnalysis {
  const module = scanModule(source, "output.mjs")
  const masked = maskInertImportText(module)
  const createRequireAliases = collectCreateRequireAliases(masked)
  return {
    createRequireAliases,
    executableSource: createRequireAliases.size === 0 ? masked : maskInertImportText(module, createRequireAliases),
  }
}

export function isGuardedConciseArrow(source: string, expressionStart: number, expressionEnd: number): boolean {
  const statementStart = source.lastIndexOf(";", expressionStart - 1) + 1
  const prefix = source.slice(statementStart, expressionStart)
  const arrow = prefix.lastIndexOf("=>")
  if (arrow < 0 || /^\s*\{/.test(prefix.slice(arrow + 2))) return false

  const precedingLines = prefix.slice(arrow + 2).split("\n")
  if (precedingLines.length > 1) {
    const completedLine = precedingLines.at(-2)!.trimEnd()
    const continuationLine = precedingLines.at(-1)!.trimStart()
    if (completedLine
      && !/[([{,.:?+\-*/%&|^!~=<>]$/.test(completedLine)
      && !/^(?:&&|\|\||\?\?|\?\.|[,+\-*/%&|^.:<>=])/.test(continuationLine)
      && delimiterDepth(precedingLines.slice(0, -1).join("\n")) === 0) return false
  }

  let parentheses = 0
  let brackets = 0
  let braces = 0
  for (const character of prefix.slice(arrow + 2)) {
    if (character === "(") parentheses++
    else if (character === ")") parentheses--
    else if (character === "[") brackets++
    else if (character === "]") brackets--
    else if (character === "{") braces++
    else if (character === "}") braces--
    else if (character === "," && parentheses === 0 && brackets === 0 && braces === 0) return false
  }

  return !/^\s*\)+\s*(?:(?:\?\.)?\s*\(|\.\s*(?:call|apply)\s*\()/.test(source.slice(expressionEnd))
}

function delimiterDepth(source: string): number {
  let depth = 0
  for (const character of source) {
    if (character === "(" || character === "[" || character === "{") depth++
    else if (character === ")" || character === "]" || character === "}") depth--
  }
  return depth
}

function isModuleRequestCall(node: CallExpression | NewExpression, packageCallNames: ReadonlySet<string>): boolean {
  const callee = node.callee
  if (node.type === "NewExpression") return callee.type === "Identifier" && callee.name === "URL"
  const requireName = (value: Expression) => value.type === "Identifier" && (value.name === "require" || value.name === "__require" || packageCallNames.has(value.name))
  if (requireName(callee)) return true
  if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier" || callee.property.name !== "resolve") return false
  if (requireName(callee.object)) return true
  return callee.object.type === "MetaProperty" && callee.object.meta.name === "import" && callee.object.property.name === "meta"
}

export function maskInertImportText(module: ScannedModule, packageCallNames: ReadonlySet<string> = new Set()): string {
  const { source } = module
  const spans: Array<{ end: number, start: number }> = []
  const zeroOffsets: number[] = []
  for (const comment of module.comments) {
    if (comment.end > comment.start) spans.push({ end: comment.end, start: comment.start })
  }
  const specifiers = new Set<Node>()
  walk(module.program, (node) => {
    if ((node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") && node.source) specifiers.add(node.source)
    else if (node.type === "ImportExpression") specifiers.add(node.source)
    else if ((node.type === "CallExpression" || node.type === "NewExpression") && node.arguments[0] && isModuleRequestCall(node, packageCallNames)) specifiers.add(node.arguments[0])
  })
  walk(module.program, (node) => {
    if (node.type === "TemplateLiteral") {
      const staticModuleSpecifier = specifiers.has(node) && node.expressions.length === 0
      if (staticModuleSpecifier) return false
      for (const quasi of node.quasis) {
        if (quasi.end > quasi.start) spans.push({ end: quasi.end, start: quasi.start })
      }
      if (node.end > node.start) {
        spans.push({ end: node.start + 1, start: node.start })
        spans.push({ end: node.end, start: node.end - 1 })
        zeroOffsets.push(node.end - 1)
      }
      return undefined
    }
    if (node.type === "Literal" && (typeof node.value === "string" || "regex" in node) && !specifiers.has(node) && node.end > node.start) {
      spans.push({ end: node.end, start: node.start })
      for (let index = node.end - 1; index >= node.start; index--) {
        if (source.charCodeAt(index) !== 10) {
          zeroOffsets.push(index)
          break
        }
      }
    }
  })
  if (!spans.length) return source
  spans.sort((left, right) => left.start - right.start || left.end - right.end)
  const merged: Array<{ end: number, start: number }> = []
  for (const span of spans) {
    const previous = merged.at(-1)
    if (previous && span.start <= previous.end) {
      if (span.end > previous.end) previous.end = span.end
    }
    else {
      merged.push({ end: span.end, start: span.start })
    }
  }
  zeroOffsets.sort((left, right) => left - right)
  const chunks: string[] = []
  let cursor = 0
  let zeroIndex = 0
  let newline = -1
  for (const span of merged) {
    if (span.start > cursor) chunks.push(source.slice(cursor, span.start))
    let position = span.start
    while (position < span.end) {
      while (zeroIndex < zeroOffsets.length && zeroOffsets[zeroIndex]! < position) zeroIndex++
      const nextZero = zeroIndex < zeroOffsets.length && zeroOffsets[zeroIndex]! < span.end ? zeroOffsets[zeroIndex]! : span.end
      if (newline < position) {
        newline = source.indexOf("\n", position)
        if (newline === -1) newline = source.length
      }
      const nextNewline = newline < span.end ? newline : span.end
      const stop = nextZero < nextNewline ? nextZero : nextNewline
      if (stop > position) chunks.push(" ".repeat(stop - position))
      if (stop === span.end) break
      if (stop === nextNewline) {
        chunks.push("\n")
        position = stop + 1
      }
      else {
        chunks.push("0")
        zeroIndex++
        position = stop + 1
      }
    }
    cursor = span.end
  }
  if (cursor < source.length) chunks.push(source.slice(cursor))
  return chunks.join("")
}
