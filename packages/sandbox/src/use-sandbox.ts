import { posix } from "node:path"

import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import { parseDuration } from "@vite-hub/runtime/duration"

import { failed, sandboxErrors } from "./errors.ts"
import { resolveSandbox } from "./internal/resolve.ts"
import { resolveSandboxDriver } from "./internal/driver.ts"
import { normalizeSandboxPath } from "./internal/file-listing.ts"
import { readFileStream, writeFileStream } from "./internal/file-stream.ts"

import type { SandboxCapabilities } from "./capabilities.ts"
import type { SandboxErrorCode } from "./errors.ts"
import type { Sandbox, SandboxDefinition, SandboxPlan, SandboxProcess, SandboxRuntime, SandboxSession } from "./index.ts"
import type { ContainerSandboxOptions } from "./internal/container.ts"
import type { CrabboxOptions } from "./internal/crabbox.ts"
import type { TrustedHostOptions } from "./internal/trusted-host.ts"
import type { SandboxNetworkPolicy, SandboxSettings } from "./internal/network-policy.ts"
import type { CloudflareSandboxOptions } from "./cloudflare.ts"
import type { VercelSandboxOptions, VercelSandboxSource } from "./vercel.ts"
import type { Result, ResultError } from "@vite-hub/runtime"
import type { Duration } from "@vite-hub/runtime/duration"
import type {
  CommandOptions,
  CommandResult,
  FileEntry,
  FileStat,
  FileSystem,
  ListOptions,
  MkdirOptions,
  ReadFileOptions,
  RmOptions,
  WriteFileOptions,
} from "@vite-hub/runtime/execution"

/** The name of a built-in driver. */
export type SandboxDriverName = "cloudflare" | "container" | "crabbox" | "trusted-host" | "vercel"

/**
 * A driver that `vitehub({ sandbox: { driver } })` can hold: a built-in name, or a built-in with options that are
 * plain data with no secret, such as `{ kind: "vercel", ports: [3000] }`. `"cloudflare"` uses the Sandbox Durable Object bound as `SANDBOX`, and
 * `"container"` uses the `node:24-bookworm` image.
 */
export type SandboxConfigDriver =
  | SandboxDriverName
  | ({ kind: "container" } & Omit<ContainerSandboxOptions, keyof SandboxSettings>)
  | ({ kind: "crabbox" } & CrabboxOptions)
  | ({ kind: "trusted-host" } & TrustedHostOptions)
  | ({ kind: "vercel", source?: Exclude<VercelSandboxSource, { password: string }> } & Omit<VercelSandboxOptions, "create" | "source" | "token" | keyof SandboxSettings>)

/** A driver: a config driver, a built-in with options that are not plain data, or a custom runtime. */
export type SandboxDriver =
  | SandboxConfigDriver
  | ({ kind: "cloudflare" } & Omit<CloudflareSandboxOptions, keyof SandboxSettings>)
  | ({ kind: "vercel" } & Omit<VercelSandboxOptions, keyof SandboxSettings>)
  | SandboxRuntime

/**
 * The options of `useSandbox()`. Each one is optional. The driver comes from `vitehub({ sandbox: { driver } })` or the
 * host when it is not set. `cpu`, `memory`, `networkPolicy` and `credentials` mean the same on every driver, and a
 * driver without the capability returns `SANDBOX_OPERATION_UNSUPPORTED`.
 */
export interface UseSandboxOptions<Context = undefined> extends Omit<SandboxDefinition<Context>, "runtime">, SandboxSettings {
  driver?: SandboxDriver
  /** The value that each option function gets, such as `cwd: context => context.path`. */
  context?: Context
  /** Starts a new Sandbox from the files of a snapshot, with the id that `snapshot()` returned. Needs `capabilities.snapshot`. */
  snapshot?: string
}

/** The options of `exec()`. `stdin` can also be bytes. */
export interface SandboxCommandOptions extends Omit<CommandOptions, "stdin"> {
  stdin?: string | Uint8Array
}

/** The options of `spawn()`. `stdin: true` keeps the input of the process open as `process.stdin`. */
export interface SandboxProcessOptions extends Omit<CommandOptions, "stdin"> {
  stdin?: boolean
  /** Runs the process in a terminal. Needs `capabilities.pty`. */
  pty?: boolean
}

/** Local handle status. `state` is `"pending"` until the session opens. */
export interface SandboxStatus {
  readonly id: string | undefined
  readonly driver: string
  readonly state: "pending" | "running" | "stopped"
}

/** What `snapshot()` returns. Pass `id` to `useSandbox(undefined, { snapshot: id })` to start a new Sandbox from it. */
export interface SandboxSnapshot {
  readonly id: string
}

type SandboxResult<T> = Promise<Result<T, SandboxErrorCode>>

/** A Sandbox session. It opens on the first call, and each operation returns `[error, data]`. */
export interface SandboxHandle {
  /**
   * The id that `useSandbox(id)` got, or `undefined` for a new Sandbox. With `capabilities.resume`, the id names a
   * Sandbox that the host keeps: `close()` keeps it, and `useSandbox(id)` reaches it and its files again.
   */
  readonly id: string | undefined
  readonly driver: string
  readonly capabilities: SandboxCapabilities
  readonly fs: FileSystem<SandboxErrorCode>
  exec: (command: string, args?: readonly string[], options?: SandboxCommandOptions) => SandboxResult<CommandResult>
  spawn: (command: string, args?: readonly string[], options?: SandboxProcessOptions) => SandboxResult<SandboxProcess>
  /** A URL that reaches `port` of the Sandbox. */
  expose: (port: number, options?: { protocol?: "http" | "https" | "ws" }) => SandboxResult<URL>
  /** Sends `request` to `port` of the Sandbox without following redirects. Only the path and query of `request.url` are used. Needs `capabilities.fetch`. */
  fetch: (port: number, request: Request) => SandboxResult<Response>
  /** Reports the local handle state without calling the driver. Needs `capabilities.status`. */
  status: () => SandboxResult<SandboxStatus>
  /** Adds time before the Sandbox stops, such as `"10m"`. Needs `capabilities.extend`. */
  extend: (duration: Duration) => SandboxResult<void>
  /** Changes the network of the open Sandbox. Takes the same forms as the `networkPolicy` option. Needs `capabilities.networkPolicyUpdate`. */
  setNetworkPolicy: (policy: SandboxNetworkPolicy) => SandboxResult<void>
  /** What the driver prepares for this Sandbox: the runtime, the workspace path, the Home state and the toolchain. */
  plan: () => SandboxResult<SandboxPlan>
  /**
   * Opens the Sandbox and returns the driver session in a tuple for hosts such as Workspace Sessions.
   * The session's `fs` methods do not return tuples: `readFile()` returns bytes or `null` if the file is absent,
   * and errors reject the promise. `signal` stops the open. The handle shares the session and closes it in `close()`.
   */
  open: (options?: { signal?: AbortSignal | undefined }) => SandboxResult<SandboxSession>
  /**
   * Saves the files of the Sandbox and returns the snapshot id. The Sandbox stops. With an id, the next call resumes
   * it; without one, calls after it return `SANDBOX_CLOSED`. `expiration` deletes the snapshot after that time, such
   * as `"7d"`. Needs `capabilities.snapshot`.
   */
  snapshot: (options?: { expiration?: Duration }) => SandboxResult<SandboxSnapshot>
  /** Deletes the Sandbox and its files, also one that `close()` keeps. Calls after it return `SANDBOX_CLOSED`. */
  destroy: () => SandboxResult<void>
  /**
   * Ends the session. A Sandbox with an id on a driver with `capabilities.resume` stays, and `useSandbox(id)` reaches
   * it again. Any other Sandbox is deleted. Calls after it return `SANDBOX_CLOSED`.
   */
  close: () => Promise<void>
}

/**
 * A Sandbox session where code runs: commands, processes, files and ports. `id` names a Sandbox that a host keeps,
 * such as a Cloudflare Sandbox. The driver is `options.driver`, else the one of `vitehub({ sandbox: { driver } })`, else
 * the Sandbox of the host. It throws `SANDBOX_DRIVER_MISSING` when there is none.
 *
 * ```ts
 * const sandbox = useSandbox()
 * const [error, result] = await sandbox.exec("node", ["--version"], { timeout: "30s" })
 * ```
 */
export function useSandbox<Context = undefined>(id?: string, options?: UseSandboxOptions<Context>): SandboxHandle
export function useSandbox(id?: string, options: UseSandboxOptions<unknown> = {}): SandboxHandle {
  const { driver: option, context, cpu, memory, networkPolicy, credentials, snapshot, ...definition } = options
  const settings: SandboxSettings = { ...cpu === undefined ? {} : { cpu }, ...memory === undefined ? {} : { memory }, ...networkPolicy === undefined ? {} : { networkPolicy }, ...credentials === undefined ? {} : { credentials } }
  const driver = resolveSandboxDriver(option)
  const { capabilities, name } = driver
  const resume = id !== undefined && capabilities.resume
  let resolving: Promise<Sandbox> | undefined
  let opening: Promise<SandboxSession> | undefined
  let running = false
  let closed = false

  const unsupported = (operation: keyof SandboxCapabilities & string, reason?: string): [ResultError<SandboxErrorCode>, undefined] =>
    [unsupportedOperation("SANDBOX", capabilities, operation, reason), undefined]

  const missing = (settings.cpu !== undefined || settings.memory !== undefined) && !capabilities.resources
    ? "resources"
    : settings.networkPolicy !== undefined && !capabilities.networkPolicy
      ? "networkPolicy"
      : settings.credentials !== undefined && !capabilities.credentials
        ? "credentials"
        : snapshot !== undefined && !capabilities.snapshot ? "snapshot" : undefined

  async function resolved(): SandboxResult<Sandbox> {
    if (closed) return [sandboxErrors.SANDBOX_CLOSED(), undefined]
    if (missing) return unsupported(missing)
    try {
      resolving ??= Promise.resolve().then(async () => await resolveSandbox({ ...definition, runtime: driver.runtime(settings, snapshot) }, context))
      return [undefined, await resolving]
    }
    catch (cause) {
      resolving = undefined
      return [failed(sandboxErrors.SANDBOX_OPEN_FAILED({ cause, driver: name })), undefined]
    }
  }

  async function session(signal?: AbortSignal): SandboxResult<SandboxSession> {
    const [error, sandbox] = await resolved()
    if (error) return [error, undefined]
    if (closed) return [sandboxErrors.SANDBOX_CLOSED(), undefined]
    try {
      opening ??= sandbox.open({ ...(id === undefined ? {} : { id }), ...(resume ? { resume } : {}), ...(signal ? { signal } : {}) })
      const open = await opening
      if (closed) return [sandboxErrors.SANDBOX_CLOSED(), undefined]
      running = true
      return [undefined, open]
    }
    catch (cause) {
      opening = undefined
      return [failed(sandboxErrors.SANDBOX_OPEN_FAILED({ cause, driver: name })), undefined]
    }
  }

  async function file<T>(operation: string, path: string, run: (session: SandboxSession) => Promise<Result<T, SandboxErrorCode>>): SandboxResult<T> {
    const [error, open] = await session()
    if (error) return [error, undefined]
    try {
      return await run(open)
    }
    catch (cause) {
      return [failed(sandboxErrors.SANDBOX_FILE_FAILED({ cause, operation, path })), undefined]
    }
  }

  const at = (open: SandboxSession, path: string) => posix.isAbsolute(path) ? path : posix.join(open.cwd, path)

  async function readBytes(open: SandboxSession, path: string): SandboxResult<Uint8Array> {
    const bytes = await open.fs.readFile(at(open, path))
    return bytes === null ? [sandboxErrors.SANDBOX_FILE_NOT_FOUND({ path }), undefined] : [undefined, bytes]
  }

  async function writeBytes(open: SandboxSession, path: string, data: Uint8Array, options: WriteFileOptions = {}): SandboxResult<void> {
    if (options.recursive && posix.dirname(path) !== ".") await open.fs.mkdir(at(open, posix.dirname(path)), { recursive: true })
    await open.fs.writeFile(at(open, path), data)
    return [undefined, undefined]
  }

  const encode = (data: string | Uint8Array) => typeof data === "string" ? new TextEncoder().encode(data) : data

  const streams = (open: SandboxSession) => capabilities.spawn ? open.spawn : undefined
  const noStreams = () => unsupported("spawn", `The stream form of writeFile() runs a process in the Sandbox, and the ${name} driver cannot start one.`)

  async function readFile(path: string, options?: ReadFileOptions<"utf8">): SandboxResult<string>
  async function readFile(path: string, options: ReadFileOptions<"binary">): SandboxResult<Uint8Array>
  async function readFile(path: string, options: ReadFileOptions<"stream">): SandboxResult<ReadableStream<Uint8Array>>
  async function readFile(path: string, options: ReadFileOptions = {}): SandboxResult<string | Uint8Array | ReadableStream<Uint8Array>> {
    return await file<string | Uint8Array | ReadableStream<Uint8Array>>("readFile", path, async (open) => {
      if (options.encoding === "stream") {
        if (!(await open.fs.exists(at(open, path)))) return [sandboxErrors.SANDBOX_FILE_NOT_FOUND({ path }), undefined]
        const streamSession = !capabilities.spawn || name === "cloudflare" || name === "vercel" ? { exec: open.exec } : open
        return [undefined, readFileStream(streamSession, at(open, path))]
      }
      const [error, bytes] = await readBytes(open, path)
      if (error) return [error, undefined]
      return [undefined, options.encoding === "binary" ? bytes : new TextDecoder().decode(bytes)]
    })
  }

  async function stat(path: string): SandboxResult<FileStat> {
    return await file<FileStat>("stat", path, async (open) => {
      const target = at(open, posix.normalize(path))
      const parent = posix.dirname(target)
      if (normalizeSandboxPath(target) === normalizeSandboxPath(open.cwd) || parent === target)
        return await open.fs.exists(target) ? [undefined, { path, size: 0, type: "directory" }] : [sandboxErrors.SANDBOX_FILE_NOT_FOUND({ path }), undefined]
      const entry = open.fs.stat
        ? await open.fs.stat(target)
        : (await open.fs.list(parent)).find(item => posix.normalize(item.path) === target || posix.join(parent, posix.basename(item.path)) === target)
      if (!entry) return [sandboxErrors.SANDBOX_FILE_NOT_FOUND({ path }), undefined]
      return [undefined, { path, size: entry.type === "file" ? entry.size ?? 0 : 0, type: entry.type }]
    })
  }

  const fs: FileSystem<SandboxErrorCode> = {
    readFile,
    writeFile: async (path, data, options = {}) => await file("writeFile", path, async (open) => {
      if (!(data instanceof ReadableStream)) return await writeBytes(open, path, encode(data), options)
      const spawn = streams(open)
      if (!spawn) return noStreams()
      if (options.recursive && posix.dirname(path) !== ".") await open.fs.mkdir(at(open, posix.dirname(path)), { recursive: true })
      await writeFileStream(spawn, at(open, path), data)
      return [undefined, undefined]
    }),
    appendFile: async (path, data, options) => await file("appendFile", path, async (open) => {
      const before = await open.fs.readFile(at(open, path))
      const added = encode(data)
      if (!before) return await writeBytes(open, path, added, options)
      const joined = new Uint8Array(before.length + added.length)
      joined.set(before)
      joined.set(added, before.length)
      return await writeBytes(open, path, joined, options)
    }),
    stat,
    exists: async path => await file("exists", path, async open => [undefined, await open.fs.exists(at(open, path))]),
    list: async (path, options: ListOptions = {}) => await file("list", path, async (open) => {
      const entries = await open.fs.list(at(open, path), options)
      return [undefined, entries.map((entry): FileEntry => ({ name: posix.basename(entry.path), path: entry.path, type: entry.type }))]
    }),
    mkdir: async (path, options: MkdirOptions = {}) => await file("mkdir", path, async (open) => {
      await open.fs.mkdir(at(open, path), options)
      return [undefined, undefined]
    }),
    rm: async (path, options: RmOptions = {}) => await file("rm", path, async (open) => {
      if (!(await open.fs.exists(at(open, path)))) return options.force ? [undefined, undefined] : [sandboxErrors.SANDBOX_FILE_NOT_FOUND({ path }), undefined]
      await open.fs.rm(at(open, path), options.recursive === undefined ? {} : { recursive: options.recursive })
      return [undefined, undefined]
    }),
    rename: async (from, to) => await file("rename", from, async (open) => {
      if (!open.fs.rename) return unsupported("rename")
      await open.fs.rename(at(open, from), at(open, to))
      return [undefined, undefined]
    }),
    copyFile: async (from, to) => await file("copyFile", from, async (open) => {
      const [error, bytes] = await readBytes(open, from)
      if (error) return [error, undefined]
      return await writeBytes(open, to, bytes)
    }),
  }

  async function expose(port: number, options: { protocol?: "http" | "https" | "ws" } = {}): SandboxResult<URL> {
    if (!capabilities.ports) return unsupported("ports")
    const [error, open] = await session()
    if (error) return [error, undefined]
    if (!open.ports) return unsupported("ports", `The ${name} session declares no port. On Vercel, pass \`ports\` in the driver options.`)
    try {
      return [undefined, await open.ports.expose(port, options)]
    }
    catch (cause) {
      return [failed(sandboxErrors.SANDBOX_PORT_FAILED({ cause, port })), undefined]
    }
  }

  const timeoutOf = (timeout: Duration | undefined) => timeout === undefined ? {} : { timeout: parseDuration(timeout, "timeout") }

  return Object.freeze({
    id,
    driver: name,
    capabilities,
    fs,
    async exec(command: string, args: readonly string[] = [], options: SandboxCommandOptions = {}): SandboxResult<CommandResult> {
      if (options.stdin !== undefined && !capabilities.execStdin) return unsupported("execStdin")
      const [error, open] = await session()
      if (error) return [error, undefined]
      const { timeout, ...rest } = options
      try {
        const result = await open.exec(command, args, { ...rest, ...timeoutOf(timeout) })
        return [undefined, { exitCode: result.code, stderr: result.stderr, stdout: result.stdout }]
      }
      catch (cause) {
        return [failed(sandboxErrors.SANDBOX_COMMAND_FAILED({ cause, command })), undefined]
      }
    },
    async spawn(command: string, args: readonly string[] = [], options: SandboxProcessOptions = {}): SandboxResult<SandboxProcess> {
      if (!capabilities.spawn) return unsupported("spawn")
      if (options.pty) return unsupported("pty")
      const [error, open] = await session()
      if (error) return [error, undefined]
      if (!open.spawn) return unsupported("spawn", `The ${name} session cannot start long-running processes.`)
      const { timeout, ...rest } = options
      try {
        return [undefined, await open.spawn(command, args, { ...rest, ...timeoutOf(timeout) })]
      }
      catch (cause) {
        return [failed(sandboxErrors.SANDBOX_PROCESS_FAILED({ cause, command })), undefined]
      }
    },
    expose,
    async fetch(port: number, request: Request): SandboxResult<Response> {
      if (!capabilities.fetch) return unsupported("fetch")
      const [error, url] = await expose(port)
      if (error) return [error, undefined]
      const source = new URL(request.url)
      try {
        const target = new URL(url)
        target.pathname = source.pathname
        target.search = source.search
        const headers = new Headers(request.headers)
        headers.delete("host")
        return [undefined, await fetch(new Request(target, request), { headers, redirect: "manual" })]
      }
      catch (cause) {
        return [failed(sandboxErrors.SANDBOX_PORT_FAILED({ cause, port })), undefined]
      }
    },
    async status(): SandboxResult<SandboxStatus> {
      if (!capabilities.status) return unsupported("status")
      return [undefined, { driver: name, id, state: closed ? "stopped" : running ? "running" : "pending" }]
    },
    async extend(duration: Duration): SandboxResult<void> {
      if (!capabilities.extend) return unsupported("extend")
      try {
        const milliseconds = parseDuration(duration, "duration")
        const [error, open] = await session()
        if (error) return [error, undefined]
        if (!open.extend) return unsupported("extend", `The ${name} session has no time limit to extend.`)
        await open.extend(milliseconds)
        return [undefined, undefined]
      }
      catch (cause) {
        return [failed(sandboxErrors.SANDBOX_OPERATION_FAILED({ cause, operation: "extend" })), undefined]
      }
    },
    async setNetworkPolicy(policy: SandboxNetworkPolicy): SandboxResult<void> {
      if (!capabilities.networkPolicyUpdate) return unsupported("networkPolicyUpdate")
      const [error, open] = await session()
      if (error) return [error, undefined]
      if (!open.setNetworkPolicy) return unsupported("networkPolicyUpdate", `The ${name} session fixes its network when it opens.`)
      try {
        await open.setNetworkPolicy(policy)
        return [undefined, undefined]
      }
      catch (cause) {
        return [failed(sandboxErrors.SANDBOX_OPERATION_FAILED({ cause, operation: "setNetworkPolicy" })), undefined]
      }
    },
    async snapshot(options: { expiration?: Duration } = {}): SandboxResult<SandboxSnapshot> {
      if (!capabilities.snapshot) return unsupported("snapshot")
      const expiration = options.expiration === undefined ? {} : { expiration: parseDuration(options.expiration, "expiration") }
      const [error, open] = await session()
      if (error) return [error, undefined]
      if (!open.snapshot) return unsupported("snapshot", `The ${name} session cannot save its files.`)
      try {
        const saved = { id: await open.snapshot(expiration) }
        if (!resume) {
          closed = true
          opening = undefined
        }
        return [undefined, saved]
      }
      catch (cause) {
        return [failed(sandboxErrors.SANDBOX_OPERATION_FAILED({ cause, operation: "snapshot" })), undefined]
      }
    },
    async destroy(): SandboxResult<void> {
      const [error, open] = await session()
      if (error) return [error, undefined]
      closed = true
      opening = undefined
      try {
        await (open.destroy ? open.destroy() : open.close())
        return [undefined, undefined]
      }
      catch (cause) {
        return [failed(sandboxErrors.SANDBOX_OPERATION_FAILED({ cause, operation: "destroy" })), undefined]
      }
    },
    async plan(): SandboxResult<SandboxPlan> {
      const [error, sandbox] = await resolved()
      return error ? [error, undefined] : [undefined, sandbox.plan]
    },
    open: async (options: { signal?: AbortSignal | undefined } = {}) => await session(options.signal),
    async close() {
      if (closed) return
      closed = true
      const pending = opening
      opening = undefined
      if (pending) await (await pending.catch(() => undefined))?.close()
    },
  })
}
