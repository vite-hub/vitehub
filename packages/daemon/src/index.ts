import { parseDuration } from "@vite-hub/runtime"

import { daemonErrors } from "./errors.ts"

import type { Duration } from "@vite-hub/runtime"

export { daemonErrors }

/** The state of a Daemon: one JSON value of at most 64 KB that survives restarts and deploys. */
export interface DaemonState<State> {
  /** The value that `set()` stored last, or `undefined` before the first `set()`. */
  get(): Promise<State | undefined>
  /**
   * Stores `value`. Resolves when the value is stored. With `transaction`, it writes in that `tx` of `db.transaction()`
   * on the Default Database, so the state commits or rolls back with the rows of the transaction.
   */
  set(value: State, options?: DaemonStateSetOptions): Promise<void>
}

export interface DaemonStateSetOptions {
  /**
   * The `tx` of a `db.transaction()` callback on the Default Database. It works only where Daemon state lives in that
   * Database; elsewhere `set()` throws `DAEMON_STATE_TRANSACTION_UNSUPPORTED`.
   */
  transaction?: unknown
}

/** What `run()` gets. */
export interface DaemonContext<State> {
  /** The Daemon name, from its file path. */
  name: string
  /** Aborts when ViteHub stops the Daemon: a deploy, SIGTERM, a lost Lease, or `vitehub daemon restart`. */
  signal: AbortSignal
  state: DaemonState<State>
  /**
   * Adds a callback that ViteHub runs when it stops the Daemon, after it aborts `signal`. Callbacks run one at a time
   * in reverse order, so the last one added runs first.
   */
  onStop(callback: () => unknown): void
}

/** A memory size that the build reads, such as `"1GB"` or `"512MB"`. */
export type DaemonMemory = `${number}MB` | `${number}GB`

export interface DaemonDefinitionOptions<State> {
  /**
   * The long-running work. It starts once per deployment on one server and must resolve after `signal` aborts. When it
   * returns or throws before that, ViteHub records the error and starts it again after a backoff of 1 s, doubled up to
   * 60 s. The backoff resets after 5 minutes of healthy run.
   */
  run(context: DaemonContext<State>): unknown
  /**
   * How long ViteHub waits for `run()` and the `onStop()` callbacks after it aborts `signal`. Default: `"25s"`.
   */
  shutdownTimeout?: Duration
  /**
   * Why this server keeps the Daemon off, such as a missing variable. ViteHub calls it once when the server starts. A
   * string keeps the Daemon off: ViteHub logs it once, does not run the Daemon, and inspection shows it in `disabled`.
   * `undefined` runs the Daemon.
   */
  disabled?(): string | undefined | Promise<string | undefined>
  /** The memory of the Daemon process, on hosts that run it in its own process. The build reads the literal. */
  memory?: DaemonMemory
  /**
   * How many servers run the Daemon: `1` (default) or `0`. With `0`, the Daemon stays defined and inspectable, and no
   * server runs it. On Vercel, the build writes `0` to the `instances` of the Daemon in vercel.json. A Daemon never
   * runs on more than one server, so other counts are not valid. The build reads the literal.
   */
  instances?: 0 | 1
}

declare const daemonState: unique symbol

/** What `defineDaemon()` returns. `run()` and the options stay as given. */
export interface DaemonDefinition<State = unknown> extends DaemonDefinitionOptions<State> {
  /** Only carries the state type. */
  readonly [daemonState]?: State
}

/** The default of `shutdownTimeout`. */
export const defaultDaemonShutdownTimeout = "25s"

const memoryPattern = /^\d+(?:\.\d+)?(?:MB|GB)$/

/** The bytes of a `memory` value, such as `1073741824` for `"1GB"`. */
export function daemonMemoryBytes(memory: string): number | undefined {
  if (!memoryPattern.test(memory)) return undefined
  return Math.round(Number.parseFloat(memory) * (memory.endsWith("GB") ? 1024 ** 3 : 1024 ** 2))
}

/**
 * Defines a Daemon: a long-running server process, such as a stream reader that never ends. Put it in
 * `server/daemons/<name>.ts` or a `<name>.daemon.ts` file. One server of the deployment runs it at a time.
 *
 * @example
 * export default defineDaemon<{ cursor: number }>({
 *   async run({ signal, state, onStop }) {
 *     const saved = await state.get()
 *     const reader = startReader({ cursor: saved?.cursor, onBatch: cursor => state.set({ cursor }) })
 *     onStop(() => reader.flush())
 *     await reader.closed(signal)
 *   },
 * })
 */
export function defineDaemon<State = unknown>(options: DaemonDefinitionOptions<State>): DaemonDefinition<State> {
  if (typeof options?.run !== "function") throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: "defineDaemon() needs a `run` function." })
  if (options.disabled !== undefined && typeof options.disabled !== "function") throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: "The Daemon `disabled` option is not a function." })
  if (options.shutdownTimeout !== undefined) parseDuration(options.shutdownTimeout, "shutdownTimeout")
  if (options.memory !== undefined && daemonMemoryBytes(options.memory) === undefined) {
    throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `The Daemon memory ${JSON.stringify(options.memory)} is not a size such as "1GB" or "512MB".` })
  }
  if (options.instances !== undefined && options.instances !== 0 && options.instances !== 1) {
    throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `The Daemon instances ${JSON.stringify(options.instances)} is not 0 or 1. One server runs a Daemon at a time.` })
  }
  return options
}
