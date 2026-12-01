import { AsyncLocalStorage } from "node:async_hooks"
import { Buffer } from "node:buffer"
import { posix } from "node:path"

import { resolveWorkspaceStoreTarget } from "./storage/target.ts"
import { workspaceError } from "./core/errors.ts"
import { contentToBytes, normalizeSafeWorkspacePath } from "./core/path.ts"

import type { Workspace, WorkspaceContent, WriteFileOptions } from "./core/types.ts"

async function ensureMissingOrReplaceable(workspace: Workspace, path: string, overwrite = false): Promise<void> {
  if (!await workspace.exists(path)) return
  if (!overwrite) throw workspaceError(`[vitehub] Workspace path already exists: ${path}.`)
  await workspace.rm(path, { recursive: true, force: true })
}

export async function copyWorkspacePath(workspace: Workspace, from: string, to: string, overwrite = false): Promise<void> {
  if (from === to) throw workspaceError("[vitehub] Source and destination must be different.")

  const source = await workspace.stat(from)
  if (source.type === "directory" && to.startsWith(`${from}/`)) {
    throw workspaceError("[vitehub] Destination cannot be nested inside the source directory.")
  }
  if (from.startsWith(`${to}/`)) {
    throw workspaceError("[vitehub] Destination cannot contain the source.")
  }

  if (overwrite && await (await resolveWorkspaceStoreTarget(workspace))?.containsPath?.(to, from)) {
    throw workspaceError("[vitehub] Destination cannot contain the source.")
  }

  await ensureMissingOrReplaceable(workspace, to, overwrite)

  if (source.type === "file") {
    const content = await workspace.readFile(from, { encoding: "binary" })
    await workspace.writeFile(to, content, { mediaType: source.mediaType })
    return
  }

  const entries = await workspace.list(from, { recursive: true })
  await workspace.mkdir(to, { recursive: true })

  const directories = entries.filter(entry => entry.type === "directory").sort((left, right) => left.path.length - right.path.length)
  for (const entry of directories) {
    await workspace.mkdir(posix.join(to, posix.relative(from, entry.path)), { recursive: true })
  }

  await Promise.all(entries.filter(entry => entry.type === "file").map(async (entry) => {
    const content = await workspace.readFile(entry.path, { encoding: "binary" })
    await workspace.writeFile(posix.join(to, posix.relative(from, entry.path)), content, { mediaType: entry.mediaType })
  }))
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
      const base = await workspace.exists(path) ? await workspace.readFile(path, { encoding: "binary" }) : undefined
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
