/*
 * Capability workspace contribution verification: detects exact and prefix path overlaps across
 * contributed and existing Workspace Sources in O(P log P) time, checks selected Workspace Scope
 * containment, and verifies existing Workspace paths with bounded concurrency and memoized parent stats.
 *
 * This module owns:
 * - Segment-aware path ordering where `/` sorts before all non-slash characters so every prefix
 *   and its descendants form a contiguous interval (with root `""` first).
 * - O(P log P) ancestor-stack conflict sweeps with deterministic configured-order error selection.
 * - Workspace Source normalization, conflict path resolution, scope checks, and memoized parent path checks.
 *
 * Callers rely on these invariants:
 * - Empty string `""` represents the workspace root and conflicts with every path.
 * - Identical source keys/indices never self-conflict across their own paths.
 * - Diagnostics are thrown for the first failing source in configured order.
 *
 * This module does not mutate Workspace Definitions, materialize Sources, or persist skill files.
 */

import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { getViteHubErrorShape } from "@vite-hub/runtime"

import { isRuntimeRecord } from "./runtime-type.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"

import type { AgentCapabilityWorkspaceContribution } from "../types.ts"
import type { ReadonlyWorkspaceFacade, WorkspaceDefinition, WorkspaceSelectedScope, WorkspaceSource, WorkspaceSourceInput } from "@vite-hub/workspace"

export const workspaceCheckConcurrency = 16

export type WorkspaceContributionRuntime = Pick<
  typeof import("@vite-hub/workspace/runtime"),
  | "createWorkspaceSourceResolutionFacade"
  | "listWorkspaceSourceKeys"
  | "normalizeWorkspaceSourceMetadata"
  | "resolveWorkspaceSources"
  | "workspaceSourceGrantPaths"
  | "workspaceSourceRequestDescriptorPath"
>

export type ConflictSource = {
  key: string
  mountPath: string
  probePaths?: string[]
  requestOnly: boolean
  source?: WorkspaceSource
}

type ConflictPaths = (source: ConflictSource) => Promise<string[]>

export function workspacePathContains(container: string, path: string): boolean {
  return !container || path === container || path.startsWith(`${container}/`)
}

export function workspacePathsConflict(left: string, right: string): boolean {
  return workspacePathContains(left, right) || workspacePathContains(right, left)
}

export function compareWorkspacePathSegments(left: string, right: string): number {
  const minLength = Math.min(left.length, right.length)
  for (let index = 0; index < minLength; index++) {
    const leftCode = left.charCodeAt(index)
    const rightCode = right.charCodeAt(index)
    if (leftCode === rightCode) continue
    if (leftCode === 47) return -1
    if (rightCode === 47) return 1
    return leftCode - rightCode
  }
  return left.length - right.length
}

function conflictingIndices(entries: Array<{ index: number, path: string }>, includeLater: boolean) {
  entries.sort((left, right) => compareWorkspacePathSegments(left.path, right.path))
  const conflicts = new Set<number>()
  const stack: Array<{
    index: number
    path: string
    ancestorMin: number
    ancestorMax: number
    subtreeMin: number
    subtreeMax: number
  }> = []

  function finishPath() {
    const frame = stack.pop()!
    if (Math.min(frame.ancestorMin, frame.subtreeMin) < frame.index
      || (includeLater && Math.max(frame.ancestorMax, frame.subtreeMax) > frame.index)) {
      conflicts.add(frame.index)
    }
    const parent = stack.at(-1)
    if (parent) {
      parent.subtreeMin = Math.min(parent.subtreeMin, frame.subtreeMin)
      parent.subtreeMax = Math.max(parent.subtreeMax, frame.subtreeMax)
    }
  }

  for (const { index, path } of entries) {
    while (stack.length && !workspacePathContains(stack.at(-1)!.path, path)) finishPath()
    const parent = stack.at(-1)
    stack.push({
      index,
      path,
      ancestorMin: Math.min(parent?.ancestorMin ?? index, index),
      ancestorMax: Math.max(parent?.ancestorMax ?? index, index),
      subtreeMin: index,
      subtreeMax: index,
    })
  }
  while (stack.length) finishPath()
  return conflicts
}

function conflictLookup(paths: readonly string[]) {
  const roots: string[] = []
  for (const path of [...paths].sort(compareWorkspacePathSegments)) {
    if (!roots.length || !workspacePathContains(roots.at(-1)!, path)) roots.push(path)
  }
  return (path: string) => {
    let low = 0
    let high = roots.length
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      if (compareWorkspacePathSegments(roots[mid]!, path) < 0) low = mid + 1
      else high = mid
    }
    return (low > 0 && workspacePathContains(roots[low - 1]!, path))
      || (low < roots.length && workspacePathContains(path, roots[low]!))
  }
}

export function findContributedSourceConflictIndices(
  contributedPaths: readonly (readonly string[])[],
  existingPaths: readonly (readonly string[])[],
): Set<number> {
  const entries = contributedPaths.flatMap((paths, index) => paths.map(path => ({ index, path })))
  for (const paths of existingPaths) {
    for (const path of paths) entries.push({ index: -1, path })
  }
  return conflictingIndices(entries, false)
}

export function findOverlappingSourceKeys(sourcePaths: ReadonlyMap<string, readonly string[]>): Set<string> {
  const keys = [...sourcePaths.keys()]
  const entries = keys.flatMap((key, index) => sourcePaths.get(key)!.map(path => ({ index, path })))
  return new Set([...conflictingIndices(entries, true)].map(index => keys[index]!))
}

function ruleConflictBase(pattern: string): string {
  const wildcard = pattern.search(/[*{[(?]/)
  const base = wildcard === -1 ? pattern : pattern.slice(0, wildcard)
  return base.replace(/\/+$/, "")
}

function rulesConflict(left: string, right: string): boolean {
  if (left === right) return true
  const leftBase = ruleConflictBase(left)
  const rightBase = ruleConflictBase(right)
  return !leftBase || !rightBase || workspacePathsConflict(leftBase, rightBase)
}

function workspaceRulePatterns(definition: WorkspaceDefinition): string[] {
  return [
    ...Object.keys(definition.rules || {}),
    ...(definition.plugins || []).flatMap(plugin => Object.keys(plugin.rules || {})),
  ]
}

function joinSourcePath(mountPath: string, sourcePath: string): string {
  return [mountPath, sourcePath].filter(Boolean).join("/")
}

export function normalizedContributionSource(
  key: string,
  source: WorkspaceSourceInput,
  runtime: WorkspaceContributionRuntime,
): ConflictSource {
  const metadata = runtime.normalizeWorkspaceSourceMetadata(key, source)
  return {
    key,
    mountPath: metadata.mountPath,
    ...(metadata.probeKeys?.length ? { probePaths: metadata.probeKeys.map(sourcePath => joinSourcePath(metadata.mountPath, sourcePath)) } : {}),
    requestOnly: Boolean(metadata.requestOnly),
    source: metadata.source,
  }
}

function sourceGrantPath(runtime: WorkspaceContributionRuntime, key: string, source: { mountPath: string, requestOnly: boolean }): string {
  return source.requestOnly ? runtime.workspaceSourceRequestDescriptorPath(key) : source.mountPath
}

export async function sourceConflictPaths(source: ConflictSource, definition: WorkspaceDefinition, runtime: WorkspaceContributionRuntime): Promise<string[]> {
  if (source.mountPath) return [source.mountPath]
  if (source.probePaths?.length) return source.probePaths
  if (source.source) {
    try {
      const keys = await runtime.listWorkspaceSourceKeys(definition, { ...source, source: source.source })
      return keys.map(key => joinSourcePath(source.mountPath, key))
    }
    catch {
      console.warn("[vitehub] Could not list Workspace Source keys. Checking its mount path instead.")
    }
  }
  return [source.mountPath]
}

function conflictPathsOnce(definition: WorkspaceDefinition, runtime: WorkspaceContributionRuntime): ConflictPaths {
  const listed = new Map<string, Promise<string[]>>()
  return (source) => {
    if (source.probePaths?.length) return Promise.resolve(source.probePaths)
    const paths = listed.get(source.key) ?? sourceConflictPaths(source, definition, runtime)
    listed.set(source.key, paths)
    return paths
  }
}

export async function capabilityContributionDigest(content: string | Uint8Array): Promise<string> {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("")
}

export async function assertWorkspaceContribution(
  capabilityId: string,
  contribution: AgentCapabilityWorkspaceContribution,
  definition: WorkspaceDefinition,
  runtime: WorkspaceContributionRuntime,
): Promise<void> {
  const sources = contribution.sources || {}
  const rules = contribution.rules || {}
  const sourceEntries = Object.entries(sources)
  const rulePatterns = Object.keys(rules)
  const conflictPaths = conflictPathsOnce(definition, runtime)

  let duplicateKey: string | undefined
  const contributedSources: ConflictSource[] = []
  for (const [key, source] of sourceEntries) {
    if (definition.sources?.[key]) {
      duplicateKey = key
      break
    }
    contributedSources.push(normalizedContributionSource(key, source, runtime))
  }
  const eligibleCount = contributedSources.filter(source => !source.requestOnly).length
  const existingSources = eligibleCount === 0 ? [] : Object.entries(definition.sources || {}).map(([existingKey, existingSource]) =>
    normalizedContributionSource(existingKey, existingSource, runtime),
  )

  const compareSources = eligibleCount > 1 || existingSources.some(source => !source.requestOnly)
  const contributedPaths = await mapWithLimit(compareSources ? contributedSources : [], workspaceCheckConcurrency, async source =>
    source.requestOnly ? [] : await conflictPaths(source),
  )
  const existingPaths = await mapWithLimit(existingSources, workspaceCheckConcurrency, async source =>
    source.requestOnly ? [] : await conflictPaths(source),
  )
  const conflictIndices = findContributedSourceConflictIndices(contributedPaths, existingPaths)
  if (conflictIndices.size > 0) {
    for (let index = 0; index < contributedSources.length; index++) {
      if (!conflictIndices.has(index)) continue
      const contributedSource = contributedSources[index]!
      const conflicts = conflictLookup(contributedPaths[index]!)
      for (let priorIndex = 0; priorIndex < index; priorIndex++) {
        const prior = contributedSources[priorIndex]!
        if (!prior.requestOnly && contributedPaths[priorIndex]!.some(conflicts)) {
          throw agentDiagnostics.AGENT_R0326({ message: `[vitehub] ${capabilityId}() workspace contribution source "${contributedSource.key}" conflicts with contributed Workspace Source "${prior.key}" at mount "${contributedSource.mountPath || "."}".` })
        }
      }
      for (let existingIndex = 0; existingIndex < existingSources.length; existingIndex++) {
        const existing = existingSources[existingIndex]!
        if (!existing.requestOnly && existingPaths[existingIndex]!.some(conflicts)) {
          throw agentDiagnostics.AGENT_R0327({ message: `[vitehub] ${capabilityId}() workspace contribution source "${contributedSource.key}" conflicts with Workspace Source "${existing.key}" at mount "${contributedSource.mountPath || "."}".` })
        }
      }
    }
  }

  if (duplicateKey !== undefined) throw agentDiagnostics.AGENT_R0325({ message: `[vitehub] ${capabilityId}() workspace contribution source "${duplicateKey}" conflicts with an existing Workspace Source.` })

  for (const pattern of rulePatterns) {
    for (const existingPattern of workspaceRulePatterns(definition)) {
      if (rulesConflict(existingPattern, pattern)) {
        throw agentDiagnostics.AGENT_R0328({ message: `[vitehub] ${capabilityId}() workspace contribution rule "${pattern}" conflicts with existing Workspace Rule "${existingPattern}".` })
      }
    }
  }
}

export interface DynamicWorkspaceFs {
  exists(path: string): Promise<boolean>
  list(path: string): Promise<readonly unknown[]>
  readFile(path: string, options: { encoding: "binary" }): Promise<string | Uint8Array>
  stat(path: string): Promise<{ digest?: string, mediaType?: string, metadata?: Record<string, unknown>, type?: string }>
}

export function dynamicWorkspaceFs(workspace: ReadonlyWorkspaceFacade): DynamicWorkspaceFs {
  // SAFETY: ReadonlyWorkspaceFacade["fs"] accepts normalized string paths at runtime; its generic path parameter only constrains static workspace keys.
  return workspace.fs as unknown as DynamicWorkspaceFs
}

async function workspacePathExists(fs: DynamicWorkspaceFs, path: string): Promise<boolean> {
  if (!path) {
    try {
      return Boolean((await fs.list("")).length)
    }
    catch {
      return false
    }
  }
  if (await fs.exists(path)) return true
  try {
    return Boolean((await fs.list(path)).length)
  }
  catch {
    return false
  }
}

function parentPaths(path: string): string[] {
  const parts = path.split("/").filter(Boolean)
  parts.pop()
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"))
}

async function workspaceSourcePathExists(
  workspace: ReadonlyWorkspaceFacade,
  source: ConflictSource,
  definition: WorkspaceDefinition,
  runtime: WorkspaceContributionRuntime,
  retainedPaths: ReadonlyMap<string, string>,
  desiredWorkspace: ReadonlyWorkspaceFacade | undefined,
  parentCache: Map<string, Promise<boolean>>,
  resolvedPaths?: readonly string[],
): Promise<boolean> {
  const fs = dynamicWorkspaceFs(workspace)
  const desiredFs = desiredWorkspace ? dynamicWorkspaceFs(desiredWorkspace) : undefined
  const isNonDirectoryParent = (parent: string): Promise<boolean> => {
    let check = parentCache.get(parent)
    if (!check) {
      check = (async () => {
        try {
          const stat = await fs.stat(parent)
          return stat?.type !== "directory"
        }
        catch (error) {
          if (getViteHubErrorShape(error)?.code !== "WORKSPACE_NOT_FOUND") {
            console.warn("[vitehub] Could not check a parent path of a Workspace Source mount.")
          }
          return false
        }
      })()
      parentCache.set(parent, check)
    }
    return check
  }
  const paths = source.mountPath ? [source.mountPath] : resolvedPaths ?? await sourceConflictPaths(source, definition, runtime)
  for (const path of paths) {
    for (const parent of parentPaths(path)) {
      if (await isNonDirectoryParent(parent)) return true
    }
    if (await workspacePathExists(fs, path)) {
      const owner = retainedPaths.get(path)
      const metadata = owner ? (await fs.stat(path)).metadata?.capabilityWorkspaceContribution : undefined
      if (owner && isRuntimeRecord(metadata) && metadata.capabilityId === owner && metadata.path === path) {
        const current = await fs.readFile(path, { encoding: "binary" })
        if (await capabilityContributionDigest(current) === metadata.digest) continue
      }
      if (owner && metadata === undefined && desiredFs) {
        const current = await fs.readFile(path, { encoding: "binary" })
        const desired = await desiredFs.readFile(path, { encoding: "binary" })
        if (await capabilityContributionDigest(current) === await capabilityContributionDigest(desired)) continue
      }
      return true
    }
  }
  return false
}

function selectedScopeContainsMount(scope: WorkspaceSelectedScope | undefined, mountPath: string): boolean {
  if (!scope || scope.all) return true
  if (!mountPath) return Boolean(scope.paths?.includes(""))
  return Boolean(scope.paths?.some(path => workspacePathContains(path, mountPath)))
}

function selectedScopeContainsSource(
  runtime: WorkspaceContributionRuntime,
  scope: WorkspaceSelectedScope | undefined,
  key: string,
  source: { mountPath: string, probePaths?: string[], requestOnly: boolean },
): boolean {
  if (scope?.sources?.includes(key)) return true
  if (source.probePaths?.length) {
    return source.probePaths.some(path => selectedScopeContainsMount(scope, path))
  }
  return selectedScopeContainsMount(scope, sourceGrantPath(runtime, key, source))
}

async function selectedScopeContainsResolvedSource(
  runtime: WorkspaceContributionRuntime,
  scope: WorkspaceSelectedScope | undefined,
  key: string,
  source: ConflictSource,
  definition: WorkspaceDefinition,
  resolvedPaths?: readonly string[],
): Promise<boolean> {
  if (selectedScopeContainsSource(runtime, scope, key, source)) return true
  if (source.mountPath || source.requestOnly || !source.source) return false
  const paths = resolvedPaths ?? await sourceConflictPaths(source, definition, runtime)
  return paths.some(path => selectedScopeContainsMount(scope, path))
}

export function assertStaticWorkspaceContributionSourcesInScope(
  registries: ReadonlyArray<{ capabilityId: string, rules: string[], sources: string[] }>,
  definition: WorkspaceDefinition,
  selectedWorkspaceScope: WorkspaceSelectedScope | undefined,
  runtime: WorkspaceContributionRuntime,
): void {
  if (!selectedWorkspaceScope || selectedWorkspaceScope.all) return
  const contributed = new Map<string, string>()
  for (const contribution of registries) {
    for (const source of contribution.sources) contributed.set(source, contribution.capabilityId)
  }
  for (const [key, capabilityId] of contributed) {
    const source = definition.sources?.[key]
    if (!source) continue
    const contributedSource = normalizedContributionSource(key, source, runtime)
    if (contributedSource.source?.resolve) continue
    if (!contributedSource.mountPath && !contributedSource.probePaths?.length && contributedSource.source) continue
    if (!selectedScopeContainsSource(runtime, selectedWorkspaceScope, key, contributedSource)) {
      throw agentDiagnostics.AGENT_R0333({ message: `[vitehub] ${capabilityId}() workspace contribution source "${key}" is outside the selected Workspace Scope.` })
    }
  }
}

export async function assertResolvedWorkspaceContributionSources(
  registries: ReadonlyArray<{ capabilityId: string, rules: string[], sources: string[] }>,
  definition: WorkspaceDefinition,
  selectedWorkspaceScope: WorkspaceSelectedScope | undefined,
  workspace: ReadonlyWorkspaceFacade,
  runtime: WorkspaceContributionRuntime,
  persistencePaths: readonly { capabilityId: string, path: string }[] = [],
  desiredWorkspace?: ReadonlyWorkspaceFacade,
  replacedSources: ReadonlySet<string> = new Set(),
): Promise<void> {
  const contributed = new Map<string, string>()
  for (const contribution of registries) {
    for (const source of contribution.sources) contributed.set(source, contribution.capabilityId)
  }
  if (contributed.size === 0) return

  const conflictPaths = conflictPathsOnce(definition, runtime)
  const definitionEntries = Object.entries(definition.sources || {})
  const normalizedSources = new Map<string, ConflictSource>()
  for (const [key, source] of definitionEntries) {
    normalizedSources.set(key, normalizedContributionSource(key, source, runtime))
  }

  const contributedEntries: Array<{ capabilityId: string, key: string, source: ConflictSource }> = []
  for (const [key, capabilityId] of contributed) {
    const source = normalizedSources.get(key)
    if (source) contributedEntries.push({ capabilityId, key, source })
  }
  if (contributedEntries.length === 0) return

  const allSourceKeys = contributedEntries.some(({ source }) => !source.requestOnly) ? [...normalizedSources.keys()] : []
  const resolvedSourcePaths = await mapWithLimit(allSourceKeys, workspaceCheckConcurrency, async (key) => {
    const source = normalizedSources.get(key)!
    return source.requestOnly ? [] : await conflictPaths(source)
  })
  const sourcePathsByKey = new Map<string, readonly string[]>()
  for (let index = 0; index < allSourceKeys.length; index++) {
    const paths = resolvedSourcePaths[index]!
    sourcePathsByKey.set(allSourceKeys[index]!, paths)
  }
  const overlappingKeys = findOverlappingSourceKeys(sourcePathsByKey)

  const scopeResults = await mapWithLimit(contributedEntries, workspaceCheckConcurrency, async ({ key, source }) =>
    await selectedScopeContainsResolvedSource(runtime, selectedWorkspaceScope, key, source, definition, sourcePathsByKey.get(key)),
  )

  let stopBeforeIndex = contributedEntries.length
  let pendingFatalError: Error | undefined
  for (let index = 0; index < contributedEntries.length; index++) {
    const { capabilityId, key, source } = contributedEntries[index]!
    if (!scopeResults[index]) {
      stopBeforeIndex = index
      pendingFatalError = agentDiagnostics.AGENT_R0329({ message: `[vitehub] ${capabilityId}() workspace contribution source "${key}" is outside the selected Workspace Scope.` })
      break
    }
    if (overlappingKeys.has(key)) {
      const conflicts = conflictLookup(sourcePathsByKey.get(key) ?? [])
      for (const existingKey of allSourceKeys) {
        if (existingKey === key) continue
        const existingPaths = sourcePathsByKey.get(existingKey)
        if (existingPaths?.some(conflicts)) {
          const label = contributed.has(existingKey) ? "contributed Workspace Source" : "Workspace Source"
          stopBeforeIndex = index
          pendingFatalError = agentDiagnostics.AGENT_R0330({ message: `[vitehub] ${capabilityId}() workspace contribution source "${key}" conflicts with ${label} "${existingKey}" at mount "${source.mountPath || "."}".` })
          break
        }
      }
      if (pendingFatalError) break
    }
  }

  const retainedByCapability = new Map<string, Map<string, string>>()
  for (const item of persistencePaths) {
    let map = retainedByCapability.get(item.capabilityId)
    if (!map) {
      map = new Map()
      retainedByCapability.set(item.capabilityId, map)
    }
    map.set(item.path, item.capabilityId)
  }

  const parentCache = new Map<string, Promise<boolean>>()
  const existenceTargets = contributedEntries.slice(0, stopBeforeIndex)
  const existenceResults = await mapWithLimit(existenceTargets, workspaceCheckConcurrency, async ({ capabilityId, key, source }) => {
    if (replacedSources.has(key) || source.requestOnly) return false
    const retainedPaths = retainedByCapability.get(capabilityId) ?? new Map<string, string>()
    return await workspaceSourcePathExists(workspace, source, definition, runtime, retainedPaths, desiredWorkspace, parentCache, sourcePathsByKey.get(key))
  })

  for (let index = 0; index < existenceTargets.length; index++) {
    if (existenceResults[index]) {
      const { capabilityId, key, source } = existenceTargets[index]!
      throw agentDiagnostics.AGENT_R0331({ message: `[vitehub] ${capabilityId}() workspace contribution source "${key}" conflicts with an existing Workspace path at mount "${source.mountPath}".` })
    }
  }
  if (pendingFatalError) throw pendingFatalError
}
