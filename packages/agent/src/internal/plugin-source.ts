/*
 * Sources of Agent Plugins packages for `agentPlugins()`: a local directory, a Workspace Source, or a served archive.
 *
 * `resolvePluginSource` checks a source when the Agent is defined: a remote source must be pinned, by a full commit
 * SHA for `github()` and by `integrity` for `pluginArchive()`. Any other Workspace Source must read local files
 * (`file()`, `glob()`, `files()`): `fetch()`, `mcpResources()` and custom sources can change, so they are refused.
 * `openPluginSource` then gives the loader a plugin root and its filesystem. A local directory loads in place. A remote source is copied once to
 * `<dataDir>/plugins/<agent>/<key>/root@<digest>` (archives use `root-v3@<digest>`), and a host without a filesystem keeps the files in memory.
 * `PLUGIN_DATA` is `<dataDir>/plugins/<agent>/<key>/data`: it does not depend on the digest, so it stays when the
 * source changes.
 *
 * This module does not read `plugin.json` or any component. The loader does that.
 */
import { dirname, join, resolve } from "node:path"

import { isRecord, readSourceOrigin } from "@vite-hub/internal/object"
import { isSafeRelativePath, readTarGzip, unwrapTarFiles } from "@vite-hub/internal/tar"
import { normalizeWorkspaceSourceMetadata } from "@vite-hub/workspace/source-metadata"

import { pluginDiagnostics } from "../plugin-diagnostics.ts"
import { isWorkersRuntime } from "./workers-runtime.ts"

import type { LoadedPlugin, PluginDirectoryEntry, PluginFileSystem } from "./plugin-loader.ts"
import type { WorkspaceSource, WorkspaceSourceInput } from "@vite-hub/workspace"

export const pluginArchiveKind = "vitehub.agent-plugin-archive"

export interface PluginArchiveSource {
  kind: typeof pluginArchiveKind
  /** The URL of the `.tar.gz` archive of the plugin. */
  url: string
  /** The digest of the archive: `sha256-<base64>`, or `sha256:<hex>` as the `index.json` of `servePlugin()` lists it. */
  integrity?: string
}

export type AgentPluginSource = string | PluginArchiveSource | Exclude<WorkspaceSourceInput, string>

export type ResolvedPluginSource =
  | { kind: "local", path: string }
  | { kind: "archive", digest: string, url: string }
  | { kind: "source", source: WorkspaceSource }

interface PluginFile {
  bytes: Uint8Array
  mode?: number
}

type PluginFiles = Map<string, PluginFile>

function isPluginArchiveSource(source: AgentPluginSource): source is PluginArchiveSource {
  return isRecord(source) && "kind" in source && source.kind === pluginArchiveKind
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
}

const localSourceNames = new Set(["file", "files", "glob"])

/** Check the source of the plugin `key` and throw `AGENT_PLUGIN_SOURCE_UNPINNED` for a remote that can change. */
export function resolvePluginSource(key: string, input: AgentPluginSource): ResolvedPluginSource {
  if (typeof input === "string") return { kind: "local", path: input }
  if (isPluginArchiveSource(input)) {
    const match = /^sha256(?:-([A-Za-z0-9+/]{43}=)|:([0-9a-f]{64}))$/.exec(input.integrity ?? "")
    const digest = match?.[1] ? hex(Uint8Array.from(atob(match[1]), char => char.charCodeAt(0))) : match?.[2]
    if (!digest) throw pluginDiagnostics.AGENT_PLUGIN_SOURCE_UNPINNED({ plugin: key })
    return { kind: "archive", digest, url: input.url }
  }
  const source = { ...normalizeWorkspaceSourceMetadata(key, input).source }
  const origin = readSourceOrigin(source)
  const kind = origin?.kind
  const ref = origin?.ref
  const pinned = kind === "github" ? typeof ref === "string" && /^[0-9a-f]{40}$/.test(ref) : typeof kind === "string" && localSourceNames.has(kind)
  if (!pinned) throw pluginDiagnostics.AGENT_PLUGIN_SOURCE_UNPINNED({ plugin: key })
  return { kind: "source", source }
}

function addPluginFile(files: PluginFiles, key: string, path: string, file: PluginFile): void {
  const normalized = path.replace(/^(?:\.\/)+/, "")
  if (!isSafeRelativePath(normalized)) {
    throw pluginDiagnostics.AGENT_PLUGIN_PATH_ESCAPES_ROOT({ path, plugin: key })
  }
  files.set(normalized, file)
}

async function readPluginArchive(key: string, bytes: Uint8Array<ArrayBuffer>): Promise<PluginFiles> {
  const entries = await readTarGzip(bytes).catch(() => {
    throw pluginDiagnostics.AGENT_PLUGIN_SOURCE_INVALID({ plugin: key, problem: "The tar archive is malformed or incomplete." })
  })
  const files: PluginFiles = new Map()
  for (const entry of unwrapTarFiles(entries)) addPluginFile(files, key, entry.path, { bytes: entry.bytes, mode: entry.mode })
  return files
}

async function readPluginFiles(key: string, source: Exclude<ResolvedPluginSource, { kind: "local" }>): Promise<{ digest: string, files: PluginFiles }> {
  if (source.kind === "archive") {
    const response = await fetch(source.url)
    if (!response.ok) throw pluginDiagnostics.AGENT_PLUGIN_ARCHIVE_UNAVAILABLE({ plugin: key, status: response.status, url: source.url })
    const bytes = new Uint8Array(await response.arrayBuffer())
    const actual = await sha256(bytes)
    if (hex(actual) !== source.digest) {
      throw pluginDiagnostics.AGENT_PLUGIN_ARCHIVE_INTEGRITY_MISMATCH({ actual: `sha256-${btoa(String.fromCharCode(...actual))}`, plugin: key, url: source.url })
    }
    return { digest: source.digest, files: await readPluginArchive(key, bytes) }
  }
  const context = { rootDir: process.cwd(), source: key, workspace: "agent-plugins" }
  await source.source.prepare?.(context)
  const items = await source.source.getItems?.(context) ?? await Promise.all((await source.source.getKeys(context)).map(async item => await source.source.getItem(item, context)))
  const files: PluginFiles = new Map()
  const encoder = new TextEncoder()
  for (const item of items) {
    if (item.content === undefined) continue
    addPluginFile(files, key, item.path ?? item.key, { bytes: typeof item.content === "string" ? encoder.encode(item.content) : item.content, mode: item.metadata?.gitMode === "100755" ? 0o755 : 0o644 })
  }
  const listing = [...files].sort(([left], [right]) => left < right ? -1 : 1).map(([path, file]) => [encoder.encode(`${path}\0${file.mode}\0${file.bytes.byteLength}\0`), file.bytes])
  return { digest: hex(await sha256(new Uint8Array(await new Blob(listing.flat()).arrayBuffer()))), files }
}

let nodeFsPromise: Promise<PluginFileSystem> | undefined

async function nodePluginFileSystem(): Promise<PluginFileSystem> {
  return await (nodeFsPromise ??= (async () => {
    const { readdir, readFile, realpath, stat } = await import("node:fs/promises")
    return {
      kind: async (path) => {
        try {
          const stats = await stat(path)
          return stats.isDirectory() ? "directory" : stats.isFile() ? "file" : "other"
        }
        catch (error) {
          const code = isRecord(error) ? error.code : undefined
          if (code === "ENOENT" || code === "ENOTDIR") return undefined
          throw error
        }
      },
      list: async path => await readdir(path),
      listEntries: async (path) => {
        const entries = await readdir(path, { withFileTypes: true })
        return entries.map((entry): PluginDirectoryEntry => ({
          kind: entry.isSymbolicLink() ? "symlink" : entry.isFile() ? "file" : entry.isDirectory() ? "directory" : "other",
          name: entry.name,
        }))
      },
      readFile: async path => await readFile(path),
      realpath: async path => await realpath(path),
    }
  })())
}

function memoryPluginFileSystem(root: string, files: PluginFiles): PluginFileSystem {
  const directories = new Map<string, Map<string, PluginDirectoryEntry>>()
  const ensureDir = (dir: string): Map<string, PluginDirectoryEntry> => {
    let entries = directories.get(dir)
    if (!entries) {
      entries = new Map()
      directories.set(dir, entries)
    }
    return entries
  }
  for (const filePath of files.keys()) {
    const parts = filePath.split("/")
    let current = ""
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!
      const isFile = i === parts.length - 1
      const entries = ensureDir(current)
      if (!entries.has(part)) entries.set(part, { kind: isFile ? "file" : "directory", name: part })
      current = current ? `${current}/${part}` : part
    }
  }
  const entryLists = new Map<string, PluginDirectoryEntry[]>()
  const nameLists = new Map<string, string[]>()
  for (const [dir, entries] of directories) {
    const list = [...entries.values()]
    entryLists.set(dir, list)
    nameLists.set(dir, list.map(entry => entry.name))
  }
  const inside = (path: string) => path === root ? "" : path.slice(root.length + 1)
  return {
    kind: async (path) => {
      const rel = inside(path)
      return files.has(rel) ? "file" : directories.has(rel) ? "directory" : undefined
    },
    list: async path => [...(nameLists.get(inside(path)) ?? [])],
    listEntries: async path => [...(entryLists.get(inside(path)) ?? [])],
    readFile: async path => files.get(inside(path))!.bytes,
    realpath: path => path,
  }
}

async function materializePluginFiles(directory: string, files: PluginFiles): Promise<void> {
  const { existsSync } = await import("node:fs")
  const { mkdir, rename, rm, writeFile } = await import("node:fs/promises")
  if (existsSync(directory)) return
  const staging = `${directory}.${crypto.randomUUID()}.tmp`
  const dirs = new Set<string>([staging])
  for (const path of files.keys()) dirs.add(dirname(join(staging, path)))
  async function runWorkers<T>(items: T[], operation: (item: T) => Promise<unknown>) {
    let next = 0
    const worker = async () => {
      while (next < items.length) await operation(items[next++]!)
    }
    await Promise.all(Array.from({ length: Math.min(16, items.length) }, worker))
  }
  await runWorkers([...dirs], dir => mkdir(dir, { recursive: true }))
  await runWorkers([...files.entries()], ([path, file]) => writeFile(join(staging, path), file.bytes, { mode: file.mode }))
  try {
    await rename(staging, directory)
  }
  catch (error) {
    await rm(staging, { force: true, recursive: true })
    if (!existsSync(directory)) throw error
  }
}

export interface OpenedPluginSource {
  data: string
  files: PluginFileSystem
  processHost: boolean
  root: string
}

/** Give the loader the root, the data directory, and the filesystem of the plugin `key` of the Agent `agent`. */
export async function openPluginSource(options: { agent: string, dataDir?: string, key: string, source: ResolvedPluginSource }): Promise<OpenedPluginSource> {
  const { key, source } = options
  if (isWorkersRuntime()) {
    if (source.kind === "local") {
      throw pluginDiagnostics.AGENT_PLUGIN_SOURCE_INVALID({ plugin: key, problem: "a local directory needs a host with a filesystem." })
    }
    const root = `/vitehub/plugins/${key}/root`
    return { data: `/vitehub/plugins/${key}/data`, files: memoryPluginFileSystem(root, (await readPluginFiles(key, source)).files), processHost: false, root }
  }
  const base = resolve(options.dataDir ?? join(".vitehub", "data"), "plugins", encodeURIComponent(options.agent), key)
  const opened = { data: join(base, "data"), files: await nodePluginFileSystem(), processHost: true }
  if (source.kind === "local") return { ...opened, root: resolve(source.path) }
  if (source.kind === "archive") {
    const root = join(base, `root-v3@${source.digest}`)
    const { existsSync } = await import("node:fs")
    if (existsSync(root)) return { ...opened, root }
  }
  const { digest, files } = await readPluginFiles(key, source)
  const root = join(base, source.kind === "archive" ? `root-v3@${digest}` : `root@${digest}`)
  await materializePluginFiles(root, files)
  return { ...opened, root }
}

/** Create `PLUGIN_DATA` of a loaded plugin before a subprocess of the plugin starts, and return its path. */
export async function ensurePluginData(plugin: Pick<LoadedPlugin, "data">): Promise<string> {
  const { mkdir } = await import("node:fs/promises")
  await mkdir(plugin.data, { recursive: true })
  return plugin.data
}
