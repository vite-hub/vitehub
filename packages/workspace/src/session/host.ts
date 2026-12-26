import { randomUUID } from "node:crypto"
import { posix } from "node:path"
import { normalizeExecutionAuthority } from "@vite-hub/runtime"

import { workspaceConflict, workspaceError } from "../core/errors.ts"
import { contentToBytes, decodeFile, isExcludedWorkspacePath, normalizeSafeWorkspacePath, normalizeWorkspacePath, sha256 } from "../core/path.ts"
import { createWorkspaceGlobMatcher } from "../core/glob.ts"
import { createSnapshotFromEntries, diffSnapshots } from "../storage/utils.ts"
import { assertDiffInsideSessionPaths, assertPathInSessionScope, filterSessionDiff, isMissingWorkspacePathError, leafDirectories, pathIntersectsSessionScope, scopedSearchQuery } from "./scope.ts"
import { createPeriodicWorkspaceProgress, withWorkspaceProgress, type WorkspaceProgressReporter } from "./progress.ts"
import { createTarGz, type TarEntry } from "./tar.ts"
import { resolveWorkspaceRevisionMaterializer } from "../storage/materialization.ts"

import type { WorkspaceRevisionMaterialization } from "../storage/materialization.ts"

import type {
  ListOptions,
  ReadFileOptions,
  ReadFileResult,
  RmOptions,
  Workspace,
  WorkspaceContent,
  WorkspaceDiff,
  WorkspaceEntry,
  WorkspaceFile,
  WorkspaceSearchHit,
  WorkspaceSession,
  WorkspaceSessionHost,
  WorkspaceSessionHostFileEntry,
  WorkspaceSessionOptions,
  WorkspaceSnapshot,
  WorkspaceSessionWriteFileOptions,
} from "../core/types.ts"
import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"

const publicationQueues = new WeakMap<object, Promise<void>>()
const defaultHostInspectionConcurrency = 16
const hostInspectionLimiters = new WeakMap<object, ReturnType<typeof createHostLimiter>>()
const hostMaterializationLimiters = new WeakMap<object, ReturnType<typeof createHostLimiter>>()

function resolveHostInspectionConcurrency(host: WorkspaceSessionHost): number {
  const concurrency = host.inspectionConcurrency ?? defaultHostInspectionConcurrency
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw workspaceError("[vitehub] Workspace host inspectionConcurrency must be a positive integer.")
  }
  return concurrency
}

function resolveHostMaterializationConcurrency(host: WorkspaceSessionHost): number {
  const concurrency = host.materializationConcurrency ?? 1
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw workspaceError("[vitehub] Workspace host materializationConcurrency must be a positive integer.")
  }
  return concurrency
}

async function mapHostMaterialization<T>(
  host: WorkspaceSessionHost,
  values: readonly T[],
  visit: (value: T) => Promise<void>,
  signal?: AbortSignal,
) {
  const concurrency = resolveHostMaterializationConcurrency(host)
  let limit = hostMaterializationLimiters.get(host)
  if (!limit) {
    limit = createHostLimiter(concurrency)
    hostMaterializationLimiters.set(host, limit)
  }
  let next = 0
  let failed = false
  let failure: unknown
  const workers = Array.from({ length: Math.min(values.length, concurrency) }, async () => {
    while (!failed) {
      signal?.throwIfAborted()
      const index = next++
      if (index >= values.length) return
      try {
        await limit(async () => {
          if (failed) return
          signal?.throwIfAborted()
          try {
            await visit(values[index]!)
          }
          catch (error) {
            if (!failed) failure = error
            failed = true
          }
        }, signal)
      }
      catch (error) {
        if (!failed) failure = error
        failed = true
      }
    }
  })
  await Promise.allSettled(workers)
  if (failed) throw failure
  signal?.throwIfAborted()
}

function resolveHostInspectionLimiter(host: WorkspaceSessionHost) {
  const existing = hostInspectionLimiters.get(host)
  if (existing) return existing
  const limit = createHostLimiter(resolveHostInspectionConcurrency(host))
  hostInspectionLimiters.set(host, limit)
  return limit
}

function createHostLimiter(concurrency: number) {
  let active = 0
  const queued: Array<{ grant: () => void }> = []
  const run = async <T>(inspect: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    signal?.throwIfAborted()
    if (active < concurrency) active++
    else {
      await new Promise<void>((resolve, reject) => {
        const entry = {
          grant: () => {
            signal?.removeEventListener("abort", abort)
            active++
            resolve()
          },
        }
        const abort = () => {
          const index = queued.indexOf(entry)
          if (index < 0) return
          queued.splice(index, 1)
          reject(signal?.reason)
        }
        signal?.addEventListener("abort", abort, { once: true })
        queued.push(entry)
        if (signal?.aborted) abort()
      })
    }
    try {
      return await inspect()
    }
    finally {
      active--
      queued.shift()?.grant()
    }
  }
  return run
}

function inspectHost<T>(
  host: WorkspaceSessionHost,
  inspect: () => Promise<T>,
  signal?: AbortSignal,
  batch?: { assertActive: () => void, fail: (error: unknown) => void },
): Promise<T> {
  return resolveHostInspectionLimiter(host)(async () => {
    batch?.assertActive()
    try {
      return await inspect()
    }
    catch (error) {
      batch?.fail(error)
      throw error
    }
  }, signal)
}

async function mapHostInspections<T, U>(
  host: WorkspaceSessionHost,
  values: readonly T[],
  visit: (value: T, batch: { assertActive: () => void, fail: (error: unknown) => void }) => Promise<U>,
  _signal?: AbortSignal,
) {
  const results: U[] = []
  let next = 0
  let failed = false
  let failure: unknown
  const assertActive = () => {
    if (failed) throw failure
  }
  const fail = (error: unknown) => {
    if (!failed) failure = error
    failed = true
  }
  const batch = { assertActive, fail }
  const workers = Array.from(
    { length: Math.min(values.length, resolveHostInspectionConcurrency(host)) },
    async () => {
      while (!failed) {
        const index = next++
        if (index >= values.length) return
        try {
          results[index] = await visit(values[index]!, batch)
        }
        catch (error) {
          fail(error)
        }
      }
    },
  )
  await Promise.all(workers)
  if (failed) throw failure
  return results
}

async function waitForOperation<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted()
  if (!signal) return await operation
  return await new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    void operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

async function withWorkspacePublication<T>(key: object, signal: AbortSignal | undefined, publish: () => Promise<T>): Promise<T> {
  const previous = publicationQueues.get(key) || Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => { release = resolve })
  publicationQueues.set(key, current)
  try {
    await waitForOperation(previous, signal)
  }
  catch (error) {
    void previous.finally(release)
    throw error
  }
  try {
    return await publish()
  }
  finally {
    release()
    if (publicationQueues.get(key) === current) publicationQueues.delete(key)
  }
}

function normalizeTarget(target = "/workspace") {
  const normalized = posix.resolve("/", target.replace(/\\/g, "/"))
  if (normalized === "/") throw workspaceError("[vitehub] Workspace session target cannot be the host root.")
  return normalized
}

function normalizeSearchRoot(path: string) {
  const normalized = posix.normalize(path.replace(/\\/g, "/"))
  return normalized === "." ? "" : normalizeSafeWorkspacePath(normalized, { allowEmpty: true })
}

function normalizeReadableSessionPath(path: string) {
  const normalized = normalizeSafeWorkspacePath(path, { allowReserved: true })
  if (/^\.vitehub\/sources\/[^/]+\.json$/.test(normalized)) return normalized
  return normalizeSafeWorkspacePath(path)
}

function toHostPath(root: string, path = "") {
  const normalized = normalizeSafeWorkspacePath(path, { allowEmpty: true, allowReserved: true })
  return normalized ? posix.join(root, normalized) : root
}

function toHostCwd(root: string, cwd: string | undefined) {
  if (cwd === undefined) return root
  if (!posix.isAbsolute(cwd)) return toHostPath(root, cwd)
  const normalized = posix.normalize(cwd)
  if (normalized === root || normalized.startsWith(`${root}/`)) return normalized
  if (normalized === "/workspace" || normalized.startsWith("/workspace/"))
    return toHostPath(root, normalized === "/workspace" ? "" : normalized.slice("/workspace/".length))
  throw workspaceError(`[vitehub] Workspace exec cwd must stay inside ${root}: ${cwd}.`)
}

function fromHostPath(root: string, path: string) {
  const normalizedRoot = root.replace(/\/+$/, "")
  const normalizedPath = posix.resolve(root, path).replace(/\/+$/, "")
  if (normalizedPath === normalizedRoot) return ""
  if (!normalizedPath.startsWith(`${normalizedRoot}/`)) {
    throw workspaceError(`[vitehub] Workspace host returned a path outside ${root}: ${path}.`)
  }
  return normalizeSafeWorkspacePath(normalizedPath.slice(normalizedRoot.length + 1), { allowReserved: true })
}

function isGitSymlinkEntry(entry: WorkspaceEntry): boolean {
  return entry.metadata?.gitMode === "120000"
}

function hasSymlinkParent(path: string, symlinks: Set<string>) {
  let parent = posix.dirname(path)
  while (parent && parent !== "." && parent !== "/") {
    if (symlinks.has(parent)) return true
    parent = posix.dirname(parent)
  }
  return false
}

function isSafeHostSymlink(root: string, path: string, target: string) {
  if (posix.isAbsolute(target)) return false
  const resolved = posix.resolve(posix.dirname(toHostPath(root, path)), target)
  return resolved === root || resolved.startsWith(`${root}/`)
}

async function isHostPath(host: WorkspaceSessionHost, path: string, flag: "-d" | "-L", abortSignal?: AbortSignal) {
  abortSignal?.throwIfAborted()
  return (await inspectHost(host, async () => await host.exec("test", [flag, path], { signal: abortSignal }), abortSignal)).code === 0
}

async function assertHostWorkspaceRoot(host: WorkspaceSessionHost, root: string, abortSignal?: AbortSignal) {
  if (await isHostPath(host, root, "-L", abortSignal) || !await isHostPath(host, root, "-d", abortSignal))
    throw workspaceError(`[vitehub] Workspace host root must be a directory: ${root}.`)
}

async function ensureHostWorkspaceRoot(host: WorkspaceSessionHost, root: string, abortSignal?: AbortSignal) {
  const symlink = await isHostPath(host, root, "-L", abortSignal)
  const directory = !symlink && await isHostPath(host, root, "-d", abortSignal)
  if (directory) return false
  if (symlink || await inspectHost(host, async () => await host.fs.exists(root, { signal: abortSignal }), abortSignal))
    await host.fs.rm(root, { recursive: false, signal: abortSignal })
  await host.fs.mkdir(root, { recursive: true, signal: abortSignal })
  await assertHostWorkspaceRoot(host, root, abortSignal)
  return true
}

async function removeHostSymlinkAncestors(host: WorkspaceSessionHost, root: string, path: string, abortSignal?: AbortSignal) {
  let ancestor = root
  for (const component of fromHostPath(root, path).split("/").slice(0, -1)) {
    ancestor = posix.join(ancestor, component)
    abortSignal?.throwIfAborted()
    if (!await isHostPath(host, ancestor, "-L", abortSignal)) continue
    await host.fs.rm(ancestor, { recursive: false, signal: abortSignal })
    if (await isHostPath(host, ancestor, "-L", abortSignal))
      throw workspaceError(`[vitehub] Failed to remove Workspace symlink ancestor: ${ancestor}.`)
    return
  }
}

async function removeHostPath(host: WorkspaceSessionHost, root: string, path: string, recursive: boolean, abortSignal?: AbortSignal) {
  abortSignal?.throwIfAborted()
  await removeHostSymlinkAncestors(host, root, path, abortSignal)
  await host.fs.rm(path, { recursive: await isHostPath(host, path, "-L", abortSignal) ? false : recursive, signal: abortSignal })
}

async function assertNoHostSymlinkParent(host: WorkspaceSessionHost, root: string, target: string, abortSignal?: AbortSignal) {
  const path = fromHostPath(root, target)
  const links = await listHostEntries(host, root, { recursive: true, include: isGitSymlinkEntry, signal: abortSignal })
  const symlinks = new Set(links.map(entry => entry.path))
  if (hasSymlinkParent(path, symlinks))
    throw workspaceError(`[vitehub] Workspace host path crosses a symlink parent: ${path}.`)
}

function toWorkspaceEntry(root: string, entry: WorkspaceSessionHostFileEntry): WorkspaceEntry {
  return {
    metadata: entry.type === "symlink"
      ? { gitMode: "120000" }
      : entry.type === "file" && entry.executable
        ? { gitMode: "100755" }
        : undefined,
    path: fromHostPath(root, entry.path),
    size: entry.size,
    type: entry.type === "directory" ? "directory" : "file",
  }
}

async function ensureHostParent(host: WorkspaceSessionHost, path: string, abortSignal?: AbortSignal) {
  const parent = posix.dirname(path)
  if (parent && parent !== "." && parent !== "/")
    await host.fs.mkdir(parent, { recursive: true, signal: abortSignal })
}

async function readHostSymlinkTarget(host: WorkspaceSessionHost, root: string, path: string, abortSignal?: AbortSignal, batch?: { assertActive: () => void, fail: (error: unknown) => void }): Promise<string> {
  return await inspectHost(host, async () => {
    const result = await host.exec("readlink", [fromHostPath(root, path)], { cwd: root, signal: abortSignal })
    if (result.code !== 0)
      throw workspaceError(`[vitehub] Failed to read workspace symlink: ${path}.`, {
        cause: workspaceErrorDiagnostics.WORKSPACE_R0044({ message: result.stderr || "readlink failed" }),
      })
    return result.stdout.replace(/\n$/, "")
  }, abortSignal, batch)
}

async function writeHostSymlink(host: WorkspaceSessionHost, root: string, path: string, target: string, abortSignal?: AbortSignal) {
  await removeHostPath(host, root, path, false, abortSignal)
  const result = await host.exec("ln", ["-s", target, fromHostPath(root, path)], { cwd: root, signal: abortSignal })
  if (result.code !== 0)
    throw workspaceError(`[vitehub] Failed to create workspace symlink: ${path}. ${result.stderr || "ln failed"}`)
}

async function readHostFile(host: WorkspaceSessionHost, root: string, path: string, abortSignal?: AbortSignal): Promise<WorkspaceFile | undefined> {
  await assertHostWorkspaceRoot(host, root, abortSignal)
  if (!await inspectHost(host, async () => await host.fs.exists(path, { signal: abortSignal }), abortSignal)) return undefined
  const content = await inspectHost(host, async () => await host.fs.readFile(path, { signal: abortSignal }), abortSignal)
  return content ? { content, path: fromHostPath(root, path) } : undefined
}

function gitMetadataRoot(path: string) {
  const parts = path.split("/")
  const index = parts.findIndex(part => part.toLowerCase() === ".git")
  return index === -1 ? undefined : parts.slice(0, index + 1).join("/")
}

async function removeHostGitMetadata(host: WorkspaceSessionHost, root: string, signal?: AbortSignal): Promise<void> {
  const directories = [""]
  for (let index = 0; index < directories.length; index++) {
    signal?.throwIfAborted()
    const directory = directories[index]!
    for (const entry of await inspectHost(host, async () => await host.fs.list(toHostPath(root, directory), { signal }), signal)) {
      const path = fromHostPath(root, entry.path)
      const gitRoot = gitMetadataRoot(path)
      if (gitRoot) {
        await removeHostPath(host, root, toHostPath(root, gitRoot), true, signal)
      }
      else if (entry.type === "directory") {
        directories.push(path)
      }
    }
  }
}

interface HostListOptions extends ListOptions {
  path?: string
  include?: (entry: WorkspaceEntry) => boolean
  includeGit?: boolean
  resolveExecutable?: boolean
  signal?: AbortSignal
}

async function listHostEntries(host: WorkspaceSessionHost, root: string, options: HostListOptions): Promise<WorkspaceEntry[]> {
  const { path = "", recursive = false, include, includeGit, exclude: excluded = [], signal: abortSignal } = options
  abortSignal?.throwIfAborted()
  await assertHostWorkspaceRoot(host, root, abortSignal)
  const workspacePath = normalizeSafeWorkspacePath(path, { allowEmpty: true, allowReserved: true })
  if (isExcludedWorkspacePath(workspacePath, excluded)) return []
  const hostExcluded = excluded.map(item => toHostPath(root, normalizeWorkspacePath(item)))
  const listed = await inspectHost(host, async () => await host.fs.list(toHostPath(root, workspacePath), { exclude: hostExcluded, recursive, signal: abortSignal }), abortSignal)
  const entries = listed
    .map(entry => ({ executable: entry.executable, workspaceEntry: toWorkspaceEntry(root, entry) }))
    .filter(({ workspaceEntry }) => workspaceEntry.path && (includeGit || !gitMetadataRoot(workspaceEntry.path)))
    .filter(({ workspaceEntry }) => !isExcludedWorkspacePath(workspaceEntry.path, excluded) && (!include || include(workspaceEntry)))
    .sort((left, right) => left.workspaceEntry.path.localeCompare(right.workspaceEntry.path))
  if (options.resolveExecutable === false) return entries.map(entry => entry.workspaceEntry)
  return await mapHostInspections(host, entries, async ({ executable, workspaceEntry }, batch) => {
    abortSignal?.throwIfAborted()
    if (workspaceEntry.type !== "file" || isGitSymlinkEntry(workspaceEntry)) return workspaceEntry
    if (executable !== undefined) return workspaceEntry
    const probe = await inspectHost(host, async () => await host.exec("test", ["-x", workspaceEntry.path], { cwd: root, signal: abortSignal }), abortSignal, batch)
    return probe.code === 0
      ? { ...workspaceEntry, metadata: { ...workspaceEntry.metadata, gitMode: "100755" } }
      : workspaceEntry
  }, abortSignal)
}

async function makeHostFileExecutable(host: WorkspaceSessionHost, root: string, path: string, abortSignal?: AbortSignal) {
  const result = await host.exec("chmod", ["+x", fromHostPath(root, path)], { cwd: root, signal: abortSignal })
  if (result.code !== 0)
    throw workspaceError(`[vitehub] Failed to preserve executable Workspace file: ${path}. ${result.stderr || "chmod failed"}`)
}

async function snapshotHost(host: WorkspaceSessionHost, root: string, name?: string, abortSignal?: AbortSignal) {
  return (await captureHostState(host, root, name, abortSignal)).snapshot
}

async function captureHostState(host: WorkspaceSessionHost, root: string, name?: string, abortSignal?: AbortSignal) {
  abortSignal?.throwIfAborted()
  if (await isHostPath(host, root, "-L", abortSignal))
    throw workspaceError(`[vitehub] Workspace host root must be a directory: ${root}.`)
  if (!await inspectHost(host, async () => await host.fs.exists(root, { signal: abortSignal }), abortSignal)) {
    return { contents: new Map<string, Uint8Array | string>(), snapshot: await createSnapshotFromEntries([], name) }
  }
  const entries = await listHostEntries(host, root, { recursive: true, signal: abortSignal })
  return await captureHostEntriesState(host, root, entries, name, abortSignal)
}

async function captureHostEntriesState(host: WorkspaceSessionHost, root: string, entries: WorkspaceEntry[], name?: string, abortSignal?: AbortSignal) {
  const contents = new Map<string, Uint8Array | string>()
  const files = await mapHostInspections(host, entries, async (entry, batch) => {
    abortSignal?.throwIfAborted()
    if (entry.type !== "file") return entry
    const content = isGitSymlinkEntry(entry)
      ? await readHostSymlinkTarget(host, root, toHostPath(root, entry.path), abortSignal, batch)
      : await inspectHost(host, async () => {
          const content = await host.fs.readFile(toHostPath(root, entry.path), { signal: abortSignal })
          if (content === null) throw workspaceError(`[vitehub] Workspace host file disappeared while snapshotting: ${entry.path}.`)
          return content
        }, abortSignal, batch)
    contents.set(entry.path, content)
    return {
      ...entry,
      digest: await sha256(content),
      size: contentToBytes(content).byteLength,
    }
  }, abortSignal)
  return { contents, snapshot: await createSnapshotFromEntries(files, name) }
}

function isInsideExcludedWriteBackPath(path: string, excluded: readonly string[]) {
  return Boolean(gitMetadataRoot(path)) || excluded.some(item => path === item || path.startsWith(`${item}/`))
}

async function captureExcludedHostState(host: WorkspaceSessionHost, root: string, excluded: readonly string[], abortSignal?: AbortSignal) {
  abortSignal?.throwIfAborted()
  if (await isHostPath(host, root, "-L", abortSignal))
    throw workspaceError(`[vitehub] Workspace host root must be a directory: ${root}.`)
  if (!await inspectHost(host, async () => await host.fs.exists(root, { signal: abortSignal }), abortSignal)) return await captureHostEntriesState(host, root, [], "host-excluded", abortSignal)
  const entries = await listHostEntries(host, root, {
    recursive: true,
    include: entry => isInsideExcludedWriteBackPath(entry.path, excluded),
    includeGit: true,
    signal: abortSignal,
  })
  return await captureHostEntriesState(host, root, entries, "host-excluded", abortSignal)
}

function mergeExcludedHostState(
  before: Awaited<ReturnType<typeof captureExcludedHostState>>,
  materialized: Awaited<ReturnType<typeof captureExcludedHostState>>,
  excluded: readonly string[],
) {
  const beforePaths = Object.keys(before.snapshot.entries)
  const occupiedRoots = [...new Set([
    ...excluded.filter(root => beforePaths.some(path => path === root || path.startsWith(`${root}/`))),
    ...beforePaths.map(gitMetadataRoot).filter((path): path is string => Boolean(path)),
  ])]
  const entries = Object.fromEntries([
    ...Object.entries(materialized.snapshot.entries)
      .filter(([path]) => !occupiedRoots.some(root => path === root || path.startsWith(`${root}/`))),
    ...Object.entries(before.snapshot.entries),
  ])
  const contents = new Map(materialized.contents)
  for (const root of occupiedRoots) {
    for (const path of contents.keys()) {
      if (path === root || path.startsWith(`${root}/`)) contents.delete(path)
    }
  }
  for (const [path, content] of before.contents) contents.set(path, content)
  return { contents, snapshot: { ...materialized.snapshot, entries } }
}

async function restoreHostEntries(
  host: WorkspaceSessionHost,
  root: string,
  entries: readonly (readonly [string, WorkspaceSnapshot["entries"][string]])[],
  contents: ReadonlyMap<string, Uint8Array | string>,
  abortSignal?: AbortSignal,
) {
  for (const [path, entry] of entries) {
    abortSignal?.throwIfAborted()
    const target = toHostPath(root, path)
    await removeHostSymlinkAncestors(host, root, target, abortSignal)
    if (entry.type === "directory") {
      await host.fs.mkdir(target, { recursive: true, signal: abortSignal })
      continue
    }
    const content = contents.get(path)
    if (content === undefined) continue
    await ensureHostParent(host, target, abortSignal)
    if (entry.metadata?.gitMode === "120000") await writeHostSymlink(host, root, target, String(content), abortSignal)
    else {
      await host.fs.writeFile(target, contentToBytes(content), { signal: abortSignal })
      if (entry.metadata?.gitMode === "100755") await makeHostFileExecutable(host, root, target, abortSignal)
    }
  }
}

async function restoreExcludedHostState(
  host: WorkspaceSessionHost,
  root: string,
  excluded: readonly string[],
  state: Awaited<ReturnType<typeof captureExcludedHostState>>,
  abortSignal?: AbortSignal,
) {
  const currentGitRoots = (await listHostEntries(host, root, {
    recursive: true,
    include: entry => Boolean(gitMetadataRoot(entry.path)),
    includeGit: true,
    resolveExecutable: false,
    signal: abortSignal,
  })).map(entry => gitMetadataRoot(entry.path)!)
  const excludedRoots = [...new Set([...excluded, ...currentGitRoots])]
  const roots = excludedRoots.filter((path, index) => !excludedRoots.some((parent, parentIndex) => parentIndex !== index && path.startsWith(`${parent}/`)))
  for (const path of roots.sort((left, right) => right.length - left.length)) {
    abortSignal?.throwIfAborted()
    await removeHostPath(host, root, toHostPath(root, path), true, abortSignal)
  }

  const entries = Object.entries(state.snapshot.entries)
    .sort(([left], [right]) => left.split("/").length - right.split("/").length)
  await restoreHostEntries(host, root, entries, state.contents, abortSignal)
}

async function restoreAttachedHost(
  host: WorkspaceSessionHost,
  root: string,
  diff: WorkspaceDiff,
  state: Awaited<ReturnType<typeof captureHostState>>,
  abortSignal?: AbortSignal,
) {
  const changed = [...new Set(diff.entries.map(entry => entry.path))]
  for (const path of changed.sort((left, right) => right.length - left.length)) {
    abortSignal?.throwIfAborted()
    await removeHostPath(host, root, toHostPath(root, path), true, abortSignal)
  }

  const baselineEntries = changed
    .map(path => [path, state.snapshot.entries[path]] as const)
    .filter((entry): entry is readonly [string, NonNullable<(typeof entry)[1]>] => Boolean(entry[1]))
    .sort(([left], [right]) => left.split("/").length - right.split("/").length)
  await restoreHostEntries(host, root, baselineEntries, state.contents, abortSignal)
}

async function resetHostWorkspaceRoot(host: WorkspaceSessionHost, root: string, abortSignal?: AbortSignal) {
  if (await ensureHostWorkspaceRoot(host, root, abortSignal)) return
  for (const entry of await inspectHost(host, async () => await host.fs.list(root, { signal: abortSignal }), abortSignal)) {
    abortSignal?.throwIfAborted()
    await removeHostPath(host, root, entry.path, true, abortSignal)
  }
}

function isExcludedWriteBackPath(path: string, excluded: readonly string[]) {
  return Boolean(gitMetadataRoot(path)) || excluded.some(item => path === item || path.startsWith(`${item}/`) || item.startsWith(`${path}/`))
}

const defaultExcludedSessionPaths = [".agent-runs", ".git", ".vitehub"] as const

function isExcludedSessionSourcePath(path: string): boolean {
  if (path === ".vitehub/sources" || path.startsWith(".vitehub/sources/")) return false
  return isExcludedWriteBackPath(path, defaultExcludedSessionPaths)
}

function filterWriteBackDiff(diff: WorkspaceDiff, excluded: readonly string[]): WorkspaceDiff {
  return {
    ...diff,
    entries: diff.entries.filter(entry => !isExcludedWriteBackPath(entry.path, excluded)),
  }
}

function normalizeSessionPaths(options?: WorkspaceSessionOptions): string[] | undefined {
  if (options?.paths === undefined) return undefined
  const paths = [...new Set(options.paths.map(path => normalizeSafeWorkspacePath(path, { allowEmpty: true, allowReserved: true })))]
  if (paths.includes("")) return undefined
  return paths.sort((left, right) => left.length - right.length || left.localeCompare(right))
}

const sessionEntriesProgressIntervalMs = 5_000

async function sessionEntries(
  workspace: Pick<Workspace, "list" | "stat">,
  options?: WorkspaceSessionOptions,
  progress?: WorkspaceProgressReporter,
): Promise<WorkspaceEntry[]> {
  const abortSignal = options?.signal
  abortSignal?.throwIfAborted()
  const paths = normalizeSessionPaths(options)
  const entries = new Map<string, WorkspaceEntry>()
  const directories = paths ? [] : [""]
  let completedDirectories = 0
  let completedListingMs = 0
  let activeListingStartedAt: number | undefined

  const snapshot = () => ({
    directories: completedDirectories,
    entries: entries.size,
    listingMs: completedListingMs + (activeListingStartedAt === undefined ? 0 : Math.max(0, Date.now() - activeListingStartedAt)),
  })
  const tracker = progress ? createPeriodicWorkspaceProgress(progress, sessionEntriesProgressIntervalMs, snapshot) : undefined

  let failed = false
  tracker?.start()
  try {
    if (paths) {
      for (let index = 0; index < paths.length; index++) {
        abortSignal?.throwIfAborted()
        const path = paths[index]!
        const excluded = isExcludedSessionSourcePath(path)
        if (excluded && path !== ".vitehub") continue
        const stat = await workspace.stat(path).catch((error) => {
          if (isMissingWorkspacePathError(error)) return undefined
          throw error
        })
        if (!stat) continue
        if (!excluded) entries.set(stat.path, stat)
        if (stat.type === "directory") directories.push(stat.path)
        if (index + 1 < paths.length || directories.length > 0) await tracker?.maybeUpdate()
      }
    }

    const visited = new Set<string>()
    for (let index = 0; index < directories.length; index++) {
      abortSignal?.throwIfAborted()
      const directory = directories[index]!
      if (visited.has(directory)) continue
      visited.add(directory)
      const listingStartedAt = Date.now()
      activeListingStartedAt = listingStartedAt
      let listed: WorkspaceEntry[]
      try {
        listed = await workspace.list(directory)
      }
      finally {
        completedListingMs += Math.max(0, Date.now() - listingStartedAt)
        activeListingStartedAt = undefined
      }
      completedDirectories++
      for (const entry of listed) {
        const excluded = isExcludedSessionSourcePath(entry.path)
        if (!excluded) entries.set(entry.path, entry)
        if (entry.type === "directory" && (!excluded || entry.path === ".vitehub")) {
          directories.push(entry.path)
        }
      }
      if (index + 1 < directories.length) await tracker?.maybeUpdate()
    }
  }
  catch (error) {
    failed = true
    throw error
  }
  finally {
    await tracker?.stop()
  }
  if (!failed) tracker?.throwIfFailed()
  return [...entries.values()].sort((left, right) => left.path.localeCompare(right.path))
}

async function observeRetainedWorkspaceRevision(workspace: Workspace, options?: WorkspaceSessionOptions) {
  try {
    const revision = await workspace.history.head()
    if (!revision) return
    const view = await workspace.history.open(revision.id)
    const entries = await sessionEntries(view, options)
    return { revision: revision.id, files: new Map(entries.filter(entry => entry.type === "file").map(entry => [entry.path, entry])) }
  }
  catch {
    return undefined
  }
}

async function matchesRetainedWorkspaceFile(workspace: Workspace, entry: WorkspaceEntry, content: Uint8Array, retained?: WorkspaceEntry) {
  if (!retained?.digest || retained.metadata?.gitMode !== entry.metadata?.gitMode) return false
  try {
    return retained.digest === await (workspace.history.digest?.(content) ?? sha256(content))
  }
  catch {
    return false
  }
}

async function extractRevisionArchive(
  host: WorkspaceSessionHost,
  root: string,
  materialization: WorkspaceRevisionMaterialization & { archive: Uint8Array },
  signal?: AbortSignal,
) {
  const stagingRoot = posix.join(root, `.vitehub-workspace-${randomUUID()}`)
  const archive = posix.join(stagingRoot, "revision.tar.gz")
  const staging = posix.join(stagingRoot, "extracted")
  await host.fs.mkdir(stagingRoot, { recursive: true, signal })
  await host.fs.writeFile(archive, materialization.archive, { signal })
  await host.fs.mkdir(staging, { recursive: true, signal })
  try {
    const listed = await inspectHost(host, async () => await host.exec("tar", ["-tzf", archive], { signal }), signal)
    if (listed.code !== 0) {
      throw workspaceError(`[vitehub] Failed to inspect Workspace revision ${materialization.revision}: ${listed.stderr || "tar failed"}`)
    }
    const unsafeMember = listed.stdout.split("\n").filter(Boolean).find((member) => {
      if (member.startsWith("/") || member.includes("\0")) return true
      return member.replace(/\/+$/, "").split("/").includes("..")
    })
    if (unsafeMember) {
      throw workspaceError(`[vitehub] Workspace revision archive contains an unsafe path: ${unsafeMember}.`)
    }
    const extracted = await host.exec("tar", ["-xzf", archive, "-C", staging], { signal })
    if (extracted.code !== 0) {
      throw workspaceError(`[vitehub] Failed to extract Workspace revision ${materialization.revision}: ${extracted.stderr || "tar failed"}`)
    }
    const roots = (await inspectHost(host, async () => await host.fs.list(staging, { signal }), signal)).filter(entry => entry.type === "directory")
    if (roots.length !== 1) {
      throw workspaceError(`[vitehub] Workspace revision archive must contain one repository root.`)
    }
    const archiveRoot = normalizeSafeWorkspacePath(materialization.root, { allowEmpty: true, allowReserved: true })
    let source = roots[0]!.path
    let validSource = true
    for (const component of archiveRoot.split("/").filter(Boolean)) {
      source = posix.join(source, component)
      if ((await inspectHost(host, async () => await host.exec("test", ["-L", source], { signal }), signal)).code === 0) {
        throw workspaceError(`[vitehub] Workspace revision archive root must not contain symlinks: ${materialization.root}.`)
      }
      if ((await inspectHost(host, async () => await host.exec("test", ["-d", source], { signal }), signal)).code !== 0) {
        validSource = false
        break
      }
    }
    if (!validSource && materialization.files > 0) {
      throw workspaceError(`[vitehub] Workspace revision archive is missing ${materialization.root || "its repository root"}.`)
    }
    if (!validSource) return
    const paths = materialization.paths
    if (!paths) {
      const copied = await host.exec("cp", ["-a", `${source}/.`, root], { signal })
      if (copied.code !== 0) {
        throw workspaceError(`[vitehub] Failed to materialize Workspace revision ${materialization.revision}: ${copied.stderr || "copy failed"}`)
      }
    }
    else {
      for (const path of paths) {
        const selected = posix.join(source, path)
        if (!await inspectHost(host, async () => await host.fs.exists(selected, { signal }), signal)) continue
        const destination = toHostPath(root, posix.dirname(path) === "." ? "" : posix.dirname(path))
        await host.fs.mkdir(destination, { recursive: true, signal })
        const copied = await host.exec("cp", ["-a", selected, destination], { signal })
        if (copied.code !== 0) {
          throw workspaceError(`[vitehub] Failed to materialize Workspace revision ${materialization.revision}: ${copied.stderr || "copy failed"}`)
        }
      }
    }
  }
  finally {
    await removeHostPath(host, root, stagingRoot, true, signal)
  }
}

const sessionArchiveMinFiles = 32
const sessionArchiveMaxBytes = 64 * 1024 * 1024

async function extractSessionArchive(host: WorkspaceSessionHost, root: string, archive: Uint8Array, signal?: AbortSignal): Promise<boolean> {
  const path = posix.join(root, `.vitehub-workspace-${randomUUID()}.tar.gz`)
  signal?.throwIfAborted()
  try {
    await host.fs.writeFile(path, archive, { signal })
    signal?.throwIfAborted()
    const extracted = await host.exec("tar", ["-xzf", path, "-C", root], { signal })
    signal?.throwIfAborted()
    return extracted.code === 0
  }
  catch {
    signal?.throwIfAborted()
    return false
  }
  finally {
    try {
      if (await host.fs.exists(path)) await host.fs.rm(path, { recursive: false })
    }
    finally {
      signal?.throwIfAborted()
    }
  }
}

async function sanitizeHostSymlinks(host: WorkspaceSessionHost, root: string, abortSignal?: AbortSignal) {
  const symlinks = await listHostEntries(host, root, { recursive: true, include: isGitSymlinkEntry, signal: abortSignal })
  for (const entry of symlinks) {
    abortSignal?.throwIfAborted()
    const path = toHostPath(root, entry.path)
    const target = await readHostSymlinkTarget(host, root, path, abortSignal)
    if (isSafeHostSymlink(root, entry.path, target)) continue
    await host.fs.rm(path, { recursive: false, signal: abortSignal })
    await host.fs.writeFile(path, contentToBytes(target), { signal: abortSignal })
  }
}

async function materializeWorkspace(
  workspace: Workspace,
  host: WorkspaceSessionHost,
  root: string,
  options?: WorkspaceSessionOptions,
  useRevisionMaterializer?: boolean,
  onHostMutation?: () => void,
  captureSnapshot?: true,
): Promise<{ revision?: string, snapshot: WorkspaceSnapshot }>
async function materializeWorkspace(
  workspace: Workspace,
  host: WorkspaceSessionHost,
  root: string,
  options: WorkspaceSessionOptions | undefined,
  useRevisionMaterializer: boolean,
  onHostMutation: (() => void) | undefined,
  captureSnapshot: false,
): Promise<{ revision?: string, snapshot: undefined }>
async function materializeWorkspace(
  workspace: Workspace,
  host: WorkspaceSessionHost,
  root: string,
  options?: WorkspaceSessionOptions,
  useRevisionMaterializer = true,
  onHostMutation?: () => void,
  captureSnapshot = true,
): Promise<{ revision?: string, snapshot: WorkspaceSnapshot | undefined }> {
  const abortSignal = options?.signal
  abortSignal?.throwIfAborted()
  const paths = normalizeSessionPaths(options)
  const materializer = useRevisionMaterializer ? resolveWorkspaceRevisionMaterializer(workspace) : undefined
  const revision = materializer
    ? await withWorkspaceProgress(options?.onProgress, {
        data: { paths: paths ?? null },
        id: "workspace.prepare.revision",
        label: "Resolving workspace revision",
      }, async () => await materializer.materializeRevision({
        abortSignal: options?.signal,
        paths,
      }))
    : undefined
  const retained = !materializer && useRevisionMaterializer ? await observeRetainedWorkspaceRevision(workspace, options) : undefined
  await withWorkspaceProgress(options?.onProgress, {
    id: "workspace.prepare.reset-sandbox",
    label: "Resetting sandbox workspace",
  }, async () => {
    onHostMutation?.()
    await resetHostWorkspaceRoot(host, root, abortSignal)
  })
  abortSignal?.throwIfAborted()
  if (revision?.archive) {
    await withWorkspaceProgress(options?.onProgress, {
      data: {
        bytes: revision.archive.byteLength,
        files: revision.files,
        revision: revision.revision,
      },
      id: "workspace.prepare.extract-archive",
      label: "Extracting workspace revision",
    }, async () => await extractRevisionArchive(host, root, { ...revision, archive: revision.archive! }, options?.signal))
    abortSignal?.throwIfAborted()
    await Promise.all(defaultExcludedSessionPaths.map(path => removeHostPath(host, root, toHostPath(root, path), true, abortSignal)))
    await removeHostGitMetadata(host, root, abortSignal)
    abortSignal?.throwIfAborted()
    await sanitizeHostSymlinks(host, root, abortSignal)
    abortSignal?.throwIfAborted()
    const snapshot = captureSnapshot
      ? options?.writeBack === false
        ? await createSnapshotFromEntries(await listHostEntries(host, root, { recursive: true, signal: abortSignal }), "host-open")
        : await snapshotHost(host, root, "host-open", abortSignal)
      : undefined
    abortSignal?.throwIfAborted()
    return { revision: revision.revision, snapshot }
  }
  const entries = await withWorkspaceProgress(options?.onProgress, {
    data: { paths: paths ?? null },
    id: "workspace.prepare.entries",
    label: "Resolving workspace entries",
  }, async progress => await sessionEntries(workspace, options, options?.onProgress ? progress : undefined))
  const files = entries.filter(entry => entry.type === "file")
  let matchesRetained = Boolean(retained && files.length === retained.files.size)
  const symlinks = new Set(entries.filter(isGitSymlinkEntry).map(entry => entry.path))
  const nested = entries.find(entry => hasSymlinkParent(entry.path, symlinks))
  if (nested)
    throw workspaceError(`[vitehub] Workspace path crosses a symlink parent: ${nested.path}.`)
  const bytes = entries.reduce((total, entry) => total + (entry.size || 0), 0)
  await withWorkspaceProgress(options?.onProgress, {
    data: { bytes, files: files.length },
    id: "workspace.prepare.read-files",
    label: "Reading workspace files",
  }, async () => {
    abortSignal?.throwIfAborted()
    const archiveBudget = Math.min(host.archiveMaxBytes ?? 0, sessionArchiveMaxBytes)
    const tryArchive = async () => {
      let remaining = archiveBudget
      const archive: TarEntry[] = entries.filter(entry => entry.type === "directory").map(entry => ({ path: entry.path, type: "directory" }))
      for (const entry of files) {
        abortSignal?.throwIfAborted()
        const symlink = isGitSymlinkEntry(entry)
        const content = symlink && typeof entry.metadata?.symlinkTarget === "string"
          ? contentToBytes(entry.metadata.symlinkTarget)
          : contentToBytes(await workspace.readFile(entry.path, { encoding: "binary" }))
        remaining -= content.byteLength
        if (remaining < 0) return false
        if (symlink) {
          const target = new TextDecoder().decode(content)
          if (isSafeHostSymlink(root, entry.path, target)) archive.push({ path: entry.path, type: "symlink", target })
          else {
            matchesRetained = false
            archive.push({ path: entry.path, type: "file", content: contentToBytes(target) })
          }
        }
        else archive.push({ path: entry.path, type: "file", content, executable: entry.metadata?.gitMode === "100755" })
        if (matchesRetained && !await matchesRetainedWorkspaceFile(workspace, entry, content, retained?.files.get(entry.path))) matchesRetained = false
      }
      abortSignal?.throwIfAborted()
      const compressed = await createTarGz(archive, archiveBudget)
      return !!compressed && compressed.byteLength <= archiveBudget && await extractSessionArchive(host, root, compressed, abortSignal)
    }
    if (archiveBudget > 0 && files.length >= sessionArchiveMinFiles && bytes <= archiveBudget && await tryArchive()) return
    await mapHostMaterialization(host, leafDirectories(entries), async (path) => {
      abortSignal?.throwIfAborted()
      await host.fs.mkdir(toHostPath(root, path), { recursive: true, signal: abortSignal })
    }, abortSignal)
    abortSignal?.throwIfAborted()
    await mapHostMaterialization(host, files, async (entry) => {
      abortSignal?.throwIfAborted()
      const target = toHostPath(root, entry.path)
      const content = isGitSymlinkEntry(entry) && typeof entry.metadata?.symlinkTarget === "string"
        ? contentToBytes(entry.metadata.symlinkTarget)
        : contentToBytes(await workspace.readFile(entry.path, { encoding: "binary" }))
      if (isGitSymlinkEntry(entry)) {
        const symlinkTarget = new TextDecoder().decode(content)
        if (isSafeHostSymlink(root, entry.path, symlinkTarget))
          await writeHostSymlink(host, root, target, symlinkTarget, abortSignal)
        else {
          matchesRetained = false
          await host.fs.writeFile(target, contentToBytes(symlinkTarget), { signal: abortSignal })
        }
      }
      else {
        await host.fs.writeFile(target, content, { signal: abortSignal })
        if (entry.metadata?.gitMode === "100755") await makeHostFileExecutable(host, root, target, abortSignal)
      }
      if (matchesRetained && !await matchesRetainedWorkspaceFile(workspace, entry, content, retained?.files.get(entry.path))) matchesRetained = false
      abortSignal?.throwIfAborted()
    }, abortSignal)
  })
  if (revision && await materializer?.currentRevision({ abortSignal: options?.signal }) !== revision.revision) {
    throw workspaceConflict(`[vitehub] Workspace revision changed while this Session materialized: ${revision.revision}.`)
  }
  const snapshot = captureSnapshot
    ? options?.writeBack === false
      ? await createSnapshotFromEntries(entries, "host-open")
      : await snapshotHost(host, root, "host-open", abortSignal)
    : undefined
  return { revision: revision?.revision ?? (matchesRetained ? retained?.revision : undefined), snapshot }
}

async function commitHostChanges(
  workspace: Workspace,
  diff: WorkspaceDiff,
  contents: ReadonlyMap<string, Uint8Array | string>,
  mediaTypes: Map<string, string>,
  message?: string,
) {
  for (const entry of diff.entries) {
    if (entry.after?.type === "directory") {
      if (entry.before?.type === "file") await workspace.rm(entry.path, { force: true })
      await workspace.mkdir(entry.path, { recursive: true })
      continue
    }
    if (entry.type === "removed") {
      await workspace.rm(entry.path, { force: true, recursive: true })
      continue
    }
    if (entry.after?.type !== "file") continue
    if (entry.before?.type === "directory") await workspace.rm(entry.path, { force: true, recursive: true })
    const before = entry.before?.type === "file"
      ? await workspace.stat(entry.path).catch(() => undefined)
      : undefined
    const content = contents.get(entry.path)
    if (content !== undefined) {
      await workspace.writeFile(entry.path, content, {
        mediaType: mediaTypes.get(entry.path) || before?.mediaType,
        metadata: entry.after.metadata,
      })
    }
  }
  return await workspace.snapshot({ name: message || "host-commit" })
}

export async function createHostedWorkspaceSession(
  workspace: Workspace,
  options: WorkspaceSessionOptions & { host: WorkspaceSessionHost },
): Promise<WorkspaceSession> {
  const host = options.host
  let executionAuthority
  try {
    executionAuthority = normalizeExecutionAuthority(host.executionAuthority)
  }
  catch {
    throw workspaceErrorDiagnostics.WORKSPACE_R0045({ message: "[vitehub] Workspace session host must declare executionAuthority." })
  }
  resolveHostInspectionConcurrency(host)
  resolveHostMaterializationConcurrency(host)
  if (options.attach && options.disposableTarget) {
    throw workspaceError("[vitehub] Workspace Session attach and disposableTarget cannot be combined.")
  }
  const root = normalizeTarget(options.target ?? host.workspaceTarget)
  const sessionPaths = normalizeSessionPaths(options)
  const excludedWriteBackPaths = [
    ...defaultExcludedSessionPaths,
    ...(options.writeBack && options.writeBack.exclude || []).map(path => normalizeSafeWorkspacePath(path, { allowReserved: true })),
  ]
  let closed = false
  const existingExcludedState = await captureExcludedHostState(host, root, excludedWriteBackPaths, options.signal)
  let attachedState = options.attach ? await captureHostState(host, root, "host-attach", options.signal) : undefined
  let materialization: { revision?: string, snapshot: WorkspaceSnapshot }
  let materializedExcludedState: Awaited<ReturnType<typeof captureExcludedHostState>> | undefined
  let setupMutatedHost = false
  try {
    materialization = attachedState
      ? { snapshot: attachedState.snapshot }
      : await materializeWorkspace(workspace, host, root, options, true, () => { setupMutatedHost = true })
    if (!attachedState)
      materializedExcludedState = await captureExcludedHostState(host, root, excludedWriteBackPaths, options.signal)
  }
  catch (error) {
    if (attachedState || !setupMutatedHost || options.disposableTarget) throw error
    try {
      host.detachAbortSignal?.()
      await materializeWorkspace(workspace, host, root, {
        ...options,
        signal: undefined,
        onProgress: undefined,
      }, false, undefined, false)
      await restoreExcludedHostState(host, root, excludedWriteBackPaths, existingExcludedState)
    }
    catch (restoreError) {
      throw new AggregateError([error, restoreError], "[vitehub] Workspace Session setup and excluded-state restoration failed.")
    }
    throw error
  }
  let baseline = materialization.snapshot
  let baseRevision = resolveWorkspaceRevisionMaterializer(workspace) ? materialization.revision : undefined
  const excludedState = attachedState
    ? existingExcludedState
    : mergeExcludedHostState(
        existingExcludedState,
        materializedExcludedState!,
        excludedWriteBackPaths,
      )
  const mediaTypes = new Map<string, string>()

  function assertOpen() {
    if (closed) throw workspaceError("[vitehub] Workspace host session is already closed.")
  }

  async function currentDiff(abortSignal?: AbortSignal) {
    assertOpen()
    return filterWriteBackDiff(diffSnapshots(baseline, await snapshotHost(host, root, "host-diff", abortSignal)), excludedWriteBackPaths)
  }

  return {
    executionAuthority,
    revision: materialization.revision,
    async readFile<TOptions extends ReadFileOptions | undefined = undefined>(path: string, readOptions?: TOptions): Promise<ReadFileResult<TOptions>> {
      assertOpen()
      const target = toHostPath(root, assertPathInSessionScope(normalizeReadableSessionPath(path), sessionPaths, { masked: true }))
      const file = await readHostFile(host, root, target)
      if (!file) throw workspaceError(`[vitehub] Workspace file does not exist: ${path}.`)
      return decodeFile(file.content, readOptions)
    },
    async writeFile(path: string, content: WorkspaceContent, writeOptions?: WorkspaceSessionWriteFileOptions) {
      assertOpen()
      const target = toHostPath(root, assertPathInSessionScope(normalizeSafeWorkspacePath(path), sessionPaths))
      await assertNoHostSymlinkParent(host, root, target)
      await ensureHostParent(host, target)
      await removeHostPath(host, root, target, true)
      const symlinkTarget = writeOptions?.metadata?.gitMode === "120000"
        ? new TextDecoder().decode(contentToBytes(content))
        : undefined
      if (symlinkTarget !== undefined && isSafeHostSymlink(root, fromHostPath(root, target), symlinkTarget))
        await writeHostSymlink(host, root, target, symlinkTarget)
      else {
        await host.fs.writeFile(target, contentToBytes(content))
        const workspacePath = fromHostPath(root, target)
        const preserveExecutable = writeOptions?.metadata?.gitMode === "100755"
          || baseline.entries[workspacePath]?.metadata?.gitMode === "100755"
        if (preserveExecutable) await makeHostFileExecutable(host, root, target)
      }
      const workspacePath = fromHostPath(root, target)
      if (writeOptions?.mediaType) mediaTypes.set(workspacePath, writeOptions.mediaType)
      else mediaTypes.delete(workspacePath)
    },
    async mkdir(path: string, mkdirOptions = {}) {
      assertOpen()
      const target = assertPathInSessionScope(normalizeSafeWorkspacePath(path, { allowEmpty: true }), sessionPaths, { mkdir: true })
      const hostTarget = toHostPath(root, target)
      await assertNoHostSymlinkParent(host, root, hostTarget)
      await host.fs.mkdir(hostTarget, { recursive: mkdirOptions.recursive })
    },
    async rm(path: string, rmOptions?: RmOptions) {
      assertOpen()
      const workspacePath = assertPathInSessionScope(normalizeSafeWorkspacePath(path), sessionPaths)
      const target = toHostPath(root, workspacePath)
      await assertNoHostSymlinkParent(host, root, target)
      await removeHostPath(host, root, target, Boolean(rmOptions?.recursive))
      mediaTypes.delete(normalizeWorkspacePath(workspacePath))
    },
    async list(path = "", listOptions = {}) {
      assertOpen()
      return await listHostEntries(host, root, {
        path,
        recursive: listOptions.recursive,
        exclude: listOptions.exclude,
        include: entry => pathIntersectsSessionScope(entry.path, sessionPaths),
      })
    },
    async glob(pattern, globOptions) {
      assertOpen()
      const { matches } = createWorkspaceGlobMatcher(pattern, { cwd: normalizeSearchRoot(globOptions?.cwd || "") })
      return await listHostEntries(host, root, {
        recursive: true,
        include: entry => entry.type === "file" && pathIntersectsSessionScope(entry.path, sessionPaths) && matches(entry.path),
      })
    },
    async search(query) {
      assertOpen()
      const { searchText } = await import("../core/search.ts")
      const scoped = scopedSearchQuery(query, sessionPaths, normalizeSearchRoot)
      if (!scoped) return []
      const searchRoots = [...new Set((scoped.paths?.length ? scoped.paths : [scoped.cwd || ""]).map(normalizeSearchRoot))]
      const limit = scoped.limit ?? 100
      const hits: WorkspaceSearchHit[] = []
      if (limit <= 0) return hits
      const entries = await listHostEntries(host, root, {
        recursive: true,
        resolveExecutable: false,
        include: entry => entry.type === "file" && searchRoots.some(path => !path || entry.path === path || entry.path.startsWith(`${path}/`)),
      })
      const batchSize = resolveHostInspectionConcurrency(host)
      for (let offset = 0; offset < entries.length && hits.length < limit; offset += batchSize) {
        const batch = await mapHostInspections(host, entries.slice(offset, offset + batchSize), async (entry) => {
          try {
            return { content: await inspectHost(host, async () => await host.fs.readFile(toHostPath(root, entry.path))) }
          }
          catch (error) {
            return { error }
          }
        })
        for (const [index, read] of batch.entries()) {
          if ("error" in read) throw read.error
          if (read.content === null) continue
          hits.push(...searchText(entries[offset + index]!.path, new TextDecoder().decode(read.content), { ...scoped, limit: limit - hits.length }))
          if (hits.length >= limit) break
        }
      }
      return hits
    },
    async diff(diffOptions) {
      if (options.writeBack === false) {
        throw workspaceError("[vitehub] Workspace Session diff is unavailable when writeBack is false.")
      }
      return filterSessionDiff(await currentDiff(diffOptions?.signal), sessionPaths)
    },
    async commit(commitOptions) {
      assertOpen()
      if (options.writeBack === false) {
        throw workspaceError("[vitehub] Workspace Session commit is unavailable when writeBack is false.")
      }
      const abortSignal = commitOptions?.signal ?? options.signal
      abortSignal?.throwIfAborted()
      const capturedState = await captureHostState(host, root, commitOptions?.message || "host-commit", abortSignal)
      const diff = filterWriteBackDiff(diffSnapshots(baseline, capturedState.snapshot), excludedWriteBackPaths)
      if (!diff.entries.length) return
      assertDiffInsideSessionPaths(diff, sessionPaths)
      const publicationDiff: WorkspaceDiff = {
        ...diff,
        entries: diff.entries.map((entry) => {
          const content = capturedState.contents.get(entry.path)
          if (entry.after?.metadata?.gitMode !== "120000" || content === undefined
            || isSafeHostSymlink(root, entry.path, String(content))) return entry
          return { ...entry, after: { ...entry.after, metadata: undefined } }
        }),
      }
      const sanitizedPaths = publicationDiff.entries.filter((entry, index) =>
        entry.after?.metadata?.gitMode !== diff.entries[index]?.after?.metadata?.gitMode)
      const sanitizedPathNames = new Set(sanitizedPaths.map(entry => entry.path))
      const sanitizedCapturedSnapshot = sanitizedPaths.length
        ? await createSnapshotFromEntries(Object.entries(capturedState.snapshot.entries).map(([path, entry]) => ({
            path,
            ...entry,
            ...(sanitizedPathNames.has(path) ? { metadata: undefined } : {}),
          })), commitOptions?.message || "host-commit")
        : capturedState.snapshot
      const revisionMaterializer = resolveWorkspaceRevisionMaterializer(workspace)
      await withWorkspacePublication(revisionMaterializer || workspace, abortSignal, async () => {
        abortSignal?.throwIfAborted()
        if (baseRevision && await revisionMaterializer?.currentRevision({ abortSignal }) !== baseRevision) {
          throw workspaceConflict(`[vitehub] Workspace revision changed after this Session materialized: ${baseRevision}.`)
        }
        const nextAttachedState = options.attach
          ? { ...capturedState, snapshot: sanitizedCapturedSnapshot }
          : undefined
        const nextBaseline = nextAttachedState?.snapshot || await createSnapshotFromEntries(
          Object.entries(baseline.entries)
            .filter(([path]) => !publicationDiff.entries.some(entry => entry.path === path && !entry.after))
            .map(([path, entry]) => {
              const changed = publicationDiff.entries.find(item => item.path === path)?.after
              return { path, ...(changed || entry) }
            })
            .concat(publicationDiff.entries
              .filter(entry => entry.after && !baseline.entries[entry.path])
              .map(entry => ({ path: entry.path, ...entry.after! }))),
          commitOptions?.message || "host-commit",
        )
        for (const entry of sanitizedPaths) {
          abortSignal?.throwIfAborted()
          const content = capturedState.contents.get(entry.path)
          if (content === undefined) continue
          const target = toHostPath(root, entry.path)
          await removeHostPath(host, root, target, false)
          await host.fs.writeFile(target, contentToBytes(content))
        }
        try {
          await commitHostChanges(workspace, publicationDiff, capturedState.contents, mediaTypes, commitOptions?.message)
        }
        catch (error) {
          if (baseRevision) {
            try {
              await workspace.rebase({ takeRemote: diff.entries.map(entry => entry.path) })
            }
            catch (rollbackError) {
              throw new AggregateError([error, rollbackError], "[vitehub] Workspace publication and rollback failed.")
            }
          }
          throw error
        }
        if (baseRevision) {
          baseRevision = await revisionMaterializer!.currentRevision({
            refresh: false,
          })
        }
        if (nextAttachedState) attachedState = nextAttachedState
        baseline = nextBaseline
      })
    },
    async exec(command, args = [], execOptions = {}) {
      assertOpen()
      const result = await host.exec(command, args, {
        cwd: toHostCwd(root, execOptions.cwd),
        env: execOptions.env,
        signal: execOptions.signal,
        timeout: execOptions.timeout,
      })
      return { args, command, exitCode: result.code, stderr: result.stderr, stdout: result.stdout }
    },
    async close(closeOptions) {
      if (closed) return
      const abortSignal = closeOptions?.signal
      abortSignal?.throwIfAborted()
      host.detachAbortSignal?.()
      if (options.disposableTarget) {
        closed = true
        return
      }
      await ensureHostWorkspaceRoot(host, root, abortSignal)
      if (options.writeBack === false && !options.attach) {
        await materializeWorkspace(workspace, host, root, {
          ...options,
          signal: abortSignal,
          onProgress: undefined,
        }, true, undefined, false)
        await restoreExcludedHostState(host, root, excludedWriteBackPaths, excludedState, abortSignal)
        closed = true
        return
      }
      let diff: WorkspaceDiff | undefined
      let restoreError: unknown
      let revisionChanged = false
      if (options.attach && attachedState) {
        const attachedDiff = filterSessionDiff(diffSnapshots(baseline, await snapshotHost(host, root, "host-close", abortSignal)), sessionPaths)
        let attachedRestoreError: unknown
        try {
          await restoreAttachedHost(host, root, attachedDiff, attachedState, abortSignal)
        }
        catch (error) {
          attachedRestoreError = error
        }
        try {
          await restoreExcludedHostState(host, root, excludedWriteBackPaths, excludedState, abortSignal)
        }
        catch (excludedError) {
          if (attachedRestoreError) {
            throw new AggregateError([attachedRestoreError, excludedError], "[vitehub] Attached Workspace Session restoration and excluded-state restoration failed.")
          }
          throw excludedError
        }
        if (attachedRestoreError) throw attachedRestoreError
      }
      else {
        try {
          diff = await currentDiff(abortSignal)
          const revisionMaterializer = resolveWorkspaceRevisionMaterializer(workspace)
          revisionChanged = Boolean(baseRevision
            && await revisionMaterializer?.currentRevision({ abortSignal }) !== baseRevision)
        }
        catch (error) {
          restoreError = error
        }
      }
      abortSignal?.throwIfAborted()
      try {
        if (!restoreError && (diff?.entries.length || revisionChanged)) {
          await materializeWorkspace(workspace, host, root, {
            ...options,
            signal: abortSignal,
            onProgress: undefined,
          }, true, undefined, false)
        }
      }
      catch (error) {
        restoreError = error
      }
      abortSignal?.throwIfAborted()
      try {
        if (!options.attach) await restoreExcludedHostState(host, root, excludedWriteBackPaths, excludedState, abortSignal)
      }
      catch (excludedError) {
        if (restoreError) {
          throw new AggregateError([restoreError, excludedError], "[vitehub] Workspace Session restoration and excluded-state restoration failed.")
        }
        throw excludedError
      }
      if (restoreError) throw restoreError
      closed = true
    },
  }
}
