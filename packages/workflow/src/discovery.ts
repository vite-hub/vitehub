import { existsSync, readdirSync, statSync } from "node:fs"
import { relative } from "node:path"

import { normalize, resolve } from "pathe"
import { flatAgentProjectSourceRoot } from "@vite-hub/internal/build/colocated-agent-files"

import {
  createDirectoryDefinitionSource,
  discoverDefinitions,
  isDefinitionSourceFile,
  isGitRepositoryDirectory,
  mergeDefinitions,
  normalizePathDefinitionName,
  normalizeSuffixDefinitionName,
  registerDefinition,
  resolveDefinitionScanRoots,
  sortDefinitions,
} from "@vite-hub/internal/definition-catalog"
import { createModuleSuffixDefinitionSource } from "@vite-hub/internal/build/suffix-definitions"
import { findProperty, maskLiterals, scanModuleText, walk } from "@vite-hub/internal/build/scan-module"
import { deriveFromSource, readSourceText } from "@vite-hub/internal/source-files"

import type { CollectedWorkflowContribution } from "./contributions.ts"
import type { DiscoveredWorkflowDefinition } from "./types.ts"
import { describeWorkflowContribution } from "./contributions.ts"
import { workflowErrorDiagnostics } from "./error-diagnostics.ts"

const workflowSuffixPattern = /\.workflow\.(?:c|m)?[jt]s$/i
const agentSuffixPattern = /\.agent\.(?:c|m)?[jt]s$/i
const sourceFilePattern = /\.(?:c|m)?[jt]s$/i
const stepFilePattern = /^\d+[.-].*\.(?:c|m)?[jt]s$/i
const folderAgentFilePattern = /^agent\.(?:c|m)?[jt]s$/i
const folderAgentIndexFilePattern = /^index\.(?:c|m)?[jt]s$/i
const agentEvalFilePattern = /\.eval\.(?:c|m)?[jt]s$/i
const optionsIdentifierPattern = /([A-Za-z_$][\w$]*)\b/y
const driverExternalPattern = /(?:driver|(["'])driver\1)\s*:\s*(["'`])external\2\s*(?:,|})/y
const runtimeShorthandPattern = /runtime\s*(?:,|})/y
const runtimePropertyPattern = /runtime\s*:/y
const quotedRuntimePropertyPattern = /["']runtime["']\s*:/y
const exportDefaultReExportPattern = /\bexport\s+\{\s*default\s*\}\s+from\s*(["'])([^"']+)\1/g
const exportDefaultReExportPrefixPattern = /export\s+\{\s*default\s*\}\s+from\b/y
const importPrefixPattern = /import\b/y
const agentWorkflowCallPattern = /^agentWorkflow\s*\(\s*(["'`])([^"'`]+)\1\s*\)$/

function isWhitespaceCode(code: number): boolean {
  if (code <= 0x20) {
    return code === 0x20 || (code >= 0x09 && code <= 0x0D)
  }
  if (code < 0xA0) return false
  return code === 0xA0
    || code === 0xFEFF
    || code === 0x1680
    || (code >= 0x2000 && code <= 0x200A)
    || code === 0x2028
    || code === 0x2029
    || code === 0x202F
    || code === 0x205F
    || code === 0x3000
}

function normalizeSuffixWorkflowName(rootDir: string, file: string) {
  return normalizeSuffixDefinitionName(rootDir, file, workflowSuffixPattern, { stripPrefix: "src/" })
}

function normalizeSuffixAgentName(rootDir: string, file: string) {
  const name = normalizeSuffixDefinitionName(rootDir, file, agentSuffixPattern, { stripPrefix: "src/" })
  return name.startsWith("server/") ? undefined : name
}

function readDirEntries(root: string) {
  try {
    return readdirSync(root, { withFileTypes: true })
  }
  catch (error) {
    // SAFETY: Node filesystem failures expose their stable error code through ErrnoException.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return []
    }
    throw error
  }
}

function isSourceFile(file: string) {
  return sourceFilePattern.test(file) && isDefinitionSourceFile(file)
}

function findDefineAgentObjectStart(masked: string, start: number): number | undefined {
  let index = start
  while (index < masked.length && isWhitespaceCode(masked.charCodeAt(index))) index++
  if (masked[index] === "<") {
    let depth = 0
    do {
      if (masked[index] === "<") depth++
      else if (masked[index] === ">" && masked[index - 1] !== "=") depth--
      index++
    } while (index < masked.length && depth > 0)
  }
  while (index < masked.length && isWhitespaceCode(masked.charCodeAt(index))) index++
  if (masked[index++] !== "(") return undefined
  while (index < masked.length && isWhitespaceCode(masked.charCodeAt(index))) index++
  if (masked[index] === "{") return index
  optionsIdentifierPattern.lastIndex = index
  const options = optionsIdentifierPattern.exec(masked)?.[1]
  if (options) {
    const declaration = new RegExp(`\\b(?:const|let|var)\\s+${options}\\s*(?::(?:=>|[^=])*?)?=\\s*\\{`).exec(masked)
    if (declaration) return declaration.index + declaration[0].lastIndexOf("{")
  }
  return undefined
}

function agentFactoryNames(source: string): string[] {
  const names = new Set(["defineAgent"])
  for (const match of source.matchAll(/\bimport\s*\{([^}]+)\}\s*from\s*["']@vite-hub\/agent["']/g)) {
    for (const specifier of match[1]!.split(",")) {
      const alias = /^\s*defineAgent\s+as\s+([A-Za-z_$][\w$]*)\s*$/.exec(specifier)?.[1]
      if (alias) names.add(alias)
    }
  }
  return [...names]
}

function findAgentObjectStart(source: string, masked: string): number | undefined {
  for (const factory of agentFactoryNames(source)) {
    const inline = new RegExp(`\\bexport\\s+default\\s+${factory}\\b`).exec(masked)
    if (inline) return findDefineAgentObjectStart(masked, inline.index + inline[0].length)
  }

  const exported = /\bexport\s+default\s+([A-Za-z_$][\w$]*)\b/.exec(masked)
  if (!exported) return undefined
  for (const factory of agentFactoryNames(source)) {
    const declaration = new RegExp(`\\b(?:const|let|var)\\s+${exported[1]}\\s*(?::(?:=>|[^=])*?)?=\\s*${factory}\\b`).exec(masked)
    if (declaration) return findDefineAgentObjectStart(masked, declaration.index + declaration[0].length)
  }
  return undefined
}

function hasExportedDefineAgent(source: string, masked: string): boolean {
  if (agentFactoryNames(source).some(factory => new RegExp(`\\bexport\\s+default\\s+${factory}\\b`).test(masked))) return true
  const exported = /\bexport\s+default\s+([A-Za-z_$][\w$]*)\b/.exec(masked)
  return Boolean(exported
    && agentFactoryNames(source).some(factory => new RegExp(`\\b(?:const|let|var)\\s+${exported[1]}\\s*(?::(?:=>|[^=])*?)?=\\s*${factory}\\b`).test(masked)))
}

function findUnmaskedSourceMatch(source: string, masked: string, pattern: RegExp, prefix: RegExp): RegExpMatchArray | undefined {
  for (const match of source.matchAll(pattern)) {
    prefix.lastIndex = match.index
    if (prefix.test(masked)) return match
  }
  return undefined
}

function resolveAgentReExport(file: string, source: string, masked: string): string | undefined {
  const direct = findUnmaskedSourceMatch(source, masked, exportDefaultReExportPattern, exportDefaultReExportPrefixPattern)
  const exported = /\bexport\s+default\s+([A-Za-z_$][\w$]*)\b/.exec(masked)
  const imported = exported && findUnmaskedSourceMatch(source, masked, new RegExp(`\\bimport\\s+${exported[1]}\\s+from\\s*(["'])([^"']+)\\1`, "g"), importPrefixPattern)
  const specifier = direct?.[2] || imported?.[2]
  if (!specifier?.startsWith(".")) return undefined
  const target = resolve(file, "..", specifier)
  const extensions = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]
  const sourceTarget = target.replace(/\.(?:c|m)?js$/i, "")
  for (const candidate of [target, ...extensions.map(extension => `${target}${extension}`), ...extensions.map(extension => `${sourceTarget}${extension}`), ...extensions.map(extension => resolve(target, `index${extension}`))]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return undefined
}

function maskSourceLiterals(source: string, file: string): string {
  return deriveFromSource("masked-literals", file, source, () => maskLiterals(scanModuleText(source, file)))
}

function isFolderAgentImplementationTarget(file: string): boolean {
  const fileName = normalize(file).split("/").pop()!
  if (/^definition\.(?:c|m)?[jt]s$/i.test(fileName)) return true
  return /^index\.(?:c|m)?[jt]s$/i.test(fileName)
    && normalize(resolve(file, "../..")).split("/").pop() === "definition"
}

function sourceWithoutComments(source: string, file: string): string {
  const { comments } = scanModuleText(source, file)
  if (!comments.length) return source
  const output = source.split("")
  for (const { start, end } of comments) {
    output.fill(" ", start, end)
  }
  return output.join("")
}

function readRuntimePropertyValue(source: string, masked: string, index: number): { masked: string, raw: string } {
  const colon = source.indexOf(":", index + 7)
  let end = colon + 1
  let nested = 0
  for (; end < masked.length; end++) {
    const ch = masked[end]
    if (ch === "(" || ch === "[" || ch === "{") nested++
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (nested === 0) break
      nested--
    }
    else if (ch === "," && nested === 0) break
  }
  return {
    masked: masked.slice(colon + 1, end).trim(),
    raw: source.slice(colon + 1, end).trim(),
  }
}

function extractAgentRuntime(file: string, seen = new Set<string>()): { masked?: string, raw?: string } | undefined {
  if (seen.has(file)) return undefined
  seen.add(file)
  const source = readSourceText(file)
  const masked = maskSourceLiterals(source, file)
  const start = findAgentObjectStart(source, masked)
  if (start === undefined) {
    const target = resolveAgentReExport(file, source, masked)
    if (target) return extractAgentRuntime(target, seen)
    if (hasExportedDefineAgent(source, masked)) return {}
    return /\bexport\s+default\s+[A-Za-z_$][\w$]*Agent\b/.test(masked) ? {} : undefined
  }
  if (source.includes("runner")) {
    let placed = false
    walk(scanModuleText(source, file).program, (node) => {
      if (node.type === "ObjectExpression" && node.start === start) {
        placed = !!findProperty(node, "runner")
        return false
      }
    })
    if (placed) return undefined
  }
  const uncommented = sourceWithoutComments(source, file)
  let depth = 0
  let previous = ""
  for (let index = start; index < masked.length; index++) {
    const ch = masked[index]!
    if (ch === "{" || ch === "(" || ch === "[") {
      depth++
      previous = ch
    }
    else if (ch === "}" || ch === ")" || ch === "]") {
      if (--depth === 0) return {}
      previous = ch
    }
    else {
      if (depth === 1 && (previous === "{" || previous === ",")) {
        const sourceChar = uncommented[index]
        if (sourceChar === "d" || sourceChar === "\"" || sourceChar === "'") {
          driverExternalPattern.lastIndex = index
          if (driverExternalPattern.test(uncommented)) {
            return { masked: "false", raw: "false" }
          }
        }
        if (ch === "r") {
          runtimeShorthandPattern.lastIndex = index
          if (runtimeShorthandPattern.test(masked)) {
            return { masked: "runtime", raw: "runtime" }
          }
          runtimePropertyPattern.lastIndex = index
          if (runtimePropertyPattern.test(masked)) {
            return readRuntimePropertyValue(uncommented, masked, index)
          }
        }
        else if (sourceChar === "\"" || sourceChar === "'") {
          quotedRuntimePropertyPattern.lastIndex = index
          if (quotedRuntimePropertyPattern.test(uncommented)) {
            return readRuntimePropertyValue(uncommented, masked, index)
          }
        }
      }
      if (!isWhitespaceCode(masked.charCodeAt(index))) {
        previous = ch
      }
    }
  }
  return {}
}

type AgentRuntimeCache = Map<string, { masked?: string, raw?: string } | undefined>

function readCachedAgentRuntime(file: string, cache?: AgentRuntimeCache): { masked?: string, raw?: string } | undefined {
  if (!cache) return extractAgentRuntime(file)
  if (cache.has(file)) return cache.get(file)
  const runtime = extractAgentRuntime(file)
  cache.set(file, runtime)
  return runtime
}

function extractAgentWorkflowName(file: string, fallbackName: string, runtimeCache?: AgentRuntimeCache): string | undefined {
  const runtime = readCachedAgentRuntime(file, runtimeCache)
  if (!runtime) return undefined
  const match = agentWorkflowCallPattern.exec(runtime.raw || "")
  if (match) {
    return match[2] || fallbackName
  }
  if (/^false(?:\s+as\s+const)?$/.test(runtime.masked || "")) return undefined
  const shorthand = /^([A-Za-z_$][\w$]*)$/.exec(runtime.masked || "")?.[1]
  if (shorthand) {
    const source = readSourceText(file)
    const masked = maskSourceLiterals(source, file)
    const declaration = new RegExp(`\\b(?:const|let|var)\\s+${shorthand}\\s*(?::(?:=>|[^=])*?)?=\\s*`).exec(masked)
    if (declaration) {
      const start = declaration.index + declaration[0].length
      const uncommented = sourceWithoutComments(source, file)
      let end = start
      let depth = 0
      for (; end < masked.length; end++) {
        const ch = masked[end]
        if (ch === "(" || ch === "[" || ch === "{") depth++
        else if (ch === ")" || ch === "]" || ch === "}") depth--
        else if (depth === 0 && (ch === ";" || uncommented[end] === "\n")) break
      }
      const initializer = uncommented.slice(start, end).trim()
      if (/^false(?:\s+as\s+const)?$/.test(masked.slice(start, end).trim())) return undefined
      const shorthandWorkflow = agentWorkflowCallPattern.exec(initializer)
      if (shorthandWorkflow) return shorthandWorkflow[2] || fallbackName
    }
  }
  return fallbackName
}

function toAgentWorkflowDefinition(file: string, fallbackName: string, runtimeCache?: AgentRuntimeCache): DiscoveredWorkflowDefinition | undefined {
  const name = extractAgentWorkflowName(file, fallbackName, runtimeCache)
  return name ? { agentIdentity: fallbackName, handler: file, name, source: "agent-workflow" } : undefined
}

function isWorkflowFolder(directory: string) {
  return readDirEntries(directory).some(entry => entry.isFile() && (entry.name.toLowerCase().startsWith("index.") || stepFilePattern.test(entry.name)) && isSourceFile(entry.name))
}

function findWorkflowFolders(workflowsDir: string): string[] {
  const folders: string[] = []
  for (const entry of readDirEntries(workflowsDir)) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith(".")) {
      continue
    }

    const directory = resolve(workflowsDir, entry.name)
    if (isGitRepositoryDirectory(directory)) continue
    if (isWorkflowFolder(directory)) {
      folders.push(directory)
      continue
    }

    folders.push(...findWorkflowFolders(directory))
  }

  return folders.sort()
}

function hasFolderAgentDefinitionEntries(entries: ReturnType<typeof readDirEntries>): boolean {
  return entries.some(entry => entry.isFile() && (folderAgentFilePattern.test(entry.name) || folderAgentIndexFilePattern.test(entry.name)) && isSourceFile(entry.name))
}

function hasFolderAgentDefinition(directory: string, cache?: Map<string, boolean>): boolean {
  const cached = cache?.get(directory)
  if (cached !== undefined) return cached
  const result = hasFolderAgentDefinitionEntries(readDirEntries(directory))
  cache?.set(directory, result)
  return result
}

function findFolderAgentFiles(agentsDir: string): string[] {
  const entries = readDirEntries(agentsDir)
  const hasAgentFile = entries.some(entry => entry.isFile() && folderAgentFilePattern.test(entry.name))
  const hasDefinition = hasFolderAgentDefinitionEntries(entries)
  const files: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue
    }
    const absolute = resolve(agentsDir, entry.name)
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      if (isGitRepositoryDirectory(absolute)) continue
      if ((entry.name === "workspace" || entry.name === "skills") && hasDefinition) continue
      files.push(...findFolderAgentFiles(absolute))
      continue
    }
    if (entry.isFile()
      && (folderAgentFilePattern.test(entry.name) || folderAgentIndexFilePattern.test(entry.name))
      && !(folderAgentIndexFilePattern.test(entry.name) && hasAgentFile)
      && isSourceFile(entry.name)) {
      files.push(absolute)
    }
  }
  return files.sort()
}

interface FolderAgentScanEntry {
  agentsDir: string
  files: string[]
  localTargets: Array<{ normalized: string, target: string }>
}

function scanFolderAgentEntries(scanDirs: string[]): FolderAgentScanEntry[] {
  return scanDirs.map((scanDir) => {
    const agentsDir = resolve(scanDir, "agents")
    const files = findFolderAgentFiles(agentsDir)
    const localTargets: Array<{ normalized: string, target: string }> = []
    for (const file of files) {
      const source = readSourceText(file)
      const target = resolveAgentReExport(file, source, maskSourceLiterals(source, file))
      const relativeTarget = target && normalize(relative(resolve(file, ".."), target))
      if (target && relativeTarget && relativeTarget !== ".." && !relativeTarget.startsWith("../")) {
        localTargets.push({ normalized: normalize(target), target })
      }
    }
    return { agentsDir, files, localTargets }
  })
}

function discoverSuffixAgentWorkflowDefinitions(roots: string[], runtimeCache: AgentRuntimeCache): DiscoveredWorkflowDefinition[] {
  return discoverDefinitions("agent workflow", [
    createModuleSuffixDefinitionSource<DiscoveredWorkflowDefinition>("agent-workflow", roots, agentSuffixPattern, normalizeSuffixAgentName, {
      createDefinition: ({ file, name }) => ({ handler: file, name, source: "agent-workflow" }),
    }),
  ]).flatMap((definition) => {
    const workflowDefinition = toAgentWorkflowDefinition(definition.handler, definition.name, runtimeCache)
    return workflowDefinition ? [workflowDefinition] : []
  })
}

function discoverFlatServerAgentWorkflowDefinitions(
  scanDirs: string[],
  projectRoot: string,
  folderEntries: readonly FolderAgentScanEntry[],
  runtimeCache: AgentRuntimeCache,
): DiscoveredWorkflowDefinition[] {
  const folderAgentFiles = folderEntries.flatMap(entry => entry.files)
  const folderAgentDirs = [...new Set(folderAgentFiles.map(file => normalize(resolve(file, ".."))))]
  const folderAgentTargets = new Set(folderEntries.flatMap(entry =>
    entry.localTargets
      .filter(item => isFolderAgentImplementationTarget(item.target))
      .map(item => item.normalized),
  ))
  const folderDefinitionCache = new Map<string, boolean>()
  return discoverDefinitions("agent workflow", [
    createDirectoryDefinitionSource<DiscoveredWorkflowDefinition>("agent-workflow", scanDirs, "agents", {
      normalizeName(directory, file) {
        const normalizedFile = normalize(file)
        const fileName = normalizedFile.split("/").pop()!
        const parentDir = resolve(file, "..")
        const parent = normalize(parentDir)
        const normalizedDirectory = normalize(directory)
        const name = normalizePathDefinitionName(directory, file)
        if (folderAgentTargets.has(normalizedFile)) return undefined
        if (folderAgentDirs.some((agentDir) => {
          const path = normalize(relative(agentDir, file))
          return path === "workspace" || path.startsWith("workspace/") || path === "skills" || path.startsWith("skills/")
        })) return undefined
        if ((folderAgentFilePattern.test(fileName) && parent !== normalizedDirectory)
          || agentEvalFilePattern.test(fileName)) {
          return undefined
        }
        if (parent !== normalizedDirectory
          && hasFolderAgentDefinition(parentDir, folderDefinitionCache)
          && extractAgentWorkflowName(file, "__vitehub_agent_workflow__", runtimeCache) === undefined) {
          return undefined
        }
        if (/^index\.(?:c|m)?[jt]s$/i.test(fileName) && hasFolderAgentDefinition(parentDir, folderDefinitionCache)) {
          return undefined
        }
        return name
      },
      createDefinition: ({ file, name }) => ({ handler: file, name, source: "agent-workflow" }),
    }),
  ]).flatMap((definition) => {
    const workflowDefinition = toAgentWorkflowDefinition(definition.handler, definition.name, runtimeCache)
    if (!workflowDefinition) return []
    const sourceRootDir = flatAgentProjectSourceRoot(definition.handler, scanDirs[0], projectRoot)
    return [{ ...workflowDefinition, ...(sourceRootDir ? { sourceRootDir } : {}) }]
  })
}

function discoverConfiguredServerAgentWorkflowDefinitions(
  folderEntries: readonly FolderAgentScanEntry[],
  runtimeCache: AgentRuntimeCache,
): DiscoveredWorkflowDefinition[] {
  const definitions = new Map<string, DiscoveredWorkflowDefinition>()

  for (const { agentsDir, files, localTargets } of folderEntries) {
    const targets = new Set(localTargets.map(item => item.normalized))
    for (const file of files) {
      if (targets.has(normalize(file))) continue
      const name = normalize(relative(agentsDir, resolve(file, "..")))
      if (!name || name === ".") {
        continue
      }
      const definition = toAgentWorkflowDefinition(file, name, runtimeCache)
      if (definition) {
        registerDefinition(definitions, definition, "agent workflow")
      }
    }
  }

  return sortDefinitions(definitions)
}

function discoverAgentWorkflowDefinitions(roots: string[], serverScanDirs: string[], projectRoot: string): DiscoveredWorkflowDefinition[] {
  const runtimeCache: AgentRuntimeCache = new Map()
  const folderEntries = scanFolderAgentEntries(serverScanDirs)
  return mergeDefinitions(
    "agent workflow",
    discoverSuffixAgentWorkflowDefinitions(roots, runtimeCache),
    discoverFlatServerAgentWorkflowDefinitions(serverScanDirs, projectRoot, folderEntries, runtimeCache),
    discoverConfiguredServerAgentWorkflowDefinitions(folderEntries, runtimeCache),
  )
}

function discoverWorkflowFolders(scanDirs: string[], source: NonNullable<DiscoveredWorkflowDefinition["source"]>): DiscoveredWorkflowDefinition[] {
  const definitions = new Map<string, DiscoveredWorkflowDefinition>()

  for (const scanDir of scanDirs) {
    const workflowsDir = resolve(scanDir, "workflows")
    for (const directory of findWorkflowFolders(workflowsDir)) {
      const files = readDirEntries(directory)
        .filter(entry => entry.isFile() && isSourceFile(entry.name))
        .map(entry => resolve(directory, entry.name))
        .sort()
      const index = files.find(file => /\/index\.(?:c|m)?[jt]s$/i.test(normalize(file)))
      const steps = files.map(file => file.split("/").pop()!).filter(file => stepFilePattern.test(file))
      const relativeName = normalize(relative(workflowsDir, directory))
      if (steps.length) throw workflowErrorDiagnostics.WORKFLOW_STEP_FILES_REMOVED({ files: steps.join(", "), name: relativeName })
      if (!index) continue

      registerDefinition(definitions, {
        handler: index,
        name: relativeName,
        source,
      }, "workflow")
    }
  }

  return sortDefinitions(definitions)
}

function discoverFlatServerWorkflowDefinitions(scanDirs: string[], source: NonNullable<DiscoveredWorkflowDefinition["source"]>): DiscoveredWorkflowDefinition[] {
  const workflowFolderCache = new Map<string, boolean>()
  const isCachedWorkflowFolder = (directory: string) => {
    const cached = workflowFolderCache.get(directory)
    if (cached !== undefined) return cached
    const result = statSync(directory).isDirectory() && isWorkflowFolder(directory)
    workflowFolderCache.set(directory, result)
    return result
  }
  return discoverDefinitions("workflow", [
    createDirectoryDefinitionSource("server-workflows", scanDirs, "workflows", {
      normalizeName(directory, file) {
        const normalizedFile = normalize(file)
        const parentDir = resolve(file, "..")
        const parent = normalize(parentDir)
        if (parent !== normalize(directory) && isCachedWorkflowFolder(parentDir)) {
          return undefined
        }
        const fileName = normalizedFile.split("/").pop()!
        if (fileName.toLowerCase().startsWith("index.") || stepFilePattern.test(fileName)) {
          return undefined
        }
        return normalizePathDefinitionName(directory, file)
      },
      createDefinition: ({ file, name }) => ({ handler: file, name, source }),
    }),
  ])
}

function mergeContributedWorkflowDefinitions(
  discovered: DiscoveredWorkflowDefinition[],
  contributions: readonly CollectedWorkflowContribution[] | undefined,
): DiscoveredWorkflowDefinition[] {
  if (!contributions?.length) return discovered
  const definitions = new Map(discovered.map(definition => [definition.name, definition]))
  for (const contribution of contributions) {
    const existing = definitions.get(contribution.name)
    if (existing) {
      throw workflowErrorDiagnostics.WORKFLOW_DEFINITION_DUPLICATE({
        message: `[vitehub] Workflow "${contribution.name}" is defined more than once:\n  - ${existing.handler}\n  - ${describeWorkflowContribution(contribution)}\nRename or remove one definition. Each Workflow name must have one definition.`,
      })
    }
    definitions.set(contribution.name, {
      contributor: contribution.plugin,
      handler: contribution.definition.module,
      name: contribution.name,
      ...(contribution.reason ? { reason: contribution.reason } : {}),
      source: "vite-plugin-contribution",
    })
  }
  return sortDefinitions(definitions)
}

interface WorkflowContributionOptions {
  contributions?: readonly CollectedWorkflowContribution[]
}

export function discoverWorkflowDefinitions(options:
  | WorkflowContributionOptions & { mode?: "vite-suffix" | "standalone", projectRoot?: string, rootDir: string, scanDirs?: string[], serverDirs?: string[] }
  | WorkflowContributionOptions & { mode: "server-workflows", scanDirs: string[] }
): DiscoveredWorkflowDefinition[] {
  if (options.mode === "server-workflows") {
    return mergeContributedWorkflowDefinitions(mergeDefinitions(
      "workflow",
      discoverFlatServerWorkflowDefinitions(options.scanDirs, "server-workflows"),
      discoverWorkflowFolders(options.scanDirs, "server-workflows"),
    ), options.contributions)
  }

  const roots = resolveDefinitionScanRoots(options.rootDir, options.scanDirs)
  const serverScanDirs = options.serverDirs ?? roots.map(root => resolve(root, "server"))
  const folderDefinitions = discoverWorkflowFolders(serverScanDirs, "server-workflows")

  return mergeContributedWorkflowDefinitions(mergeDefinitions(
    "workflow",
    discoverDefinitions("workflow", [
      createModuleSuffixDefinitionSource<DiscoveredWorkflowDefinition>("vite-suffix", roots, workflowSuffixPattern, normalizeSuffixWorkflowName, {
        createDefinition: ({ file, name }) => ({ handler: file, name, source: "vite-suffix" }),
      }),
    ]),
    discoverFlatServerWorkflowDefinitions(serverScanDirs, "server-workflows"),
    folderDefinitions,
    options.mode === "standalone" ? [] : discoverAgentWorkflowDefinitions(roots, serverScanDirs, options.projectRoot ?? options.rootDir),
  ), options.contributions)
}
