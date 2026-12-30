import { isWorkspaceError, workspaceError } from "../core/errors.ts"
import { compareWorkspacePaths, decodeFile, createWorkspaceExclusionMatcher, normalizeSafeWorkspacePath, normalizeWorkspacePath, pathInWorkspaceRoots, sha256 } from "../core/path.ts"
import { createWorkspaceGlobMatcher } from "../core/glob.ts"
import { searchText } from "../core/search.ts"

import type {
  GlobOptions,
  ListOptions,
  WorkspaceAssets,
  WorkspaceContent,
  WorkspaceEntry,
  WorkspaceSearchQuery,
  WorkspaceStat,
} from "../core/types.ts"

interface WorkspaceAssetFile {
  load: () => Promise<WorkspaceContent>
  mediaType?: string
  metadata?: Record<string, unknown>
}

type WorkspaceAssetFiles<TKey extends string = string> = Record<TKey, WorkspaceAssetFile>

function createMissingPathError(path: string) {
  return workspaceError(`[vitehub] Workspace file does not exist: ${path}.`)
}

function createPathMap<TKey extends string>(files: WorkspaceAssetFiles<TKey>) {
  const map = new Map<string, WorkspaceAssetFile>()

  for (const path of Object.keys(files) as TKey[]) {
    map.set(normalizeSafeWorkspacePath(path), files[path])
  }

  return map
}

function createDirectorySet(paths: string[]) {
  const directories = new Set<string>()

  for (const path of paths) {
    const segments = normalizeWorkspacePath(path).split("/").filter(Boolean)
    for (let index = 1; index < segments.length; index++) {
      directories.add(segments.slice(0, index).join("/"))
    }
  }

  return directories
}

function contentSize(content: WorkspaceContent) {
  return typeof content === "string" ? new TextEncoder().encode(content).byteLength : content.byteLength
}

function normalizeAssetPath(path = "") {
  return normalizeSafeWorkspacePath(path, { allowEmpty: true })
}

function isNestedUnder(path: string, prefix: string) {
  return !prefix || path.startsWith(`${prefix}/`)
}

export function createWorkspaceAssets<TKey extends string = string>(files: WorkspaceAssetFiles<TKey>): WorkspaceAssets<TKey> {
  const pathMap = createPathMap(files)
  const paths = [...pathMap.keys()].sort(compareWorkspacePaths)
  const directorySet = createDirectorySet(paths)
  const contentCache = new Map<string, Promise<WorkspaceContent>>()
  const statCache = new Map<string, Promise<WorkspaceStat>>()

  async function readContent(path: string) {
    const entry = pathMap.get(path)
    if (!entry) throw createMissingPathError(path)
    const cached = contentCache.get(path)
    if (cached) return await cached

    const next = entry.load()
    contentCache.set(path, next)
    return await next
  }

  async function statFile(path: string): Promise<WorkspaceStat> {
    let stat = statCache.get(path)
    if (!stat) {
      const entry = pathMap.get(path)
      if (!entry) throw createMissingPathError(path)
      stat = readContent(path).then(async content => ({
        digest: await sha256(content),
        mediaType: entry.mediaType,
        metadata: entry.metadata,
        path,
        size: contentSize(content),
        type: "file" as const,
      }))
      statCache.set(path, stat)
    }
    return structuredClone(await stat)
  }

  function assetType(path: string): WorkspaceStat["type"] | undefined {
    if (pathMap.has(path)) return "file"
    if (!path || directorySet.has(path)) return "directory"
  }

  function createDirectoryEntry(path: string): WorkspaceEntry {
    return { path, type: "directory" }
  }

  async function listEntries(prefix = "", options: ListOptions = {}) {
    const normalizedPrefix = normalizeAssetPath(prefix)
    const isExcluded = createWorkspaceExclusionMatcher(options.exclude)
    const result = new Map<string, WorkspaceEntry>()

    for (const directory of directorySet) {
      if (directory === normalizedPrefix) continue
      if (isExcluded(directory)) continue
      if (normalizedPrefix && !isNestedUnder(directory, normalizedPrefix)) continue
      if (!options.recursive && normalizeWorkspacePath(directory.slice(normalizedPrefix.length)).replace(/^\//, "").includes("/")) continue
      result.set(directory, createDirectoryEntry(directory))
    }

    for (const path of paths) {
      if (path === normalizedPrefix) continue
      if (isExcluded(path)) continue
      if (normalizedPrefix && !isNestedUnder(path, normalizedPrefix)) continue
      if (!options.recursive && normalizeWorkspacePath(path.slice(normalizedPrefix.length)).replace(/^\//, "").includes("/")) continue
      result.set(path, await statFile(path))
    }

    return [...result.values()].sort((left, right) => left.path.localeCompare(right.path))
  }

  return {
    async readFile(path, options) {
      const content = await readContent(normalizeAssetPath(path))
      const binary = options?.encoding === "binary" && typeof content !== "string"
      return decodeFile(binary ? new Uint8Array(content) : content, options)
    },
    async stat(path) {
      const normalized = normalizeAssetPath(path)
      const type = assetType(normalized)
      if (!type) throw createMissingPathError(normalized)
      return type === "file" ? await statFile(normalized) : createDirectoryEntry(normalized)
    },
    async exists(path) {
      try {
        return assetType(normalizeAssetPath(path)) !== undefined
      }
      catch (error) {
        if (isWorkspaceError(error)) return false
        throw error
      }
    },
    list: listEntries,
    async glob(pattern, options: GlobOptions = {}) {
      const { cwd, matches } = createWorkspaceGlobMatcher(pattern, options)
      normalizeAssetPath(cwd)
      const entries: WorkspaceEntry[] = []
      for (const path of paths) {
        if (matches(path)) entries.push(await statFile(path))
      }
      return entries
    },
    async search(query: WorkspaceSearchQuery) {
      if (query.cwd && !query.paths?.length) query = { ...query, paths: [query.cwd] }
      const result = []
      const limit = query.limit ?? 100
      const selected = query.paths?.map(path => normalizeWorkspacePath(path))
      const roots = selected && selected.length > 1 && !selected.includes("") ? new Set(selected) : undefined
      const single = selected?.length === 1 ? selected[0] : undefined
      for (const path of paths) {
        if (result.length >= limit) break
        if (single && path !== single && !isNestedUnder(path, single)) continue
        if (roots && !pathInWorkspaceRoots(path, roots)) continue
        const content = await readContent(path)
        const text = typeof content === "string" ? content : new TextDecoder().decode(content)
        result.push(...searchText(path, text, { ...query, limit: limit - result.length }))
      }
      return result.slice(0, limit)
    },
  }
}
