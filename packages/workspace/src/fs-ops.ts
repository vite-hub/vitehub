import { posix } from "node:path"

import { resolveWorkspaceStoreTarget } from "./storage/target.ts"
import { isWorkspaceError, workspaceError } from "./core/errors.ts"

import type { Workspace } from "./core/types.ts"

interface CopiedFile {
  content: Uint8Array
  mediaType?: string
  path: string
}

interface CopiedTree {
  directories: string[]
  files: CopiedFile[]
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
  await Promise.all(tree.files.map(async file => await workspace.writeFile(file.path, file.content, { mediaType: file.mediaType })))
}

async function replaceTree(workspace: Workspace, to: string, tree: CopiedTree): Promise<void> {
  await workspace.rm(to, { recursive: true, force: true })
  await writeTree(workspace, tree)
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

  const destination = await workspace.exists(to) ? await workspace.stat(to) : undefined
  if (destination && !overwrite) throw workspaceError(`[vitehub] Workspace path already exists: ${to}.`)

  const copied = await readTree(workspace, from, to, source.type, source.mediaType)
  if (!destination || (source.type === "file" && destination.type === "file")) return await writeTree(workspace, copied)

  const previous = await readTree(workspace, to, to, destination.type, destination.mediaType)
  try {
    await replaceTree(workspace, to, copied)
  }
  catch (error) {
    try {
      await replaceTree(workspace, to, previous)
    }
    catch (restoreError) {
      throw workspaceError(`[vitehub] Workspace copy failed and could not restore the destination: ${to}.`, { cause: new AggregateError([error, restoreError]) })
    }
    throw error
  }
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
