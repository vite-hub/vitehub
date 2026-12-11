/**
 * Owns sanitized runtime inspection and process-wide connection status tracking for the Realtime Node bus.
 * Invariants:
 * - Returned status objects never include raw connection URLs, credentials, or unsanitized driver error messages.
 * - Process state lives on well-known `globalThis` symbols so separately bundled handlers and Nitro plugins share it.
 * Does not open network connections or import Node built-ins or database drivers.
 */
import { realtimeErrorDiagnostics } from "./error-diagnostics.ts"
import { readRealtimeRedisUrl } from "./redis-env.ts"

/** The driver that a Node build asks for: `auto` reads the environment when the server starts. */
export type RealtimeNodeDriver = "auto" | "postgres" | "redis"

/** The variable that points the Postgres bus at its own database, instead of the connection of the Default Database. */
export const realtimePostgresUrlVariable = "REALTIME_POSTGRES_URL"

/** The variable that replaces the namespace of the build, such as to keep staging and production apart on one Redis. */
export const realtimeNamespaceVariable = "REALTIME_NAMESPACE"

/** Resolved room driver selected for a Node server. */
export type RealtimeBusDriver = "memory" | "postgres" | "redis"

/** Whether rooms stay in one process or are shared across instances. */
export type RealtimeBusScope = "in-process" | "shared"

/** Sanitized configuration source label that selected the bus driver. Never a raw URL or secret. */
export type RealtimeBusSource = "REDIS_URL" | "KV_URL" | typeof realtimePostgresUrlVariable | "Default Database" | "memory"

/** Current lifecycle status of the Realtime bus connection in this process. */
export type RealtimeBusConnectionStatus = "in-process" | "idle" | "connecting" | "connected" | "error" | "closed"

/** Where the rooms of this process live: alone in memory, or shared with other instances over a bus. */
export interface RealtimeNodeDriverChoice {
  driver: RealtimeBusDriver
  /** What the bus connects with: a variable, or the connection of the Default Database. */
  source?: "REDIS_URL" | "KV_URL" | typeof realtimePostgresUrlVariable | "Default Database"
  url?: string
}

/** Options accepted by `inspectRealtimeBus()`. */
export interface InspectRealtimeBusOptions {
  database?: boolean
  env?: Record<string, string | undefined>
  namespace?: string
  shared?: boolean
}

/** Sanitized runtime status of the Realtime Node bus. Never contains raw URLs, credentials, or driver error text. */
export interface RealtimeBusStatus {
  driver: RealtimeBusDriver | null
  scope: RealtimeBusScope
  namespace: string
  source: RealtimeBusSource | null
  status: RealtimeBusConnectionStatus
  errorCode?: string
}

interface RecordedBusConfig {
  driver: RealtimeNodeDriver
  database?: boolean
  namespace?: string
  shared?: boolean
}

interface TrackedBusState {
  driver: RealtimeBusDriver | null
  scope: RealtimeBusScope
  namespace: string
  source: RealtimeBusSource | null
  status: RealtimeBusConnectionStatus
  errorCode?: string
}

const postgresUrl = /^postgres(?:ql)?:\/\//i

function readVariable(env: Record<string, string | undefined>, name: string): string | undefined {
  const value = env[name]?.trim()
  return value || undefined
}

/**
 * The namespace of the rooms of one app on a shared Redis or Postgres. Rooms with the same key in two namespaces never
 * meet. `REALTIME_NAMESPACE` wins over the namespace of the build.
 */
export function resolveRealtimeNamespace(namespace: string | undefined, env: Record<string, string | undefined> = globalThis.process?.env ?? {}): string {
  return env[realtimeNamespaceVariable]?.trim() || namespace?.trim() || "default"
}

/**
 * Picks the room driver of a Node server: `REDIS_URL`, or a Redis `KV_URL`, selects Redis. Else
 * `REALTIME_POSTGRES_URL`, or the Default Database when it is on Postgres, selects Postgres. Else the rooms stay in
 * this process, or the call fails when `shared` is true. An explicit `postgres` or `redis` requires its connection.
 * `database` is true when the build found the Default Database on Postgres.
 */
export function resolveRealtimeNodeDriver(
  driver: RealtimeNodeDriver,
  options: { database?: boolean, env?: Record<string, string | undefined>, shared?: boolean } = {},
): RealtimeNodeDriverChoice {
  const env = options.env ?? globalThis.process?.env ?? {}
  const redis = readRealtimeRedisUrl(env)
  const override = readVariable(env, realtimePostgresUrlVariable)
  if (driver === "redis" || (driver === "auto" && redis)) {
    if (!redis) throw realtimeErrorDiagnostics.REALTIME_MISSING_BUS_CONNECTION({ driver: "redis" })
    return { driver: "redis", ...redis }
  }
  if (override) {
    if (!postgresUrl.test(override)) throw realtimeErrorDiagnostics.REALTIME_INVALID_POSTGRES_URL()
    return { driver: "postgres", source: realtimePostgresUrlVariable, url: override }
  }
  if (options.database) return { driver: "postgres", source: "Default Database" }
  if (driver === "postgres") throw realtimeErrorDiagnostics.REALTIME_MISSING_BUS_CONNECTION({ driver: "postgres" })
  if (options.shared) throw realtimeErrorDiagnostics.REALTIME_MISSING_SHARED_BUS()
  return { driver: "memory" }
}

const busStatusKey: unique symbol = Symbol.for("vitehub.realtime.busStatus")
interface BusStatusStore {
  defaultConfig?: RecordedBusConfig
  states: Map<RealtimeNodeDriver, TrackedBusState>
}

// SAFETY: This module owns the process slot shared by the separately bundled handler, server helper, and Nitro plugin.
const statusScope = globalThis as typeof globalThis & { [busStatusKey]?: BusStatusStore }

function busStatusStore(): BusStatusStore {
  statusScope[busStatusKey] ??= { states: new Map() }
  return statusScope[busStatusKey]
}

export function recordRealtimeBusConfig(driver: RealtimeNodeDriver, options: { database?: boolean, namespace?: string, shared?: boolean }): void {
  busStatusStore().defaultConfig = {
    driver,
    ...(options.database !== undefined ? { database: options.database } : {}),
    ...(options.namespace !== undefined ? { namespace: options.namespace } : {}),
    ...(options.shared !== undefined ? { shared: options.shared } : {}),
  }
}

export function setTrackedRealtimeBusState(requestedDriver: RealtimeNodeDriver, state: TrackedBusState): void {
  busStatusStore().states.set(requestedDriver, state)
}

export function markTrackedRealtimeBusesClosed(): void {
  for (const [key, state] of busStatusStore().states) {
    if (state.status !== "in-process") {
      busStatusStore().states.set(key, { ...state, status: "closed" })
    }
  }
}

export function resetTrackedRealtimeBusStatus(): void {
  const store = busStatusStore()
  store.defaultConfig = undefined
  store.states.clear()
}

export function sanitizedRealtimeBusErrorCode(error: unknown): string {
  if (realtimeErrorDiagnostics.is(error)) return error.code
  return "REALTIME_BUS_CONNECT_FAILED"
}

function resolveSanitizedStatus(driver: RealtimeNodeDriver, options: InspectRealtimeBusOptions): TrackedBusState {
  const namespace = resolveRealtimeNamespace(options.namespace, options.env)
  try {
    const choice = resolveRealtimeNodeDriver(driver, options)
    if (choice.driver === "memory") {
      return { driver: "memory", scope: "in-process", namespace, source: "memory", status: "in-process" }
    }
    return {
      driver: choice.driver,
      scope: "shared",
      namespace,
      source: choice.source ?? null,
      status: "idle",
    }
  }
  catch (error) {
    return {
      driver: driver === "auto" ? null : driver,
      scope: options.shared || driver !== "auto" ? "shared" : "in-process",
      namespace,
      source: null,
      status: "error",
      errorCode: sanitizedRealtimeBusErrorCode(error),
    }
  }
}

/**
 * Returns a sanitized snapshot of the Realtime Node bus configuration and connection status for inspection.
 * Never returns raw connection URLs, credentials, or unsanitized driver errors.
 */
export function inspectRealtimeBus(driver?: RealtimeNodeDriver, options?: InspectRealtimeBusOptions): RealtimeBusStatus {
  const store = busStatusStore()
  const effectiveDriver = driver ?? store.defaultConfig?.driver ?? "auto"
  const effectiveOptions: InspectRealtimeBusOptions = options ?? (driver === undefined && store.defaultConfig
    ? {
        ...(store.defaultConfig.database !== undefined ? { database: store.defaultConfig.database } : {}),
        ...(store.defaultConfig.namespace !== undefined ? { namespace: store.defaultConfig.namespace } : {}),
        ...(store.defaultConfig.shared !== undefined ? { shared: store.defaultConfig.shared } : {}),
      }
    : {})
  const resolved = resolveSanitizedStatus(effectiveDriver, effectiveOptions)
  if (effectiveOptions.env !== undefined) return { ...resolved }
  const tracked = store.states.get(effectiveDriver)
  if (!tracked) return { ...resolved }
  if (tracked.driver === resolved.driver && tracked.namespace === resolved.namespace && tracked.source === resolved.source) {
    return { ...tracked }
  }
  if (tracked.status === "error" && resolved.status === "idle") {
    return { ...tracked }
  }
  return { ...resolved }
}
