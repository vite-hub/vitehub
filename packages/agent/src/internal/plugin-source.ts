/*
 * Sources of Agent Plugins packages for `agentPlugins()`: a local directory, a Workspace Source, or a served archive.
 *
 * `resolvePluginSource` checks a source when the Agent is defined: a remote source must be pinned, by a full commit
 * SHA for `github()` and by `integrity` for `pluginArchive()`. `openPluginSource` then gives the loader a plugin root
 * and its filesystem. A local directory loads in place. A remote source is copied once to
 * `<dataDir>/plugins/<agent>/<key>/root@<digest>`, and a host without a filesystem keeps the files in memory.
 * `PLUGIN_DATA` is `<dataDir>/plugins/<agent>/<key>/data`: it does not depend on the digest, so it stays when the
 * source changes.
 *
 * This module does not read `plugin.json` or any component. The loader does that.
 */
import { dirname, join, resolve } from "node:path"

import { isLexicallyContained } from "@vite-hub/internal/agent-plugins"
import { isRecord } from "@vite-hub/internal/object"
import { normalizeWorkspaceSourceMetadata } from "@vite-hub/workspace/source-metadata"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { isWorkersRuntime } from "./workers-runtime.ts"

import type { LoadedPlugin, PluginFileSystem } from "./plugin-loader.ts"
import type { WorkspaceSource, WorkspaceSourceInput } from "@vite-hub/workspace"

export const pluginArchiveKind = "vitehub.agent-plugin-archive"

export interface PluginArchiveSource {
  kind: typeof pluginArchiveKind
  /** The URL of the `.tar.gz` archive of the plugin. */
  url: string
  /** The `sha256-<base64>` digest of the archive. */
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

/** Check the source of the plugin `key` and throw `AGENT_PLUGIN_SOURCE_UNPINNED` for a remote that can change. */
export function resolvePluginSource(key: string, input: AgentPluginSource): ResolvedPluginSource {
  if (typeof input === "string") return { kind: "local", path: input }
  if (isPluginArchiveSource(input)) {
    const digest = /^sha256-([A-Za-z0-9+/]{43}=)$/.exec(input.integrity ?? "")?.[1]
    if (!digest) throw agentDiagnostics.AGENT_PLUGIN_SOURCE_UNPINNED({ plugin: key })
    return { kind: "archive", digest: hex(Uint8Array.from(atob(digest), char => char.charCodeAt(0))), url: input.url }
  }
  const { source } = normalizeWorkspaceSourceMetadata(key, input)
  const ref = isRecord(source.fingerprint) ? source.fingerprint.ref : undefined
  const pinned = source.name === "github"
    ? typeof ref === "string" && /^[0-9a-f]{40}$/.test(ref)
    : source.name !== "fetch" && source.name !== "mcpResources"
  if (!pinned) throw agentDiagnostics.AGENT_PLUGIN_SOURCE_UNPINNED({ plugin: key })
  return { kind: "source", source }
}

function addPluginFile(files: PluginFiles, key: string, path: string, file: PluginFile): void {
  const normalized = path.replace(/^(?:\.\/)+/, "")
  if (normalized.startsWith("/") || normalized.includes("\\") || !isLexicallyContained(normalized)) {
    throw agentDiagnostics.AGENT_PLUGIN_PATH_ESCAPES_ROOT({ path, plugin: key })
  }
  files.set(normalized, file)
}

async function readPluginArchive(key: string, bytes: Uint8Array<ArrayBuffer>): Promise<PluginFiles> {
  const tar = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())
  const text = (offset: number, length: number) => new TextDecoder().decode(tar.subarray(offset, offset + length)).replace(/\0.*$/s, "")
  const entries: Array<{ file: PluginFile, path: string }> = []
  const invalidArchive = () => agentDiagnostics.AGENT_PLUGIN_SOURCE_INVALID({ plugin: key, problem: "The tar archive is malformed or incomplete." })
  let longPath: string | undefined
  for (let offset = 0; offset + 512 <= tar.length && tar[offset] !== 0;) {
    const size = Number.parseInt(text(offset + 124, 12).trim() || "0", 8)
    const type = text(offset + 156, 1)
    const start = offset + 512
    const end = start + size
    if (!Number.isSafeInteger(size) || size < 0 || end > tar.length) throw invalidArchive()
    if (type === "L") longPath = text(start, size)
    else if (type === "x") {
      for (let record = start; record < end;) {
        const space = tar.indexOf(32, record)
        if (space < record || space >= end) throw invalidArchive()
        const length = Number(text(record, space - record))
        const next = record + length
        if (!Number.isSafeInteger(length) || next <= space + 1 || next > end || tar[next - 1] !== 10) throw invalidArchive()
        const field = text(space + 1, next - space - 2)
        if (field.startsWith("path=")) longPath = field.slice(5)
        record = next
      }
    }
    else if (type === "" || type === "0") {
      entries.push({
        file: { bytes: tar.slice(start, end), mode: Number.parseInt(text(offset + 100, 8).trim() || "644", 8) },
        path: longPath ?? [text(offset + 345, 155), text(offset, 100)].filter(Boolean).join("/"),
      })
    }
    if (type !== "x" && type !== "L") longPath = undefined
    offset += 512 + Math.ceil(size / 512) * 512
  }
  const [first] = entries[0]?.path.split("/") ?? []
  const wrapped = entries.every(entry => entry.path.startsWith(`${first}/`))
  const files: PluginFiles = new Map()
  for (const entry of entries) addPluginFile(files, key, wrapped ? entry.path.slice(first!.length + 1) : entry.path, entry.file)
  return files
}

async function readPluginFiles(key: string, source: Exclude<ResolvedPluginSource, { kind: "local" }>): Promise<{ digest: string, files: PluginFiles }> {
  if (source.kind === "archive") {
    const response = await fetch(source.url)
    if (!response.ok) throw agentDiagnostics.AGENT_PLUGIN_ARCHIVE_UNAVAILABLE({ plugin: key, status: response.status, url: source.url })
    const bytes = new Uint8Array(await response.arrayBuffer())
    const actual = await sha256(bytes)
    if (hex(actual) !== source.digest) {
      throw agentDiagnostics.AGENT_PLUGIN_ARCHIVE_INTEGRITY_MISMATCH({ actual: `sha256-${btoa(String.fromCharCode(...actual))}`, plugin: key, url: source.url })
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

async function nodePluginFileSystem(): Promise<PluginFileSystem> {
  const { statSync } = await import("node:fs")
  const { readdir, readFile, realpath } = await import("node:fs/promises")
  return {
    kind: async (path) => {
      const stats = statSync(path, { throwIfNoEntry: false })
      return stats && (stats.isDirectory() ? "directory" : stats.isFile() ? "file" : "other")
    },
    list: async path => await readdir(path),
    readFile: async path => await readFile(path),
    realpath: async path => await realpath(path),
  }
}

function memoryPluginFileSystem(root: string, files: PluginFiles): PluginFileSystem {
  const inside = (path: string) => path === root ? "" : path.slice(root.length + 1)
  const children = (path: string) => [...files.keys()].filter(file => !inside(path) || file.startsWith(`${inside(path)}/`))
  return {
    kind: async path => files.has(inside(path)) ? "file" : children(path).length ? "directory" : undefined,
    list: async path => [...new Set(children(path).map(file => file.slice(inside(path) ? inside(path).length + 1 : 0).split("/")[0]!))],
    readFile: async path => files.get(inside(path))!.bytes,
    realpath: path => path,
  }
}

async function materializePluginFiles(directory: string, files: PluginFiles): Promise<void> {
  const { existsSync } = await import("node:fs")
  const { mkdir, rename, rm, writeFile } = await import("node:fs/promises")
  if (existsSync(directory)) return
  const staging = `${directory}.${crypto.randomUUID()}.tmp`
  for (const [path, file] of files) {
    await mkdir(dirname(join(staging, path)), { recursive: true })
    await writeFile(join(staging, path), file.bytes, { mode: file.mode })
  }
  await mkdir(staging, { recursive: true })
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
      throw agentDiagnostics.AGENT_PLUGIN_SOURCE_INVALID({ plugin: key, problem: "a local directory needs a host with a filesystem." })
    }
    const root = `/vitehub/plugins/${key}/root`
    return { data: `/vitehub/plugins/${key}/data`, files: memoryPluginFileSystem(root, (await readPluginFiles(key, source)).files), processHost: false, root }
  }
  const base = resolve(options.dataDir ?? join(".vitehub", "data"), "plugins", encodeURIComponent(options.agent), key)
  const opened = { data: join(base, "data"), files: await nodePluginFileSystem(), processHost: true }
  if (source.kind === "local") return { ...opened, root: resolve(source.path) }
  const { digest, files } = await readPluginFiles(key, source)
  const root = join(base, `root@${digest}`)
  await materializePluginFiles(root, files)
  return { ...opened, root }
}

/** Create `PLUGIN_DATA` of a loaded plugin before a subprocess of the plugin starts, and return its path. */
export async function ensurePluginData(plugin: Pick<LoadedPlugin, "data">): Promise<string> {
  const { mkdir } = await import("node:fs/promises")
  await mkdir(plugin.data, { recursive: true })
  return plugin.data
}
