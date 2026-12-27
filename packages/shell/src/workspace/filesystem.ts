import { Buffer } from "node:buffer"
import { posix } from "node:path"

import type {
  BufferEncoding,
  CpOptions,
  FileContent,
  FsStat,
  IFileSystem,
  MkdirOptions,
  RmOptions,
} from "just-bash"

import type {
  ReadonlyShellWorkspace,
  ShellContent,
  ShellEntry,
  ShellReadFileOptions,
  ShellStat,
  WritableShellWorkspace,
} from "./types.ts"
import { shellErrorDiagnostics } from "../error-diagnostics.ts"

export type WorkspaceFileEncoding = BufferEncoding | "utf16le" | "utf-16le" | "ucs2" | "ucs-2"

export interface WorkspaceShellFileSystem extends IFileSystem {
  readonly writeFs: boolean
  readFile(path: string, options?: ReadFileOptions | WorkspaceFileEncoding): Promise<string>
  writeFile(path: string, content: FileContent, options?: WriteFileOptions | WorkspaceFileEncoding): Promise<void>
  appendFile(path: string, content: FileContent, options?: WriteFileOptions | WorkspaceFileEncoding): Promise<void>
}

export interface WritableWorkspaceFsOptions {
  /**
   * Skip recursive listings after mutations once the index is warm.
   * Enable only when listing changes occur through this mount and these operations only add,
   * copy, move, or remove the requested paths and their ancestors or descendants.
   */
  incrementalPathIndex?: boolean
}

export const workspaceMountPoint = "/workspace"
export const devNullPath = "/dev/null"

interface DirentEntry {
  name: string
  isFile: boolean
  isDirectory: boolean
  isSymbolicLink: boolean
}

interface ReadFileOptions {
  encoding?: WorkspaceFileEncoding | null
}

interface WriteFileOptions {
  encoding?: WorkspaceFileEncoding
}

function createEscapeError(path: string) {
  return shellErrorDiagnostics.SHELL_R0013({ message: `[vitehub] Workspace path escapes the workspace root: "${path}".` })
}

function createReadonlyError() {
  return shellErrorDiagnostics.SHELL_R0014({ message: "[vitehub] Workspace filesystem is read-only." })
}

function isUtf16Encoding(encoding?: WorkspaceFileEncoding | null): boolean {
  return encoding === "utf16le" || encoding === "utf-16le" || encoding === "ucs2" || encoding === "ucs-2"
}

function toShellContent(content: ShellContent, encoding?: WorkspaceFileEncoding): Uint8Array {
  if (typeof content !== "string") return content
  if (encoding === "base64") {
    const decoded = atob(content)
    const bytes = new Uint8Array(decoded.length)
    for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index)
    return bytes
  }
  if (encoding === "hex") {
    const bytes = new Uint8Array(content.length / 2)
    for (let index = 0; index < content.length; index += 2) {
      bytes[index / 2] = Number.parseInt(content.slice(index, index + 2), 16)
    }
    return bytes
  }
  if (encoding === "binary" || encoding === "latin1") {
    return Uint8Array.from(Buffer.from(content, "latin1"))
  }
  if (isUtf16Encoding(encoding)) {
    return Uint8Array.from(Buffer.from(content, "utf16le"))
  }
  return new TextEncoder().encode(content)
}

function decodeContent(content: Uint8Array, encoding?: WorkspaceFileEncoding | null) {
  if (encoding === "base64" || encoding === "hex" || encoding === "latin1" || encoding === "binary") {
    return Buffer.from(content).toString(encoding)
  }
  if (isUtf16Encoding(encoding)) return Buffer.from(content).toString("utf16le")
  return new TextDecoder().decode(content)
}

function normalizeInputPath(path: string) {
  return path.replace(/\\/g, "/")
}

function normalizeAbsolutePath(path: string) {
  const normalized = posix.normalize(path)
  return normalized === "." ? "/" : normalized
}

function statFromEntry(entry: ShellStat | ShellEntry): FsStat {
  return {
    isDirectory: entry.type === "directory",
    isFile: entry.type === "file",
    isSymbolicLink: false,
    mode: entry.type === "directory" ? 0o040755 : 0o100644,
    mtime: new Date(0),
    size: entry.type === "file" ? entry.size || 0 : 0,
  }
}

function isMissingWorkspacePath(error: unknown) {
  return error instanceof Error && /Workspace (?:path|file) does not exist:/.test(error.message)
}

const storedFileReadOptions = { encoding: "binary", [Symbol.for("vitehub.workspace.stored-file-read")]: true } as const
const workspaceCopyConcurrency = 16

async function mapWithLimit<TItem>(items: readonly TItem[], limit: number, run: (item: TItem) => Promise<void>): Promise<void> {
  let next = 0
  let firstFailure: { error: unknown } | undefined
  async function worker(): Promise<void> {
    try {
      while (!firstFailure && next < items.length) {
        const index = next++
        await run(items[index]!)
      }
    }
    catch (error) {
      firstFailure ??= { error }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  if (firstFailure) throw firstFailure.error
}

async function copyWorkspacePath(workspace: WritableShellWorkspace, from: string, to: string, missingDirectory?: () => Error): Promise<string[]> {
  const source = await workspace.stat(from)
  if (source.type === "file") {
    if (missingDirectory) throw missingDirectory()
    await workspace.writeFile(to, await workspace.readFile(from, storedFileReadOptions))
    return to ? [to] : []
  }

  const entries = await workspace.list(from, { recursive: true })
  const directories = entries.filter(entry => entry.type === "directory").sort((left, right) => left.path.length - right.path.length)
  const files = entries.filter(entry => entry.type === "file").sort((left, right) => left.path.localeCompare(right.path))

  const copied: string[] = []
  if (to) copied.push(to)
  await workspace.mkdir(to, { recursive: true })
  await mapWithLimit(directories, workspaceCopyConcurrency, async (entry) => {
    const relativePath = from ? entry.path.slice(from.length + 1) : entry.path
    const target = posix.join(to, relativePath)
    copied.push(target)
    await workspace.mkdir(target, { recursive: true })
  })

  await mapWithLimit(files, workspaceCopyConcurrency, async (entry) => {
    const relativePath = from ? entry.path.slice(from.length + 1) : entry.path
    const target = posix.join(to, relativePath)
    copied.push(target)
    await workspace.writeFile(target, await workspace.readFile(entry.path, storedFileReadOptions))
  })
  return copied
}

class WorkspaceFileSystem implements WorkspaceShellFileSystem {
  readonly writeFs: boolean
  #pathSet = new Set<string>([workspaceMountPoint])
  #paths: string[] | undefined = [workspaceMountPoint]
  #mutationVersion = 0
  #indexed = false
  #refreshPromise: Promise<void> | undefined
  #refreshAgain = false

  constructor(
    private readonly workspace: ReadonlyShellWorkspace | WritableShellWorkspace,
    writeFs: boolean,
    private readonly pathIndex: "full" | "incremental" | "none" = "full",
  ) {
    this.writeFs = writeFs
  }

  async readFile(path: string, options?: ReadFileOptions | WorkspaceFileEncoding): Promise<string> {
    return decodeContent(await this.readFileBuffer(path), typeof options === "string" ? options : options?.encoding)
  }

  async readFileBuffer(path: string): Promise<Uint8Array> {
    if (this.#isDevNull(path)) return new Uint8Array()
    const relativePath = this.#toRelativePath(path)
    const content = await this.workspace.readFile(relativePath, { encoding: "binary" } satisfies ShellReadFileOptions)
    return toShellContent(content)
  }

  async writeFile(path: string, content: FileContent, options?: WriteFileOptions | WorkspaceFileEncoding): Promise<void> {
    if (this.#isDevNull(path)) return
    const workspace = this.#requireWritable()
    const relativePath = this.#toRelativePath(path)
    const encoding = typeof options === "string" ? options : options?.encoding
    await workspace.writeFile(relativePath, encoding ? toShellContent(content, encoding) : content)
    await this.#recordAddedPath(relativePath)
  }

  async appendFile(path: string, content: FileContent, options?: WriteFileOptions | WorkspaceFileEncoding): Promise<void> {
    if (this.#isDevNull(path)) return
    const workspace = this.#requireWritable()
    const relativePath = this.#toRelativePath(path)
    const existing = await workspace.readFile(relativePath, { encoding: "binary" } satisfies ShellReadFileOptions).catch(async (error: unknown) => {
      if (await workspace.exists(relativePath)) throw error
      return new Uint8Array()
    })
    const current = toShellContent(existing)
    const next = toShellContent(content, typeof options === "string" ? options : options?.encoding)
    const merged = new Uint8Array(current.byteLength + next.byteLength)
    merged.set(current, 0)
    merged.set(next, current.byteLength)
    await workspace.writeFile(relativePath, merged)
    await this.#recordAddedPath(relativePath)
  }

  async exists(path: string): Promise<boolean> {
    try {
      if (this.#isDevNull(path)) return true
      const relativePath = this.#toRelativePath(path)
      if (!relativePath) return true
      return await this.workspace.exists(relativePath)
    }
    catch {
      return false
    }
  }

  async stat(path: string): Promise<FsStat> {
    if (this.#isDevNull(path)) {
      return { isDirectory: false, isFile: false, isSymbolicLink: false, mode: 0o020666, mtime: new Date(0), size: 0 }
    }
    const relativePath = this.#toRelativePath(path)
    if (!relativePath) {
      return statFromEntry({ path: "", type: "directory" })
    }
    return statFromEntry(await this.workspace.stat(relativePath).catch((error: unknown) => {
      if (!isMissingWorkspacePath(error)) throw error
      throw shellErrorDiagnostics.SHELL_PATH_NOT_FOUND({ cause: error, message: `[vitehub] ENOENT: no such file or directory, stat '${this.#resolveFromRoot(path)}'` })
    }))
  }

  async mkdir(path: string, options?: MkdirOptions): Promise<void> {
    const workspace = this.#requireWritable()
    const relativePath = this.#toRelativePath(path)
    if (!relativePath) {
      if (options?.recursive) return
      throw shellErrorDiagnostics.SHELL_R0023({ message: `[vitehub] Workspace directory already exists: "${path}".` })
    }
    await workspace.mkdir(relativePath, { recursive: options?.recursive })
    await this.#recordAddedPath(relativePath)
  }

  async readdir(path: string): Promise<string[]> {
    return (await this.readdirWithFileTypes(path)).map(entry => entry.name)
  }

  async readdirWithFileTypes(path: string): Promise<DirentEntry[]> {
    const absolutePath = this.#resolveFromRoot(path)
    const relativePath = absolutePath === workspaceMountPoint ? "" : this.#toRelativePath(absolutePath)
    const entries = await this.workspace.list(relativePath, { recursive: false })
    return entries.map((entry) => {
      const name = relativePath ? entry.path.slice(relativePath.length + 1) : entry.path
      return {
        isDirectory: entry.type === "directory",
        isFile: entry.type === "file",
        isSymbolicLink: false,
        name,
      }
    })
  }

  async rm(path: string, options?: RmOptions): Promise<void> {
    const workspace = this.#requireWritable()
    const relativePath = this.#toRelativePath(path)
    await workspace.rm(relativePath, { force: options?.force, recursive: options?.recursive })
    await this.#recordRemovedPath(relativePath)
  }

  async cp(src: string, dest: string, _options?: CpOptions): Promise<void> {
    const workspace = this.#requireWritable()
    const version = this.#mutationVersion
    let copied: string[]
    try {
      copied = await copyWorkspacePath(workspace, this.#toRelativePath(src), this.#toRelativePath(dest), this.#missingDirectory(dest))
    }
    catch (error) {
      this.#indexed = false
      throw error
    }
    await this.#recordCopiedPaths(version, copied)
  }

  async mv(src: string, dest: string): Promise<void> {
    const workspace = this.#requireWritable()
    const from = this.#toRelativePath(src).replace(/\/$/, "")
    const to = this.#toRelativePath(dest).replace(/\/$/, "")
    if (from === to) {
      if (from) await workspace.stat(from)
      return
    }
    if (!from || to.startsWith(`${from}/`)) {
      throw shellErrorDiagnostics.SHELL_R0022({ message: `[vitehub] Cannot move Workspace path "${src}" into itself, "${dest}".` })
    }
    if (!to || from.startsWith(`${to}/`)) {
      throw shellErrorDiagnostics.SHELL_R0022({ message: `[vitehub] Cannot move Workspace path "${src}" onto its ancestor "${dest}".` })
    }
    const version = this.#mutationVersion
    let copied: string[]
    try {
      copied = await copyWorkspacePath(workspace, from, to, this.#missingDirectory(dest))
      await workspace.rm(from, { recursive: true, force: true })
    }
    catch (error) {
      this.#indexed = false
      throw error
    }
    await this.#recordCopiedPaths(version, copied, from)
  }

  resolvePath(base: string, path: string): string {
    const normalizedInput = normalizeInputPath(path)
    if (!normalizedInput || normalizedInput === ".") {
      return this.#resolveAbsolute(base)
    }
    if (normalizedInput === "/" || normalizedInput === workspaceMountPoint) {
      return workspaceMountPoint
    }
    const normalizedBase = this.#resolveAbsolute(base)
    if (normalizedInput === ".." && normalizedBase === workspaceMountPoint) {
      return workspaceMountPoint
    }
    const absolute = normalizedInput.startsWith("/")
      ? normalizeAbsolutePath(normalizedInput)
      : normalizeAbsolutePath(posix.join(normalizedBase, normalizedInput))
    if (absolute === workspaceMountPoint || absolute.startsWith(`${workspaceMountPoint}/`) || absolute === devNullPath) {
      return absolute
    }
    throw createEscapeError(path)
  }

  getAllPaths(): string[] {
    if (!this.#paths) {
      const children: string[] = []
      for (const path of this.#pathSet) {
        if (path !== workspaceMountPoint) children.push(path)
      }
      children.sort((left, right) => left.localeCompare(right))
      this.#paths = [workspaceMountPoint, ...children]
    }
    return [...this.#paths]
  }

  async chmod(_path: string, _mode: number): Promise<void> {
    throw shellErrorDiagnostics.SHELL_R0015({ message: "chmod is not supported by the workspace filesystem." })
  }

  async symlink(_target: string, _linkPath: string): Promise<void> {
    throw shellErrorDiagnostics.SHELL_R0016({ message: "symlink is not supported by the workspace filesystem." })
  }

  async link(_existingPath: string, _newPath: string): Promise<void> {
    throw shellErrorDiagnostics.SHELL_R0017({ message: "link is not supported by the workspace filesystem." })
  }

  async readlink(_path: string): Promise<string> {
    throw shellErrorDiagnostics.SHELL_R0018({ message: "readlink is not supported by the workspace filesystem." })
  }

  async lstat(path: string): Promise<FsStat> {
    return await this.stat(path)
  }

  async realpath(path: string): Promise<string> {
    return this.#resolveFromRoot(path)
  }

  async utimes(_path: string, _atime: Date, _mtime: Date): Promise<void> {
    throw shellErrorDiagnostics.SHELL_R0019({ message: "utimes is not supported by the workspace filesystem." })
  }

  #requireWritable() {
    if (!this.writeFs) throw createReadonlyError()
    return this.workspace as WritableShellWorkspace
  }

  #resolveAbsolute(path: string) {
    const normalized = normalizeInputPath(path || workspaceMountPoint)
    if (normalized === "/" || normalized === workspaceMountPoint) return workspaceMountPoint
    const absolute = normalizeAbsolutePath(normalized.startsWith("/") ? normalized : `${workspaceMountPoint}/${normalized}`)
    if (absolute === workspaceMountPoint || absolute.startsWith(`${workspaceMountPoint}/`)) return absolute
    throw createEscapeError(path)
  }

  #resolveFromRoot(path: string) {
    return this.resolvePath(workspaceMountPoint, path)
  }

  #missingDirectory(path: string) {
    if (!path.endsWith("/")) return undefined
    return () => shellErrorDiagnostics.SHELL_PATH_NOT_FOUND({ message: `[vitehub] ENOTDIR: not a directory, '${this.#resolveFromRoot(path)}'` })
  }

  #isDevNull(path: string) {
    return this.#resolveFromRoot(path) === devNullPath
  }

  #toRelativePath(path: string) {
    const absolutePath = this.#resolveFromRoot(path)
    if (absolutePath === devNullPath) throw createEscapeError(path)
    if (absolutePath === workspaceMountPoint) return ""
    return absolutePath.slice(`${workspaceMountPoint}/`.length).replace(/\/$/, "")
  }

  #addPath(relativePath: string) {
    if (!relativePath) return false
    let changed = false
    const parts = relativePath.split("/")
    let current = workspaceMountPoint
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index]!
      if (!part) continue
      current = `${current}/${part}`
      if (!this.#pathSet.has(current)) {
        this.#pathSet.add(current)
        changed = true
      }
    }
    return changed
  }

  #removePath(relativePath: string) {
    if (!relativePath) {
      const changed = this.#pathSet.size > 1
      this.#pathSet = new Set<string>([workspaceMountPoint])
      return changed
    }
    const target = `${workspaceMountPoint}/${relativePath}`
    const prefix = `${target}/`
    let changed = this.#pathSet.delete(target)
    for (const entry of this.#pathSet) {
      if (entry.startsWith(prefix)) {
        this.#pathSet.delete(entry)
        changed = true
      }
    }
    return changed
  }

  async #recordAddedPath(relativePath: string) {
    if (this.pathIndex === "none") return
    this.#mutationVersion++
    if (this.pathIndex !== "incremental" || !this.#indexed || this.#refreshPromise) {
      await this.#refreshPaths()
      return
    }
    if (this.#addPath(relativePath)) this.#paths = undefined
  }

  async #recordRemovedPath(relativePath: string) {
    if (this.pathIndex === "none") return
    this.#mutationVersion++
    if (this.pathIndex !== "incremental" || !this.#indexed || this.#refreshPromise) {
      await this.#refreshPaths()
      return
    }
    if (this.#removePath(relativePath)) this.#paths = undefined
  }

  async #recordCopiedPaths(version: number, copied: readonly string[], movedFrom?: string) {
    if (this.pathIndex === "none") return
    const overlapping = version !== this.#mutationVersion
    this.#mutationVersion++
    if (overlapping || this.pathIndex !== "incremental" || !this.#indexed || this.#refreshPromise) {
      await this.#refreshPaths()
      return
    }
    let changed = false
    for (const path of copied) {
      if (this.#addPath(path)) changed = true
    }
    if (movedFrom && this.#removePath(movedFrom)) changed = true
    if (changed) this.#paths = undefined
  }

  async #refreshPaths() {
    if (this.pathIndex === "none") return
    this.#indexed = false
    this.#refreshAgain = true
    this.#refreshPromise ||= Promise.resolve().then(async () => {
      try {
        do {
          this.#refreshAgain = false
          const entries = await this.workspace.list("", { recursive: true })
          const nextSet = new Set<string>([workspaceMountPoint])
          for (const entry of entries) {
            if (entry.path) nextSet.add(`${workspaceMountPoint}/${entry.path}`)
          }
          this.#pathSet = nextSet
          this.#paths = undefined
        } while (this.#refreshAgain)
        this.#indexed = true
      }
      finally {
        this.#refreshPromise = undefined
      }
    })
    await this.#refreshPromise
  }
}

export function createReadonlyWorkspaceFs(workspace: ReadonlyShellWorkspace): WorkspaceShellFileSystem {
  return new WorkspaceFileSystem(workspace, false)
}

export function createWritableWorkspaceFs(workspace: WritableShellWorkspace, options?: WritableWorkspaceFsOptions): WorkspaceShellFileSystem {
  return new WorkspaceFileSystem(workspace, true, options?.incrementalPathIndex ? "incremental" : "full")
}

/** Just Bash reads directories directly. Only public mounts need a snapshot for getAllPaths(). */
export function createShellWriteFs(workspace: WritableShellWorkspace): WorkspaceShellFileSystem {
  return new WorkspaceFileSystem(workspace, true, "none")
}
