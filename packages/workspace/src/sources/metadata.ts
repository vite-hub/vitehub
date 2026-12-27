/*
 * Owns pure Workspace Source metadata normalization, shorthand source inference,
 * mount path containment checks, and access grant path derivation.
 * Keeps no static dependency on source fetch/materialization/storage implementations
 * so `@vite-hub/workspace/source-metadata` stays lightweight at startup.
 */
import { createHash } from "node:crypto"

import { isRecord as isPlainRecord, markSourceOrigin } from "@vite-hub/internal/object"

import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"
import { isWorkspaceBytes, normalizeSafeWorkspacePath } from "../core/path.ts"
import { resolveGitHubIgnore } from "./github-ignore.ts"
import { getLiveWorkspaceSourcePaths, markLiveWorkspaceSource } from "./live.ts"
import { prepareWorkspaceSource } from "./preparation.ts"
import {
  assertWorkspaceSourceRequestDescriptorKey,
  copyWorkspaceSourceRequestMetadata,
  getWorkspaceSourceRequestDescriptor,
  isWorkspaceSourceRequestOnly,
  workspaceSourceRequestDescriptorPath,
} from "./request-metadata.ts"
import { ownSourceOption } from "./runtime-options.ts"

import type {
  WorkspaceCacheOptions,
  WorkspaceDefinition,
  WorkspaceMaterializeMode,
  WorkspaceSource,
  WorkspaceSourceInput,
  WorkspaceSourceRequestDescriptor,
  WorkspaceSourceSyncPolicy,
  WorkspaceValidateMode,
} from "../core/types.ts"

type WorkspaceSourceFamily = "fetch" | "file" | "github" | "glob" | "mcpResources"

export interface ResolvedWorkspaceSource {
  key: string
  source: WorkspaceSource
  mountPath: string
  materialize: WorkspaceMaterializeMode
  cache: false | WorkspaceCacheOptions
  sync: false | WorkspaceSourceSyncPolicy
  validate: WorkspaceValidateMode
  livePaths?: Record<string, string>
  probeKeys?: string[]
  readonly: true
  requestDescriptor?: WorkspaceSourceRequestDescriptor
  requestOnly?: boolean
}

export type WorkspaceSourceMetadata = Pick<
  ResolvedWorkspaceSource,
  "cache" | "key" | "materialize" | "mountPath" | "probeKeys" | "requestOnly" | "source" | "sync"
>

export {
  getWorkspaceSourceRequestDescriptor,
  getWorkspaceSourceRequestExecutor,
  isWorkspaceSourceRequestOnly,
  markWorkspaceSourceRequestDescriptor,
  markWorkspaceSourceRequestExecutor,
  workspaceSourceRequestDescriptorPath,
} from "./request-metadata.ts"

export function copyWorkspaceSourceMetadata(source: WorkspaceSource, target: WorkspaceSource): WorkspaceSource {
  const livePaths = getLiveWorkspaceSourcePaths(source)
  if (livePaths) markLiveWorkspaceSource(target, livePaths)

  copyWorkspaceSourceRequestMetadata(source, target)

  return target
}

export function normalizeWorkspaceSources(sources: WorkspaceDefinition["sources"]): ResolvedWorkspaceSource[] {
  if (!sources) return []

  return Object.entries(sources)
    .map(([key, source]) => normalizeWorkspaceSource(key, source))
    .sort((left, right) => right.mountPath.length - left.mountPath.length || left.key.localeCompare(right.key))
}

export function normalizeWorkspaceSource(key: string, input: WorkspaceSourceInput): ResolvedWorkspaceSource {
  const source = toWorkspaceSource(input)
  const mount = normalizeSourceMount(source)
  const cache = ownSourceOption(mount, "cache") ?? normalizeSourceCache(source) ?? false
  const sync = normalizeSourceSync(ownSourceOption(source, "sync"))
  const fileKey = fileSourceKey(source)
  const declaredMountPath = ownSourceOption(mount, "path")
  const mountPath = typeof declaredMountPath === "string" ? declaredMountPath : fileKey === undefined ? defaultSourceMountPath(key, source) : ""
  const probeKeys = ownSourceOption(source, "probeKeys")?.length ? ownSourceOption(source, "probeKeys") : fileKey === undefined ? undefined : [fileKey]
  const requestDescriptor = getWorkspaceSourceRequestDescriptor(source)
  if (requestDescriptor) assertWorkspaceSourceRequestDescriptorKey(key)
  return {
    key,
    source,
    mountPath: normalizeSafeWorkspacePath(mountPath, { allowEmpty: true }),
    materialize: ownSourceOption(mount, "materialize") || ownSourceOption(source, "materialize") || (cache ? "lazy" : sync ? "none" : "build"),
    cache,
    sync,
    validate: ownSourceOption(mount, "validate") ?? ownSourceOption(source, "validate") ?? false,
    livePaths: getLiveWorkspaceSourcePaths(source),
    ...(probeKeys ? { probeKeys } : {}),
    readonly: true,
    requestDescriptor,
    requestOnly: isWorkspaceSourceRequestOnly(source),
  }
}

export function normalizeWorkspaceSourcesMetadata(sources: WorkspaceDefinition["sources"]): WorkspaceSourceMetadata[] {
  return normalizeWorkspaceSources(sources).map(toWorkspaceSourceMetadata)
}

export function normalizeWorkspaceSourceMetadata(key: string, input: WorkspaceSourceInput): WorkspaceSourceMetadata {
  return toWorkspaceSourceMetadata(normalizeWorkspaceSource(key, input))
}

export function workspaceSourceGrantPaths(key: string, input: WorkspaceSourceInput): string[] {
  const source = normalizeWorkspaceSourceMetadata(key, input)
  const descriptorPath = safeWorkspaceSourceRequestDescriptorPath(key)
  if (source.requestOnly) {
    if (!descriptorPath) {
      throw workspaceErrorDiagnostics.WORKSPACE_C0003({ message: `[vitehub] Workspace Scope source grant "${key}" is request-only without a Source Request descriptor.` })
    }
    return [descriptorPath]
  }

  const probePaths = source.probeKeys?.map(sourcePath => joinSourcePath(source.mountPath, sourcePath)).filter(Boolean) || []
  const paths = probePaths.length ? probePaths : source.mountPath ? [source.mountPath] : []
  if (!paths.length) {
    throw workspaceErrorDiagnostics.WORKSPACE_C0004({ message: `[vitehub] Workspace Scope source grant "${key}" is root-mounted; grant explicit paths instead.` })
  }
  return descriptorPath ? [...paths, descriptorPath] : paths
}

export function sourceMountContainsPath(source: Pick<ResolvedWorkspaceSource, "mountPath">, workspacePath: string): boolean {
  return workspacePath === source.mountPath || !!source.mountPath && workspacePath.startsWith(`${source.mountPath}/`)
}

export function sourceMountIntersectsPath(source: Pick<ResolvedWorkspaceSource, "mountPath">, workspacePath: string): boolean {
  return !workspacePath || !source.mountPath || sourceMountContainsPath(source, workspacePath) || source.mountPath.startsWith(`${workspacePath}/`)
}

export function copyDefinedWorkspaceBindingOption<TKey extends "cache" | "materialize" | "mount" | "probeKeys" | "skills" | "sync" | "validate">(
  target: WorkspaceSource,
  input: Record<string, unknown>,
  key: TKey,
) {
  const value = ownSourceOption(input, key)
  if (value !== undefined) {
    Object.assign(target, { [key]: value })
  }
}

function toWorkspaceSourceMetadata(source: ResolvedWorkspaceSource): WorkspaceSourceMetadata {
  return {
    cache: source.cache,
    key: source.key,
    materialize: source.materialize,
    mountPath: source.mountPath,
    ...(source.probeKeys?.length ? { probeKeys: source.probeKeys } : {}),
    requestOnly: source.requestOnly,
    source: source.source,
    sync: source.sync,
  }
}

function safeWorkspaceSourceRequestDescriptorPath(key: string): string | undefined {
  try {
    return workspaceSourceRequestDescriptorPath(key)
  }
  catch {
    return undefined
  }
}

function joinSourcePath(mountPath: string, sourcePath: string): string {
  return [mountPath, sourcePath].filter(Boolean).join("/")
}

function normalizeSourceMount(source: WorkspaceSource) {
  const mount = ownSourceOption(source, "mount")
  if (typeof mount === "string") return { path: mount }
  return mount || {}
}

function normalizeSourceCache(source: Pick<WorkspaceSource, "cache">): false | WorkspaceCacheOptions | undefined {
  const cache = ownSourceOption(source, "cache")
  if (cache === false) return false
  if (cache) {
    const normalized: WorkspaceCacheOptions = {}
    if (Object.hasOwn(cache, "maxAge")) normalized.maxAge = cache.maxAge
    return normalized
  }
}

function normalizeSourceSync(sync: WorkspaceSource["sync"]): false | WorkspaceSourceSyncPolicy {
  if (!sync) return false
  if (sync === true) return { stale: "keep" }
  return {
    concurrency: ownSourceOption(sync, "concurrency"),
    stale: ownSourceOption(sync, "stale") || "keep",
  }
}

function asWorkspaceSource(input: WorkspaceSourceInput): WorkspaceSource {
  // SAFETY: Callers have already resolved shorthands and bindings; remaining values conform to WorkspaceSource.
  return input as WorkspaceSource
}

function invokeInferredFactory(factory: Function, input: unknown): WorkspaceSource {
  // SAFETY: inferWorkspaceSource validated the shorthand family keys before dispatching to this factory.
  return (factory as (options: unknown) => WorkspaceSource)(input)
}

function readSourceOption<TKey extends "cache" | "materialize" | "mount" | "probeKeys" | "sync" | "validate">(
  input: Record<string, unknown>,
  key: TKey,
): WorkspaceSource[TKey] | undefined {
  // SAFETY: Shorthand source configuration records carry the same runtime option shapes as WorkspaceSource.
  return ownSourceOption(input, key) as WorkspaceSource[TKey] | undefined
}

function toWorkspaceSource(input: WorkspaceSourceInput): WorkspaceSource {
  if (typeof input === "string") return createInferredWorkspaceSource("file", input)
  if (isExplicitSourceBinding(input)) {
    return applyWorkspaceBinding(toWorkspaceSource(input.source), input)
  }

  const inferred = inferWorkspaceSource(input)
  if (inferred !== input) return applyWorkspaceBinding(asWorkspaceSource(inferred), input)
  return asWorkspaceSource(input)
}

function inferWorkspaceSource(input: WorkspaceSourceInput): WorkspaceSourceInput {
  if (!isPlainRecord(input)) return input
  if (hasSourceMethods(input)) return input

  const providerFamilies: WorkspaceSourceFamily[] = []
  if (hasOwn(input, "repo")) providerFamilies.push("github")
  if (hasOwn(input, "url")) providerFamilies.push("fetch")
  if (hasOwn(input, "server")) providerFamilies.push("mcpResources")

  if (providerFamilies.length > 1) {
    throw ambiguousSourceConfiguration(providerFamilies)
  }

  if (providerFamilies[0]) {
    if (providerFamilies[0] === "github" && (hasOwn(input, "path") || hasOwn(input, "workspacePath") || hasOwn(input, "content"))) {
      throw ambiguousSourceConfiguration(["github", "file"])
    }
    return createInferredWorkspaceSource(providerFamilies[0], input)
  }

  const localFamilies: WorkspaceSourceFamily[] = []
  if (hasOwn(input, "include")) localFamilies.push("glob")
  if (hasOwn(input, "path") || hasOwn(input, "workspacePath") || hasOwn(input, "content")) localFamilies.push("file")

  if (localFamilies.length === 0) return input
  if (localFamilies.length > 1) {
    throw ambiguousSourceConfiguration(localFamilies)
  }

  const family = localFamilies[0]
  if (family) return createInferredWorkspaceSource(family, input)
  return input
}

function ambiguousSourceConfiguration(families: WorkspaceSourceFamily[]): Error {
  return workspaceErrorDiagnostics.WORKSPACE_C0005({ message: `[vitehub] Workspace source configuration is ambiguous. Matched ${families.join(", ")}. A Source helper call, for example github(...) or custom(...), makes the source kind explicit.` })
}

function createInferredWorkspaceSource(family: WorkspaceSourceFamily, original: WorkspaceSourceInput): WorkspaceSource {
  const input: WorkspaceSourceInput = family === "github" && typeof original === "object" ? { ...original } : original
  let sourcePromise: Promise<WorkspaceSource> | undefined
  const livePaths = inferredLivePaths(family, input)

  async function loadSource() {
    sourcePromise ||= loadInferredWorkspaceSource(family, input).catch((error: unknown) => {
      sourcePromise = undefined
      throw error
    })
    return await sourcePromise
  }

  const source: WorkspaceSource = {
    ...inferredSourceDefaults(family, input),
    name: family,
    fingerprint: {
      inferredSource: family,
      options: inferredSourceFingerprintOptions(family, input),
    },
    async prepare(ctx) {
      const loaded = await loadSource()
      await prepareWorkspaceSource(loaded, ctx)
      copyLivePaths(livePaths, getLiveWorkspaceSourcePaths(loaded))
    },
    async getKeys(ctx) {
      return await (await loadSource()).getKeys(ctx)
    },
    async getItem(key, ctx) {
      return await (await loadSource()).getItem(key, ctx)
    },
    async getItems(ctx) {
      const source = await loadSource()
      if (source.getItems) return await source.getItems(ctx)
      return await Promise.all((await source.getKeys(ctx)).map(async (key) => {
        const [item, metadata] = await Promise.all([
          source.getItem(key, ctx),
          source.getMeta?.(key, ctx),
        ])
        return metadata ? { ...item, metadata: { ...metadata, ...item.metadata } } : item
      }))
    },
    async getMeta(key, ctx) {
      return await (await loadSource()).getMeta?.(key, ctx)
    },
    async resolveRevision(ctx) {
      return await (await loadSource()).resolveRevision?.(ctx)
    },
    async checkAccess(ctx) {
      await (await loadSource()).checkAccess?.(ctx)
    },
  }

  markSourceOrigin(source, family, family === "github" && isPlainRecord(input) && "ref" in input && typeof input.ref === "string" ? input.ref : undefined)
  return livePaths ? markLiveWorkspaceSource(source, livePaths) : source
}

function inferredSourceFingerprintOptions(family: WorkspaceSourceFamily, input: WorkspaceSourceInput) {
  if (family === "file" && isPlainRecord(input)) {
    const options: Record<string, unknown> = input
    if (hasOwn(options, "content") && isWorkspaceBytes(options.content)) {
      return {
        ...options,
        get content() {
          const content = options.content
          return isWorkspaceBytes(content) ? { sha256: createHash("sha256").update(content).digest("hex") } : content
        },
      }
    }
  }
  if (family !== "github" || !isPlainRecord(input)) return input
  return {
    ...input,
    ignore: resolveGitHubIgnore(input.ignore),
  }
}

async function loadInferredWorkspaceSource(family: WorkspaceSourceFamily, input: WorkspaceSourceInput): Promise<WorkspaceSource> {
  if (family === "fetch") {
    const { url: urlSource } = await import("./fetch.ts")
    if (!isPlainRecord(input)) return invokeInferredFactory(urlSource, input)
    const rawWorkspacePath: unknown = Reflect.get(input, "workspacePath")
    const workspacePath = typeof rawWorkspacePath === "string" ? rawWorkspacePath : inferFetchWorkspacePath(input)
    return invokeInferredFactory(urlSource, { ...input, workspacePath })
  }
  if (family === "file") return invokeInferredFactory((await import("./file.ts")).file, input)
  if (family === "github") return invokeInferredFactory((await import("./github.ts")).github, input)
  if (family === "glob") return invokeInferredFactory((await import("./glob.ts")).glob, input)
  return invokeInferredFactory((await import("./mcp-resources.ts")).mcpResources, input)
}

function inferredSourceDefaults(family: WorkspaceSourceFamily, input: WorkspaceSourceInput): Partial<WorkspaceSource> {
  if (!isPlainRecord(input)) {
    return family === "file" && typeof input === "string" ? { key: inferredFileSourceKey(input) } : {}
  }

  if (family === "file") {
    return copySourceRuntimeOptions(input, { key: inferredFileSourceKey(input) })
  }

  if (family === "fetch") {
    const workspacePath = inferFetchWorkspacePath(input)
    const mountPath = dirname(workspacePath)
    const key = mountPath ? workspacePath.slice(mountPath.length + 1) : workspacePath
    return copySourceRuntimeOptions(input, {
      cache: readSourceOption(input, "cache") ?? false,
      materialize: readSourceOption(input, "materialize") || (readSourceOption(input, "sync") ? "none" : "lazy"),
      mount: mountPath,
      probeKeys: [key],
    })
  }

  if (family === "github") {
    return copySourceRuntimeOptions(input)
  }

  if (family === "mcpResources") {
    return copySourceRuntimeOptions(input, {
      materialize: readSourceOption(input, "materialize") || (readSourceOption(input, "sync") ? "none" : "lazy"),
    })
  }

  return copySourceRuntimeOptions(input)
}

function copySourceRuntimeOptions(input: Record<string, unknown>, defaults: Partial<WorkspaceSource> = {}): Partial<WorkspaceSource> {
  return {
    ...defaults,
    cache: readSourceOption(input, "cache") ?? defaults.cache,
    materialize: readSourceOption(input, "materialize") ?? defaults.materialize,
    mount: readSourceOption(input, "mount") ?? defaults.mount,
    probeKeys: readSourceOption(input, "probeKeys") ?? defaults.probeKeys,
    sync: readSourceOption(input, "sync") ?? defaults.sync,
    validate: readSourceOption(input, "validate") ?? defaults.validate,
  }
}

function inferredFileSourceKey(input: string | Record<string, unknown>): string {
  if (typeof input === "string") return normalizeSafeWorkspacePath(input)
  if (hasOwn(input, "workspacePath") && typeof input.workspacePath === "string") return normalizeSafeWorkspacePath(input.workspacePath)
  if (hasOwn(input, "path") && typeof input.path === "string") return normalizeSafeWorkspacePath(input.path)
  throw workspaceErrorDiagnostics.WORKSPACE_C0006({ message: "[vitehub] file requires a path or workspacePath." })
}

function inferredLivePaths(family: WorkspaceSourceFamily, input: WorkspaceSourceInput): Record<string, string> | undefined {
  if (family === "mcpResources") return {}
  if (family !== "fetch" || !isPlainRecord(input)) return undefined

  const workspacePath = inferFetchWorkspacePath(input)
  const mountPath = dirname(workspacePath)
  const key = mountPath ? workspacePath.slice(mountPath.length + 1) : workspacePath
  return { [workspacePath]: key }
}

function copyLivePaths(target: Record<string, string> | undefined, source: Record<string, string> | undefined) {
  if (!target || !source) return
  for (const key of Object.keys(target)) delete target[key]
  for (const [key, value] of Object.entries(source)) target[key] = value
}

function inferFetchWorkspacePath(input: Record<string, unknown>) {
  const responseType = input.responseType === "text" ? "text" : "json"
  const explicitPath = typeof input.path === "string" ? input.path : undefined
  if (explicitPath) return normalizeSafeWorkspacePath(explicitPath, { allowEmpty: false })

  const url = input.url instanceof URL ? input.url : new URL(String(input.url))
  if (url.search) {
    throw workspaceErrorDiagnostics.WORKSPACE_C0007({ message: "[vitehub] url() requires an explicit path when the URL includes query parameters." })
  }

  let path = normalizeSafeWorkspacePath(decodeURI(url.pathname).replace(/^\/+/, ""), { allowEmpty: false })
  if (!basename(path).includes(".")) {
    path = `${path}.${responseType === "json" ? "json" : "txt"}`
  }
  return path
}

function fileSourceKey(source: WorkspaceSource): string | undefined {
  const key = ownSourceOption(source, "key")
  return source.name === "file" && typeof key === "string" ? normalizeSafeWorkspacePath(key) : undefined
}

function inferRepositoryMount(repo: unknown) {
  return typeof repo === "string" ? repo.split("/").filter(Boolean).at(-1) : undefined
}

function defaultSourceMountPath(key: string, source: WorkspaceSource) {
  if (key && !/^\d+$/.test(key)) return key
  return inferRepositoryMount(sourceFingerprintRepo(source)) ?? key
}

function sourceFingerprintRepo(source: WorkspaceSource) {
  const fingerprint = source.fingerprint
  if (!isPlainRecord(fingerprint)) return
  if (typeof fingerprint.repo === "string") return fingerprint.repo
  const options = fingerprint.options
  if (isPlainRecord(options) && typeof options.repo === "string") return options.repo
}

function dirname(path: string) {
  const parts = path.split("/").filter(Boolean)
  parts.pop()
  return parts.join("/")
}

function basename(path: string) {
  return path.split("/").filter(Boolean).at(-1) || ""
}

function applyWorkspaceBinding(source: WorkspaceSource, input: WorkspaceSourceInput): WorkspaceSource {
  if (!isPlainRecord(input)) return source
  const next: WorkspaceSource = { ...source }
  copyWorkspaceSourceMetadata(source, next)
  copyDefinedWorkspaceBindingOption(next, input, "cache")
  copyDefinedWorkspaceBindingOption(next, input, "materialize")
  copyDefinedWorkspaceBindingOption(next, input, "mount")
  copyDefinedWorkspaceBindingOption(next, input, "probeKeys")
  copyDefinedWorkspaceBindingOption(next, input, "skills")
  copyDefinedWorkspaceBindingOption(next, input, "sync")
  copyDefinedWorkspaceBindingOption(next, input, "validate")
  return next
}

function isExplicitSourceBinding(input: WorkspaceSourceInput): input is WorkspaceSourceInput & { source: WorkspaceSourceInput } {
  return isPlainRecord(input) && hasOwn(input, "source")
}

function hasSourceMethods(input: Record<string, unknown>) {
  return typeof input.getKeys === "function" && typeof input.getItem === "function"
}

function hasOwn(input: Record<string, unknown>, key: string) {
  return Object.prototype.hasOwnProperty.call(input, key)
}
