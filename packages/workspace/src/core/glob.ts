/**
 * Glob matching for Workspace paths. `createWorkspaceGlobMatcher` returns `cwd`, a `matches`
 * test for full Workspace paths, and `root`: the deepest folder below `cwd` that every pattern
 * names before its first wildcard, so a Store can walk `root` and get the files a walk of `cwd`
 * would match. `root` stays `cwd` for a negated pattern, for `.` and `..`, and for a reserved
 * folder. The last name of a pattern is never part of `root`, because it can be a file, and
 * `docs/**` also matches a file named `docs`. `root` is built from pattern text only: a Store
 * whose listing follows links or ignores case checks the folder names itself.
 */
import { GLOBSTAR, minimatch, Minimatch } from "minimatch"

import { normalizeSafeWorkspacePath, normalizeWorkspacePath } from "./path.ts"
import type { GlobOptions } from "./types.ts"

export function createMatchesAny(patterns?: string | readonly string[]): (path: string) => boolean {
  if (!patterns) return () => true
  const list = Array.isArray(patterns) ? patterns : [patterns]
  const matchers = list.map(pattern => new Minimatch(normalizeWorkspacePath(pattern), { dot: true }))
  return (path: string) => {
    const normalizedPath = normalizeWorkspacePath(path)
    return matchers.some(matcher => matcher.match(normalizedPath))
  }
}

export function matchesAny(path: string, patterns?: string | readonly string[]): boolean {
  if (!patterns) return true
  const list = Array.isArray(patterns) ? patterns : [patterns]
  const normalizedPath = normalizeWorkspacePath(path)
  return list.some(pattern => minimatch(normalizedPath, normalizeWorkspacePath(pattern), { dot: true }))
}

export function createWorkspaceGlobMatcher(pattern: string | string[], options: GlobOptions = {}) {
  const requestedCwd = options.cwd === "." ? "" : options.cwd
  let cwd: string
  try {
    cwd = normalizeSafeWorkspacePath(requestedCwd, { allowEmpty: true })
  }
  catch (error) {
    const reservedCwd = normalizeSafeWorkspacePath(requestedCwd, { allowEmpty: true, allowReserved: true })
    if (reservedCwd !== ".vitehub/sources") throw error
    cwd = reservedCwd
  }
  const prefix = cwd ? `${cwd}/` : ""
  const matchers = pattern
    ? (Array.isArray(pattern) ? pattern : [pattern]).map(value => new Minimatch(normalizeWorkspacePath(value), { dot: true }))
    : undefined
  let root: string
  try {
    root = normalizeSafeWorkspacePath([...cwd ? [cwd] : [], ...matchers ? sharedFolderNames(matchers) : []].join("/"), { allowEmpty: true })
  }
  catch {
    root = cwd
  }
  const rootPrefix = root ? `${root}/` : ""
  return {
    cwd,
    root,
    matches(path: string): boolean {
      if (!path.startsWith(rootPrefix)) return false
      const relative = normalizeWorkspacePath(path.slice(prefix.length))
      return !matchers || matchers.some(matcher => matcher.match(relative))
    },
  }
}

function sharedFolderNames(matchers: Minimatch[]): string[] {
  let shared: string[] | undefined
  for (const matcher of matchers) {
    if (matcher.negate) return []
    for (const parts of matcher.set) {
      const names: string[] = []
      for (const part of parts) {
        if (typeof part !== "string" || part === "" || part === "." || part === "..") break
        names.push(part)
      }
      if (parts.slice(names.length).every(part => part === GLOBSTAR)) names.pop()
      const previous = shared
      shared = previous ? names.slice(0, names.findIndex((name, index) => name !== previous[index]) >>> 0) : names
    }
  }
  return shared ?? []
}
