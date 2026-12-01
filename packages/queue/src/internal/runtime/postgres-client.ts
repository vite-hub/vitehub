import { postgresQueueUrlVariable, queueWorkersVariable } from "../../config.ts"
import { createPostgresQueueClient, createPostgresQueueEngine, isPostgresQueueSql } from "../../providers/postgres.ts"
import { listQueueDefinitionNames, loadQueueDefinition, missingQueueDefinitionError, setQueueRuntimeJobStore } from "./state.ts"

import type { PostgresQueueConnection, PostgresQueueEngine } from "../../providers/postgres.ts"
import type { QueueClient } from "../../types.ts"
import type { QueueRuntimeOptions, QueueRuntimeDriverOptions } from "./types.ts"
import { queueErrorDiagnostics } from "../../error-diagnostics.ts"

/** The Databases of the app, as `@vite-hub/database/runtime/registry` exports them. */
export type PostgresQueueDatabases = Readonly<Record<string, { db: object } | undefined>>

/** Loads the Databases of the app. The generated server passes it when the jobs use the connection of a Database. */
export type PostgresQueueDatabasesLoader = () => Promise<PostgresQueueDatabases>

const postgresUrl = /^postgres(?:ql)?:\/\//i

/** A Postgres Database answers this key with a function that returns its connection URL. `@vite-hub/database` sets it. */
const databaseConnectionUrl = Symbol.for("vitehub.database.postgres.connection-url")

let loadDatabases: PostgresQueueDatabasesLoader | undefined
let closing: Promise<void> | undefined
interface EngineState {
  current?: { engine: PostgresQueueEngine, key: object | string }
  pending?: Promise<PostgresQueueEngine>
  started?: PostgresQueueEngine
  workers?: boolean
}

const engines = new Map<string, EngineState>()
const retiring = new Set<Promise<void>>()
type EngineConfig = { database?: string, development?: boolean }

function assertOpen(): void {
  if (closing) throw queueErrorDiagnostics.QUEUE_POSTGRES_CLOSING()
}

function engineState(config: EngineConfig): EngineState {
  const key = JSON.stringify([config.database ?? null, config.development === true])
  let state = engines.get(key)
  if (!state) {
    state = {}
    engines.set(key, state)
  }
  return state
}

function startWorkers(state: EngineState, engine: PostgresQueueEngine) {
  if (state.workers === undefined || state.started === engine) return
  state.started = engine
  if (!state.workers) {
    console.info(`[vitehub:queue] Queue uses the postgres driver with workers: false. Jobs are in ${engine.base}. ${queueWorkersVariable}=false, so this instance sends jobs and does not run them.`)
    return
  }
  console.info(`[vitehub:queue] Queue uses the postgres driver. Jobs are in ${engine.base}. Every instance of the app takes jobs from it.`)
  engine.start().catch((error: unknown) => {
    console.error(`[vitehub:queue] The postgres driver cannot start the workers on ${engine.base}.`, error)
  })
}

interface ResolvedConnection {
  connection: PostgresQueueConnection
  key: object | string
}

/**
 * The connection of the jobs: `QUEUE_POSTGRES_URL` when it is set, else the postgres.js client of the Database that the
 * build found on Postgres. The jobs then use the connection that the Database resolves, whatever variable it reads.
 * Another driver, such as a node-postgres Pool, cannot run the jobs, so they get a postgres.js client on the connection
 * URL of the Database.
 */
export async function resolvePostgresQueueConnection(
  config: { database?: string },
  databases: PostgresQueueDatabasesLoader | undefined = loadDatabases,
  env: Record<string, string | undefined> = process.env,
): Promise<ResolvedConnection> {
  const url = env[postgresQueueUrlVariable]?.trim()
  if (url) {
    if (!postgresUrl.test(url)) throw queueErrorDiagnostics.QUEUE_POSTGRES_INVALID_URL({ variable: postgresQueueUrlVariable })
    return { connection: { url }, key: url }
  }
  if (config.database && databases) {
    const entry = (await databases())[config.database]
    const client: unknown = entry ? Reflect.get(entry.db, "$client") : undefined
    if (isPostgresQueueSql(client)) return { connection: { client }, key: client }
    const readUrl: unknown = entry ? Reflect.get(entry.db, databaseConnectionUrl) : undefined
    const databaseUrl: unknown = typeof readUrl === "function" ? readUrl() : undefined
    if (typeof databaseUrl === "string") return { connection: { url: databaseUrl }, key: databaseUrl }
  }
  throw queueErrorDiagnostics.QUEUE_POSTGRES_MISSING_CONNECTION({ database: config.database })
}

function usePostgresQueueEngine(config: EngineConfig): Promise<PostgresQueueEngine> {
  assertOpen()
  const state = engineState(config)
  const pending = (state.pending?.catch(() => {}) ?? Promise.resolve()).then(async () => {
    assertOpen()
    const { connection, key } = await resolvePostgresQueueConnection(config)
    assertOpen()
    if (state.current?.key === key) {
      startWorkers(state, state.current.engine)
      return state.current.engine
    }
    const previous = state.current?.engine
    const engine = createPostgresQueueEngine({
      connection,
      development: config.development === true,
      load: loadQueueDefinition,
      missing: missingQueueDefinitionError,
      queues: listQueueDefinitionNames,
      refreshConnection: async () => { await usePostgresQueueEngine(config) },
    })
    state.current = { engine, key }
    if (previous) {
      const closing = previous.close().catch((error: unknown) => {
        console.error("[vitehub:queue] The postgres driver cannot close its previous connection.", error)
      }).finally(() => retiring.delete(closing))
      retiring.add(closing)
    }
    startWorkers(state, engine)
    return engine
  })
  state.pending = pending
  return pending
}

export async function createPostgresQueueRuntimeClient(options: QueueRuntimeDriverOptions): Promise<QueueClient> {
  if (options.driver !== "postgres") {
    throw queueErrorDiagnostics.QUEUE_DRIVER_MISMATCH({ driver: options.driver, expected: "postgres" })
  }
  if (!options.queue) throw queueErrorDiagnostics.QUEUE_MISSING_QUEUE()
  return createPostgresQueueClient(await usePostgresQueueEngine(options), options.queue, () => usePostgresQueueEngine(options))
}

function readQueueWorkers(): boolean {
  const value = process.env[queueWorkersVariable]?.trim().toLowerCase()
  if (!value || value === "true") return true
  if (value === "false") return false
  throw queueErrorDiagnostics.QUEUE_WORKERS_INVALID()
}

/**
 * Starts the workers when the server starts: this process takes the due jobs of every Queue Definition from Postgres.
 * With `QUEUE_WORKERS=false`, it only sends jobs, so the same build runs as a web server or as a worker. Another value
 * than `true` or `false` throws `QUEUE_WORKERS_INVALID`. `databases` loads the Databases of the app, for a build that found
 * its Default Database on Postgres. Logs once where the jobs are.
 */
export function startPostgresQueue(config: false | QueueRuntimeOptions, databases?: PostgresQueueDatabasesLoader): void {
  if (config === false || config.driver !== "postgres") return
  assertOpen()
  const workers = readQueueWorkers()
  loadDatabases = databases
  engineState(config).workers = workers
  setQueueRuntimeJobStore(() => usePostgresQueueEngine(config), workers)
  usePostgresQueueEngine(config).catch((error: unknown) => {
    console.error("[vitehub:queue] The postgres driver cannot start.", error)
  })
}

/** Stops taking jobs, waits for the running jobs up to 10 seconds, and closes the connections it opened. The jobs stay. */
export function closePostgresQueues(): Promise<void> {
  if (closing) return closing
  closing = (async () => {
    const states = [...engines.values()]
    for (const state of states) state.workers = undefined
    setQueueRuntimeJobStore(undefined)
    await Promise.all(states.map(state => state.pending?.catch(() => {})))
    await Promise.all([...states.map(state => state.current?.engine.close()), ...retiring])
    engines.clear()
    loadDatabases = undefined
  })().finally(() => { closing = undefined })
  return closing
}
