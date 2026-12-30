/**
 * The Postgres clients that the postgres Queue provider runs on. It adapts a postgres.js client and a node-postgres
 * `Pool` to one small driver: parameterized queries, a transaction on one connection, and `LISTEN`. It loads `postgres`
 * only to open a connection URL or a second postgres.js connection, so an app on node-postgres does not need it.
 */
import { invariant } from "@vite-hub/internal/invariant"
import { isRecordOrFunction } from "@vite-hub/internal/object"

type Row = Record<string, unknown>

/** Runs one statement with `$1`-style parameters. `count` is the number of rows that it changed or returned. */
export type PostgresQueueQuery = (text: string, params?: readonly unknown[]) => Promise<{ count: number, rows: Row[] }>

/** Lifecycle callbacks for a `LISTEN` connection. */
export interface PostgresQueueListenCallbacks {
  /** Called when an established `LISTEN` connection drops. */
  onDisconnect?: () => void
  /** Called when a dropped `LISTEN` connection re-establishes. */
  onReconnect?: () => void
}

/** The part of a Postgres client that the jobs use. The postgres provider adapts postgres.js and node-postgres to it. */
export interface PostgresQueueDriver {
  /** Runs `run` in one transaction on one connection. */
  begin: <T>(run: (query: PostgresQueueQuery) => Promise<T>) => Promise<T>
  end: () => Promise<void>
  /** Calls `onNotify` with the payload of each `NOTIFY` on `channel` until the returned function stops it. */
  listen: (channel: string, onNotify: (payload?: string) => void, callbacks?: PostgresQueueListenCallbacks) => Promise<() => Promise<void>>
  /** The host, port, and database, without credentials. */
  location: string
  query: PostgresQueueQuery
  /** A driver with one connection of its own to the same database. The caller ends it. */
  single: () => Promise<PostgresQueueDriver>
}

/** A postgres.js client, such as the `$client` of a Postgres Database. */
export interface PostgresJsSql {
  begin<T>(run: (tx: Pick<PostgresJsSql, "unsafe">) => Promise<T>): Promise<T>
  end(options: { timeout: number }): Promise<void>
  listen(channel: string, onNotify: (payload?: string) => void, onListen?: () => void): Promise<{ unlisten: () => Promise<void> }>
  options: { database: string, host: string[], max: number, port: number[], prepare: boolean }
  unsafe(text: string, params: unknown[], options: { prepare: boolean }): PromiseLike<Row[] & { count: number }>
}

interface NodePostgresQueryable {
  query(text: string, params?: unknown[]): Promise<{ rowCount: number | null, rows: Row[] }>
}

interface NodePostgresClient extends NodePostgresQueryable {
  connect(): Promise<void>
  database: string
  end(): Promise<void>
  host: string
  on(event: "end", listener: () => void): void
  on(event: "error", listener: (error: Error) => void): void
  on(event: "notification", listener: (event: { channel?: string, payload?: string }) => void): void
  port: number
}

interface NodePostgresPool extends NodePostgresQueryable {
  Client: new (options: Record<string, unknown>) => NodePostgresClient
  connect(): Promise<NodePostgresQueryable & { release: (destroy?: boolean) => void }>
  end(): Promise<void>
  on(event: "error", listener: (error: Error) => void): void
  options: Record<string, unknown>
}

export function isPostgresJsSql(value: unknown): value is PostgresJsSql {
  return typeof value === "function" && ["begin", "end", "listen", "unsafe"].every(name => typeof Reflect.get(value, name) === "function")
}

function isNodePostgresPool(value: unknown): value is NodePostgresPool {
  return isRecordOrFunction(value) && ["Client", "connect", "end", "on", "query"].every(name => typeof value[name] === "function")
}

function postgresJsQuery(sql: Pick<PostgresJsSql, "unsafe">, prepare: boolean): PostgresQueueQuery {
  return async (text, params = []) => {
    const rows = await sql.unsafe(text, [...params], { prepare })
    return { count: rows.count, rows: [...rows] }
  }
}

const postgresJsListenCloseHandlers = new WeakMap<object, Set<() => void>>()

function observePostgresJsListenClose(listenFn: unknown, onClose: () => void): () => void {
  const listenSql = isRecordOrFunction(listenFn) ? listenFn.sql : undefined
  const options = isRecordOrFunction(listenSql) ? listenSql.options : undefined
  if (!isRecordOrFunction(options)) return () => {}
  let handlers = postgresJsListenCloseHandlers.get(options)
  if (!handlers) {
    const activeHandlers = new Set<() => void>()
    handlers = activeHandlers
    postgresJsListenCloseHandlers.set(options, activeHandlers)
    const previous = typeof options.onclose === "function" ? options.onclose : undefined
    options.onclose = (id?: number) => {
      for (const handler of activeHandlers) handler()
      if (previous) Reflect.apply(previous, undefined, [id])
    }
  }
  handlers.add(onClose)
  return () => {
    handlers.delete(onClose)
  }
}

function postgresJsDriver(sql: PostgresJsSql): PostgresQueueDriver {
  const { database, host, port } = sql.options
  return {
    begin: run => sql.begin(tx => run(postgresJsQuery(tx, sql.options.prepare))),
    end: () => sql.end({ timeout: 5 }),
    listen: async (channel, onNotify, callbacks) => {
      let closed = false
      let established = false
      let connected = false
      const pending = sql.listen(channel, onNotify, () => {
        if (closed || !established || connected) return
        connected = true
        callbacks?.onReconnect?.()
      })
      const stopObserving = observePostgresJsListenClose(sql.listen, () => {
        if (closed || !connected) return
        connected = false
        callbacks?.onDisconnect?.()
      })
      try {
        const handle = await pending
        established = true
        connected = true
        return async () => {
          closed = true
          stopObserving()
          await handle.unlisten()
        }
      }
      catch (error) {
        closed = true
        stopObserving()
        throw error
      }
    },
    location: `${host.map((name, index) => `${name}${port[index] ? `:${port[index]}` : ""}`).join(",")}/${database}`,
    query: postgresJsQuery(sql, sql.options.prepare),
    single: async () => {
      const { default: postgres } = await import("postgres")
      const client: unknown = Reflect.apply(postgres, undefined, [{ ...sql.options, idle_timeout: 20, max: 1 }])
      invariant(isPostgresJsSql(client), "postgres.js returns a SQL client from its parsed options")
      return postgresJsDriver(client)
    },
  }
}

function nodePostgresQuery(client: NodePostgresQueryable): PostgresQueueQuery {
  return async (text, params = []) => {
    const result = await client.query(text, [...params])
    return { count: result.rowCount ?? 0, rows: result.rows }
  }
}

function nodePostgresDriver(pool: NodePostgresPool): PostgresQueueDriver {
  const { database, host, port } = new pool.Client(pool.options)
  return {
    begin: async (run) => {
      const client = await pool.connect()
      let broken = false
      try {
        await client.query("begin")
        const result = await run(nodePostgresQuery(client))
        await client.query("commit")
        return result
      }
      catch (error) {
        await client.query("rollback").catch(() => {
          broken = true
        })
        throw error
      }
      finally {
        client.release(broken)
      }
    },
    end: () => pool.end(),
    listen: async (channel, onNotify, callbacks) => {
      const client = new pool.Client(pool.options)
      let closed = false
      let connected = false
      let established = false
      let disconnected = false
      const loseConnection = (message?: string) => {
        if (closed || disconnected) return
        disconnected = true
        if (message) {
          console.warn(`[vitehub:queue] The postgres provider lost its LISTEN connection to ${host}:${port}/${database}. It checks for jobs on its poll interval.`, message)
        }
        if (established) callbacks?.onDisconnect?.()
      }
      client.on("notification", (event) => {
        if (event.channel === channel) onNotify(event.payload)
      })
      client.on("error", (error) => {
        loseConnection(error.message)
      })
      client.on("end", () => {
        loseConnection()
      })
      try {
        await client.connect()
        connected = true
        await client.query(`listen "${channel}"`)
      }
      catch (error) {
        closed = true
        if (connected && typeof client.end === "function") await client.end().catch(() => {})
        throw error
      }
      established = true
      return async () => {
        closed = true
        await client.end()
      }
    },
    location: `${host}:${port}/${database}`,
    query: nodePostgresQuery(pool),
    single: async () => {
      const single: unknown = Reflect.construct(pool.constructor, [{ ...pool.options, idleTimeoutMillis: 20_000, max: 1 }])
      invariant(isNodePostgresPool(single), "a node-postgres Pool builds a Pool from its options")
      single.on("error", (error) => {
        console.warn(`[vitehub:queue] An idle postgres control connection to ${host}:${port}/${database} was lost.`, error.message)
      })
      return nodePostgresDriver(single)
    },
  }
}

/** Returns `true` for a client that the jobs can borrow: postgres.js or a node-postgres `Pool`. */
export function isPostgresQueueClient(value: unknown): value is object {
  return isPostgresJsSql(value) || isNodePostgresPool(value)
}

/** Adapts the `$client` of a Postgres Database: postgres.js or a node-postgres `Pool`. Another client returns `undefined`. */
export function postgresQueueDriver(client: unknown): PostgresQueueDriver | undefined {
  if (isPostgresJsSql(client)) return postgresJsDriver(client)
  if (isNodePostgresPool(client)) return nodePostgresDriver(client)
  return undefined
}

/** Opens a postgres.js client on `url`. It loads `postgres` only here. */
export async function openPostgresQueueDriver(url: string): Promise<PostgresQueueDriver> {
  const { default: postgres } = await import("postgres")
  const client: unknown = postgres(url, { onnotice: () => {} })
  invariant(isPostgresJsSql(client), "postgres.js returns a SQL client for a connection URL")
  return postgresJsDriver(client)
}
