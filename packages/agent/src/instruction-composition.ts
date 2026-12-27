import { isPlainArray, isPlainRecord } from "@vite-hub/internal/object"
import { agentDiagnostics } from "./runtime-diagnostics.ts"
import { isAgentTypeDiagnostic } from "./agent-type-diagnostic.ts"

const instructionMarkdown = () => import("./internal/instruction-markdown.ts")

export interface ComposeInstructionDocumentOptions {
  context?: Record<string, unknown>
  coverage?: InstructionCoverage
  literal?: string
  workspace?: Record<string, unknown>
}

export interface InstructionCoverage {
  capabilities: Set<string>
  skills: Set<string>
  sources: Set<string>
}

interface InstructionCoverageMarker {
  entries: Array<{
    attributes: Record<string, unknown>
    kind: "capability" | "skill" | "source"
  }>
  prefix: string
}

type ComarkElementAttributes = Record<string, unknown>
type ComarkElement = [string, ComarkElementAttributes, ...ComarkNode[]]
type ComarkComment = [null, ComarkElementAttributes, string]
type ComarkNode = ComarkComment | ComarkElement | string

const contextConditionPathPattern = /^context(?:\.[A-Za-z_$][\w$-]*)+$/
const customSlotPattern = /\{\{\{\s*context\.customInstructions\s*\}\}\}/g
const indentedBlockPattern = /^(?:(?: {4}|\t)[^\n]*(?:\n|$))+/gm
const indentedCustomLiteralPattern = /\{\{[\s\S]*?data\.context\.customInstructions[\s\S]*?\}\}|:insert\{[^\n]*data\.context\.customInstructions[^\n]*\}/g
const rawHtmlCodeBlockPattern = /<(?:code|pre)\b[^>]*>[\s\S]*?<\/(?:code|pre)\s*>/gi
const dynamicTemplateSyntaxPattern = /\{\{|:[A-Za-z]|<(?:insert|if|else|each)\b/i
const simpleDirectiveNoAttrsPattern = /^ {0,3}:{2,}(?:capability|skill|source)\s*$/
const simpleDirectiveAttrPattern = /^ {0,3}:{2,}(?:capability|skill|source)\{\s*(key|path)\s*=\s*(?:"([^"\\{}\r\n]*)"|'([^'\\{}\r\n]*)'|([A-Za-z0-9._/-]+))\s*\}\s*$/

const maxPreparedCacheEntries = 64
const maxRenderedCacheEntries = 128
const maxCacheableContentLength = 256 * 1024
const maxCacheableStateKeyLength = 32 * 1024

interface PreparedInstructionDocument {
  coverageMarker: InstructionCoverageMarker
  customCount: number
  customInCode: ReadonlySet<number>
  customMatches: readonly string[]
  customPlaceholderPattern?: RegExp
  hasExecutableCustomRef: boolean
  indentedCustomLiterals: readonly string[]
  indentedCustomPlaceholderPattern?: RegExp
  isStatic: boolean
  marked: string
  rawHtmlBlocks: readonly string[]
  rawHtmlPlaceholderPattern?: RegExp
  sourceRawHtmlBlocks: readonly string[]
}

interface CachedRenderedInstruction {
  customPlaceholderPattern: RegExp | undefined
  capabilities: readonly string[]
  skills: readonly string[]
  sources: readonly string[]
  stripped: string
}

const preparedDocumentCache = new Map<string, PreparedInstructionDocument>()
const staticRenderCache = new Map<string, CachedRenderedInstruction>()
const dynamicRenderCache = new Map<string, CachedRenderedInstruction>()

function lruGet<T>(cache: Map<string, T>, key: string): T | undefined {
  const entry = cache.get(key)
  if (entry === undefined) return undefined
  cache.delete(key)
  cache.set(key, entry)
  return entry
}

function lruSet<T>(cache: Map<string, T>, key: string, value: T, limit: number): void {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  while (cache.size > limit) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

function serializeCacheValue(value: unknown, seen: Set<object>, budget: { remaining: number }): string | undefined {
  if (value === undefined) return "u"
  if (value === null) return "n"
  const type = typeof value
  if (type === "boolean") return value ? "t" : "f"
  if (type === "number") {
    if (!Number.isFinite(value)) return undefined
    const encoded = Object.is(value, -0) ? "d-0" : `d${String(value)}`
    budget.remaining -= encoded.length
    return budget.remaining >= 0 ? encoded : undefined
  }
  if (type === "string") {
    const encoded = `s${JSON.stringify(value)}`
    budget.remaining -= encoded.length
    return budget.remaining >= 0 ? encoded : undefined
  }
  if (type !== "object") return undefined
  if (seen.has(value)) return undefined
  if (isPlainArray(value)) {
    if (Object.keys(value).length !== value.length) return undefined
    seen.add(value)
    const parts: string[] = []
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, index)
      if (!descriptor || descriptor.get || descriptor.set) {
        seen.delete(value)
        return undefined
      }
      const part = serializeCacheValue(descriptor.value, seen, budget)
      if (part === undefined) {
        seen.delete(value)
        return undefined
      }
      parts.push(part)
    }
    seen.delete(value)
    const encoded = `a[${parts.join(",")}]`
    budget.remaining -= 3
    return budget.remaining >= 0 ? encoded : undefined
  }
  if (!isPlainRecord(value)) return undefined
  seen.add(value)
  const keys = Object.keys(value).sort()
  const entries: string[] = []
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || descriptor.get || descriptor.set) {
      seen.delete(value)
      return undefined
    }
    const keyPart = JSON.stringify(key)
    budget.remaining -= keyPart.length + 2
    if (budget.remaining < 0) {
      seen.delete(value)
      return undefined
    }
    const valPart = serializeCacheValue(descriptor.value, seen, budget)
    if (valPart === undefined) {
      seen.delete(value)
      return undefined
    }
    entries.push(`${keyPart}:${valPart}`)
  }
  seen.delete(value)
  return `o{${entries.join(",")}}`
}

function serializeRenderStateKey(context: Record<string, unknown>, workspace: Record<string, unknown>): string | undefined {
  const budget = { remaining: maxCacheableStateKeyLength }
  const seen = new Set<object>()
  const contextKey = serializeCacheValue(context, seen, budget)
  if (contextKey === undefined) return undefined
  const workspaceKey = serializeCacheValue(workspace, seen, budget)
  if (workspaceKey === undefined) return undefined
  return `${contextKey}|${workspaceKey}`
}

async function prepareInstructionDocument(content: string): Promise<PreparedInstructionDocument> {
  if (content.length <= maxCacheableContentLength) {
    const cached = lruGet(preparedDocumentCache, content)
    if (cached) return cached
  }
  const customMatches = content.includes("customInstructions")
    ? [...content.matchAll(customSlotPattern)].map(match => match[0])
    : []
  const customCount = customMatches.length
  let customPrefix = ""
  let customMasked = content
  if (customCount > 0) {
    customPrefix = `VITEHUBCUSTOMINSTRUCTIONS${crypto.randomUUID().replaceAll("-", "")}`
    let index = 0
    customMasked = content.replace(customSlotPattern, () => `${customPrefix}${index++}END`)
  }
  const indentedCustomLiterals: string[] = []
  let indentedCustomPrefix = ""
  if (customMasked.includes("customInstructions")) {
    indentedCustomPrefix = `vitehub-indented-custom-${crypto.randomUUID().replaceAll("-", "")}-`
    customMasked = customMasked.replace(indentedBlockPattern, block => block.replace(indentedCustomLiteralPattern, (match) => {
      indentedCustomLiterals.push(match)
      return `${indentedCustomPrefix}${indentedCustomLiterals.length - 1}END`
    }))
  }
  const rawHtmlBlocks: string[] = []
  let rawHtmlPrefix = ""
  const sourceRawHtmlBlocks: string[] = []
  if (content.includes("<")) {
    rawHtmlPrefix = `vitehub-raw-custom-code-${crypto.randomUUID().replaceAll("-", "")}-`
    customMasked = customMasked.replace(rawHtmlCodeBlockPattern, (block) => {
      rawHtmlBlocks.push(block)
      return `${rawHtmlPrefix}${rawHtmlBlocks.length - 1}END`
    })
    for (const blockMatch of content.matchAll(rawHtmlCodeBlockPattern)) {
      sourceRawHtmlBlocks.push(blockMatch[0])
    }
  }
  const customInCode = new Set<number>()
  if (customCount > 0) {
    const customTree = await parseInstructionTemplate(customMasked)
    for (const index of instructionTokensInCode(customTree.nodes, customPrefix)) customInCode.add(index)
    for (const index of rawHtmlCodeSlotIndexes(content, customSlotPattern)) customInCode.add(index)
  }
  const hasExecutableCustomRef = content.includes("customInstructions") && hasExecutableCustomInstructionReference(content)
  const coverageMarker = createInstructionCoverageMarker()
  const marked = await markInstructionCoverage(customMasked, coverageMarker)
  const prepared: PreparedInstructionDocument = {
    coverageMarker,
    customCount,
    customInCode,
    customMatches,
    ...(customCount > 0 ? { customPlaceholderPattern: new RegExp(`${customPrefix}(\\d+)END`, "g") } : {}),
    hasExecutableCustomRef,
    indentedCustomLiterals,
    ...(indentedCustomLiterals.length > 0 ? { indentedCustomPlaceholderPattern: new RegExp(`${indentedCustomPrefix}(\\d+)END`, "g") } : {}),
    isStatic: !dynamicTemplateSyntaxPattern.test(marked),
    marked,
    rawHtmlBlocks,
    ...(rawHtmlBlocks.length > 0 ? { rawHtmlPlaceholderPattern: new RegExp(`${rawHtmlPrefix}(\\d+)END`, "g") } : {}),
    sourceRawHtmlBlocks,
  }
  if (content.length <= maxCacheableContentLength) {
    lruSet(preparedDocumentCache, content, prepared, maxPreparedCacheEntries)
  }
  return prepared
}

function applyCoverageSnapshot(target: InstructionCoverage | undefined, snapshot: CachedRenderedInstruction): void {
  if (!target) return
  for (const item of snapshot.capabilities) target.capabilities.add(item)
  for (const item of snapshot.skills) target.skills.add(item)
  for (const item of snapshot.sources) target.sources.add(item)
}

function finalizeInstructionDocument(
  prepared: PreparedInstructionDocument,
  { customPlaceholderPattern, stripped }: CachedRenderedInstruction,
  customInstructions: string | undefined,
  literal: string | undefined,
): string {
  const composed = customPlaceholderPattern
    ? stripped.replace(customPlaceholderPattern, (_match, index: string) =>
        prepared.customInCode.has(Number(index)) ? prepared.customMatches[Number(index)]! : customInstructions || "")
    : stripped
  return literal ? [composed, literal].filter(Boolean).join("\n\n") : composed
}

export async function composeInstructionDocument(content: string, options: ComposeInstructionDocumentOptions = {}): Promise<string> {
  const context = options.context || {}
  const { customInstructions, ...renderContext } = context
  if (customInstructions !== undefined && typeof customInstructions !== "string") {
    throw agentDiagnostics.AGENT_CUSTOM_INSTRUCTIONS_NOT_STRING()
  }
  const prepared = await prepareInstructionDocument(content)
  if (prepared.hasExecutableCustomRef) {
    throw agentDiagnostics.AGENT_CUSTOM_INSTRUCTIONS_REFERENCE_INVALID()
  }
  if (customInstructions && prepared.customCount === prepared.customInCode.size) {
    throw agentDiagnostics.AGENT_CUSTOM_INSTRUCTIONS_SLOT_MISSING()
  }

  const workspace = options.workspace || {}
  const cacheableContent = content.length <= maxCacheableContentLength
  let dynamicCacheKey: string | undefined
  if (cacheableContent) {
    if (prepared.isStatic) {
      const hit = lruGet(staticRenderCache, content)
      if (hit) {
        applyCoverageSnapshot(options.coverage, hit)
        return finalizeInstructionDocument(prepared, hit, customInstructions, options.literal)
      }
    }
    else {
      const stateKey = serializeRenderStateKey(renderContext, workspace)
      if (stateKey !== undefined) {
        dynamicCacheKey = `${content.length}:${content}\0${stateKey}`
        const hit = lruGet(dynamicRenderCache, dynamicCacheKey)
        if (hit) {
          applyCoverageSnapshot(options.coverage, hit)
          return finalizeInstructionDocument(prepared, hit, customInstructions, options.literal)
        }
      }
    }
  }

  const state = { context: renderContext, workspace }
  try {
    const rendered = await (await instructionMarkdown()).renderMarkdownTemplateInternal(prepared.marked, {
      data: state,
      validateFragmentPath: path => path.startsWith("context.") || path.startsWith("workspace."),
      validateConditionPath: path => contextConditionPathPattern.test(path),
    })
    const recorded = createInstructionCoverage()
    let stripped = await stripMarkedInstructionCoverage(rendered, prepared.coverageMarker, recorded)
    if (prepared.rawHtmlPlaceholderPattern) {
      stripped = stripped.replace(prepared.rawHtmlPlaceholderPattern, (_match, index: string) => prepared.rawHtmlBlocks[Number(index)]!)
    }
    for (const block of prepared.sourceRawHtmlBlocks) {
      if (stripped.includes(block)) continue
      stripped = stripped.replace(/<(code|pre)([^>]*)>[\s\S]*?<\/\1>/i, block)
    }
    if (prepared.indentedCustomPlaceholderPattern) {
      stripped = stripped.replace(prepared.indentedCustomPlaceholderPattern, (_match, index: string) => prepared.indentedCustomLiterals[Number(index)]!)
    }
    const snapshot: CachedRenderedInstruction = {
      capabilities: [...recorded.capabilities],
      customPlaceholderPattern: prepared.customPlaceholderPattern,
      skills: [...recorded.skills],
      sources: [...recorded.sources],
      stripped,
    }
    if (cacheableContent) {
      if (prepared.isStatic) lruSet(staticRenderCache, content, snapshot, maxRenderedCacheEntries)
      else if (dynamicCacheKey !== undefined) lruSet(dynamicRenderCache, dynamicCacheKey, snapshot, maxRenderedCacheEntries)
    }
    applyCoverageSnapshot(options.coverage, snapshot)
    return finalizeInstructionDocument(prepared, snapshot, customInstructions, options.literal)
  }
  catch (error) {
    rethrowInstructionCompositionError(error)
  }
}

function rawHtmlCodeSlotIndexes(content: string, pattern: RegExp): Set<number> {
  const found = new Set<number>()
  const codeBlock = /<(?:code|pre)\b[^>]*>[\s\S]*?<\/(?:code|pre)\s*>/gi
  let match: RegExpExecArray | null
  while ((match = codeBlock.exec(content))) {
    for (const slot of content.slice(match.index, match.index + match[0].length).matchAll(pattern)) {
      found.add([...content.slice(0, match.index + slot.index).matchAll(pattern)].length - 1)
    }
  }
  return found
}

function hasExecutableCustomInstructionReference(content: string): boolean {
  let masked = content.replace(/<(?:code|pre)\b[^>]*>[\s\S]*?<\/(?:code|pre)\s*>/gi, block => " ".repeat(block.length))
  masked = masked.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, block => " ".repeat(block.length))
  masked = masked.replace(/(`+)[\s\S]*?\1/g, match => " ".repeat(match.length))
  masked = masked.replace(/^(?:(?: {4}|\t)[^\n]*(?:\n|$))+/gm, block => " ".repeat(block.length))
  return /data\.context\.customInstructions\b/.test(masked)
}

export function createInstructionCoverage(): InstructionCoverage {
  return {
    capabilities: new Set(),
    skills: new Set(),
    sources: new Set(),
  }
}

export async function collectStaticInstructionCoverage(content: string): Promise<InstructionCoverage> {
  const coverage = createInstructionCoverage()
  const marker = createInstructionCoverageMarker()
  const marked = await markInstructionCoverage(content, marker)
  await stripMarkedInstructionCoverage(marked, marker, coverage)
  return coverage
}

function createInstructionCoverageMarker(): InstructionCoverageMarker {
  return {
    entries: [],
    prefix: `vitehub-instruction-coverage-${crypto.randomUUID()}`,
  }
}

async function markInstructionCoverage(
  content: string,
  marker: InstructionCoverageMarker,
): Promise<string> {
  const directivesInCode = await instructionDirectiveLinesInCode(content)
  const stack: Array<{ coverage?: number }> = []
  const lines: string[] = []
  let directiveIndex = 0
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*:{2,}[^\r\n]*$/.test(line) && directivesInCode.has(directiveIndex++)) {
      lines.push(line)
      continue
    }
    if (/^\s*:{2,}\s*$/.test(line)) {
      const current = stack.pop()
      lines.push(current?.coverage === undefined
        ? line
        : `<!--${coverageMarkerValue(marker, current.coverage, "end")}-->`)
      continue
    }

    const directive = line.match(/^\s*(:{2,})([A-Za-z][\w-]*)(?:\{.*\})?\s*$/)
    if (!directive) {
      lines.push(line)
      continue
    }
    const tag = directive[2]!
    if (!isInstructionCoverageTag(tag)) {
      stack.push({})
      lines.push(line)
      continue
    }

    const attributes = await instructionDirectiveAttributes(line, directive[1]!, tag)
    const index = marker.entries.push({ attributes, kind: tag }) - 1
    stack.push({ coverage: index })
    lines.push(`<!--${coverageMarkerValue(marker, index, "start")}-->`)
  }
  return lines.join("\n")
}

async function instructionDirectiveLinesInCode(content: string): Promise<Set<number>> {
  const prefix = `VITEHUBINSTRUCTIONDIRECTIVE${crypto.randomUUID().replaceAll("-", "")}`
  let index = 0
  const masked = content.replace(/^(\s*)(:{2,}[^\r\n]*)$/gm, (_match, indentation: string) =>
    `${indentation}${prefix}${index++}END`)
  if (!index) return new Set()
  const tree = await parseInstructionTemplate(masked)
  return instructionTokensInCode(tree.nodes, prefix)
}

/** Fill the single authored instruction slot while preserving code literals. */
export async function fillInstructionSlot(template: string, content: string): Promise<string> {
  const pattern = /\{\{\{\s*instructions\s*\}\}\}/g
  const prefix = `VITEHUBINSTRUCTIONSLOT${crypto.randomUUID().replaceAll("-", "")}`
  let count = 0
  const masked = template.replace(pattern, () => `${prefix}${count++}END`)
  if (count === 0) {
    throw agentDiagnostics.AGENT_INSTRUCTION_SLOT_INVALID()
  }
  const tree = await parseInstructionTemplate(masked)
  const inCode = instructionTokensInCode(tree.nodes, prefix)
  if (count - inCode.size !== 1) {
    throw agentDiagnostics.AGENT_INSTRUCTION_SLOT_INVALID()
  }
  let index = 0
  return template.replace(pattern, match => inCode.has(index++) ? match : content)
}

function instructionTokensInCode(nodes: ComarkNode[], prefix: string, inCode = false): Set<number> {
  const found = new Set<number>()
  for (const node of nodes) {
    if (typeof node === "string") {
      if (inCode) {
        for (const match of node.matchAll(new RegExp(`${prefix}(\\d+)END`, "g"))) found.add(Number(match[1]))
      }
      continue
    }
    if (!isElement(node)) continue
    for (const index of instructionTokensInCode(node.slice(2) as ComarkNode[], prefix, inCode || node[0] === "code")) {
      found.add(index)
    }
  }
  return found
}

async function instructionDirectiveAttributes(
  line: string,
  fence: string,
  tag: "capability" | "skill" | "source",
): Promise<Record<string, unknown>> {
  if (simpleDirectiveNoAttrsPattern.test(line)) return {}
  const simple = simpleDirectiveAttrPattern.exec(line)
  if (simple) return { [simple[1]!]: simple[2] ?? simple[3] ?? simple[4]! }
  const tree = await parseInstructionMarkdown(`${line}\nvalue\n${fence}`)
  const node = tree.nodes.find(node => isElement(node) && node[0] === tag)
  return node && isElement(node) ? node[1] : {}
}

async function stripMarkedInstructionCoverage(
  content: string,
  marker: InstructionCoverageMarker,
  coverage: InstructionCoverage | undefined,
): Promise<string> {
  let stripped = content
  for (const [index, entry] of marker.entries.entries()) {
    const start = `<!--${coverageMarkerValue(marker, index, "start")}-->`
    const end = `<!--${coverageMarkerValue(marker, index, "end")}-->`
    if (stripped.includes(start)) recordInstructionCoverage(entry.kind, entry.attributes, coverage)
    stripped = stripped
      .replace(new RegExp(`${escapeRegExp(start)}(?:\\r?\\n){0,2}`, "g"), "")
      .replace(new RegExp(`(?:\\r?\\n){0,2}${escapeRegExp(end)}`, "g"), "")
  }
  return cleanMarkdown(stripped)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function coverageMarkerValue(
  marker: InstructionCoverageMarker,
  index: number,
  boundary: "end" | "start",
): string {
  return `${marker.prefix}-${index}-${boundary}`
}

function rethrowInstructionCompositionError(error: unknown): never {
  if (!(error instanceof Error)) throw error
  const message = error.message
    .replaceAll("Markdown template fragment", "Instruction markdown binding")
    .replaceAll("Markdown template binding", "Instruction binding")
    .replaceAll("Markdown template", "Instruction")
    .replaceAll("Unsafe Instruction condition", "Unsafe instruction condition")
    .replaceAll("Invalid Instruction condition", "Invalid instruction condition")
    .replaceAll("read data paths", "read context.* paths")
  throw isAgentTypeDiagnostic(error)
    ? agentDiagnostics.AGENT_R0446({ message, cause: error })
    : agentDiagnostics.AGENT_R0447({ message, cause: error })
}

async function parseInstructionMarkdown(content: string) {
  return await (await instructionMarkdown()).parseInstructionMarkdown(content)
}

function cleanMarkdown(content: string): string {
  return content.trim()
}

async function parseInstructionTemplate(content: string) {
  const prefix = `VITEHUBINSTRUCTIONTAG${crypto.randomUUID().replaceAll("-", "")}`
  let index = 0
  const masked = content.replace(/<\/?[A-Za-z][^<>]*>/g, () => `${prefix}${index++}END`)
  return await parseInstructionMarkdown(masked)
}

function isInstructionCoverageTag(tag: string): tag is "capability" | "skill" | "source" {
  return tag === "capability" || tag === "skill" || tag === "source"
}

function coverageAttribute(attrs: Record<string, unknown>, tag: "capability" | "skill" | "source"): string {
  const value = tag === "skill" ? attrs.path : attrs.key
  const name = tag === "skill" ? "path" : "key"
  if (typeof value !== "string" || !value.trim()) {
    throw agentDiagnostics.AGENT_R0450({ message: `[vitehub] Instruction ${tag} block requires a non-empty ${name}.` })
  }
  return value.trim()
}

function recordInstructionCoverage(
  tag: "capability" | "skill" | "source",
  attrs: Record<string, unknown>,
  coverage: InstructionCoverage | undefined,
) {
  const value = coverageAttribute(attrs, tag)
  if (!coverage) return
  if (tag === "capability") coverage.capabilities.add(value)
  if (tag === "skill") coverage.skills.add(value)
  if (tag === "source") coverage.sources.add(value)
}

function isElement(node: ComarkNode): node is ComarkElement {
  return Array.isArray(node) && typeof node[0] === "string"
}
