import { posix } from "node:path"

import { resolveWorkspaceStoreTarget } from "./storage/target.ts"
import { getWorkspaceReplacement, requireWorkspaceReplacement } from "./storage/replacement.ts"
import { isWorkspaceError, workspaceError } from "./core/errors.ts"
import { normalizeSafeWorkspacePath } from "./core/path.ts"

import type { Workspace } from "./core/types.ts"

interface CopiedTree {
  directories: string[]
  files: { content: Uint8Array, mediaType?: string, path: string }[]
}

async function readTree(workspace: Workspace, from: string, to: string, type: "file" | "directory", mediaType?: string): Promise<CopiedTree> {
  if (type === "file") {
    return { directories: [], files: [{ content: await workspace.readFile(from, { encoding: "binary" }), mediaType, path: to }] }
  }
  const entries = await workspace.list(from, { recursive: true })
  const target = (path: string) => posix.join(to, posix.relative(from, path))
  return {
    directories: [to, ...entries.filter(entry => entry.type === "directory").map(entry => target(entry.path))].sort((left, right) => left.length - right.length),
    files: await Promise.all(entries.filter(entry => entry.type === "file").map(async entry => ({
      content: await workspace.readFile(entry.path, { encoding: "binary" }),
      mediaType: entry.mediaType,
      path: target(entry.path),
    }))),
  }
}

async function writeTree(workspace: Workspace, tree: CopiedTree): Promise<void> {
  for (const directory of tree.directories) await workspace.mkdir(directory, { recursive: true })
  for (const file of tree.files) await workspace.writeFile(file.path, file.content, { mediaType: file.mediaType })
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

export async function appendWorkspaceFile(workspace: Workspace, path: string, content: string): Promise<void> {
  let current = ""
  try {
    current = String(await workspace.readFile(path))
  }
  catch (error) {
    if (!isWorkspaceError(error)) throw error
  }
  await workspace.writeFile(path, `${current}${content}`)
}
