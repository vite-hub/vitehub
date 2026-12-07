import type { Duration } from "./duration.ts"
import type { Result } from "./result.ts"

/** The form of the contents that `readFile()` returns. */
export type FileEncoding = "utf8" | "binary" | "stream"

/** What `writeFile()` takes: text, bytes, or a stream of bytes. */
export type FileData = string | Uint8Array | ReadableStream<Uint8Array>

/** The kind of a path. */
export type FileType = "file" | "directory" | "symlink"

/** What `stat()` returns for one path. `modifiedAt` is an ISO string. */
export interface FileStat {
  modifiedAt?: string
  path: string
  size: number
  type: FileType
}

/** One item of `list()`. `path` is the full path, `name` the last part. */
export interface FileEntry {
  name: string
  path: string
  type: FileType
}

/** The options of `readFile()`. `utf8` returns a string, `binary` the bytes, and `stream` a stream of the bytes. */
export interface ReadFileOptions<TEncoding extends FileEncoding = FileEncoding> {
  encoding?: TEncoding
}

/** The options of `writeFile()` and `appendFile()`. */
export interface WriteFileOptions {
  /** Creates the missing parent folders. */
  recursive?: boolean
}

/** The options of `list()`. */
export interface ListOptions {
  /** Lists the files of the subfolders too. */
  recursive?: boolean
}

/** The options of `mkdir()`. */
export interface MkdirOptions {
  /** Creates the missing parent folders, and does not fail when the folder exists. */
  recursive?: boolean
}

/** The options of `rm()`. */
export interface RmOptions {
  /** Does not fail when the path does not exist. */
  force?: boolean
  /** Removes a folder and all that it holds. */
  recursive?: boolean
}

/**
 * The file grammar of Sandbox, Workspace and Shell. Each method returns `[error, data]`. `TCode` is the union of the
 * error codes of the primitive.
 */
export interface FileSystem<TCode extends string = string> {
  readFile: {
    (path: string, options?: ReadFileOptions<"utf8">): Promise<Result<string, TCode>>
    (path: string, options: ReadFileOptions<"binary">): Promise<Result<Uint8Array, TCode>>
    (path: string, options: ReadFileOptions<"stream">): Promise<Result<ReadableStream<Uint8Array>, TCode>>
  }
  writeFile: (path: string, data: FileData, options?: WriteFileOptions) => Promise<Result<void, TCode>>
  appendFile: (path: string, data: string | Uint8Array, options?: WriteFileOptions) => Promise<Result<void, TCode>>
  stat: (path: string) => Promise<Result<FileStat, TCode>>
  exists: (path: string) => Promise<Result<boolean, TCode>>
  list: (path: string, options?: ListOptions) => Promise<Result<FileEntry[], TCode>>
  mkdir: (path: string, options?: MkdirOptions) => Promise<Result<void, TCode>>
  rm: (path: string, options?: RmOptions) => Promise<Result<void, TCode>>
  rename: (from: string, to: string) => Promise<Result<void, TCode>>
  copyFile: (from: string, to: string) => Promise<Result<void, TCode>>
}

/** The names of the {@link FileSystem} methods. */
export type FileOperation = keyof FileSystem

/** The options of a command. */
export interface CommandOptions {
  /** The folder where the command runs. */
  cwd?: string
  /** Variables that the command gets, next to the ones of the host. */
  env?: Record<string, string>
  /** Aborts the command. */
  signal?: AbortSignal
  /** Text for the standard input of the command. */
  stdin?: string
  /** Stops the command after this time, such as `"30s"`. */
  timeout?: Duration
}

/** The result of a command that ran. A command that ran and failed has an `exitCode` other than `0`, not an error. */
export interface CommandResult {
  exitCode: number
  stderr: string
  stdout: string
}

/** Runs commands. The error of the tuple means that the command did not run or did not end. */
export interface CommandRunner<TCode extends string = string> {
  exec: (command: string, args?: readonly string[], options?: CommandOptions) => Promise<Result<CommandResult, TCode>>
}

/** A session that holds a machine or a process until `close()`. */
export interface Closable {
  close: () => Promise<void>
}

/** A place where code runs: files, commands and `close()`. */
export interface ExecutionSession<TCode extends string = string> extends FileSystem<TCode>, CommandRunner<TCode>, Closable {}

export type { ExecutionAuthority } from "./core.ts"
