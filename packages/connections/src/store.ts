import { createEnvBridge } from "@vite-hub/env/bridge"
import { createDatabaseEnvStore, envSqlRunner, envTableStatements } from "@vite-hub/env/database"
import type { EnvStoreRotation } from "@vite-hub/env/database"
import * as drizzle from "drizzle-orm"
import * as v from "valibot"

import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { resolveActivityRetention, type ResolvedActivityRetention } from "./internal/activity-retention.ts"

import type { EnvAccessStore, EnvBridge, EnvSecretStore } from "@vite-hub/env/bridge"
import type { EnvStoreDatabase } from "@vite-hub/env/database"
import type { ConnectionActivityRetention, ConnectionApproval, ConnectionApprovalPage, ConnectionApprovalStatus } from "./types.ts"

const sql = drizzle.sql

export interface ConnectionState {
  chatgpt?: { clientId: string, expiresAt?: number }
  accountEmail?: string
  accountId?: string
  connectedAt?: string
  name: string
  refreshedAt?: string
  scopes: string[]
  status: "connected" | "reauth_required" | "revoked"
  updatedAt: string
}

export interface ConnectionAuthorization {
  chatgpt?: { clientId: string, nonce: string, subject?: string }
  /** The client that ViteHub registered and that built the authorization URL. The code exchange uses the same client. */
  client?: { id: string, key: string }
  actor: string
  expiresAt: number
  name: string
  redirectUri: string
  state: string
  /** The provider URL that the sign-in returned. A repeated Console connect returns it again until it expires. */
  url?: string
  verifier: string
}

/** Storage for Connections. Tokens live in the Env Bridge secret store. */
export interface ConnectionStore {
  approvals: {
    /** Mark expired approval executions as failed with an unknown provider outcome. Never replay them. */
    recover: (before: string) => Promise<void>
    /** Extend an active execution lease. Terminal approvals are not changed. */
    renew: (id: string, expiresAt: string) => Promise<boolean>
    create: (approval: ConnectionApproval) => Promise<void>
    get: (id: string) => Promise<ConnectionApproval | undefined>
    /** Return at most 100 approvals in insertion order, newest first. */
    list: (input: { before?: string, name?: string, status?: ConnectionApprovalStatus }) => Promise<ConnectionApprovalPage>
    /** Count pending approvals for the configured Connection names without loading call inputs. */
    pendingCounts: (names: readonly string[]) => Promise<Record<string, number>>
    /** Move an approval from one status to another. Returns `undefined` when the status was not `from`. */
    transition: (id: string, from: ConnectionApprovalStatus, to: ConnectionApprovalStatus, patch?: { decidedAt?: string, decidedBy?: string, error?: string, executionExpiresAt?: string }) => Promise<ConnectionApproval | undefined>
  }
  authorizations: {
    put: (authorization: ConnectionAuthorization) => Promise<void>
    /** Read the newest unexpired Console sign-in of one Connection, actor, and callback. Does not delete it. */
    pending: (input: { actor: string, name: string, now: number, redirectUri: string }) => Promise<ConnectionAuthorization | undefined>
    /** Read and delete one pending authorization. */
    take: (state: string) => Promise<ConnectionAuthorization | undefined>
  }
  /** Serialize callback exchange, refresh, and revoke across runtimes. Never replace an unresolved expired lease. */
  refreshLeases: {
    claim: (input: { expiresAt: number, name: string, now: number, owner: string, revision: string }) => Promise<"acquired" | "busy" | "expired">
    release: (name: string, owner: string) => Promise<void>
  }
  bridge: EnvBridge
  /** Re-encrypt stored tokens with the current key. `createDatabaseConnectionStore()` provides it. */
  rotate?: () => Promise<EnvStoreRotation>
  secrets: EnvSecretStore
  access: EnvAccessStore
  state: {
    get: (name: string) => Promise<ConnectionState | undefined>
    getMany?: (names: readonly string[]) => Promise<Record<string, ConnectionState>>
    put: (state: ConnectionState) => Promise<void>
    /** Write metadata only while the Connection token still has this revision. */
    putForToken: (state: ConnectionState, revision: string | null) => Promise<boolean>
  }
}

const identifier = v.pipe(v.string(), v.minLength(1), v.maxLength(512))
const chatgptStateSchema = v.object({ clientId: v.string(), expiresAt: v.optional(v.number()) })
const chatgptAuthorizationSchema = v.object({ clientId: v.string(), nonce: v.string(), subject: v.optional(v.string()) })
const authorizationClientSchema = v.object({ id: v.string(), key: v.string() })
const databaseInteger = v.pipe(
  v.union([v.number(), v.bigint(), v.pipe(v.string(), v.regex(/^\d+$/))]),
  v.transform(Number),
  v.safeInteger(),
)
const stateRow = v.object({
  chatgpt: v.nullable(v.string()),
  account_email: v.nullable(v.string()),
  account_id: v.nullable(v.string()),
  connected_at: v.nullable(v.string()),
  name: identifier,
  refreshed_at: v.nullable(v.string()),
  scopes: v.string(),
  status: v.picklist(["connected", "reauth_required", "revoked"]),
  updated_at: v.string(),
})
const authorizationRow = v.object({
  chatgpt: v.nullable(v.string()),
  client: v.nullable(v.string()),
  actor: identifier,
  expires_at: databaseInteger,
  name: identifier,
  redirect_uri: v.string(),
  state: identifier,
  url: v.nullable(v.string()),
  verifier: identifier,
})
const approvalRow = v.object({
  action: identifier,
  actor: identifier,
  created_at: v.string(),
  decided_at: v.nullable(v.string()),
  decided_by: v.nullable(v.string()),
  error: v.nullable(v.string()),
  id: identifier,
  input: v.string(),
  invocation_id: v.nullable(v.string()),
  name: identifier,
  status: v.picklist(["approved", "denied", "executed", "failed", "pending"]),
  trace_id: v.nullable(v.string()),
})

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value)
  }
  catch {
    throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_STORED_DATA({ problem: "data" })
  }
}

function authorizationFromRow(row: unknown): ConnectionAuthorization {
  const stored = v.parse(authorizationRow, row)
  return { ...(stored.chatgpt ? { chatgpt: v.parse(chatgptAuthorizationSchema, parseJson(stored.chatgpt)) } : {}), ...(stored.client ? { client: v.parse(authorizationClientSchema, parseJson(stored.client)) } : {}), ...(stored.url ? { url: stored.url } : {}), actor: stored.actor, expiresAt: stored.expires_at, name: stored.name, redirectUri: stored.redirect_uri, state: stored.state, verifier: stored.verifier }
}

function stringArray(value: string): string[] {
  const parsed = parseJson(value)
  const result = v.safeParse(v.array(v.string()), parsed)
  if (!result.success) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_STORED_DATA({ problem: "scopes" })
  return result.output
}

function toApproval(row: unknown): ConnectionApproval {
  const stored = v.parse(approvalRow, row)
  return {
    action: stored.action,
    actor: stored.actor,
    createdAt: new Date(stored.created_at),
    id: stored.id,
    input: parseJson(stored.input),
    name: stored.name,
    status: stored.status,
    ...(stored.decided_at ? { decidedAt: new Date(stored.decided_at) } : {}),
    ...(stored.decided_by ? { decidedBy: stored.decided_by } : {}),
    ...(stored.error ? { error: stored.error } : {}),
    ...(stored.invocation_id ? { invocationId: stored.invocation_id } : {}),
    ...(stored.trace_id ? { traceId: stored.trace_id } : {}),
  }
}

const activityPruneBatchLimit = 500
const eventsPerProviderCall = 2
const maxRecordsSampleIntervalCap = Math.floor(activityPruneBatchLimit / 2 / eventsPerProviderCall)
const SQL_IN_CHUNK = 90
const MAX_AGE_PRUNE_INTERVAL_MS = 60_000

function stateFromRow(row: unknown): ConnectionState {
  const stored = v.parse(stateRow, row)
  return {
    name: stored.name,
    scopes: stringArray(stored.scopes),
    status: stored.status,
    updatedAt: stored.updated_at,
    ...(stored.chatgpt ? { chatgpt: v.parse(chatgptStateSchema, parseJson(stored.chatgpt)) } : {}),
    ...(stored.account_email ? { accountEmail: stored.account_email } : {}),
    ...(stored.account_id ? { accountId: stored.account_id } : {}),
    ...(stored.connected_at ? { connectedAt: stored.connected_at } : {}),
    ...(stored.refreshed_at ? { refreshedAt: stored.refreshed_at } : {}),
  }
}

/**
 * Store Connections in a ViteHub Database, SQLite or Postgres. Tokens are encrypted with
 * AES-GCM through the Env Bridge store in the `connections` namespace.
 * Activity is pruned by `activityRetention`:
 * 14 days and 10,000 events by default, `false` keeps all activity.
 * Completed events check `maxAge` at most once per minute (or `maxAge` when shorter), and each prune deletes
 * at most 500 rows. Finding the `maxRecords` cutoff reads about `maxRecords` rows, so
 * about 1 in `min(ceil(maxRecords / 100), 125)` completions checks the count. The count can exceed the target between checks.
 */
export function createDatabaseConnectionStore(options: { activityRetention?: ConnectionActivityRetention | false, db: EnvStoreDatabase, encryptionKeys: readonly Uint8Array[] }): ConnectionStore {
  const db = envSqlRunner(options.db)
  const retention = resolveActivityRetention(options.activityRetention)
  let activityIndexes: Promise<void> | undefined
  let agePruneInProgress = false
  let lastAgePrunedAt: number | undefined
  let ready: Promise<void> | undefined
  const activityIndexStatements = () => [
    sql`CREATE INDEX IF NOT EXISTS vitehub_connections_activity_sequence ON vitehub_env_activity (namespace, sequence) WHERE namespace = 'connections'`,
    db.postgres
      ? sql`CREATE INDEX IF NOT EXISTS vitehub_connections_activity_time ON vitehub_env_activity ((CASE WHEN namespace = 'connections' THEN (payload::jsonb ->> 'timestamp') END)) WHERE namespace = 'connections'`
      : sql`CREATE INDEX IF NOT EXISTS vitehub_connections_activity_time ON vitehub_env_activity (namespace, json_extract(payload, '$.timestamp')) WHERE namespace = 'connections' AND json_valid(payload)`,
  ]
  const createActivityIndexes = () => db.define(...activityIndexStatements())
  const initialize = () =>
    (ready ??= (async () => {
      const integer = sql.raw(db.postgres ? "BIGINT" : "INTEGER")
      const sequence = sql.raw(db.postgres ? "BIGSERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT")
      const coreStatements = [
        sql`CREATE TABLE IF NOT EXISTS vitehub_connection_state (name TEXT PRIMARY KEY, status TEXT NOT NULL, account_id TEXT, account_email TEXT, scopes TEXT NOT NULL, connected_at TEXT, refreshed_at TEXT, updated_at TEXT NOT NULL, chatgpt TEXT)`,
        sql`CREATE TABLE IF NOT EXISTS vitehub_connection_authorizations (state TEXT PRIMARY KEY, name TEXT NOT NULL, actor TEXT NOT NULL, verifier TEXT NOT NULL, redirect_uri TEXT NOT NULL, expires_at ${integer} NOT NULL, chatgpt TEXT, client TEXT, url TEXT)`,
        sql`CREATE TABLE IF NOT EXISTS vitehub_connection_approvals (sequence ${sequence}, id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, input TEXT NOT NULL, status TEXT NOT NULL, trace_id TEXT, invocation_id TEXT, created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT, error TEXT, execution_expires_at TEXT)`,
        sql`CREATE TABLE IF NOT EXISTS vitehub_connection_refresh_leases (name TEXT PRIMARY KEY, owner TEXT NOT NULL, revision TEXT NOT NULL, expires_at ${integer} NOT NULL)`,
        sql`CREATE INDEX IF NOT EXISTS vitehub_connection_approvals_status ON vitehub_connection_approvals (status, sequence)`,
        ...envTableStatements(db),
      ]
      if (retention === false) {
        await db.define(...coreStatements)
        return
      }
      try {
        await db.define(...coreStatements, ...activityIndexStatements())
        activityIndexes = Promise.resolve()
      }
      catch {
        await db.define(...coreStatements)
      }
    })().catch((error: unknown) => {
      ready = undefined
      throw error
    }))
  const envStore = createDatabaseEnvStore({ db: options.db, encryptionKeys: options.encryptionKeys, initialize, namespace: "connections" })
  async function pruneActivity(limits: ResolvedActivityRetention): Promise<void> {
    const now = Date.now()
    const maxRecordsSampleInterval = Math.min(Math.ceil(limits.maxRecords / 100), maxRecordsSampleIntervalCap)
    const checkMaxRecords = Math.random() * maxRecordsSampleInterval < 1
    const agePruneIntervalMs = Math.min(MAX_AGE_PRUNE_INTERVAL_MS, limits.maxAgeMs)
    const agePruneDue = !agePruneInProgress && (lastAgePrunedAt === undefined || now < lastAgePrunedAt || now - lastAgePrunedAt >= agePruneIntervalMs)
    if (!checkMaxRecords && !agePruneDue) return
    if (agePruneDue) agePruneInProgress = true
    try {
      await deleteActivityBatch(limits, now, checkMaxRecords, agePruneDue)
      if (agePruneDue) lastAgePrunedAt = now
    }
    finally {
      if (agePruneDue) agePruneInProgress = false
    }
  }
  async function deleteActivityBatch(limits: ResolvedActivityRetention, now: number, checkMaxRecords: boolean, agePruneDue: boolean): Promise<void> {
    await (activityIndexes ??= createActivityIndexes().catch((error: unknown) => {
      activityIndexes = undefined
      throw error
    }))
    const pastMaxRecords = sql`namespace = 'connections' AND sequence <= (SELECT sequence FROM vitehub_env_activity WHERE namespace = 'connections' ORDER BY sequence DESC LIMIT 1 OFFSET ${limits.maxRecords})`
    const cutoff = new Date(Math.max(0, now - limits.maxAgeMs)).toISOString()
    if (db.postgres) {
      const olderThanCutoff = sql`namespace = 'connections' AND CASE WHEN namespace = 'connections' THEN (payload::jsonb ->> 'timestamp') END < ${cutoff}`
      const candidates = checkMaxRecords && agePruneDue
        ? sql`SELECT ctid FROM ((SELECT ctid FROM vitehub_env_activity WHERE ${pastMaxRecords} LIMIT ${activityPruneBatchLimit}) UNION (SELECT ctid FROM vitehub_env_activity WHERE ${olderThanCutoff} LIMIT ${activityPruneBatchLimit})) AS expired LIMIT ${activityPruneBatchLimit}`
        : checkMaxRecords
          ? sql`SELECT ctid FROM vitehub_env_activity WHERE ${pastMaxRecords} LIMIT ${activityPruneBatchLimit}`
          : sql`SELECT ctid FROM vitehub_env_activity WHERE ${olderThanCutoff} LIMIT ${activityPruneBatchLimit}`
      await db.run(sql`DELETE FROM vitehub_env_activity WHERE ctid IN (${candidates})`)
    }
    else {
      const olderThanCutoff = sql`namespace = 'connections' AND json_valid(payload) AND json_extract(payload, '$.timestamp') < ${cutoff}`
      const where = checkMaxRecords && agePruneDue
        ? sql`(${pastMaxRecords}) OR (${olderThanCutoff})`
        : checkMaxRecords
          ? pastMaxRecords
          : olderThanCutoff
      await db.run(sql`DELETE FROM vitehub_env_activity WHERE sequence IN (SELECT sequence FROM vitehub_env_activity WHERE ${where} LIMIT ${activityPruneBatchLimit})`)
    }
  }
  const access: EnvAccessStore = retention === false
    ? envStore.access
    : {
        ...envStore.access,
        async append(event) {
          await envStore.access.append(event)
          if (event.outcome === "started") return
          await pruneActivity(retention).catch((error: unknown) => {
            console.warn("[vitehub] Connections could not prune old activity. The next prune retries.", error)
          })
        },
      }
  const bridge = createEnvBridge({
    ...envStore,
    access,
    runtimeActor: { id: "connections", kind: "service" },
  })
  const withInit = <TArgs extends unknown[], TResult>(fn: (...args: TArgs) => Promise<TResult>) =>
    async (...args: TArgs): Promise<TResult> => {
      await initialize()
      return await fn(...args)
    }
  const stateColumns = sql`name, status, account_id, account_email, scopes, connected_at, refreshed_at, updated_at, chatgpt`
  const stateConflictUpdate = sql`ON CONFLICT (name) DO UPDATE SET status = excluded.status, account_id = excluded.account_id, account_email = excluded.account_email, scopes = excluded.scopes, connected_at = excluded.connected_at, refreshed_at = excluded.refreshed_at, updated_at = excluded.updated_at, chatgpt = excluded.chatgpt`
  const stateValues = (state: ConnectionState) => sql`${state.name}, ${state.status}, ${state.accountId ?? null}, ${state.accountEmail ?? null}, ${JSON.stringify(state.scopes)}, ${state.connectedAt ?? null}, ${state.refreshedAt ?? null}, ${state.updatedAt}, ${state.chatgpt ? JSON.stringify(state.chatgpt) : null}`
  const authorizationColumns = sql`state, name, actor, verifier, redirect_uri, expires_at, chatgpt, client, url`
  const approvalColumns = sql`id, name, actor, action, input, status, trace_id, invocation_id, created_at, decided_at, decided_by, error`

  return {
    ...envStore,
    access,
    rotate: withInit(() => envStore.rotate()),
    secrets: {
      inspect: withInit((key: string) => envStore.secrets.inspect(key)),
      read: withInit((key: string) => envStore.secrets.read(key)),
      replace: withInit((input: Parameters<EnvSecretStore["replace"]>[0]) => envStore.secrets.replace(input)),
    },
    bridge,
    refreshLeases: {
      async claim(input) {
        await initialize()
        const rows = await db.all(sql`INSERT INTO vitehub_connection_refresh_leases (name, owner, revision, expires_at) VALUES (${input.name}, ${input.owner}, ${input.revision}, ${input.expiresAt}) ON CONFLICT (name) DO NOTHING RETURNING name`)
        if (rows.length === 1) return "acquired"
        const current = (await db.all(sql`SELECT revision, expires_at FROM vitehub_connection_refresh_leases WHERE name = ${input.name}`))[0]
        const lease = v.safeParse(v.object({ expires_at: databaseInteger, revision: v.string() }), current)
        return lease.success && lease.output.expires_at <= input.now ? "expired" : "busy"
      },
      async release(name, owner) {
        await initialize()
        await db.run(sql`DELETE FROM vitehub_connection_refresh_leases WHERE name = ${name} AND owner = ${owner}`)
      },
    },
    state: {
      async get(name) {
        await initialize()
        const row = (await db.all(sql`SELECT ${stateColumns} FROM vitehub_connection_state WHERE name = ${name}`))[0]
        return row === undefined ? undefined : stateFromRow(row)
      },
      async getMany(names) {
        await initialize()
        const states: Record<string, ConnectionState> = Object.create(null)
        if (!names.length) return states
        for (let offset = 0; offset < names.length; offset += SQL_IN_CHUNK) {
          const batch = names.slice(offset, offset + SQL_IN_CHUNK)
          const rows = await db.all(sql`SELECT ${stateColumns} FROM vitehub_connection_state WHERE name IN (${sql.join(batch.map(name => sql`${name}`), sql`, `)})`)
          for (const row of rows) {
            const state = stateFromRow(row)
            states[state.name] = state
          }
        }
        return states
      },
      async put(state) {
        await initialize()
        await db.run(sql`INSERT INTO vitehub_connection_state (${stateColumns}) VALUES (${stateValues(state)}) ${stateConflictUpdate}`)
      },
      async putForToken(state, revision) {
        await initialize()
        const condition = await envStore.revisionCondition(`connection/${state.name}`, revision)
        const rows = await db.all(sql`INSERT INTO vitehub_connection_state (${stateColumns}) SELECT ${stateValues(state)} WHERE ${condition} ${stateConflictUpdate} WHERE ${condition} RETURNING name`)
        return rows.length === 1
      },
    },
    authorizations: {
      async put(authorization) {
        await initialize()
        await db.run(sql`DELETE FROM vitehub_connection_authorizations WHERE expires_at <= ${Date.now()}`)
        await db.run(sql`INSERT INTO vitehub_connection_authorizations (${authorizationColumns}) VALUES (${authorization.state}, ${authorization.name}, ${authorization.actor}, ${authorization.verifier}, ${authorization.redirectUri}, ${authorization.expiresAt}, ${authorization.chatgpt ? JSON.stringify(authorization.chatgpt) : null}, ${authorization.client ? JSON.stringify(authorization.client) : null}, ${authorization.url ?? null})`)
      },
      async pending(input) {
        await initialize()
        const row = (await db.all(sql`SELECT ${authorizationColumns} FROM vitehub_connection_authorizations WHERE name = ${input.name} AND actor = ${input.actor} AND redirect_uri = ${input.redirectUri} AND expires_at > ${input.now} AND url IS NOT NULL AND state LIKE 'console\\_%' ESCAPE '\\' ORDER BY expires_at DESC LIMIT 1`))[0]
        return row === undefined ? undefined : authorizationFromRow(row)
      },
      async take(state) {
        await initialize()
        const row = (await db.all(sql`DELETE FROM vitehub_connection_authorizations WHERE state = ${state} RETURNING ${authorizationColumns}`))[0]
        return row === undefined ? undefined : authorizationFromRow(row)
      },
    },
    approvals: {
      async recover(before) {
        await initialize()
        await db.run(
          sql`UPDATE vitehub_connection_approvals SET status = 'failed', error = 'CONNECTIONS_EXECUTION_UNKNOWN' WHERE status = 'approved' AND (execution_expires_at <= ${before} OR (execution_expires_at IS NULL AND (decided_at IS NULL OR decided_at <= ${new Date(Date.parse(before) - 5 * 60_000).toISOString()})))`,
        )
      },
      async renew(id, expiresAt) {
        await initialize()
        const rows = await db.all(
          sql`UPDATE vitehub_connection_approvals SET execution_expires_at = ${expiresAt} WHERE id = ${id} AND status = 'approved' RETURNING id`,
        )
        return rows.length > 0
      },
      async create(approval) {
        await initialize()
        await db.run(sql`INSERT INTO vitehub_connection_approvals (id, name, actor, action, input, status, trace_id, invocation_id, created_at) VALUES (${approval.id}, ${approval.name}, ${approval.actor}, ${approval.action}, ${JSON.stringify(approval.input ?? null)}, ${approval.status}, ${approval.traceId ?? null}, ${approval.invocationId ?? null}, ${approval.createdAt.toISOString()})`)
      },
      async get(id) {
        await initialize()
        const row = (await db.all(sql`SELECT ${approvalColumns} FROM vitehub_connection_approvals WHERE id = ${id}`))[0]
        return row === undefined ? undefined : toApproval(row)
      },
      async list({ before, name, status }) {
        await initialize()
        const rows = await db.all(sql`SELECT ${approvalColumns} FROM vitehub_connection_approvals WHERE 1 = 1 ${name ? sql`AND name = ${name}` : sql``} ${status ? sql`AND status = ${status}` : sql``} ${before ? sql`AND sequence < (SELECT sequence FROM vitehub_connection_approvals WHERE id = ${before})` : sql``} ORDER BY sequence DESC LIMIT 101`)
        const approvals = rows.slice(0, 100).map(toApproval)
        const nextCursor = rows.length > 100 ? approvals.at(-1)?.id : undefined
        return nextCursor ? { approvals, nextCursor } : { approvals }
      },
      async pendingCounts(names) {
        await initialize()
        const counts: Record<string, number> = Object.create(null)
        if (!names.length) return counts
        for (let offset = 0; offset < names.length; offset += SQL_IN_CHUNK) {
          const batch = names.slice(offset, offset + SQL_IN_CHUNK)
          const rows = await db.all(sql`SELECT name, COUNT(*) AS count FROM vitehub_connection_approvals WHERE status = 'pending' AND name IN (${sql.join(batch.map(name => sql`${name}`), sql`, `)}) GROUP BY name`)
          for (const row of rows) {
            const stored = v.parse(v.object({ name: identifier, count: v.pipe(databaseInteger, v.minValue(0)) }), row)
            counts[stored.name] = stored.count
          }
        }
        return counts
      },
      async transition(id, from, to, patch = {}) {
        await initialize()
        const row = (await db.all(sql`UPDATE vitehub_connection_approvals SET status = ${to}, decided_at = COALESCE(${patch.decidedAt ?? null}, decided_at), decided_by = COALESCE(${patch.decidedBy ?? null}, decided_by), error = COALESCE(${patch.error ?? null}, error), execution_expires_at = COALESCE(${patch.executionExpiresAt ?? null}, execution_expires_at) WHERE id = ${id} AND status = ${from} RETURNING ${approvalColumns}`))[0]
        return row === undefined ? undefined : toApproval(row)
      },
    },
  }
}
