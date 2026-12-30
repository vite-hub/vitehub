import { createHash } from "node:crypto"

import { isSupabaseTransactionPooler } from "@vite-hub/internal/supabase"

import { decodeRealtimeBusMessage, encodeRealtimeBusMessage } from "./bus-protocol.ts"
import {
  beginTrackedRealtimeBus,
  inspectRealtimeBus,
  markTrackedRealtimeBusesClosed,
  realtimeNamespaceVariable,
  realtimePostgresUrlVariable,
  recordRealtimeBusConfig,
  resolveRealtimeNamespace,
  resolveRealtimeNodeDriver,
  sanitizedRealtimeBusErrorCode,
  setTrackedRealtimeBusState,
} from "./bus-status.ts"
import { realtimeErrorDiagnostics } from "./error-diagnostics.ts"
import { logRealtime, realtimeRoomFields } from "./log.ts"

import type { RealtimeBus, RealtimeBusMessage, RealtimeRoomRecord } from "./bus-protocol.ts"
import type {
  InspectRealtimeBusOptions,
  RealtimeBusConnectionStatus,
  RealtimeBusDriver,
  RealtimeBusScope,
  RealtimeBusSource,
  RealtimeBusStatus,
  RealtimeNodeDriver,
  RealtimeNodeDriverChoice,
} from "./bus-status.ts"

export type { RealtimeBus, RealtimeBusMessage, RealtimeRoomRecord } from "./bus-protocol.ts"
export {
  inspectRealtimeBus,
  realtimeNamespaceVariable,
  realtimePostgresUrlVariable,
  resolveRealtimeNamespace,
  resolveRealtimeNodeDriver,
}
export type {
  InspectRealtimeBusOptions,
  RealtimeBusConnectionStatus,
  RealtimeBusDriver,
  RealtimeBusScope,
  RealtimeBusSource,
  RealtimeBusStatus,
  RealtimeNodeDriver,
  RealtimeNodeDriverChoice,
}

/** The Databases of the app, as `@vite-hub/database/runtime/registry` exports them. */
export type RealtimeDatabases = Readonly<Record<string, { db: object } | undefined>>

export interface RealtimeNodeBusOptions {
  /**
   * Loads the Databases of the app. The generated server passes it when the build found the Default Database on
   * Postgres. The bus then uses the postgres.js client of that Database, whatever variable its Definition reads.
   */
  databases?: () => Promise<RealtimeDatabases>
  env?: Record<string, string | undefined>
  /** The namespace of this app's rooms on the bus. The generated handler passes the app name. */
  namespace?: string
  /**
   * True when the host runs many short-lived instances, such as Vercel Functions. The rooms then need a bus, and a
   * server without Redis or Postgres fails instead of keeping its rooms in memory.
   */
  shared?: boolean
}

function describeChoice(choice: RealtimeNodeDriverChoice): string {
  return choice.driver === "memory"
    ? "[vitehub] Realtime keeps rooms in this process. Set REDIS_URL, or use a Postgres Default Database, to share rooms across instances."
    : `[vitehub] Realtime shares rooms across instances through ${choice.driver === "redis" ? "Redis" : "Postgres"} (${choice.source}).`
}

async function defaultDatabaseClient(databases: (() => Promise<RealtimeDatabases>) | undefined): Promise<PostgresClient | undefined> {
  const entry = databases ? (await databases()).default : undefined
  const client: unknown = entry ? Reflect.get(entry.db, "$client") : undefined
  return isPostgresClient(client) ? client : undefined
}

async function createResolvedNodeBus(
  choice: RealtimeNodeDriverChoice,
  namespace: string,
  clientPromise: Promise<PostgresClient | undefined> | undefined,
): Promise<RealtimeBus | undefined> {
  if (choice.driver === "redis") return await createRedisRealtimeBus(choice.url!, { namespace })
  if (choice.driver === "memory") return undefined
  if (choice.url) return await createPostgresRealtimeBus({ namespace, url: choice.url })
  const client = await clientPromise
  if (!client) throw realtimeErrorDiagnostics.REALTIME_MISSING_BUS_CONNECTION({ driver: "postgres" })
  return await createPostgresRealtimeBus({ client, namespace })
}

/**
 * Creates the bus for `driver`, or `undefined` when the rooms stay in this process. `useRealtimeBus()` keeps one per
 * process. A bus on the Default Database borrows its client and never closes it.
 */
export async function createRealtimeNodeBus(driver: RealtimeNodeDriver, options: RealtimeNodeBusOptions = {}): Promise<RealtimeBus | undefined> {
  const choice = resolveRealtimeNodeDriver(driver, { database: !!options.databases, env: options.env, shared: options.shared })
  const namespace = resolveRealtimeNamespace(options.namespace, options.env)
  const client = choice.driver === "postgres" && !choice.url ? defaultDatabaseClient(options.databases) : undefined
  return await createResolvedNodeBus(choice, namespace, client)
}

interface RealtimeBusConfig {
  choice: RealtimeNodeDriverChoice
  namespace: string
  shared: boolean
}

interface CachedRealtimeBus {
  client?: Promise<PostgresClient | undefined>
  config: RealtimeBusConfig
  pending: Promise<RealtimeBus | undefined>
}

function resolveBusConfig(driver: RealtimeNodeDriver, options: RealtimeNodeBusOptions): RealtimeBusConfig {
  return {
    choice: resolveRealtimeNodeDriver(driver, { database: !!options.databases, env: options.env, shared: options.shared }),
    namespace: resolveRealtimeNamespace(options.namespace, options.env),
    shared: Boolean(options.shared),
  }
}

function busConfigConflict(existing: RealtimeBusConfig, next: RealtimeBusConfig): "connection" | "namespace" | "shared" | undefined {
  if (existing.namespace !== next.namespace) return "namespace"
  if (existing.choice.driver !== next.choice.driver || existing.choice.source !== next.choice.source || existing.choice.url !== next.choice.url) {
    return "connection"
  }
  if (existing.shared !== next.shared) return "shared"
  return undefined
}

async function reuseBorrowedBus(
  driver: RealtimeNodeDriver,
  existing: CachedRealtimeBus,
  databases: (() => Promise<RealtimeDatabases>) | undefined,
): Promise<RealtimeBus | undefined> {
  const [existingClient, nextClient] = await Promise.all([existing.client, defaultDatabaseClient(databases)])
  if (existingClient !== nextClient) {
    throw realtimeErrorDiagnostics.REALTIME_BUS_OPTIONS_CONFLICT({ driver, field: "connection" })
  }
  return await existing.pending
}

const busesKey: unique symbol = Symbol.for("vitehub.realtime.buses")
// SAFETY: This module owns the process slot shared by the separately bundled handler and Nitro plugin.
const busScope = globalThis as typeof globalThis & { [busesKey]?: Map<RealtimeNodeDriver, CachedRealtimeBus> }

function buses(): Map<RealtimeNodeDriver, CachedRealtimeBus> {
  busScope[busesKey] ??= new Map()
  return busScope[busesKey]
}

/**
 * The bus of this process for `driver`, created on first use, or `undefined` when the rooms stay in this process.
 * The generated Realtime handler of a Node build calls it.
 */
export function useRealtimeBus(driver: RealtimeNodeDriver = "auto", options: RealtimeNodeBusOptions = {}): Promise<RealtimeBus | undefined> {
  const existing = buses().get(driver)
  const inspectOptions = { database: !!options.databases, env: options.env, namespace: options.namespace, shared: options.shared }
  let config: RealtimeBusConfig
  try {
    config = resolveBusConfig(driver, options)
  }
  catch (error) {
    if (!existing) beginTrackedRealtimeBus(driver, inspectOptions)
    return Promise.reject(error)
  }
  if (existing) {
    const conflict = busConfigConflict(existing.config, config)
    if (conflict) return Promise.reject(realtimeErrorDiagnostics.REALTIME_BUS_OPTIONS_CONFLICT({ driver, field: conflict }))
    if (existing.client) return reuseBorrowedBus(driver, existing, options.databases)
    return existing.pending
  }
  const initial = beginTrackedRealtimeBus(driver, inspectOptions)
  let closed = false
  const update = (status: RealtimeBusConnectionStatus, error?: unknown) => {
    if (closed || buses().get(driver)?.pending !== pending) return
    setTrackedRealtimeBusState(driver, status === "error"
      ? { ...initial, status, errorCode: sanitizedRealtimeBusErrorCode(error) }
      : { ...initial, status })
  }
  const client = config.choice.driver === "postgres" && !config.choice.url ? defaultDatabaseClient(options.databases) : undefined
  const pending = createResolvedNodeBus(config.choice, config.namespace, client).then((bus) => {
    if (!bus) return undefined
    update("idle")
    bus.onClose(async () => {
      update("closed")
      closed = true
    })
    let started = false
    return {
      ...bus,
      async subscribe(listener, resubscribed) {
        if (started) return await bus.subscribe(listener, resubscribed)
        started = true
        update("connecting")
        try {
          await bus.subscribe(listener, resubscribed)
          update("connected")
        }
        catch (error) {
          update("error", error)
          throw error
        }
      },
    } satisfies RealtimeBus
  }, (error: unknown) => {
    update("error", error)
    if (buses().get(driver)?.pending === pending) buses().delete(driver)
    throw error
  })
  buses().set(driver, { client, config, pending })
  return pending
}

/**
 * Prints the Realtime driver that this server uses. The generated Nitro plugin calls it when the server starts.
 * `database` is true when the build found the Default Database on Postgres.
 */
export function logRealtimeNodeDriver(driver: RealtimeNodeDriver = "auto", options: { database?: boolean, namespace?: string, shared?: boolean } = {}): void {
  recordRealtimeBusConfig(driver, options)
  try {
    const choice = resolveRealtimeNodeDriver(driver, options)
    console.info(choice.driver === "memory" ? describeChoice(choice) : `${describeChoice(choice).slice(0, -1)}, namespace "${resolveRealtimeNamespace(options.namespace)}".`)
  }
  catch (error) {
    console.error(error)
  }
}

/** Removes this instance's presence from the other instances and closes every bus. Nitro calls it when the server closes. */
export async function closeRealtimeBuses(): Promise<void> {
  const pending = [...buses().values()].map(entry => entry.pending)
  buses().clear()
  markTrackedRealtimeBusesClosed()
  await Promise.allSettled(pending.map(async (bus) => {
    await (await bus.catch(() => undefined))?.close()
  }))
}

function createBusBase() {
  const hooks: Array<() => Promise<void>> = []
  let closing: Promise<void> | undefined
  return {
    instance: crypto.randomUUID(),
    onClose(hook: () => Promise<void>) {
      hooks.push(hook)
    },
    close(end: () => Promise<void>): Promise<void> {
      closing ??= (async () => {
        await Promise.allSettled(hooks.map(hook => hook()))
        await end()
      })()
      return closing
    },
  }
}

type Listener = (message: RealtimeBusMessage) => void | Promise<void>

function createDelivery(instance: string, read: (raw: string | Uint8Array) => Promise<Uint8Array | undefined>, start: (resubscribed: () => void) => Promise<void>) {
  let queue = Promise.resolve()
  const listeners = new Set<Listener>()
  const resubscribers = new Set<() => void>()
  let started: Promise<void> | undefined
  let stopped = false
  return {
    stop() {
      stopped = true
      listeners.clear()
      resubscribers.clear()
    },
    async subscribe(listener: Listener, resubscribed?: () => void) {
      listeners.add(listener)
      if (resubscribed) resubscribers.add(resubscribed)
      started ??= start(() => {
        for (const hook of resubscribers) hook()
      })
      await started
    },
    push(raw: string | Uint8Array) {
      queue = queue.then(async () => {
        if (stopped) return
        const bytes = await read(raw)
        const message = bytes && decodeRealtimeBusMessage(bytes)
        if (!message || message.instance === instance) return
        for (const listener of listeners) {
          if (stopped) return
          await listener(message)
        }
      }).catch((error: unknown) => {
        logRealtime("error", "Realtime could not apply a message from another instance.", { failed: "bus-receive" }, error)
      })
    },
  }
}

function createSendQueue() {
  let queue = Promise.resolve()
  return <T>(send: () => Promise<T>): Promise<T> => {
    const sent = queue.then(send)
    queue = sent.then(() => {}, () => {})
    return sent
  }
}

function createLimit(limit: number) {
  let active = 0
  const waiting: Array<() => void> = []
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve))
    active++
    try {
      return await task()
    }
    finally {
      active--
      waiting.shift()?.()
    }
  }
}

const postgresChannel = "vitehub_realtime"
const maxNotifyPayload = 7_900
const maxInlineMessageBytes = Math.floor((maxNotifyPayload - 1) / 4) * 3
const postgresMessageRetentionSeconds = 300
const postgresMessageRetentionBatchSize = 500
const postgresConnections = 6
const postgresLockedSaves = 3
const postgresSetupLock = 0x76687274

function isPostgresPermissionError(error: unknown): boolean {
  let current: unknown = error
  const seen = new Set<unknown>()
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current)
    if (Reflect.get(current, "code") === "42501") return true
    current = Reflect.get(current, "cause")
  }
  return false
}

interface PostgresQuery {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<Array<Record<string, unknown>> & { count: number }>
}

interface PostgresTransaction extends PostgresQuery {
  savepoint(task: (inner: PostgresQuery) => Promise<void>): Promise<void>
}

interface PostgresClient extends PostgresQuery {
  begin<T>(task: (transaction: PostgresTransaction) => Promise<T>): Promise<T>
  listen(channel: string, onnotify: (payload: string) => void, onlisten?: () => void): Promise<{ unlisten(): Promise<void> }>
  end(options?: { timeout?: number }): Promise<void>
  readonly options: import("postgres").ParsedOptions
}

function isPostgresClient(value: unknown): value is PostgresClient {
  return typeof value === "function" && ["begin", "end", "listen"].every(name => typeof Reflect.get(value, name) === "function")
    && typeof Reflect.get(value, "options") === "object" && Reflect.get(value, "options") !== null
}

function bytes(value: unknown): Uint8Array | undefined {
  return value instanceof Uint8Array ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : undefined
}

function toRecord(row: Record<string, unknown> | undefined): RealtimeRoomRecord | undefined {
  const state = bytes(row?.state)
  if (!row || typeof row.epoch !== "string" || !state) return undefined
  return { epoch: row.epoch, digest: typeof row.digest === "string" ? row.digest : null, state, pending: row.pending === true }
}

/** The options of a bus that opens its own client. A Supabase transaction pooler cannot keep prepared statements. */
export function postgresBusOptions(url: string) {
  return { max: postgresConnections, onnotice: () => {}, ...isSupabaseTransactionPooler(url) && { prepare: false } }
}

/**
 * Shares rooms through Postgres: `LISTEN`/`NOTIFY` carries room traffic, `vitehub_realtime_rooms` holds the shared
 * room records, and a transaction-scoped advisory lock orders saves. Creates its two tables when it connects. With
 * `{ client }`, the bus borrows the postgres.js client of a Database: it stops listening on close, and leaves the client
 * open.
 */
export async function createPostgresRealtimeBus(connection: ({ client: unknown } | { url: string }) & { namespace?: string }): Promise<RealtimeBus> {
  const namespace = connection.namespace ?? "default"
  const channel = `${postgresChannel}_${createHash("sha256").update(namespace).digest("hex").slice(0, 16)}`
  let sql: PostgresClient
  const owned = "url" in connection
  if ("url" in connection) {
    const { default: postgres } = await import("postgres")
    // SAFETY: postgres.js returns a tagged-template client with these methods; the interface names the part used here.
    sql = postgres(connection.url, postgresBusOptions(connection.url)) as unknown as PostgresClient
  }
  else if (isPostgresClient(connection.client)) sql = connection.client
  else throw realtimeErrorDiagnostics.REALTIME_MISSING_BUS_CONNECTION({ driver: "postgres" })
  const { default: postgres } = await import("postgres")
  // SAFETY: postgres.js accepts its own parsed options through their internal `shared` field, preserving resolved
  // hosts, credentials and socket hooks. Its constructor types describe only unparsed options.
  const connect = (options: { max: number, port?: number[] }) => postgres({ ...sql.options, onnotice: () => {}, ...options } as unknown as import("postgres").Options<{}>)
  const locks = connect({ max: postgresLockedSaves })
  const sessionListener = isSupabaseTransactionPooler(`postgres://${sql.options.host[0]}:${sql.options.port[0]}`)
    ? connect({ max: 1, port: [5432] })
    : undefined
  const end = async () => {
    await Promise.all([locks.end({ timeout: 5 }), sessionListener?.end({ timeout: 5 })])
    if (owned) await sql.end({ timeout: 5 })
  }
  try {
    await sql.begin(async (transaction) => {
      await transaction`select pg_advisory_xact_lock(${postgresSetupLock})`
      const [tables] = await transaction`select to_regclass('vitehub_realtime_rooms') is not null as rooms, to_regclass('vitehub_realtime_messages') is not null as messages`
      if (!tables?.rooms) await transaction`create table if not exists vitehub_realtime_rooms (namespace text not null, room_key text not null, epoch text not null, digest text, state bytea not null, pending boolean not null default false, updated_at timestamptz not null default now(), primary key (namespace, room_key))`
      if (!tables?.messages) await transaction`create table if not exists vitehub_realtime_messages (id bigserial primary key, payload bytea not null, created_at timestamptz not null default now())`
      try {
        await transaction.savepoint(async (inner) => {
          await inner`create index if not exists vitehub_realtime_messages_created_at on vitehub_realtime_messages (created_at)`
        })
      }
      catch (error) {
        if (!isPostgresPermissionError(error)) throw error
      }
    })
  }
  catch (error) {
    await Promise.all([locks.end({ timeout: 1 }), sessionListener?.end({ timeout: 1 })]).catch(() => {})
    if (owned) await sql.end({ timeout: 1 }).catch(() => {})
    throw error
  }
  const base = createBusBase()
  let published = 0
  let cleaning: Promise<unknown> | undefined
  let closed = false
  let listening: { unlisten(): Promise<void> } | undefined
  const send = createSendQueue()
  const locked = createLimit(postgresLockedSaves)
  const delivery = createDelivery(base.instance, async (raw) => {
    if (typeof raw !== "string") return
    if (raw.startsWith("m")) return Uint8Array.from(Buffer.from(raw.slice(1), "base64"))
    if (!raw.startsWith("r")) return
    const [row] = await sql`select payload from vitehub_realtime_messages where id = ${raw.slice(1)}`
    return bytes(row?.payload)
  }, async (resubscribed) => {
    let started = false
    listening = await (sessionListener ?? sql).listen(channel, payload => delivery.push(payload), () => {
      if (started) resubscribed()
      started = true
    })
  })

  return {
    authority: "postgres",
    instance: base.instance,
    onClose: base.onClose,
    publish: message => send(async () => {
      const encoded = encodeRealtimeBusMessage({ ...message, instance: base.instance })
      const payload = Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength)
      if (payload.byteLength <= maxInlineMessageBytes) {
        const inline = `m${payload.toString("base64")}`
        await sql`select pg_notify(${channel}, ${inline})`
        return
      }
      const [row] = await sql`insert into vitehub_realtime_messages (payload) values (${payload}) returning id`
      await sql`select pg_notify(${channel}, ${`r${String(row?.id)}`})`
      if (++published % 100 === 1 && !cleaning && !closed) {
        cleaning = sql`delete from vitehub_realtime_messages where id = any(array(select id from vitehub_realtime_messages where created_at < now() - make_interval(secs => ${postgresMessageRetentionSeconds}) limit ${postgresMessageRetentionBatchSize}))`
          .catch(() => undefined)
          .finally(() => { cleaning = undefined })
      }
    }),
    subscribe: (listener, resubscribed) => delivery.subscribe(listener, resubscribed),
    async readRoom(room) {
      const [row] = await sql`select epoch, digest, state, pending from vitehub_realtime_rooms where namespace = ${namespace} and room_key = ${room}`
      return toRecord(row)
    },
    async readRoomEpoch(room) {
      const [row] = await sql`select epoch from vitehub_realtime_rooms where namespace = ${namespace} and room_key = ${room}`
      return typeof row?.epoch === "string" ? row.epoch : undefined
    },
    async writeRoom(room, record, ifEpoch) {
      const state = Buffer.from(record.state)
      const rows = ifEpoch === null
        ? await sql`insert into vitehub_realtime_rooms (namespace, room_key, epoch, digest, state, pending) values (${namespace}, ${room}, ${record.epoch}, ${record.digest}, ${state}, ${record.pending ?? false}) on conflict (namespace, room_key) do nothing returning room_key`
        : await sql`update vitehub_realtime_rooms set epoch = ${record.epoch}, digest = ${record.digest}, state = ${state}, pending = ${record.pending ?? false}, updated_at = now() where namespace = ${namespace} and room_key = ${room} and epoch = ${ifEpoch} returning room_key`
      return rows.length === 1
    },
    withRoomLock: (room, task) => locked(async () => {
      const result = await locks.begin(async (transaction) => {
        await transaction`select pg_advisory_xact_lock(hashtextextended(${`vitehub_realtime:${namespace}:${room}`}, 0))`
        return { value: await task() }
      })
      return result.value
    }),
    close: () => base.close(async () => {
      closed = true
      delivery.stop()
      await listening?.unlisten().catch(() => {})
      await cleaning
      await end()
    }),
  }
}

const redisPrefix = "vitehub:realtime:"
const redisLockMs = 30_000

const redisWriteRoomScript = `
local current = redis.call('HGET', KEYS[1], 'epoch')
if (ARGV[1] == '' and current == false) or (current ~= false and current == ARGV[1]) then
  redis.call('HSET', KEYS[1], 'epoch', ARGV[2], 'digest', ARGV[3], 'hasDigest', ARGV[4], 'state', ARGV[5], 'pending', ARGV[6])
  return 1
end
return 0
`

const redisRenewLockScript = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
`
const redisLockRenewMs = 10_000

const redisReleaseLockScript = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`

/**
 * Shares rooms through Redis: pub/sub carries room traffic, one hash per room holds the shared room record, and a
 * `SET NX PX` lock orders saves.
 */
export async function createRedisRealtimeBus(url: string, options: { namespace?: string } = {}): Promise<RealtimeBus> {
  const prefix = `${redisPrefix}${options.namespace ?? "default"}:`
  const redisChannel = `${prefix}channel`
  const redisRoomPrefix = `${prefix}room:`
  const redisLockPrefix = `${prefix}lock:`
  const { Redis } = await import("ioredis")
  const client = new Redis(url, { lazyConnect: true })
  const subscriber = client.duplicate()
  try {
    await Promise.all([client.connect(), subscriber.connect()])
  }
  catch (error) {
    client.disconnect()
    subscriber.disconnect()
    throw error
  }
  const base = createBusBase()
  const delivery = createDelivery(base.instance, async raw => typeof raw === "string" ? undefined : raw, async (resubscribed) => {
    subscriber.on("messageBuffer", (_channel: Buffer, message: Buffer) => delivery.push(Uint8Array.from(message)))
    await subscriber.subscribe(redisChannel)
    subscriber.on("ready", resubscribed)
  })

  return {
    authority: "redis",
    instance: base.instance,
    onClose: base.onClose,
    async publish(message) {
      await client.publish(redisChannel, Buffer.from(encodeRealtimeBusMessage({ ...message, instance: base.instance })))
    },
    subscribe: (listener, resubscribed) => delivery.subscribe(listener, resubscribed),
    async readRoom(room) {
      const fields = await client.hgetallBuffer(`${redisRoomPrefix}${room}`)
      if (!fields.epoch || !fields.state) return undefined
      return {
        epoch: fields.epoch.toString(),
        digest: fields.hasDigest?.toString() === "1" ? fields.digest?.toString() ?? null : null,
        state: Uint8Array.from(fields.state),
        pending: fields.pending?.toString() === "1",
      }
    },
    async readRoomEpoch(room) {
      const epoch = await client.hget(`${redisRoomPrefix}${room}`, "epoch")
      return epoch ?? undefined
    },
    async writeRoom(room, record, ifEpoch) {
      const written = await client.eval(
        redisWriteRoomScript,
        1,
        `${redisRoomPrefix}${room}`,
        ifEpoch ?? "",
        record.epoch,
        record.digest ?? "",
        record.digest === null ? "0" : "1",
        Buffer.from(record.state),
        record.pending ? "1" : "0",
      )
      return written === 1
    },
    async withRoomLock(room, task) {
      const key = `${redisLockPrefix}${room}`
      const token = crypto.randomUUID()
      const deadline = Date.now() + redisLockMs
      while (await client.set(key, token, "PX", redisLockMs, "NX") !== "OK") {
        if (Date.now() > deadline) throw realtimeErrorDiagnostics.REALTIME_ROOM_LOCK_TIMEOUT()
        await new Promise(resolve => setTimeout(resolve, 25 + Math.random() * 50))
      }
      const renew = setInterval(() => {
        client.eval(redisRenewLockScript, 1, key, token, redisLockMs).catch((error: unknown) => {
          logRealtime("warn", "Realtime could not renew a room lock.", { ...realtimeRoomFields(room, false), failed: "bus-lock" }, error)
        })
      }, redisLockRenewMs)
      try {
        return await task()
      }
      finally {
        clearInterval(renew)
        await client.eval(redisReleaseLockScript, 1, key, token).catch(() => {})
      }
    },
    close: () => base.close(async () => {
      delivery.stop()
      await Promise.allSettled([client.quit(), subscriber.quit()])
    }),
  }
}
