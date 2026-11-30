import { posix } from "node:path"

import { resolveWorkspaceStoreTarget } from "./storage/target.ts"
import { isWorkspaceConflict, workspaceError } from "./core/errors.ts"

import type { Workspace } from "./core/types.ts"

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

async function inAppendQueue(workspace: Workspace, path: string, append: () => Promise<void>): Promise<void> {
  const queues = appendQueues.get(workspace) ?? new Map<string, Promise<void>>()
  appendQueues.set(workspace, queues)
  const previous = queues.get(path) ?? Promise.resolve()
  const current = previous.then(append, append)
  const settled = current.then(() => undefined, () => undefined)
  queues.set(path, settled)
  try {
    await current
  }
  finally {
    if (queues.get(path) === settled) queues.delete(path)
  }
}

async function readAppendBase(workspace: Workspace, path: string): Promise<{ content: string, digest: string | null }> {
  if (!await workspace.exists(path)) return { content: "", digest: null }
  const { digest } = await workspace.stat(path)
  if (digest === undefined) throw workspaceError(`[vitehub] Workspace Store returned no digest for ${path}, so appendFile cannot detect a concurrent write.`)
  return { content: await workspace.readFile(path), digest }
}

const appendAttempts = 20

export async function appendWorkspaceFile(workspace: Workspace, path: string, content: string): Promise<void> {
  await inAppendQueue(workspace, path, async () => {
    if (!(await workspace.capabilities?.())?.conditionalWrites) {
      const current = await workspace.exists(path) ? await workspace.readFile(path) : ""
      await workspace.writeFile(path, `${current}${content}`)
      return
    }
    for (let attempt = 1; ; attempt++) {
      const base = await readAppendBase(workspace, path)
      try {
        await workspace.writeFile(path, `${base.content}${content}`, { ifDigest: base.digest })
        return
      }
      catch (error) {
        if (!isWorkspaceConflict(error) || attempt === appendAttempts) throw error
      }
    }
  })
}
