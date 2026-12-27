import { posix } from "node:path"

import { workspaceError } from "../core/errors.ts"

import type { WorkspaceDiff, WorkspaceEntry, WorkspaceSearchQuery } from "../core/types.ts"

export function isMissingWorkspacePathError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("Workspace path does not exist:")
}

interface SessionScope {
  roots: Set<string>
  parents: Set<string>
}

export function createSessionScope(paths: string[] | undefined): SessionScope | undefined {
  if (!paths || paths.includes("")) return undefined
  const roots = new Set(paths)
  const parents = new Set<string>()
  for (const root of roots) {
    for (let end = root.lastIndexOf("/"); end > 0; end = root.lastIndexOf("/", end - 1)) {
      const parent = root.slice(0, end)
      if (parents.has(parent)) break
      parents.add(parent)
    }
  }
  return { roots, parents }
}

export function pathInSessionScope(path: string, scope: SessionScope | undefined): boolean {
  if (!scope || scope.roots.has(path)) return true
  for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
    if (scope.roots.has(path.slice(0, end))) return true
  }
  return false
}

export function pathIntersectsSessionScope(path: string, scope: SessionScope | undefined): boolean {
  return !scope || scope.parents.has(path) || pathInSessionScope(path, scope)
}

export function assertPathInSessionScope(path: string, paths: SessionScope | undefined, options: { masked?: boolean, mkdir?: boolean } = {}) {
  const valid = options.mkdir
    ? pathIntersectsSessionScope(path, paths)
    : pathInSessionScope(path, paths)
  if (!valid) {
    throw workspaceError(options.masked
      ? `[vitehub] Workspace file does not exist: ${path}.`
      : `[vitehub] Workspace session path ${path} is outside the session scope.`)
  }
  return path
}

export function assertDiffInsideSessionPaths(diff: WorkspaceDiff, paths: SessionScope | undefined) {
  if (!paths) return
  const entry = diff.entries.find(entry => !diffEntryInSessionScope(entry, paths))
  if (entry) throw workspaceError(`[vitehub] Workspace session path ${entry.path} is outside the session scope.`)
}

export function filterSessionEntries(entries: WorkspaceEntry[], paths: SessionScope | undefined): WorkspaceEntry[] {
  if (!paths) return entries
  return entries.filter(entry => pathIntersectsSessionScope(entry.path, paths))
}

export function filterSessionDiff(diff: WorkspaceDiff, paths: SessionScope | undefined): WorkspaceDiff {
  if (!paths) return diff
  return {
    ...diff,
    entries: diff.entries.filter(entry => diffEntryInSessionScope(entry, paths)),
  }
}

function diffEntryInSessionScope(entry: WorkspaceDiff["entries"][number], paths: SessionScope | undefined): boolean {
  if (pathInSessionScope(entry.path, paths)) return true
  return entry.after?.type === "directory" && pathIntersectsSessionScope(entry.path, paths)
}

export function scopedSearchQuery(
  query: WorkspaceSearchQuery,
  paths: SessionScope | undefined,
  normalizePath: (path: string) => string,
): WorkspaceSearchQuery | undefined {
  if (!paths) return query
  const requested = query.paths?.length ? query.paths : [query.cwd || ""]
  const scoped = new Set<string>()

  for (const rawPath of requested) {
    const path = normalizePath(rawPath)
    for (const scope of paths.roots) {
      if (!path || scope === path || scope.startsWith(`${path}/`)) scoped.add(scope)
      else if (path.startsWith(`${scope}/`)) scoped.add(path)
    }
  }

  if (!scoped.size) return undefined
  return { ...query, cwd: undefined, paths: [...scoped].sort((left, right) => left.localeCompare(right)) }
}

function hostParentPath(path: string) {
  const parent = posix.dirname(path)
  return parent === "." ? "" : parent
}

export function leafDirectories(entries: readonly WorkspaceEntry[]) {
  const directories = new Set(entries.map(entry => entry.type === "directory" ? entry.path : hostParentPath(entry.path)))
  const parents = new Set<string>()
  for (const path of directories) {
    for (let parent = path; parent && !parents.has(hostParentPath(parent)); parent = hostParentPath(parent)) parents.add(hostParentPath(parent))
  }
  return [...directories].filter(path => !parents.has(path))
}
