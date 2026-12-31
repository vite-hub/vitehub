/**
 * Traces computed dynamic imports, `require`, `require.resolve`, `import.meta.resolve`, and `createRequire` targets
 * from JavaScript and TypeScript module source text without executing the module. Fast-paths modules that contain none
 * of those forms before parsing or masking literals.
 */
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { isAbsolute } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { maskLiterals, scanModule } from "./scan-module.ts"

export type RuntimeModuleRequestKind = "dynamic-import" | "require-call" | "require-resolve"

export interface RuntimeModuleRequest {
  kind: RuntimeModuleRequestKind
  resolveFrom?: string
  specifier: string
}

function resolveComputedModuleSource(file: string, specifier: string, resolveFrom = file): string | undefined {
  try {
    const imported = createRequire(resolveFrom).resolve(specifier)
    return existsSync(imported) ? imported : undefined
  }
  catch {
    return undefined
  }
}

function matchingDelimiter(masked: string, open: number): number | undefined {
  let depth = 0
  for (let index = open; index < masked.length; index++) {
    const char = masked[index]
    if (char === "(" || char === "[" || char === "{") depth++
    else if ((char === ")" || char === "]" || char === "}") && --depth === 0) return index
  }
}

function splitTopLevel(source: string, masked: string, start: number, end: number): string[] {
  const parts: string[] = []
  let depth = 0
  let partStart = start
  for (let index = start; index < end; index++) {
    const char = masked[index]
    if (char === "(" || char === "[" || char === "{") depth++
    else if (char === ")" || char === "]" || char === "}") depth--
    else if (char === "," && depth === 0) {
      parts.push(source.slice(partStart, index).trim())
      partStart = index + 1
    }
  }
  parts.push(source.slice(partStart, end).trim())
  return parts
}

const computedModuleSourceTrivia = String.raw`(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029]|$))*`
const computedModuleSourceHint = new RegExp(
  String.raw`\b(?:(?:create)?require\b|import${computedModuleSourceTrivia}(?:\(|\.${computedModuleSourceTrivia}meta${computedModuleSourceTrivia}\.${computedModuleSourceTrivia}resolve\b))`,
  "i",
)
const createRequireHint = /\bcreateRequire\b/i
const literalModuleRequestHint = /\b(?:require|resolve)\b/i
const createdRequestInvocationPattern = /\s*(?:\.\s*resolve\s*)?\(/iy

export function traceComputedModuleSources(
  file: string,
  source: string,
  onRuntimePackageRequest?: (request: RuntimeModuleRequest) => void,
): string[] {
  if (!computedModuleSourceHint.test(source)) return []
  const masked = maskLiterals(scanModule(source, file))
  const bindings = new Map<string, string>()
  const declarations = /\b(?:const|let|var)\s+([A-Z_$][\w$]*)\s*=\s*([`"'])(.*?)\2/gis
  for (const match of source.matchAll(declarations)) {
    const quoteOffset = match[0].indexOf(match[2]!)
    if (!/\b(?:const|let|var)\s+[A-Z_$][\w$]*\s*=\s*$/i.test(masked.slice(match.index, match.index + quoteOffset))) continue
    if (match[2] === "`" && match[3]!.includes("${")) continue
    bindings.set(match[1]!, match[3]!)
  }
  const hasCreateRequire = createRequireHint.test(source)
  const createRequireNames = new Set(["createRequire"])
  const createRequireNamespaceNames = new Set<string>()
  const isCreateRequireExpression = (expression: string): boolean => {
    const normalized = expression.replace(/\s/g, "")
    if (createRequireNames.has(normalized)) return true
    const namespace = /^([A-Z_$][\w$]*)\.createRequire$/i.exec(normalized)?.[1]
    return Boolean(namespace && createRequireNamespaceNames.has(namespace))
  }
  const staticModuleSpecifier = (expression: string): string | undefined => {
    const normalized = expression.trim()
    const binding = /^([A-Z_$][\w$]*)$/i.exec(normalized)?.[1]
    if (binding) return bindings.get(binding)
    const literal = /^([`"'])([\s\S]*)\1$/.exec(normalized)
    if (!literal || (literal[1] === "`" && literal[2]!.includes("${"))) return undefined
    return literal[2]!
  }
  const createRequireBase = (start: number, end: number): string => {
    const expression = source.slice(start, end)
    const normalized = expression.trim()
    if (normalized === "import.meta.url" || normalized === "__filename") return file
    const direct = staticModuleSpecifier(normalized)
    if (direct) return direct
    const newUrl = /^new\s+URL\s*\(/i.exec(normalized)
    if (!newUrl) return file
    const openParen = start + expression.indexOf(normalized) + normalized.indexOf("(", newUrl.index)
    const closeParen = matchingDelimiter(masked, openParen)
    if (closeParen === undefined || closeParen >= end || source.slice(closeParen + 1, end).trim()) return file
    const [relativeUrl, baseUrl] = splitTopLevel(source, masked, openParen + 1, closeParen)
    const relativePath = relativeUrl ? staticModuleSpecifier(relativeUrl) : undefined
    if (!relativePath || baseUrl?.replace(/\s/g, "") !== "import.meta.url") return file
    return fileURLToPath(new URL(relativePath, pathToFileURL(file)))
  }
  const boundRequireBases = new Map<string, string>()
  const boundResolveBases = new Map<string, string>()
  if (hasCreateRequire) {
    const namedImports = /\bimport\s+(?:[A-Z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*([`"'])(?:node:)?module\2/gis
    for (const match of source.matchAll(namedImports)) {
      for (const specifier of match[1]!.split(",")) {
        const binding = /^\s*createRequire(?:\s+as\s+([A-Z_$][\w$]*))?\s*$/i.exec(specifier)?.[1]
        if (binding) createRequireNames.add(binding)
      }
    }
    const destructuredRequires = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\s*\(\s*([`"'])(?:node:)?module\2\s*\)/gis
    for (const match of source.matchAll(destructuredRequires)) {
      for (const property of match[1]!.split(",")) {
        const binding = /^\s*createRequire(?:\s*:\s*([A-Z_$][\w$]*))?\s*$/i.exec(property)?.[1]
        if (binding) createRequireNames.add(binding)
      }
    }
    const defaultImports = /\bimport\s+([A-Z_$][\w$]*)\s*(?:,\s*(?:\{[^}]*\}|\*\s+as\s+[A-Z_$][\w$]*))?\s+from\s*([`"'])(?:node:)?module\2/gis
    for (const match of source.matchAll(defaultImports)) createRequireNamespaceNames.add(match[1]!)
    const namespaceImports = /\bimport\s*\*\s*as\s*([A-Z_$][\w$]*)\s*from\s*([`"'])(?:node:)?module\2/gis
    for (const match of source.matchAll(namespaceImports)) createRequireNamespaceNames.add(match[1]!)
    const namespaceRequires = /\b(?:const|let|var)\s+([A-Z_$][\w$]*)\s*=\s*require\s*\(\s*([`"'])(?:node:)?module\2\s*\)/gis
    for (const match of source.matchAll(namespaceRequires)) createRequireNamespaceNames.add(match[1]!)
    const boundRequireDeclarations = /\b(?:const|let|var)\s+([A-Z_$][\w$]*)\s*=\s*([A-Z_$][\w$]*(?:\s*\.\s*createRequire)?)\s*\(/gi
    for (const match of masked.matchAll(boundRequireDeclarations)) {
      if (!isCreateRequireExpression(match[2]!)) continue
      const openParen = match.index + match[0].lastIndexOf("(")
      const closeParen = matchingDelimiter(masked, openParen)
      const base = closeParen === undefined ? file : createRequireBase(openParen + 1, closeParen)
      boundRequireBases.set(match[1]!, base)
    }
    const recordBoundResolve = (properties: string, base: string): void => {
      const resolveBinding = properties
        .split(",")
        .map(property => /^\s*resolve(?:\s*:\s*([A-Z_$][\w$]*))?\s*$/i.exec(property))
        .find(Boolean)
      if (resolveBinding) boundResolveBases.set(resolveBinding[1] ?? "resolve", base)
    }
    const boundResolveDeclarations = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*([A-Z_$][\w$]*(?:\s*\.\s*createRequire)?)\s*\(/gi
    for (const match of masked.matchAll(boundResolveDeclarations)) {
      if (!isCreateRequireExpression(match[2]!)) continue
      const openParen = match.index + match[0].lastIndexOf("(")
      const closeParen = matchingDelimiter(masked, openParen)
      const base = closeParen === undefined ? file : createRequireBase(openParen + 1, closeParen)
      recordBoundResolve(match[1]!, base)
    }
    if (boundRequireBases.size > 0) {
      const boundRequireResolveDeclarations = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*([A-Z_$][\w$]*)\b/gi
      for (const match of masked.matchAll(boundRequireResolveDeclarations)) {
        const base = boundRequireBases.get(match[2]!)
        if (base) recordBoundResolve(match[1]!, base)
      }
    }
  }

  const paths: string[] = []
  const recordRequest = (specifier: string, kind: RuntimeModuleRequestKind, resolveFrom = file): void => {
    if (!specifier.startsWith(".") && !isAbsolute(specifier)) {
      onRuntimePackageRequest?.({ kind, resolveFrom, specifier })
      return
    }
    const imported = resolveComputedModuleSource(file, specifier, resolveFrom)
    if (imported) paths.push(imported)
  }
  if (bindings.size > 0) {
    const computedRequests = [
      { kind: "dynamic-import" as const, pattern: /\bimport\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi },
      { kind: "require-call" as const, pattern: /\brequire\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi },
      { kind: "dynamic-import" as const, pattern: /\bimport\s*\.\s*meta\s*\.\s*resolve\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi },
      { kind: "require-resolve" as const, pattern: /\brequire\s*\.\s*resolve\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi },
      { kind: "require-call" as const, pattern: /\bmodule\s*\.\s*require\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi },
    ]
    for (const request of computedRequests) {
      for (const match of masked.matchAll(request.pattern)) {
        const specifier = bindings.get(match[1]!)
        if (specifier) recordRequest(specifier, request.kind)
      }
    }
  }
  if (hasCreateRequire) {
    const createdRequests = /\b([A-Z_$][\w$]*(?:\s*\.\s*createRequire)?)\s*\(/gi
    for (const match of masked.matchAll(createdRequests)) {
      if (!isCreateRequireExpression(match[1]!)) continue
      const openParen = match.index + match[0].lastIndexOf("(")
      const closeParen = matchingDelimiter(masked, openParen)
      if (closeParen === undefined) continue
      createdRequestInvocationPattern.lastIndex = closeParen + 1
      const invocation = createdRequestInvocationPattern.exec(masked)
      if (!invocation) continue
      const invocationOpenParen = closeParen + 1 + invocation[0].lastIndexOf("(")
      const invocationCloseParen = matchingDelimiter(masked, invocationOpenParen)
      if (invocationCloseParen === undefined) continue
      const [target] = splitTopLevel(source, masked, invocationOpenParen + 1, invocationCloseParen)
      const specifier = target ? staticModuleSpecifier(target) : undefined
      if (specifier) {
        const kind = /\.\s*resolve/i.test(invocation[0]) ? "require-resolve" : "require-call"
        recordRequest(specifier, kind, createRequireBase(openParen + 1, closeParen))
      }
    }
  }
  if (bindings.size > 0 && (boundRequireBases.size > 0 || boundResolveBases.size > 0)) {
    const boundComputedRequests = /\b([A-Z_$][\w$]*)\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi
    for (const match of masked.matchAll(boundComputedRequests)) {
      const specifier = bindings.get(match[2]!)
      if (!specifier) continue
      const requireFrom = boundRequireBases.get(match[1]!)
      if (requireFrom) recordRequest(specifier, "require-call", requireFrom)
      const resolveFrom = boundResolveBases.get(match[1]!)
      if (resolveFrom) recordRequest(specifier, "require-resolve", resolveFrom)
    }
  }
  if (bindings.size > 0 && boundRequireBases.size > 0) {
    const boundComputedResolveRequests = /\b([A-Z_$][\w$]*)\s*\.\s*resolve\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi
    for (const match of masked.matchAll(boundComputedResolveRequests)) {
      const resolveFrom = boundRequireBases.get(match[1]!)
      if (!resolveFrom) continue
      const specifier = bindings.get(match[2]!)
      if (specifier) recordRequest(specifier, "require-resolve", resolveFrom)
    }
  }
  if (literalModuleRequestHint.test(source)) {
    const literalRequests = [
      {
        kind: "dynamic-import" as const,
        pattern: /\bimport\s*\.\s*meta\s*\.\s*resolve\s*\(\s*([`"'])(.*?)\1/gi,
        prefix: /\bimport\s*\.\s*meta\s*\.\s*resolve\s*\(\s*$/i,
      },
      {
        kind: "require-resolve" as const,
        pattern: /\brequire\s*\.\s*resolve\s*\(\s*([`"'])(.*?)\1/gi,
        prefix: /\brequire\s*\.\s*resolve\s*\(\s*$/i,
      },
      {
        kind: "require-call" as const,
        pattern: /\bmodule\s*\.\s*require\s*\(\s*([`"'])(.*?)\1/gi,
        prefix: /\bmodule\s*\.\s*require\s*\(\s*$/i,
      },
    ]
    for (const request of literalRequests) {
      for (const match of source.matchAll(request.pattern)) {
        const quoteOffset = match[0].indexOf(match[1]!)
        if (!request.prefix.test(masked.slice(match.index, match.index + quoteOffset))) continue
        const specifier = match[2]!
        if (match[1] === "`" && specifier.includes("${")) continue
        recordRequest(specifier, request.kind)
      }
    }
  }
  if (boundRequireBases.size > 0 || boundResolveBases.size > 0) {
    const boundLiteralRequests = /\b([A-Z_$][\w$]*)\s*\(\s*([`"'])(.*?)\2/gis
    for (const match of source.matchAll(boundLiteralRequests)) {
      const requireFrom = boundRequireBases.get(match[1]!)
      const resolveFrom = boundResolveBases.get(match[1]!)
      if (!requireFrom && !resolveFrom) continue
      const quoteOffset = match[0].indexOf(match[2]!)
      if (!/\b[A-Z_$][\w$]*\s*\(\s*$/i.test(masked.slice(match.index, match.index + quoteOffset))) continue
      const specifier = match[3]!
      if (match[2] === "`" && specifier.includes("${")) continue
      if (requireFrom) recordRequest(specifier, "require-call", requireFrom)
      if (resolveFrom) recordRequest(specifier, "require-resolve", resolveFrom)
    }
  }
  if (boundRequireBases.size > 0) {
    const boundLiteralResolveRequests = /\b([A-Z_$][\w$]*)\s*\.\s*resolve\s*\(\s*([`"'])(.*?)\2/gis
    for (const match of source.matchAll(boundLiteralResolveRequests)) {
      const resolveFrom = boundRequireBases.get(match[1]!)
      if (!resolveFrom) continue
      const quoteOffset = match[0].indexOf(match[2]!)
      if (!/\b[A-Z_$][\w$]*\s*\.\s*resolve\s*\(\s*$/i.test(masked.slice(match.index, match.index + quoteOffset))) continue
      const specifier = match[3]!
      if (match[2] === "`" && specifier.includes("${")) continue
      recordRequest(specifier, "require-resolve", resolveFrom)
    }
  }
  return paths
}
