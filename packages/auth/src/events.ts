import { sql } from "drizzle-orm"
import type { SQL } from "drizzle-orm"
import * as v from "valibot"
import type { BuiltinHubEvents } from "@vite-hub/runtime/internal/hub-events"
import { canStageHubEvent, emitHubEvent, stageHubEvent } from "@vite-hub/runtime/internal/hub-events"
import { envSqlRunner } from "@vite-hub/env/database"
import type { EnvStoreDatabase } from "@vite-hub/env/database"

import { authErrorDiagnostics } from "./error-diagnostics.ts"
import type { AuthAccessAuthorize } from "./types.ts"

export const authEventTypes = [
  "user.signed_up", "user.signed_in", "user.signed_out", "sign_in.failed",
  "session.revoked", "session.expired", "user.banned", "user.unbanned", "user.role_changed",
  "user.updated", "user.removed", "impersonation.started", "impersonation.stopped",
  "oauth.consent_granted", "oauth.consent_revoked", "organization.member_added",
  "organization.member_removed", "organization.member_role_changed",
] as const
export type AuthEventType = typeof authEventTypes[number]
export type AuthEventActor = "system" | `user:${string}`
export type AuthDevice = "desktop" | "mobile" | "tablet" | "bot" | "unknown"

/** Only these fields cross the persistence boundary. No request bodies or headers are stored. */
export interface AuthEventMetadata {
  method?: string
  device?: AuthDevice
  sessionId?: string
  fields?: string[]
  role?: string
  clientId?: string
  organizationId?: string
  memberId?: string
}
export interface AuthEvent {
  id: string
  type: AuthEventType
  time: string
  actor: AuthEventActor
  /** Unknown for failed sign-ins. The log does not look up untrusted email addresses. */
  userId: string | null
  metadata: AuthEventMetadata
}
export interface AuthEventListInput {
  type?: AuthEventType | readonly AuthEventType[]
  userId?: string
  actor?: AuthEventActor
  /** Inclusive ISO timestamp. */
  from?: string
  /** Exclusive ISO timestamp. */
  to?: string
  cursor?: string
  limit?: number
}
export interface AuthEventPage { events: AuthEvent[], nextCursor?: string }
export interface AuthEventWindow { from: string, to: string }
export interface AuthEventCounts {
  signUps: number
  signIns: number
  /** Distinct users with a recorded sign-in. Includes the session created at sign-up. */
  activeUsers: number
  methods: Record<string, number>
}
export interface AuthEventAggregates {
  days: Array<AuthEventCounts & { day: string }>
  totals: AuthEventCounts
}
export interface AuthEventRetention { maxAgeMs?: number, maxRecords?: number }
export interface AuthEventStore {
  append: (event: AuthEvent) => Promise<void>
  list: (input?: AuthEventListInput) => Promise<AuthEventPage>
  aggregate: (window: AuthEventWindow) => Promise<AuthEventAggregates>
}
export interface AuthEventsConfiguration {
  store: AuthEventStore
  /** Enable the CLI read endpoint. A session and an explicit true result are required. A Response is sent as the rejection. */
  authorize?: AuthAccessAuthorize
  /**
   * Runs for each event after the store records it, for example to send it to another service. With a host `waitUntil()`, it
   * runs after the response. A failure is logged as `AUTH_EVENT_CALLBACK_FAILED` and never fails the auth request.
   */
  onEvent?: (event: AuthEvent) => void | Promise<void>
}

const text = v.pipe(v.string(), v.minLength(1), v.maxLength(256))
const timestamp = v.pipe(v.string(), v.isoTimestamp())
const queryTimestamp = v.pipe(timestamp, v.check(value => Number.isFinite(Date.parse(value))))
const actor = v.custom<AuthEventActor>(value => typeof value === "string" && value.length <= 512 && /^(system|user:.+)$/.test(value))
const metadata = v.object({
  method: v.optional(v.pipe(text, v.regex(/^[a-zA-Z0-9_.:-]+$/))),
  device: v.optional(v.picklist(["desktop", "mobile", "tablet", "bot", "unknown"])),
  sessionId: v.optional(text),
  fields: v.optional(v.pipe(v.array(v.pipe(text, v.regex(/^[a-zA-Z][a-zA-Z0-9_]*$/))), v.maxLength(100))),
  role: v.optional(text), clientId: v.optional(text), organizationId: v.optional(text), memberId: v.optional(text),
})
const eventSchema = v.object({ id: text, type: v.picklist(authEventTypes), time: timestamp, actor, userId: v.nullable(text), metadata })
const rowSchema = v.object({ payload: v.string() })
const aggregateCountSchema = v.object({ day: v.nullable(v.string()), signUps: v.nullable(v.number()), signIns: v.nullable(v.number()), activeUsers: v.number(), sinceActiveUsers: v.optional(v.nullable(v.number())) })
const aggregateMethodSchema = v.object({ day: v.string(), method: v.nullable(v.string()), count: v.number() })
const cursorSchema = v.tuple([queryTimestamp, text])
const listSchema = v.object({
  type: v.optional(v.union([v.picklist(authEventTypes), v.pipe(v.array(v.picklist(authEventTypes)), v.minLength(1), v.maxLength(authEventTypes.length))])), userId: v.optional(text), actor: v.optional(actor),
  from: v.optional(queryTimestamp), to: v.optional(queryTimestamp), cursor: v.optional(v.pipe(v.string(), v.maxLength(2048))),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200))),
})

export function parseAuthEventList(input: unknown): { query: AuthEventListInput, before: [string, string] | undefined } {
  const query = v.parse(listSchema, input)
  const before = query.cursor ? v.parse(cursorSchema, JSON.parse(decodeURIComponent(query.cursor))) : undefined
  if (query.from && query.to && Date.parse(query.from) >= Date.parse(query.to)) throw authErrorDiagnostics.AUTH_EVENT_QUERY_INVALID({ problem: "order" })
  return { query, before }
}

export function parseAuthEventWindow(window: { from: string, to: string }): { from: string, to: string } {
  const from = new Date(v.parse(timestamp, window.from)).toISOString()
  const to = new Date(v.parse(timestamp, window.to)).toISOString()
  if (from >= to || Date.parse(to) - Date.parse(from) > 366 * 86400_000) throw authErrorDiagnostics.AUTH_EVENT_QUERY_INVALID({ problem: "window" })
  return { from, to }
}

export const defaultAuthEventRetention: Required<AuthEventRetention> = {
  maxAgeMs: 90 * 24 * 60 * 60 * 1000,
  maxRecords: 100_000,
}

const maxPruneBatchSize = 500
const maxAgePruneIntervalMs = 60_000

const appendWithEvent = Symbol.for("vitehub.auth.append-with-event")
const aggregateWithSince = Symbol.for("vitehub.auth.aggregate-with-since")
type DatabaseAppend = AuthEventStore["append"] & { [appendWithEvent]?: (event: AuthEvent) => Promise<boolean> }
type DatabaseAggregate = AuthEventStore["aggregate"] & {
  [aggregateWithSince]?: (window: AuthEventWindow, activeUsersSince: string) => Promise<AuthEventAggregates & { activeUsersSince: number }>
}

/**
 * Auth calls this after a mutation. Manual imports through `store.append()` never notify listeners. If staging fails,
 * retry the same audit ID alone. Return `false` only if Auth still needs to send the event after the audit write.
 */
export async function appendAuthEvent(store: AuthEventStore, event: AuthEvent): Promise<boolean> {
  const append: DatabaseAppend = store.append
  if (append[appendWithEvent]) return await append[appendWithEvent](event)
  await store.append(event)
  return false
}

/** Reads window aggregates and distinct active users since `activeUsersSince` in one query when the store supports it. */
export async function aggregateAuthEventsWithActiveUsers(
  store: AuthEventStore,
  window: AuthEventWindow,
  activeUsersSince: string,
): Promise<{ analytics: AuthEventAggregates, activeUsers: number }> {
  const aggregate: DatabaseAggregate = store.aggregate
  if (aggregate[aggregateWithSince]) {
    const result = await aggregate[aggregateWithSince](window, activeUsersSince)
    return { analytics: { days: result.days, totals: result.totals }, activeUsers: result.activeUsersSince }
  }
  const [analytics, recent] = await Promise.all([
    store.aggregate(window),
    store.aggregate({ from: activeUsersSince, to: window.to }),
  ])
  return { analytics, activeUsers: recent.totals.activeUsers }
}

export function authEventData({ type, userId }: AuthEvent): BuiltinHubEvents["auth.event"] {
  return { type, ...userId ? { user: userId } : {} }
}

type AuthDatabase = EnvStoreDatabase & {
  run?: (query: SQL) => unknown
  batch?: (statements: unknown[]) => Promise<unknown>
  transaction?: (work: (tx: EnvStoreDatabase) => Promise<void>) => Promise<unknown>
}

async function insertWithEvent(database: AuthDatabase, insert: SQL, event: AuthEvent): Promise<"saved" | "retry" | "unsupported"> {
  try {
    if (!canStageHubEvent("auth.event", database)) return "unsupported"
    const data = authEventData(event)
    const key = event.id
    if (database.batch && database.run) {
      const { statements } = await stageHubEvent("auth.event", data, { database, key, ifChanged: true })
      await database.batch([database.run(insert), ...statements])
      return "saved"
    }
    if (!database.transaction) return "unsupported"
    await database.transaction(async (tx) => {
      const added = await envSqlRunner(tx).all(sql`${insert} RETURNING id`)
      if (added.length) await emitHubEvent("auth.event", data, { database, key, transaction: tx })
    })
    return "saved"
  }
  catch {
    return "retry"
  }
}

/** One store contract for Node SQLite, libSQL, Cloudflare D1, and Postgres Drizzle databases. */
export function createDatabaseAuthEventStore(options: { db: EnvStoreDatabase, retention?: AuthEventRetention | false }): AuthEventStore {
  const database = options.db
  const db = envSqlRunner(database)
  const retention = options.retention === false
    ? false
    : {
        maxAgeMs: options.retention?.maxAgeMs ?? defaultAuthEventRetention.maxAgeMs,
        maxRecords: options.retention?.maxRecords ?? defaultAuthEventRetention.maxRecords,
      }
  if (retention && Object.values(retention).some(value => !Number.isSafeInteger(value) || value < 1)) {
    throw authErrorDiagnostics.AUTH_EVENT_RETENTION_INVALID()
  }
  const baseDdl = [
    sql`CREATE TABLE IF NOT EXISTS vitehub_auth_events (id TEXT PRIMARY KEY, type TEXT NOT NULL, time TEXT NOT NULL, actor TEXT NOT NULL, user_id TEXT, method TEXT, payload TEXT NOT NULL)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_auth_events_time ON vitehub_auth_events (time, id)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_auth_events_type ON vitehub_auth_events (type, time, id)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_auth_events_type_agg ON vitehub_auth_events (type, time, id, user_id, method)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_auth_events_user ON vitehub_auth_events (user_id, time, id)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_auth_events_actor ON vitehub_auth_events (actor, time, id)`,
  ]
  const seedMeta = sql`INSERT INTO vitehub_auth_events_meta (id, count) SELECT 1, (SELECT COUNT(*) FROM vitehub_auth_events) WHERE NOT EXISTS (SELECT 1 FROM vitehub_auth_events_meta WHERE id = 1) ON CONFLICT (id) DO NOTHING`
  const schema = () => db.postgres
    ? [
        ...baseDdl,
        sql`CREATE TABLE IF NOT EXISTS vitehub_auth_events_meta (id INTEGER PRIMARY KEY, count BIGINT NOT NULL)`,
        sql`DO $$ BEGIN CREATE FUNCTION vitehub_auth_events_meta_inc() RETURNS trigger LANGUAGE plpgsql AS $f$ DECLARE n bigint; BEGIN SELECT COUNT(*) INTO n FROM inserted; IF n > 0 THEN UPDATE vitehub_auth_events_meta SET count = count + n WHERE id = 1; END IF; RETURN NULL; END; $f$; EXCEPTION WHEN duplicate_function OR unique_violation THEN NULL; END $$`,
        sql`DO $$ BEGIN CREATE FUNCTION vitehub_auth_events_meta_dec() RETURNS trigger LANGUAGE plpgsql AS $f$ DECLARE n bigint; BEGIN SELECT COUNT(*) INTO n FROM deleted; IF n > 0 THEN UPDATE vitehub_auth_events_meta SET count = count - n WHERE id = 1; END IF; RETURN NULL; END; $f$; EXCEPTION WHEN duplicate_function OR unique_violation THEN NULL; END $$`,
        sql`DO $$ BEGIN CREATE TRIGGER vitehub_auth_events_ai AFTER INSERT ON vitehub_auth_events REFERENCING NEW TABLE AS inserted FOR EACH STATEMENT EXECUTE FUNCTION vitehub_auth_events_meta_inc(); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        sql`DO $$ BEGIN CREATE TRIGGER vitehub_auth_events_ad AFTER DELETE ON vitehub_auth_events REFERENCING OLD TABLE AS deleted FOR EACH STATEMENT EXECUTE FUNCTION vitehub_auth_events_meta_dec(); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        sql`DO $$ BEGIN CREATE FUNCTION vitehub_auth_events_meta_reset() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN UPDATE vitehub_auth_events_meta SET count = 0 WHERE id = 1; RETURN NULL; END; $f$; EXCEPTION WHEN duplicate_function OR unique_violation THEN NULL; END $$`,
        sql`DO $$ BEGIN CREATE TRIGGER vitehub_auth_events_at AFTER TRUNCATE ON vitehub_auth_events FOR EACH STATEMENT EXECUTE FUNCTION vitehub_auth_events_meta_reset(); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        sql`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM vitehub_auth_events_meta WHERE id = 1) THEN LOCK TABLE vitehub_auth_events IN SHARE MODE; ${seedMeta}; END IF; END $$`,
      ]
    : [
        ...baseDdl,
        sql`CREATE TABLE IF NOT EXISTS vitehub_auth_events_meta (id INTEGER PRIMARY KEY, count BIGINT NOT NULL, replacing INTEGER NOT NULL DEFAULT 0)`,
        sql`CREATE TRIGGER IF NOT EXISTS vitehub_auth_events_bi BEFORE INSERT ON vitehub_auth_events BEGIN UPDATE vitehub_auth_events_meta SET replacing = EXISTS (SELECT 1 FROM vitehub_auth_events WHERE id = NEW.id) WHERE id = 1; END`,
        sql`CREATE TRIGGER IF NOT EXISTS vitehub_auth_events_ai AFTER INSERT ON vitehub_auth_events BEGIN UPDATE vitehub_auth_events_meta SET count = count + 1 - replacing, replacing = 0 WHERE id = 1; END`,
        sql`CREATE TRIGGER IF NOT EXISTS vitehub_auth_events_ad AFTER DELETE ON vitehub_auth_events BEGIN UPDATE vitehub_auth_events_meta SET count = count - 1, replacing = 0 WHERE id = 1; END`,
        sql`CREATE TRIGGER IF NOT EXISTS vitehub_auth_events_au AFTER UPDATE OF id ON vitehub_auth_events WHEN OLD.id <> NEW.id BEGIN UPDATE vitehub_auth_events_meta SET count = (SELECT COUNT(*) FROM vitehub_auth_events), replacing = 0 WHERE id = 1; END`,
        seedMeta,
      ]
  let ready: Promise<void> | undefined
  const initialize = () => ready ??= (async () => {
    const ddl = schema()
    const hasBatch = !db.postgres && typeof Reflect.get(database, "batch") === "function"
    if (hasBatch) {
      try {
        await db.define(...ddl)
        return
      }
      catch {
        for (const statement of ddl) await db.define(statement)
        return
      }
    }
    await db.define(...ddl)
  })().catch((error: unknown) => { ready = undefined; throw error })
  const cutoff = (now = Date.now()) => new Date(Math.max(0, now - (retention ? retention.maxAgeMs : now))).toISOString()
  const withRetentionCap = () => {
    if (!retention) return sql``
    const max = retention.maxRecords
    const doubleMax = max <= Math.floor(Number.MAX_SAFE_INTEGER / 2) ? max * 2 : Number.MAX_SAFE_INTEGER
    return sql`WITH vitehub_auth_events_cap AS MATERIALIZED (
      SELECT time, id FROM (
        SELECT time, id FROM vitehub_auth_events
        WHERE (SELECT count FROM vitehub_auth_events_meta WHERE id = 1) > ${max}
          AND (SELECT count FROM vitehub_auth_events_meta WHERE id = 1) <= ${doubleMax}
        ORDER BY time ASC, id ASC
        LIMIT (SELECT CASE WHEN count > ${max} AND count <= ${doubleMax} THEN 1 ELSE 0 END FROM vitehub_auth_events_meta WHERE id = 1)
        OFFSET (SELECT CASE WHEN count > ${max} THEN count - ${max} - 1 ELSE 0 END FROM vitehub_auth_events_meta WHERE id = 1)
      ) AS vitehub_auth_events_cap_asc
      UNION ALL
      SELECT time, id FROM (
        SELECT time, id FROM vitehub_auth_events
        WHERE (SELECT count FROM vitehub_auth_events_meta WHERE id = 1) > ${doubleMax}
        ORDER BY time DESC, id DESC
        LIMIT (SELECT CASE WHEN count > ${doubleMax} THEN 1 ELSE 0 END FROM vitehub_auth_events_meta WHERE id = 1)
        OFFSET ${max}
      ) AS vitehub_auth_events_cap_desc
    )`
  }
  const visible = () => retention
    ? sql`time >= ${cutoff()} AND (time, id) > (COALESCE((SELECT time FROM vitehub_auth_events_cap), ''), COALESCE((SELECT id FROM vitehub_auth_events_cap), ''))`
    : sql`1 = 1`
  const agePruneIntervalMs = retention ? Math.min(maxAgePruneIntervalMs, retention.maxAgeMs) : 0
  const maxRecordsSample = retention
    ? (retention.maxRecords <= 100 ? 1 : Math.min(Math.ceil(retention.maxRecords / 100), Math.floor(maxPruneBatchSize / 2)))
    : 0
  let agePrune: Promise<void> | undefined
  let retryCountPrune = false
  let lastAgePrunedAt: number | undefined

  async function pruneByAge(now: number): Promise<void> {
    if (!retention) return
    const cutoffTime = cutoff(now)
    await db.run(sql`DELETE FROM vitehub_auth_events WHERE id IN (SELECT id FROM vitehub_auth_events WHERE time < ${cutoffTime} ORDER BY time ASC, id ASC LIMIT ${maxPruneBatchSize})`)
    lastAgePrunedAt = now
  }

  async function pruneByCount(): Promise<void> {
    if (!retention) return
    const [meta] = await db.all(sql`SELECT count FROM vitehub_auth_events_meta WHERE id = 1`)
    const raw: unknown = typeof meta === "object" && meta !== null ? Reflect.get(meta, "count") : undefined
    const count = typeof raw === "bigint" ? Number(raw) : typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : 0
    if (!Number.isFinite(count) || count <= retention.maxRecords) return
    const excess = Math.min(count - retention.maxRecords, maxPruneBatchSize)
    await db.run(sql`DELETE FROM vitehub_auth_events WHERE id IN (SELECT id FROM vitehub_auth_events ORDER BY time ASC, id ASC LIMIT (SELECT CASE WHEN count >= ${count} THEN ${excess} ELSE 0 END FROM vitehub_auth_events_meta WHERE id = 1))`)
  }

  async function append(input: AuthEvent, notify: boolean) {
    const event = v.parse(eventSchema, input)
    event.time = new Date(event.time).toISOString()
    await initialize()
    const insert = sql`INSERT INTO vitehub_auth_events (id, type, time, actor, user_id, method, payload) VALUES (${event.id}, ${event.type}, ${event.time}, ${event.actor}, ${event.userId}, ${event.metadata.method ?? null}, ${JSON.stringify(event)}) ON CONFLICT (id) DO NOTHING`
    const result = notify ? await insertWithEvent(database, insert, event) : "unsupported"
    if (result === "unsupported") await db.run(insert)
    const alreadySaved = result === "retry" && !(await db.all(sql`${insert} RETURNING id`)).length
    if (retention) {
      const now = Date.now()
      if (lastAgePrunedAt === undefined || now < lastAgePrunedAt || now - lastAgePrunedAt >= agePruneIntervalMs) {
        agePrune ??= pruneByAge(now).finally(() => { agePrune = undefined })
        await agePrune
      }
      if (retryCountPrune || maxRecordsSample === 1 || Math.random() * maxRecordsSample < 1) {
        retryCountPrune = false
        try {
          await pruneByCount()
        } catch (error) {
          retryCountPrune = true
          throw error
        }
      }
    }
    return result === "saved" || alreadySaved
  }

  async function runAggregate(window: AuthEventWindow, activeUsersSince?: string): Promise<AuthEventAggregates & { activeUsersSince: number }> {
    const { from, to } = parseAuthEventWindow(window)
    const since = activeUsersSince !== undefined ? parseAuthEventWindow({ from: activeUsersSince, to }).from : undefined
    const inlineSince = since !== undefined && since >= from ? since : undefined
    await initialize()
    const empty = (): AuthEventCounts => ({ signUps: 0, signIns: 0, activeUsers: 0, methods: {} })
    const days = new Map<string, AuthEventCounts>()
    for (let time = Date.parse(`${from.slice(0, 10)}T00:00:00.000Z`); time < Date.parse(to); time += 86400_000) days.set(new Date(time).toISOString().slice(0, 10), empty())

    const rangeWhere = sql`${visible()} AND time >= ${from} AND time < ${to}`
    const where = sql`${rangeWhere} AND type IN ('user.signed_up', 'user.signed_in')`
    const signInWhere = sql`${rangeWhere} AND type = 'user.signed_in'`
    const dailyCounts = sql`CAST(SUM(CASE WHEN type = 'user.signed_up' THEN 1 ELSE 0 END) AS INTEGER) AS "signUps", CAST(SUM(CASE WHEN type = 'user.signed_in' THEN 1 ELSE 0 END) AS INTEGER) AS "signIns", CAST(COUNT(DISTINCT CASE WHEN type = 'user.signed_in' THEN user_id END) AS INTEGER) AS "activeUsers"`
    const none = sql`CAST(NULL AS TEXT) AS method, CAST(NULL AS INTEGER) AS count`
    const sinceColumn = inlineSince ? sql`, CAST(NULL AS INTEGER) AS "sinceActiveUsers"` : sql``
    const sinceAggregate = inlineSince ? sql`, CAST(COUNT(DISTINCT CASE WHEN time >= ${inlineSince} THEN user_id END) AS INTEGER) AS "sinceActiveUsers"` : sql``
    const rows = await db.all(sql`${withRetentionCap()} SELECT substr(time, 1, 10) AS day, ${dailyCounts}, ${none}${sinceColumn} FROM vitehub_auth_events WHERE ${where} GROUP BY substr(time, 1, 10)
      UNION ALL SELECT CAST(NULL AS TEXT) AS day, CAST(NULL AS INTEGER) AS "signUps", CAST(NULL AS INTEGER) AS "signIns", CAST(COUNT(DISTINCT user_id) AS INTEGER) AS "activeUsers", ${none}${sinceAggregate} FROM vitehub_auth_events WHERE ${signInWhere}
      UNION ALL SELECT substr(time, 1, 10) AS day, CAST(NULL AS INTEGER) AS "signUps", CAST(NULL AS INTEGER) AS "signIns", CAST(NULL AS INTEGER) AS "activeUsers", method, CAST(COUNT(*) AS INTEGER) AS count${sinceColumn} FROM vitehub_auth_events WHERE ${signInWhere} GROUP BY substr(time, 1, 10), method`)

    const totals = empty()
    let sinceActiveUsers = 0
    const methods: unknown[] = []
    for (const row of rows) {
      const count: unknown = typeof row === "object" && row !== null ? Reflect.get(row, "count") : undefined
      if (count !== null) {
        methods.push(row)
      }
      else {
        const item = v.parse(aggregateCountSchema, row)
        if (item.day) {
          const signUps = item.signUps ?? 0
          const signIns = item.signIns ?? 0
          totals.signUps += signUps
          totals.signIns += signIns
          days.set(item.day, { signUps, signIns, activeUsers: item.activeUsers, methods: {} })
        }
        else {
          totals.activeUsers = item.activeUsers
          sinceActiveUsers = item.sinceActiveUsers ?? 0
        }
      }
    }
    for (const row of methods) {
      const item = v.parse(aggregateMethodSchema, row)
      const method = item.method ?? "unknown"
      const day = days.get(item.day)
      if (day) Object.defineProperty(day.methods, method, { value: item.count, enumerable: true, configurable: true })
      Object.defineProperty(totals.methods, method, { value: (Object.hasOwn(totals.methods, method) ? totals.methods[method]! : 0) + item.count, enumerable: true, configurable: true })
    }
    if (since !== undefined && inlineSince === undefined) {
      sinceActiveUsers = (await runAggregate({ from: since, to })).totals.activeUsers
    }
    return { days: [...days].map(([day, value]) => ({ day, ...value })), totals, activeUsersSince: sinceActiveUsers }
  }

  return {
    append: Object.assign(async (event: AuthEvent) => { await append(event, false) }, { [appendWithEvent]: (event: AuthEvent) => append(event, true) }),
    async list(input = {}) {
      const { query, before } = parseAuthEventList(input)
      const limit = query.limit ?? 50
      await initialize()
      const pageRetention = !query.type && !query.userId && !query.actor && !query.to && !before && retention
      const fetchLimit = pageRetention ? Math.min(limit + 1, pageRetention.maxRecords) : limit + 1
      const rows = await db.all(sql`${pageRetention ? sql`` : withRetentionCap()} SELECT payload FROM vitehub_auth_events WHERE ${pageRetention ? sql`time >= ${cutoff()}` : visible()}
        ${query.type ? sql`AND type IN (${sql.join((typeof query.type === "string" ? [query.type] : query.type).map(type => sql`${type}`), sql`, `)})` : sql``}
        ${query.userId ? sql`AND user_id = ${query.userId}` : sql``}
        ${query.actor ? sql`AND actor = ${query.actor}` : sql``}
        ${query.from ? sql`AND time >= ${new Date(query.from).toISOString()}` : sql``}
        ${query.to ? sql`AND time < ${new Date(query.to).toISOString()}` : sql``}
        ${before ? sql`AND (time, id) < (${before[0]}, ${before[1]})` : sql``}
        ORDER BY time DESC, id DESC LIMIT ${fetchLimit}`)
      const events = rows.slice(0, limit).map(row => v.parse(eventSchema, JSON.parse(v.parse(rowSchema, row).payload)))
      const last = events.at(-1)
      return { events, ...(rows.length > limit && last ? { nextCursor: encodeURIComponent(JSON.stringify([last.time, last.id])) } : {}) }
    },
    aggregate: Object.assign(
      async (window: AuthEventWindow) => {
        const { days, totals } = await runAggregate(window)
        return { days, totals }
      },
      { [aggregateWithSince]: runAggregate },
    ),
  }
}
