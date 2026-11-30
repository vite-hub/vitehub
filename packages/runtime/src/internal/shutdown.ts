/**
 * Graceful shutdown that ViteHub owns.
 *
 * Each package registers its drain once with `onShutdown()`. On a stop signal, ViteHub runs
 * every drain in parallel with one shared budget, then lets the server close HTTP, waits for
 * Nitro `close` hooks, runs the releases from `onShutdownRelease()`, and exits the process once.
 */

export type ShutdownSignal = "SIGINT" | "SIGTERM"

export interface ShutdownDrainContext {
  /** Aborts when the shared drain budget ends. */
  signal: AbortSignal
  /** The shared drain budget in milliseconds. */
  timeoutMs: number
}

/** Stops new work and waits for active work. It gets the shared budget and an abort signal. */
export type ShutdownDrain = (context: ShutdownDrainContext) => unknown

export interface ShutdownDrainResult {
  durationMs: number
  error?: string
  name: string
  status: "drained" | "failed" | "timeout"
}

export type ShutdownRelease = () => unknown

export interface ShutdownReleaseEntry {
  name: string
  release: ShutdownRelease
}

export interface ShutdownDrainEntry {
  app: ShutdownApp
  drain: ShutdownDrain
  name: string
  result?: Promise<ShutdownDrainResult>
}

/**
 * Process-wide shutdown state, kept on `process.__vitehubShutdown`. Read it to see the
 * registered drains, the stop signal, and the drain results.
 */
export interface ShutdownState {
  /** Nitro apps that already run their drains from a `close` hook. */
  apps: WeakSet<ShutdownApp>
  entries: Set<ShutdownDrainEntry>
  releases: Set<ShutdownReleaseEntry>
  results: ShutdownDrainResult[]
  signal?: ShutdownSignal
  /** `true` when ViteHub handles SIGTERM and SIGINT for this process. */
  signals: boolean
  status: "running" | "draining" | "exited"
  /** Set once the stop signal handler is installed or skipped. */
  trap?: "pending" | "installed" | "skipped"
}

/** The part of a Nitro app that the shutdown helper uses. */
export interface ShutdownApp {
  hooks: { hook(name: "close", callback: () => unknown): unknown }
}

/** The part of `process` that the shutdown helper uses. Tests pass a replacement. */
export interface ShutdownRuntime {
  __vitehubShutdown?: ShutdownState
  env: Record<string, string | undefined>
  exit(code: number): void
  kill?: (pid: number, signal: ShutdownSignal) => unknown
  listeners(signal: ShutdownSignal): unknown[]
  off(signal: ShutdownSignal, listener: (signal: ShutdownSignal) => void): unknown
  on(signal: ShutdownSignal, listener: (signal: ShutdownSignal) => void): unknown
  release?: { name?: string }
  stdout?: { write(chunk: string, callback: (error?: Error | null) => void): unknown }
}

/** Name of the variable that sets the shared drain budget in milliseconds. The default is 0. */
export const shutdownDrainEnv = "VITEHUB_SHUTDOWN_DRAIN_MS"

const settleMs = 15_000
const closeMs = 10_000
const releaseMs = 5_000
const signals: ShutdownSignal[] = ["SIGTERM", "SIGINT"]

function currentProcess(): ShutdownRuntime | undefined {
  const candidate = globalThis.process
  if (!candidate || typeof candidate.on !== "function" || typeof candidate.listeners !== "function") return undefined
  // SAFETY: the check above proves the event methods, and Node calls signal listeners with the signal name.
  return candidate as unknown as ShutdownRuntime
}

let isolateState: ShutdownState | undefined

/** Returns the shutdown state of this process. */
export function shutdownState(runtime: ShutdownRuntime | undefined = currentProcess()): ShutdownState {
  const create = (): ShutdownState => ({ apps: new WeakSet(), entries: new Set(), releases: new Set(), results: [], signals: false, status: "running" })
  const state = runtime ? runtime.__vitehubShutdown ??= create() : isolateState ??= create()
  state.releases ??= new Set()
  return state
}

function drainBudget(runtime: ShutdownRuntime | undefined): number {
  const configured = Number(runtime?.env[shutdownDrainEnv])
  return Number.isFinite(configured) && configured > 0 ? configured : 0
}

function drainErrorMessage(error: unknown): string {
  try {
    return error instanceof Error ? String(error.message) : String(error)
  }
  catch {
    return "Unknown shutdown drain error."
  }
}

async function runEntry(entry: ShutdownDrainEntry, timeoutMs: number, state: ShutdownState): Promise<ShutdownDrainResult> {
  const startedAt = Date.now()
  const controller = new AbortController()
  const timers: ReturnType<typeof setTimeout>[] = []
  const later = (ms: number) => new Promise<"timeout">((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), ms)
    timer.unref?.()
    timers.push(timer)
  })
  void later(timeoutMs).then(() => controller.abort(new Error("Shutdown drain budget ended.")))
  let result: ShutdownDrainResult
  try {
    const outcome = await Promise.race([
      Promise.resolve().then(() => entry.drain({ signal: controller.signal, timeoutMs })).then(() => "drained" as const),
      later(timeoutMs + settleMs),
    ])
    result = { durationMs: Date.now() - startedAt, name: entry.name, status: outcome }
  }
  catch (error) {
    result = { durationMs: Date.now() - startedAt, error: drainErrorMessage(error), name: entry.name, status: "failed" }
  }
  for (const timer of timers) clearTimeout(timer)
  controller.abort()
  state.results.push(result)
  return result
}

/**
 * Runs the drains that did not start yet, in parallel, with one shared budget. Pass an app to
 * run only the drains of that app. Each drain runs once, and a later call returns its result.
 */
export function runShutdownDrains(app?: ShutdownApp, runtime: ShutdownRuntime | undefined = currentProcess()): Promise<ShutdownDrainResult[]> {
  const state = shutdownState(runtime)
  const timeoutMs = drainBudget(runtime)
  const entries = [...state.entries].filter(entry => !app || entry.app === app)
  return Promise.all(entries.map(entry => entry.result ??= runEntry(entry, timeoutMs, state).finally(() => {
    if (state.status === "running") state.entries.delete(entry)
  })))
}

function isSrvxShutdown(listener: unknown): listener is (signal: ShutdownSignal) => unknown {
  if (typeof listener !== "function") return false
  const source = Function.prototype.toString.call(listener)
  return source.includes("Stopping server gracefully (") && source.includes("Graceful shutdown timed out.")
}

function installSignalTrap(runtime: ShutdownRuntime, state: ShutdownState): void {
  state.trap = "pending"
  let serverShutdown: ((signal: ShutdownSignal) => unknown) | undefined
  let resolveSetup!: () => void
  const setup = new Promise<void>(resolve => { resolveSetup = resolve })
  const stop = (signal: ShutdownSignal) => {
    if (state.status !== "running") return
    state.status = "draining"
    state.signal = signal
    const startedAt = Date.now()
    const names = [...state.entries].map(entry => entry.name)
    console.info("[vitehub]", JSON.stringify({ drainMs: drainBudget(runtime), drains: names, event: "shutdown.draining", signal, timestamp: new Date().toISOString() }))
    void (async () => {
      await setup
      const shutdown = serverShutdown
      if (!shutdown) {
        state.status = "running"
        if (runtime.kill && typeof process !== "undefined" && typeof process.pid === "number")
          runtime.kill(process.pid, signal)
        return
      }
      const results = await runShutdownDrains(undefined, runtime)
      console.info("[vitehub]", JSON.stringify({ durationMs: Date.now() - startedAt, event: "shutdown.drained", results, signal, timestamp: new Date().toISOString() }))
      let closeTimer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.resolve().then(() => shutdown(signal)),
        new Promise<never>((_resolve, reject) => {
          closeTimer = setTimeout(() => reject(new Error(`Server shutdown timed out after ${closeMs} ms.`)), closeMs)
          closeTimer.unref?.()
        }),
      ]).finally(() => clearTimeout(closeTimer))
      const releases = [...state.releases]
      await Promise.race([
        Promise.all(releases.map(entry => Promise.resolve().then(entry.release).catch((error: unknown) => {
          console.error(`[vitehub] Shutdown release "${entry.name}" failed.`, error)
        }))),
        new Promise((resolve) => { setTimeout(resolve, releaseMs).unref?.() }),
      ])
      state.status = "exited"
      const exited = JSON.stringify({ durationMs: Date.now() - startedAt, event: "shutdown.exited", releases: releases.map(entry => entry.name), signal, timestamp: new Date().toISOString() })
      if (runtime.stdout) {
        await new Promise<void>(resolve => {
          let settled = false
          const finish = (error?: Error | null) => {
            if (settled) return
            settled = true
            if (error) console.error("[vitehub] Failed to flush shutdown output.", error)
            resolve()
          }
          const timer = setTimeout(finish, 1_000)
          timer.unref?.()
          runtime.stdout!.write(`[vitehub] ${exited}\n`, error => {
            clearTimeout(timer)
            finish(error)
          })
        })
        await new Promise<void>(resolve => setImmediate(resolve))
      } else console.info("[vitehub]", exited)
      runtime.exit(0)
    })().catch((error: unknown) => {
      console.error("[vitehub] Shutdown failed.", error)
      state.status = "exited"
      runtime.exit(1)
    })
  }
  for (const signal of signals) runtime.on(signal, stop)
  // The server's stop listener (srvx in the Node, Bun, and Deno presets) comes after sync plugins and before plugins
  // that follow an async one. Hold it until the drains settle so HTTP stays up, then exit: srvx only closes HTTP.
  setTimeout(() => {
    const interrupts = new Set(runtime.listeners("SIGINT"))
    const candidates = runtime.listeners("SIGTERM").filter(listener => interrupts.has(listener)).filter(isSrvxShutdown)
    const [server] = candidates
    if (server && candidates.length === 1) {
      serverShutdown = server
      for (const signal of signals) runtime.off(signal, server)
      state.trap = "installed"
      state.signals = true
      resolveSetup()
      return
    }
    // No unique srvx callback was found. Keep the existing signal behavior.
    for (const signal of signals) runtime.off(signal, stop)
    state.trap = "skipped"
    resolveSetup()
  }, 0)
}

/**
 * Registers a drain that ViteHub runs once when the host stops.
 *
 * The drain runs when a server that owns stop signals gets SIGTERM or SIGINT, or when the
 * Nitro app closes. All drains share the budget in `VITEHUB_SHUTDOWN_DRAIN_MS`.
 */
export function onShutdown(app: ShutdownApp, name: string, drain: ShutdownDrain, runtime: ShutdownRuntime | undefined = currentProcess()): void {
  const state = shutdownState(runtime)
  state.entries.add({ app, drain, name })
  if (!state.apps.has(app)) {
    state.apps.add(app)
    app.hooks.hook("close", () => runShutdownDrains(app, runtime))
  }
  ensureSignalTrap(runtime, state)
}

/**
 * Registers a release that ViteHub runs once when a server that owns stop signals gets SIGTERM
 * or SIGINT: after the drains, after the server closed HTTP and the Nitro `close` hooks ended,
 * and before the process exits. Use it for resources that drains and `close` hooks still need,
 * such as the database clients of a long-running server. Releases run in parallel for up to 5
 * seconds. Registering one handles stop signals even when no drain is registered. Where ViteHub
 * does not handle signals, releases do not run.
 */
export function onShutdownRelease(name: string, release: ShutdownRelease, runtime: ShutdownRuntime | undefined = currentProcess()): void {
  const state = shutdownState(runtime)
  state.releases.add({ name, release })
  ensureSignalTrap(runtime, state)
}

function ensureSignalTrap(runtime: ShutdownRuntime | undefined, state: ShutdownState): void {
  if (!runtime || state.trap) return
  if ((runtime.release?.name === "node" || runtime.release?.name === "bun") && globalThis.navigator?.userAgent !== "Cloudflare-Workers") installSignalTrap(runtime, state)
  else state.trap = "skipped"
}
