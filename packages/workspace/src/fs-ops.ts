import { posix } from "node:path"

import { resolveWorkspaceStoreTarget } from "./storage/target.ts"
import { isWorkspaceError, workspaceError } from "./core/errors.ts"
import { readStoredFile } from "./core/path.ts"

import type { MkdirOptions, Workspace, WorkspaceContent, WriteFileOptions } from "./core/types.ts"

type PreparedWrite = () => Promise<string>
type PreparedMkdir = () => Promise<void>

export interface WorkspaceReplacementWrites {
  prepareFileWrite(path: string, content: WorkspaceContent, options?: WriteFileOptions, replacing?: string): Promise<PreparedWrite>
  prepareMkdir(path: string, options?: MkdirOptions, replacing?: string): Promise<PreparedMkdir>
}

export const workspaceReplacementWrites = new WeakMap<object, WorkspaceReplacementWrites>()

export function isReplacedWorkspacePath(path: string, replacing?: string): boolean {
  return replacing !== undefined && (path === replacing || path.startsWith(`${replacing}/`))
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

  const replace = await workspace.exists(to)
  if (replace && !overwrite) throw workspaceError(`[vitehub] Workspace path already exists: ${to}.`)
  const replacement = replace ? workspaceReplacementWrites.get(workspace) : undefined
  const writes: Array<() => Promise<unknown>> = []

  async function copyFile(from: string, path: string, mediaType?: string) {
    const content = await readStoredFile(workspace, from)
    const options = { mediaType }
    if (replacement) writes.push(await replacement.prepareFileWrite(path, content, options, to))
    else await workspace.writeFile(path, content, options)
  }

  async function copyDirectory(path: string) {
    const options = { recursive: true }
    if (replacement) writes.push(await replacement.prepareMkdir(path, options, to))
    else await workspace.mkdir(path, options)
  }

  if (replace && !replacement) await workspace.rm(to, { recursive: true, force: true })
  if (source.type === "file") {
    await copyFile(from, to, source.mediaType)
  }
  else {
    const entries = await workspace.list(from, { recursive: true })
    await copyDirectory(to)
    const directories = entries.filter(entry => entry.type === "directory").sort((left, right) => left.path.length - right.path.length)
    for (const entry of directories) await copyDirectory(posix.join(to, posix.relative(from, entry.path)))
    for (const entry of entries) {
      if (entry.type === "file") await copyFile(entry.path, posix.join(to, posix.relative(from, entry.path)), entry.mediaType)
    }
  }

  if (replacement) await workspace.rm(to, { recursive: true, force: true })
  for (const write of writes) await write()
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
