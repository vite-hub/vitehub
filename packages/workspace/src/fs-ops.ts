import { AsyncLocalStorage } from "node:async_hooks"
import { Buffer } from "node:buffer"
import { posix } from "node:path"
import { mapWithLimit } from "@vite-hub/internal/concurrency"

import { resolveWorkspaceStoreTarget } from "./storage/target.ts"
import { getWorkspaceReplacement, requireWorkspaceReplacement } from "./storage/replacement.ts"
import { workspaceError } from "./core/errors.ts"
import { contentToBytes, normalizeSafeWorkspacePath, readStoredFile } from "./core/path.ts"

import type { Workspace, WorkspaceContent, WriteFileOptions } from "./core/types.ts"

interface CopiedTree {
  directories: string[]
  files: { content: WorkspaceContent, mediaType?: string, path: string }[]
}

const treeOpConcurrency = 16

async function readTree(workspace: Workspace, from: string, to: string, type: "file" | "directory", mediaType?: string): Promise<CopiedTree> {
  if (type === "file") {
    return { directories: [], files: [{ content: await readStoredFile(workspace, from), mediaType, path: to }] }
  }
  const entries = await workspace.list(from, { recursive: true })
  const target = (path: string) => posix.join(to, posix.relative(from, path))
  return {
    directories: [to, ...entries.filter(entry => entry.type === "directory").map(entry => target(entry.path))].sort((left, right) => left.length - right.length),
    files: await mapWithLimit(entries.filter(entry => entry.type === "file"), treeOpConcurrency, async entry => ({
      content: await readStoredFile(workspace, entry.path),
      mediaType: entry.mediaType,
      path: target(entry.path),
    })),
  }
}

async function writeTree(workspace: Workspace, tree: CopiedTree): Promise<void> {
  if (tree.directories.length) {
    await workspace.mkdir(tree.directories[0]!, { recursive: true })
    await mapWithLimit(tree.directories.slice(1), treeOpConcurrency, async directory => await workspace.mkdir(directory, { recursive: true }))
  }
  await mapWithLimit(tree.files, treeOpConcurrency, async file => await workspace.writeFile(file.path, file.content, { mediaType: file.mediaType }))
}

export async function copyWorkspacePath(workspace: Workspace, from: string, to: string, overwrite = false): Promise<void> {
  from = normalizeSafeWorkspacePath(from, { allowReserved: true })
  to = normalizeSafeWorkspacePath(to, { allowReserved: true })
  if (from === to) throw workspaceError("[vitehub] Source and destination must be different.")

  const source = await workspace.stat(from)
  if (source.type === "directory" && to.startsWith(`${from}/`)) {
    throw workspaceError("[vitehub] Destination cannot be nested inside the source directory.")
  }
  if (from.startsWith(`${to}/`)) {
    throw workspaceError("[vitehub] Destination cannot contain the source.")
  }

  const storeTarget = overwrite ? await resolveWorkspaceStoreTarget(workspace) : undefined
  if (await storeTarget?.containsPath?.(to, from)) {
    throw workspaceError("[vitehub] Destination cannot contain the source.")
  }

  const destination = await workspace.exists(to) ? await workspace.stat(to) : undefined
  if (destination && !overwrite) throw workspaceError(`[vitehub] Workspace path already exists: ${to}.`)

  const copied = await readTree(workspace, from, to, source.type, source.mediaType)
  if (!destination) return await writeTree(workspace, copied)

  const removeTree = source.type === "directory" || destination.type === "directory"
    || Boolean(await storeTarget?.hasFileDescendants?.(to))
  const replace = getWorkspaceReplacement(workspace)
  if (!removeTree && !replace) return await writeTree(workspace, copied)
  await (replace ?? requireWorkspaceReplacement(workspace))({ ...copied, path: to, removeTree })
}

const appendQueues = new WeakMap<Workspace, Map<string, Promise<void>>>()
const activeAppends = new AsyncLocalStorage<readonly { name: string, path: string, active: boolean }[]>()

export const appendCondition = Symbol.for("vitehub.workspace.appendCondition")
export type AppendWriteOptions = WriteFileOptions & {
  [appendCondition]?: { base: WorkspaceContent | undefined, onConflict: (error: unknown) => void }
}

async function inAppendQueue(workspace: Workspace, path: string, append: () => Promise<void>): Promise<void> {
  const parents = activeAppends.getStore() ?? []
  if (parents.some(parent => parent.active && parent.name === workspace.name && parent.path === path)) {
    throw workspaceError(`[vitehub] Workspace write hooks cannot reenter appendFile for ${path}.`)
  }
  const queues = appendQueues.get(workspace) ?? new Map<string, Promise<void>>()
  appendQueues.set(workspace, queues)
  const previous = queues.get(path) ?? Promise.resolve()
  const entry = { name: workspace.name, path, active: true }
  const current = previous.then(async () => await activeAppends.run([...parents, entry], append))
  const settled = current.then(() => undefined, () => undefined)
  queues.set(path, settled)
  try {
    await current
  }
  finally {
    entry.active = false
    if (queues.get(path) === settled) queues.delete(path)
  }
}

function appendContent(base: WorkspaceContent | undefined, suffix: string): WorkspaceContent {
  if (base === undefined || typeof base === "string") return `${base ?? ""}${suffix}`
  const bytes = Buffer.from(base)
  const text = bytes.toString("utf8")
  return bytes.equals(Buffer.from(text)) ? `${text}${suffix}` : Buffer.concat([bytes, contentToBytes(suffix)])
}

const appendAttempts = 20

export async function appendWorkspaceFile(workspace: Workspace, path: string, content: string): Promise<void> {
  path = normalizeSafeWorkspacePath(path, { allowReserved: true })
  await inAppendQueue(workspace, path, async () => {
    for (let attempt = 1; ; attempt++) {
      const base = await workspace.exists(path) ? await readStoredFile(workspace, path) : undefined
      let conflict: { error: unknown } | undefined
      const options: AppendWriteOptions = { preservePath: true, [appendCondition]: { base, onConflict: error => { conflict = { error } } } }
      try {
        await workspace.writeFile(path, appendContent(base, content), options)
        return
      }
      catch (error) {
        if (!conflict || conflict.error !== error || attempt === appendAttempts) throw error
      }
    }
  })
}
