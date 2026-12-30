import { noExecutionAuthority } from "@vite-hub/runtime"
import { workspaceError } from "../core/errors.ts"
import { createWorkspaceGlobMatcher } from "../core/glob.ts"
import { decodeFile, normalizeSafeWorkspacePath, readStoredFile } from "../core/path.ts"
import { searchText } from "../core/search.ts"
import { createMemoryWorkspaceStore } from "../storage/memory.ts"
import { assertDiffInsideSessionPaths, assertPathInSessionScope, createSessionScope, filterSessionDiff, filterSessionEntries, pathInSessionScope, scopedSearchQuery } from "./scope.ts"

import type { ExecOptions, ExecResult, MkdirOptions, ReadFileOptions, ReadFileResult, Workspace, WorkspaceSearchHit, WorkspaceSession, WorkspaceSessionOptions } from "../core/types.ts"

function unsupportedExec(): never {
  throw workspaceError("[vitehub] Workspace exec requires a Sandbox session host. Pass the active Sandbox session to workspace.startSession({ host }).")
}

function normalizeSessionPaths(options?: WorkspaceSessionOptions): string[] | undefined {
  const paths = [...new Set((options?.paths || []).map(path => normalizeSafeWorkspacePath(path, { allowEmpty: true, allowReserved: true })))]
  if (!paths.length || paths.includes("")) return undefined
  return paths.sort((left, right) => left.length - right.length || left.localeCompare(right))
}

function normalizeSessionPath(path = "", options: { allowEmpty?: boolean } = {}) {
  const normalized = path.replace(/\\/g, "/")
  return normalizeSafeWorkspacePath(normalized === "." ? "" : normalized, { allowEmpty: options.allowEmpty, allowReserved: true })
}

export async function createBasicWorkspaceSession(workspace: Workspace, options?: WorkspaceSessionOptions): Promise<WorkspaceSession> {
  const writeBackDisabled = options?.writeBack === false
  const sessionPaths = createSessionScope(normalizeSessionPaths(options))
  const overlay = createMemoryWorkspaceStore()
  const initialEntries = filterSessionEntries(await workspace.list("", { recursive: true }), sessionPaths)
  for (const entry of initialEntries.filter(entry => entry.type === "directory"))
    await overlay.mkdir(entry.path, { recursive: true })
  for (const entry of initialEntries.filter(entry => entry.type === "file")) {
    await overlay.writeFile(entry.path, {
      content: await readStoredFile(workspace, entry.path),
      mediaType: entry.mediaType,
      metadata: entry.metadata,
      path: entry.path,
    })
  }
  await overlay.snapshot({ name: "session-baseline" })

  return {
    executionAuthority: noExecutionAuthority,
    async readFile<TOptions extends ReadFileOptions | undefined = undefined>(path: string, readOptions?: TOptions): Promise<ReadFileResult<TOptions>> {
      const target = assertPathInSessionScope(normalizeSessionPath(path), sessionPaths, { masked: true })
      const file = await overlay.readFile(target)
      if (!file) throw workspaceError(`[vitehub] Workspace file does not exist: ${path}.`)
      return decodeFile(file.content, readOptions)
    },
    async writeFile(path, content, writeOptions) {
      const target = assertPathInSessionScope(normalizeSessionPath(path), sessionPaths)
      await overlay.writeFile(target, { content, path: target, ...writeOptions })
    },
    async mkdir(path, mkdirOptions?: MkdirOptions) {
      await overlay.mkdir(assertPathInSessionScope(normalizeSessionPath(path, { allowEmpty: true }), sessionPaths, { mkdir: true }), mkdirOptions)
    },
    async rm(path, rmOptions) {
      await overlay.rm(assertPathInSessionScope(normalizeSessionPath(path), sessionPaths), rmOptions)
    },
    async list(path = "", listOptions = {}) {
      return filterSessionEntries(await overlay.list(normalizeSessionPath(path, { allowEmpty: true }), listOptions), sessionPaths)
    },
    async glob(pattern, globOptions) {
      const patterns = Array.isArray(pattern) ? pattern : [pattern]
      const cwd = normalizeSessionPath(globOptions?.cwd || "", { allowEmpty: true })
      const offset = cwd ? cwd.length + 1 : 0
      const matchers = patterns.map(item => createWorkspaceGlobMatcher(item))
      return filterSessionEntries(await overlay.list(cwd, { recursive: true }), sessionPaths)
        .filter((entry) => {
          if (entry.type !== "file") return false
          const relative = entry.path.slice(offset)
          return matchers.some(matcher => matcher.matches(relative))
        })
    },
    async search(query) {
      const scoped = scopedSearchQuery(query, sessionPaths, path => normalizeSessionPath(path, { allowEmpty: true }))
      if (!scoped) return []
      const roots = createSessionScope((scoped.paths?.length ? scoped.paths : [scoped.cwd || ""]).map(path => normalizeSessionPath(path, { allowEmpty: true })))
      const hits: WorkspaceSearchHit[] = []
      const limit = scoped.limit ?? 100
      for (const entry of filterSessionEntries(await overlay.list("", { recursive: true }), sessionPaths).filter(entry => entry.type === "file")) {
        if (!pathInSessionScope(entry.path, roots)) continue
        const file = await overlay.readFile(entry.path)
        if (!file) continue
        hits.push(...searchText(entry.path, decodeFile(file.content), { ...scoped, limit: limit - hits.length }))
        if (hits.length >= limit) break
      }
      return hits
    },
    async diff() {
      if (writeBackDisabled) {
        throw workspaceError("[vitehub] Workspace Session diff is unavailable when writeBack is false.")
      }
      return filterSessionDiff(await overlay.diff(), sessionPaths)
    },
    async commit(commitOptions) {
      if (writeBackDisabled) {
        throw workspaceError("[vitehub] Workspace Session commit is unavailable when writeBack is false.")
      }
      const diff = await overlay.diff()
      assertDiffInsideSessionPaths(diff, sessionPaths)
      assertDiffInsideSessionPaths(await workspace.diff(), sessionPaths)
      for (const entry of [...diff.entries].sort((left, right) => right.path.length - left.path.length)) {
        if (entry.type === "removed") await workspace.rm(entry.path, { force: true, recursive: true })
      }
      for (const entry of diff.entries) {
        if (!entry.after) continue
        if (entry.after.type === "directory") {
          if (entry.before?.type === "file") await workspace.rm(entry.path, { force: true })
          await workspace.mkdir(entry.path, { recursive: true })
          continue
        }
        if (entry.before?.type === "directory") await workspace.rm(entry.path, { force: true, recursive: true })
        const file = await overlay.readFile(entry.path)
        if (file) await workspace.writeFile(entry.path, file.content, { mediaType: file.mediaType, metadata: file.metadata })
      }
      await workspace.snapshot({ name: commitOptions?.message || "session-commit" })
      await overlay.snapshot({ name: commitOptions?.message || "session-commit" })
    },
    async exec(_command: string, _args: string[] = [], _options?: ExecOptions): Promise<ExecResult> {
      unsupportedExec()
    },
    async close() {},
  }
}
