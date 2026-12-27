import { Buffer } from "node:buffer"

import { createMemoryLeaseStore, getInstanceId, parseDuration } from "@vite-hub/runtime"
import { onShutdown, runShutdownDrains } from "@vite-hub/runtime/internal/shutdown"

import { daemonErrors } from "./errors.ts"
import { defaultDaemonShutdownTimeout } from "./index.ts"
import { startLeaseLoop } from "./lease-loop.ts"
import { createFileDaemonStore } from "./store.ts"

import type { LeaseStore } from "@vite-hub/runtime"
import type { ShutdownApp } from "@vite-hub/runtime/internal/shutdown"
import type { DaemonDefinition, DaemonState } from "./index.ts"
import type { LeaseLoop } from "./lease-loop.ts"
import type { DaemonRecord, DaemonStatus, DaemonStore } from "./store.ts"

export { createFileDaemonStore, daemonDataDirectory } from "./store.ts"
export type { DaemonRecord, DaemonRecordPatch, DaemonStatus, DaemonStore } from "./store.ts"

/** The times of the Daemon host. Tests pass shorter ones. */
export interface DaemonTiming {
  /** How long the Lease lasts without a renewal. Another server takes over within `leaseTtlMs + leaseIntervalMs`. */
  leaseTtlMs: number
  leaseIntervalMs: number
  /** How often the holder writes `heartbeatAt` and reads restart requests. */
  heartbeatMs: number
  /** The first restart delay. Each failure doubles it, up to `maxBackoffMs`. */
  backoffMs: number
  maxBackoffMs: number
  /** A run that lasts this long before it fails resets the delay to `backoffMs`. */
  healthyMs: number
}

export const daemonTiming: DaemonTiming = {
  leaseTtlMs: 25_000,
  leaseIntervalMs: 5_000,
  heartbeatMs: 10_000,
  backoffMs: 1_000,
  maxBackoffMs: 60_000,
  healthyMs: 5 * 60_000,
}

/** The largest state, in bytes of JSON text. */
export const daemonStateLimit = 65_536

/** The Lease that the holder of one Daemon runs under. */
export function daemonLeaseKey(name: string): string {
  return `daemon:${name}`
}

/** What this server does for a Daemon: runs it, waits to take over, or never runs it because `DAEMONS=false`. */
export type DaemonRole = "holder" | "standby" | "off"

export interface DaemonHostOptions {
  name: string
  definition: DaemonDefinition
  store: DaemonStore
  leases: LeaseStore
  /** The id of this server. Default: `getInstanceId()`. */
  owner?: string
  /** `false` keeps this server from running the Daemon. */
  enabled?: boolean
  timing?: Partial<DaemonTiming>
  onError?: (error: unknown) => void
  /** Waits for it before the host tries to take the Lease, such as the stop of the host that this one replaces. */
  after?: Promise<unknown>
}

export interface DaemonHost {
  name: string
  definition: DaemonDefinition
  /** Reads the stored record of the Daemon. */
  read(): Promise<DaemonRecord | undefined>
  /** Reads the stored record of the Daemon without its `state` JSON payload. */
  readMetadata?(): Promise<Omit<DaemonRecord, "state"> | undefined>
  heartbeatMs: number
  /** Whether a stop aborts `signal`, runs `onStop`, and waits for `shutdownTimeout`. `false` on Cloudflare. */
  gracefulStop: boolean
  role(): DaemonRole
  /** Why this server keeps the Daemon off, from the `disabled()` of its Definition. */
  disabled(): string | undefined
  /** The server that holds the Daemon, when this server knows it. */
  holder(): string | undefined
  owner: string
  /** Restarts the Daemon now on the holder, or asks the holder to restart it at its next heartbeat. */
  restart(): Promise<"now" | "requested">
  /** Stops the Daemon on this server, writes `stopped`, and releases the Lease. */
  stop(): Promise<void>
}

interface Attempt {
  controller: AbortController
  stops: (() => unknown)[]
  acceptsState: boolean
  done: Promise<void>
  draining?: Promise<void>
  stopping?: Promise<void>
  stopRegistrationClosed?: boolean
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener("abort", () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
  })
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve(), { once: true }))
}

/**
 * Runs one Daemon on this server while it holds the Lease `daemon:<name>`. The holder starts `run()`, writes a
 * heartbeat, starts `run()` again with a backoff when it ends early, and stops it when the Lease is lost or the
 * server stops.
 */
export function startDaemonHost(options: DaemonHostOptions): DaemonHost {
  const timing = { ...daemonTiming, ...options.timing }
  const { definition, name, store } = options
  const owner = options.owner ?? getInstanceId()
  const shutdownMs = parseDuration(definition.shutdownTimeout ?? defaultDaemonShutdownTimeout, "shutdownTimeout")
  const report = options.onError ?? ((error: unknown) => console.error(`[vitehub:daemon] ${name}:`, error))
  let attempt: Attempt | undefined
  let supervising: Promise<void> | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let pause: AbortController | undefined
  let active = false
  let stopping = false
  let restartSeenAt = 0

  async function writeHeld(patch: Parameters<DaemonStore["write"]>[1], target = store): Promise<boolean> {
    const lease = loop?.current()
    if (!lease) return false
    if (target.writeHeld) return await target.writeHeld(name, patch, lease)
    await target.write(name, patch)
    return true
  }

  async function write(patch: Parameters<DaemonStore["write"]>[1]): Promise<void> {
    if (active) await writeHeld(patch).catch(report)
  }

  function storeIn(transaction: unknown): DaemonStore {
    if (!store.inTransaction) throw daemonErrors.DAEMON_STATE_TRANSACTION_UNSUPPORTED({ name })
    return store.inTransaction(transaction)
  }

  function stateOf(current: Attempt): DaemonState<unknown> {
    return {
      async get() {
        const record = await store.read(name).catch((cause: unknown) => {
          throw daemonErrors.DAEMON_STORE_FAILED({ name, cause })
        })
        return record?.state === undefined ? undefined : JSON.parse(record.state)
      },
      async set(value, options) {
        if (!current.acceptsState) throw daemonErrors.DAEMON_STATE_CLOSED({ name })
        const target = options?.transaction === undefined ? store : storeIn(options.transaction)
        let text: string | undefined
        try {
          text = JSON.stringify(value)
        }
        catch (cause) {
          throw daemonErrors.DAEMON_STATE_INVALID({ name, cause })
        }
        if (text === undefined) throw daemonErrors.DAEMON_STATE_INVALID({ name })
        const bytes = Buffer.byteLength(text)
        if (bytes > daemonStateLimit) throw daemonErrors.DAEMON_STATE_TOO_LARGE({ name, bytes })
        const written = await writeHeld({ state: text }, target).catch((cause: unknown) => {
          throw daemonErrors.DAEMON_STORE_FAILED({ name, cause })
        })
        if (!written) throw daemonErrors.DAEMON_STATE_CLOSED({ name })
      },
    }
  }

  function drainStops(current: Attempt): Promise<void> {
    current.draining ??= Promise.resolve().then(async () => {
      try {
        while (current.stops.length > 0) {
          const callback = current.stops.pop()!
          try {
            await callback()
          }
          catch (error) {
            report(error)
          }
        }
      }
      finally {
        current.draining = undefined
      }
    })
    return current.draining
  }

  function stopAttempt(current: Attempt): Promise<void> {
    current.stopping ??= (async () => {
      current.controller.abort()
      const finish = (async () => {
        await Promise.all([drainStops(current), current.done])
        while (current.stops.length > 0 || current.draining) {
          await drainStops(current)
        }
        current.stopRegistrationClosed = true
      })()
      const timeout = new AbortController()
      const finished = await Promise.race([
        finish.then(() => true),
        delay(shutdownMs, timeout.signal).then(() => false),
      ])
      timeout.abort()
      current.stopRegistrationClosed = true
      if (!finished) {
        report(new Error(`[vitehub:daemon] ${name} did not stop within its shutdownTimeout of ${shutdownMs} ms.`))
      }
      current.acceptsState = false
    })()
    return current.stopping
  }

  /** Runs `run()` once. Resolves the error when it ended before a stop, else `undefined`. */
  async function runOnce(restarts: number): Promise<{ failure: unknown } | undefined> {
    const controller = new AbortController()
    const current: Attempt = { controller, stops: [], acceptsState: true, done: Promise.resolve() }
    attempt = current
    const startedAt = Date.now()
    await write({ status: "running", holder: owner, startedAt, heartbeatAt: startedAt, restarts })
    if (controller.signal.aborted || !loop?.current()) {
      attempt = undefined
      return undefined
    }
    let ended: { failure: unknown } | undefined
    current.done = Promise.resolve()
      .then(() => definition.run({
        name,
        signal: controller.signal,
        state: stateOf(current),
        onStop: (callback) => {
          if (current.stopRegistrationClosed) return
          current.stops.push(callback)
          if (current.stopping) void drainStops(current)
        },
      }))
      .then(
        () => { if (!controller.signal.aborted) ended = { failure: daemonErrors.DAEMON_RUN_ENDED({ name }) } },
        (error: unknown) => { if (!controller.signal.aborted) ended = { failure: error } },
      )
    await Promise.race([current.done, aborted(controller.signal)])
    await stopAttempt(current)
    if (attempt === current) attempt = undefined
    return ended
  }

  async function supervise(): Promise<void> {
    const record = await (store.readMetadata ? store.readMetadata(name) : store.read(name)).catch((error: unknown) => {
      report(error)
      return undefined
    })
    restartSeenAt = record?.restartRequestedAt ?? 0
    let restarts = record?.startedAt === undefined ? 0 : record.restarts + 1
    let backoff = timing.backoffMs
    while (active && loop?.current()) {
      const startedAt = Date.now()
      const ended = await runOnce(restarts)
      if (!active) return
      restarts++
      if (!ended) {
        backoff = timing.backoffMs
        continue
      }
      report(ended.failure)
      if (Date.now() - startedAt >= timing.healthyMs) backoff = timing.backoffMs
      const wait = backoff
      backoff = Math.min(backoff * 2, timing.maxBackoffMs)
      await write({ status: "restarting", lastError: { message: messageOf(ended.failure), at: Date.now() }, heartbeatAt: Date.now(), restarts })
      if (!active) return
      pause = new AbortController()
      await delay(wait, pause.signal)
      pause = undefined
    }
  }

  async function beat(): Promise<void> {
    if (!active) return
    if (store.heartbeat) {
      const lease = loop?.current()
      if (!lease) return
      const result = await store.heartbeat(name, Date.now(), lease)
      if (!active || !result.written) return
      if (result.restartRequestedAt !== undefined && result.restartRequestedAt > restartSeenAt) {
        restartSeenAt = result.restartRequestedAt
        void restart()
      }
      return
    }
    const record = await (store.readMetadata ? store.readMetadata(name) : store.read(name))
    if (!active) return
    if (record?.restartRequestedAt !== undefined && record.restartRequestedAt > restartSeenAt) {
      restartSeenAt = record.restartRequestedAt
      void restart()
    }
    await write({ heartbeatAt: Date.now() })
  }

  async function restart(): Promise<"now" | "requested"> {
    if (!active) {
      await store.write(name, { restartRequestedAt: Date.now() })
      return "requested"
    }
    if (attempt) await stopAttempt(attempt)
    else pause?.abort()
    return "now"
  }

  function promote(): void {
    active = true
    heartbeat = setInterval(() => void beat().catch(report), timing.heartbeatMs)
    heartbeat.unref?.()
    supervising = supervise().catch(report)
  }

  async function demote(): Promise<void> {
    active = false
    clearInterval(heartbeat)
    pause?.abort()
    if (attempt) await stopAttempt(attempt)
    await supervising
    if (stopping) await writeHeld({ status: "stopped", holder: null }).catch(report)
  }

  const enabled = options.enabled !== false && definition.instances !== 0
  let loop: LeaseLoop | undefined
  let disabled: string | undefined
  const starting = enabled
    ? Promise.resolve(options.after).catch(report).then(async () => {
        disabled = await Promise.resolve().then(() => definition.disabled?.()).catch((error: unknown) => {
          report(error)
          return undefined
        })
        if (disabled !== undefined) console.info(`[vitehub:daemon] ${name} is off.${disabled ? ` ${disabled}` : ""}`)
        else if (!stopping) loop = startLeaseLoop({ key: daemonLeaseKey(name), leases: options.leases, owner, ttlMs: timing.leaseTtlMs, intervalMs: timing.leaseIntervalMs, promote, demote, onError: report })
      })
    : undefined

  return {
    name,
    definition,
    read: () => store.read(name),
    readMetadata: () => store.readMetadata ? store.readMetadata(name) : store.read(name),
    owner,
    heartbeatMs: timing.heartbeatMs,
    gracefulStop: true,
    role: () => !enabled || disabled !== undefined ? "off" : loop?.current() ? "holder" : "standby",
    disabled: () => disabled,
    holder: () => loop?.holder(),
    restart,
    async stop() {
      stopping = true
      await starting
      await loop?.stop()
    },
  }
}

/** Whether Daemons run on this server. `DAEMONS=false` turns them off, such as on a server that only serves requests. */
export function daemonsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = env.DAEMONS?.trim().toLowerCase()
  return value !== "false" && value !== "0"
}

const registryKey = Symbol.for("vitehub.daemon.hosts")

function registry(): Map<string, DaemonHost> {
  const scope: Record<symbol, Map<string, DaemonHost> | undefined> = globalThis
  return scope[registryKey] ??= new Map()
}

/** The Daemon hosts of this server, by name. */
export function installedDaemons(): ReadonlyMap<string, DaemonHost> {
  return registry()
}

/** Adds a host that the `daemon.*` operations of this server read and restart. */
export function installDaemonHost(host: DaemonHost): void {
  registry().set(host.name, host)
}

export interface StartDaemonsOptions {
  daemons: Record<string, DaemonDefinition>
  /**
   * The store and Leases of the Default Database. Without it, or when it throws, the Daemons use a Lease in memory
   * and the files of `.vitehub/data/daemons/`, so run one server.
   */
  database?: () => { store: DaemonStore, leases: LeaseStore }
  /** Whether this server runs the Daemon. Default: `DAEMONS` is not `false`. */
  enabled?: (name: string) => boolean
  timing?: Partial<DaemonTiming>
}

/**
 * Starts the Daemons of the app on this server, and stops them when the server stops. The generated Nitro plugin calls
 * it.
 */
export function startDaemons(app: ShutdownApp, options: StartDaemonsOptions): DaemonHost[] {
  let shared: { store: DaemonStore, leases: LeaseStore } | undefined
  try {
    shared = options.database?.()
  }
  catch (error) {
    console.warn(`[vitehub:daemon] Daemons need the default Database for one holder across servers, and it failed: ${messageOf(error)} Daemons use a Lease in memory and .vitehub/data/daemons/, so run one server.`)
  }
  const store = shared?.store ?? createFileDaemonStore()
  const leases = shared?.leases ?? createMemoryLeaseStore()
  const enabled = options.enabled ?? (() => daemonsEnabled())
  const hosts = Object.entries(options.daemons).map(([name, definition]) => {
    const previousHostStopped = registry().get(name)?.stop()
    const host = startDaemonHost({ name, definition, store, leases, enabled: enabled(name), timing: options.timing, after: previousHostStopped })
    registry().set(name, host)
    return host
  })
  const timeoutMs = Math.max(0, ...hosts.map(host => parseDuration(host.definition.shutdownTimeout ?? defaultDaemonShutdownTimeout, "shutdownTimeout")))
  onShutdown(app, "daemon", async () => {
    await Promise.all(hosts.map(host => host.stop()))
    for (const host of hosts) if (registry().get(host.name) === host) registry().delete(host.name)
  }, undefined, { timeoutMs: timeoutMs + 5_000 })
  return hosts
}

/**
 * Starts the Daemons of a Vercel build. The server Function runs none of them and answers `daemon.*` operations from the
 * Database. The container of a Vercel Daemon runs the same server code with `VITEHUB_DAEMON=<name>`: it runs that Daemon
 * and stays on until SIGTERM, when it runs the shutdown drains of the app and exits.
 */
export function startVercelDaemons(app: ShutdownApp, options: Omit<StartDaemonsOptions, "enabled">): DaemonHost[] {
  const only = process.env.VITEHUB_DAEMON
  const hosts = startDaemons(app, { ...options, enabled: name => name === only })
  if (!only) return hosts
  const keepAlive = setInterval(() => {}, 2 ** 31 - 1)
  const stop = () => void runShutdownDrains(app).finally(() => {
    clearInterval(keepAlive)
    process.exit(0)
  })
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
  return hosts
}

/** What `daemon.get` returns for one Daemon. Times are ISO 8601. */
export interface DaemonInfo {
  name: string
  /** `stopped` also when the holder wrote no heartbeat for 3 heartbeat periods. */
  status: DaemonStatus
  holder?: string
  startedAt?: string
  heartbeatAt?: string
  restarts: number
  lastError?: { message: string, at: string }
  state?: unknown
  /** Why this server keeps the Daemon off, such as a missing variable. */
  disabled?: string
  /** Whether a stop runs `onStop` and waits for `shutdownTimeout`. `true` on Node, `false` on Cloudflare. */
  gracefulStop: boolean
  shutdownTimeout: string
  memory?: string
  /** The server that answered, and what it does for this Daemon. */
  server: { id: string, role: DaemonRole }
}

const iso = (time: number | undefined) => time === undefined ? undefined : new Date(time).toISOString()

async function toInfo(host: DaemonHost, record: DaemonRecord | undefined, includeState = true): Promise<DaemonInfo> {
  const stale = record?.heartbeatAt === undefined || Date.now() - record.heartbeatAt > 3 * host.heartbeatMs
  const status = host.definition.instances === 0 || !record || (record.status !== "stopped" && stale) ? "stopped" : record.status
  return {
    name: host.name,
    status,
    holder: status === "stopped" ? undefined : record?.holder,
    startedAt: iso(record?.startedAt),
    heartbeatAt: iso(record?.heartbeatAt),
    restarts: record?.restarts ?? 0,
    lastError: record?.lastError ? { message: record.lastError.message, at: new Date(record.lastError.at).toISOString() } : undefined,
    ...(includeState ? { state: record?.state === undefined ? undefined : JSON.parse(record.state) } : {}),
    disabled: host.disabled() ?? (host.role() === "off" ? await host.definition.disabled?.() : undefined),
    gracefulStop: host.gracefulStop,
    shutdownTimeout: host.definition.shutdownTimeout ?? defaultDaemonShutdownTimeout,
    memory: host.definition.memory,
    server: { id: host.owner, role: host.role() },
  }
}

function hostOf(name: string): DaemonHost {
  const host = registry().get(name)
  if (!host) throw daemonErrors.DAEMON_NOT_FOUND({ name })
  return host
}

/** Every Daemon of this server, without its state. */
export async function listDaemons(): Promise<Omit<DaemonInfo, "state">[]> {
  return await Promise.all([...registry().values()].map(async (host) => {
    const record = host.readMetadata ? await host.readMetadata() : await host.read()
    return await toInfo(host, record, false)
  }))
}

/** One Daemon with its state. Throws `DAEMON_NOT_FOUND`. */
export async function getDaemon(name: string): Promise<DaemonInfo> {
  const host = hostOf(name)
  return await toInfo(host, await host.read())
}

/** Restarts a Daemon: now when this server holds it, else at the next heartbeat of the holder. */
export async function restartDaemon(name: string): Promise<{ name: string, restart: "now" | "requested" }> {
  return { name, restart: await hostOf(name).restart() }
}
