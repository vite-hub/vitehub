import { createEnvBridge } from "@vite-hub/env/bridge"
import { createDatabaseEnvStore, envSqlRunner, envTableStatements } from "@vite-hub/env/database"
import type { EnvSqlBatchStatement, EnvStoreRotation } from "@vite-hub/env/database"
import {
  aliasBatchedAuditRead,
  envBridgeError,
  isLazySqlQuery,
  lookupSecretJoinRead,
  sanitizeEnvBridgeError,
  validateEnvOperation,
} from "@vite-hub/env/internal/connections"
import { importSealKey, sealKeyId, sealWithKey, unsealWithKey, type SealKey } from "@vite-hub/env/seal"
import { isRecord } from "@vite-hub/internal/object"
import * as drizzle from "drizzle-orm"
import * as v from "valibot"

import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { resolveActivityRetention, type ResolvedActivityRetention } from "./internal/activity-retention.ts"
import { ownerRemoval } from "./internal/owner-removal.ts"
import { refuseClaim } from "./internal/refresh-takeover.ts"
import { registerConnectedUse, type ConnectedUseInput, type ConnectedUseResult } from "./internal/store-fast-path.ts"

import type { EnvAccessStore, EnvActivity, EnvBridge, EnvSecretStore } from "@vite-hub/env/bridge"
import type { EnvStoreDatabase } from "@vite-hub/env/database"
import { TOOL_APPROVAL_TTL_MS } from "./types.ts"
import type { ConnectionActivityRetention, ConnectionApproval, ConnectionApprovalPage, ConnectionApprovalStatus } from "./types.ts"

const sql = drizzle.sql
const WAITING_APPROVALS_LIMIT = 500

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

type LegacyToolMatcher = (approval: ConnectionApproval) => Promise<boolean | undefined>

/** Storage for Connections. Tokens live in the Env Bridge secret store. */
export interface ConnectionStore {
  approvals: {
    /** Mark expired executions as failed and prune expired requests and old decisions. */
    recover: (before: string, legacyTool?: LegacyToolMatcher) => Promise<void>
    /** Extend an active execution lease. Terminal approvals are not changed. */
    renew: (id: string, expiresAt: string) => Promise<boolean>
    create: (approval: ConnectionApproval, legacyTool?: LegacyToolMatcher) => Promise<void>
    get: (id: string) => Promise<ConnectionApproval | undefined>
    /** Return at most 100 approvals in insertion order, newest first. */
    list: (input: { before?: string, name?: string, status?: ConnectionApprovalStatus }) => Promise<ConnectionApprovalPage>
    /** Count pending approvals for the configured Connection names without loading call inputs. */
    pendingCounts: (names: readonly string[]) => Promise<Record<string, number>>
    /** Move an approval from one status to another. Returns `undefined` when the status was not `from`. */
    transition: (id: string, from: ConnectionApprovalStatus, to: ConnectionApprovalStatus, patch?: { decidedAt?: string, decidedBy?: string, error?: string, executionExpiresAt?: string, legacyTool?: LegacyToolMatcher }) => Promise<ConnectionApproval | undefined>
  }
  authorizations: {
    put: (authorization: ConnectionAuthorization, revision?: string | null) => Promise<void>
    /** Read the newest unexpired Console sign-in of one Connection, actor, and callback. Does not delete it. */
    pending: (input: { actor: string, name: string, now: number, redirectUri: string }) => Promise<ConnectionAuthorization | undefined>
    /** Read and delete one pending authorization. */
    take: (state: string) => Promise<ConnectionAuthorization | undefined>
  }
  /** Serialize callback exchange, refresh, and revoke across runtimes. Never replace an unresolved expired lease. When its owner starts with `repeatable:`, a store may give the token a new revision, release the lease, and answer `busy`. */
  refreshLeases: {
    claim: (input: { expiresAt: number, name: string, now: number, owner: string, revision: string }) => Promise<"acquired" | "busy" | "expired">
    release: (name: string, owner: string) => Promise<void>
  }
  bridge: EnvBridge
  /** Track shared OAuth records and remove a single Connection under its mutation lease. */
  removal?: {
    /** Delete what belongs to no single Connection: discovery records, the ChatGPT host, activity and grants. `forgetAll()` calls it last. */
    clear?: () => Promise<void>
    /** Name every Connection that has stored data. `emptied` is true when only the record of `forgetUnresolved()` is left. */
    names?: () => Promise<Array<{ emptied: boolean, name: string }>>
    retain: (name: string, key: string) => Promise<void>
    authorizationName: (state: string) => Promise<string | undefined>
    reconcile: (target: string, now: number, serverKey: (name: string) => Promise<string | undefined>) => Promise<{ preserveDiscovery: boolean }>
    assertLease?: (name: string, owner: string, revision: string) => Promise<void>
    finishRevocation: (name: string, owner: string) => Promise<void>
    recoverRevocation: (name: string, now?: number) => Promise<void>
    forget: (name: string, revision: string | null, keepRevoked: boolean, preserveDiscovery: boolean, leaseOwner?: string) => Promise<void>
    /** Remove everything except the credential record, which `forget()` emptied, and the lease of a request that did not settle. */
    forgetUnresolved?: (name: string, revision: string | null, keepRevoked: boolean, preserveDiscovery: boolean) => Promise<void>
  }
  /** Re-encrypt stored tokens with the current key. `createDatabaseConnectionStore()` provides it. */
  rotate?: () => Promise<EnvStoreRotation>
  secrets: EnvSecretStore
  access: EnvAccessStore
  state: {
    get: (name: string) => Promise<ConnectionState | undefined>
    getMany?: (names: readonly string[]) => Promise<Record<string, ConnectionState>>
    put: (state: ConnectionState) => Promise<void>
    /** Write metadata only while the Connection token still has this revision. */
    putForToken: (state: ConnectionState, revision: string | null, leaseOwner?: string) => Promise<boolean>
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
  verifier: v.string(),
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

function stringArray(value: string): string[] {
  const parsed = parseJson(value)
  const result = v.safeParse(v.array(v.string()), parsed)
  if (!result.success) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_STORED_DATA({ problem: "scopes" })
  return result.output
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
 * AES-GCM through the Env Bridge store. Pass a stable `owner` from the authenticated session
 * to keep each owner's Connections separate in the same database. Omit it for a single-owner app.
 * Activity is pruned by `activityRetention`:
 * 14 days and 10,000 events by default, `false` keeps all activity.
 * Completed events check `maxAge` at most once per minute (or `maxAge` when shorter), and each prune deletes
 * at most 500 rows. Finding the `maxRecords` cutoff reads about `maxRecords` rows, so
 * about 1 in `min(ceil(maxRecords / 100), 125)` completions checks the count. The count can exceed the target between checks.
 */
export function createDatabaseConnectionStore(options: { activityRetention?: ConnectionActivityRetention | false, db: EnvStoreDatabase, encryptionKeys: readonly Uint8Array[], owner?: string }): ConnectionStore {
  const { owner } = options
  if ("owner" in options && (typeof owner !== "string" || !owner.trim() || owner.length > 512 || /[\p{Cc}\p{Cs}]/u.test(owner))) {
    throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_CONFIG({ problem: "owner" })
  }
  const namespace = owner === undefined ? "connections" : `connections:${owner}`
  const prefix = owner === undefined ? "vitehub_connection" : "vitehub_owned_connection"
  const table = (suffix: string) => sql.identifier(`${prefix}_${suffix}`)
  const stateTable = table("state")
  const authorizationTable = table("authorizations")
  const approvalTable = table("approvals")
  const leaseTable = table("refresh_leases")
  const ownerColumn = owner === undefined ? sql`` : sql`owner_id, `
  const ownerValue = owner === undefined ? sql`` : sql`${owner}, `
  const scope = owner === undefined ? sql`` : sql`owner_id = ${owner} AND `
  const db = envSqlRunner(options.db)
  const retention = resolveActivityRetention(options.activityRetention)
  let activityIndexes: Promise<void> | undefined
  let activityIndexesReady = false
  let agePruneInProgress = false
  let lastAgePrunedAt: number | undefined
  let ready: Promise<void> | undefined
  const activityGroup = owner === undefined ? sql`namespace = 'connections'` : sql`substr(namespace, 1, 12) = 'connections:'`
  const activityScope = owner === undefined ? activityGroup : sql`${activityGroup} AND namespace = ${namespace}`
  const activityTime = sql`CASE WHEN ${activityGroup} THEN (payload::jsonb ->> 'timestamp') END`
  const activityIndex = (suffix: string) => sql.identifier(`${prefix}s_activity_${suffix}`)
  const activityIndexStatements = () => [
    sql`CREATE INDEX IF NOT EXISTS ${activityIndex("sequence")} ON vitehub_env_activity (namespace, sequence) WHERE ${activityGroup}`,
    db.postgres
      ? sql`CREATE INDEX IF NOT EXISTS ${activityIndex("time")} ON vitehub_env_activity (${owner === undefined ? sql`` : sql`namespace, `}(${activityTime})) WHERE ${activityGroup}`
      : sql`CREATE INDEX IF NOT EXISTS ${activityIndex("time")} ON vitehub_env_activity (namespace, json_extract(payload, '$.timestamp')) WHERE ${activityGroup} AND json_valid(payload)`,
  ]
  const createActivityIndexes = () => db.define(...activityIndexStatements()).then(() => {
    activityIndexesReady = true
  })
  const initialize = () =>
    (ready ??= (async () => {
      const integer = sql.raw(db.postgres ? "BIGINT" : "INTEGER")
      const sequence = sql.raw(db.postgres ? "BIGSERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY")
      const ownerDefinition = owner === undefined ? sql`` : sql`owner_id TEXT NOT NULL, `
      const coreStatements = [
        sql`CREATE TABLE IF NOT EXISTS ${stateTable} (${ownerDefinition}name TEXT NOT NULL, status TEXT NOT NULL, account_id TEXT, account_email TEXT, scopes TEXT NOT NULL, connected_at TEXT, refreshed_at TEXT, updated_at TEXT NOT NULL, chatgpt TEXT, PRIMARY KEY (${ownerColumn}name))`,
        sql`CREATE TABLE IF NOT EXISTS ${authorizationTable} (${ownerDefinition}state TEXT NOT NULL, name TEXT NOT NULL, actor TEXT NOT NULL, verifier TEXT NOT NULL, redirect_uri TEXT NOT NULL, expires_at ${integer} NOT NULL, chatgpt TEXT, client TEXT, url TEXT, PRIMARY KEY (${ownerColumn}state))`,
        sql`CREATE TABLE IF NOT EXISTS ${approvalTable} (${ownerDefinition}sequence ${sequence}, id TEXT NOT NULL, name TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, input TEXT NOT NULL, status TEXT NOT NULL, trace_id TEXT, invocation_id TEXT, created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT, error TEXT, execution_expires_at TEXT, UNIQUE (${ownerColumn}id))`,
        sql`CREATE TABLE IF NOT EXISTS ${leaseTable} (${ownerDefinition}name TEXT NOT NULL, owner TEXT NOT NULL, revision TEXT NOT NULL, expires_at ${integer} NOT NULL, PRIMARY KEY (${ownerColumn}name))`,
        sql`CREATE INDEX IF NOT EXISTS ${table("authorizations_expires_at")} ON ${authorizationTable} (${ownerColumn}expires_at)`,
        sql`CREATE INDEX IF NOT EXISTS ${table("authorizations_pending")} ON ${authorizationTable} (${ownerColumn}name, actor, redirect_uri, expires_at)`,
        ...(owner === undefined || db.postgres ? [] : [sql`CREATE INDEX IF NOT EXISTS ${table("approvals_sequence")} ON ${approvalTable} (owner_id, sequence)`]),
        sql`CREATE INDEX IF NOT EXISTS ${table("approvals_status")} ON ${approvalTable} (${ownerColumn}status, sequence)`,
        sql`CREATE INDEX IF NOT EXISTS ${table("approvals_status_name")} ON ${approvalTable} (${ownerColumn}status, name, sequence)`,
        sql`CREATE INDEX IF NOT EXISTS ${table("approvals_name")} ON ${approvalTable} (${ownerColumn}name, sequence)`,
        ...envTableStatements(db),
      ]
      if (retention === false) {
        await db.define(...coreStatements)
        return
      }
      try {
        await db.define(...coreStatements, ...activityIndexStatements())
        activityIndexes = Promise.resolve()
        activityIndexesReady = true
      }
      catch {
        await db.define(...coreStatements)
      }
    })().catch((error: unknown) => {
      ready = undefined
      throw error
    }))
  const envStore = createDatabaseEnvStore({ db: options.db, encryptionKeys: options.encryptionKeys, initialize, namespace })
  function pruneQuery(limits: ResolvedActivityRetention) {
    const now = Date.now()
    const maxRecordsSampleInterval = Math.min(Math.ceil(limits.maxRecords / 100), maxRecordsSampleIntervalCap)
    const checkMaxRecords = Math.random() * maxRecordsSampleInterval < 1
    const agePruneIntervalMs = Math.min(MAX_AGE_PRUNE_INTERVAL_MS, limits.maxAgeMs)
    const agePruneDue = !agePruneInProgress && (lastAgePrunedAt === undefined || now < lastAgePrunedAt || now - lastAgePrunedAt >= agePruneIntervalMs)
    if (!checkMaxRecords && !agePruneDue) return
    const query = activityDelete(limits, now, checkMaxRecords, agePruneDue)
    return { agePruneDue, now, query }
  }
  function activityDelete(limits: ResolvedActivityRetention, now: number, checkMaxRecords: boolean, agePruneDue: boolean) {
    const pastMaxRecords = sql`${activityScope} AND sequence <= (SELECT sequence FROM vitehub_env_activity WHERE ${activityScope} ORDER BY sequence DESC LIMIT 1 OFFSET ${limits.maxRecords})`
    const cutoff = new Date(Math.max(0, now - limits.maxAgeMs)).toISOString()
    if (db.postgres) {
      const olderThanCutoff = sql`${activityScope} AND ${activityTime} < ${cutoff}`
      const candidates = checkMaxRecords && agePruneDue
        ? sql`SELECT ctid FROM ((SELECT ctid FROM vitehub_env_activity WHERE ${pastMaxRecords} LIMIT ${activityPruneBatchLimit}) UNION (SELECT ctid FROM vitehub_env_activity WHERE ${olderThanCutoff} LIMIT ${activityPruneBatchLimit})) AS expired LIMIT ${activityPruneBatchLimit}`
        : checkMaxRecords
          ? sql`SELECT ctid FROM vitehub_env_activity WHERE ${pastMaxRecords} LIMIT ${activityPruneBatchLimit}`
          : sql`SELECT ctid FROM vitehub_env_activity WHERE ${olderThanCutoff} LIMIT ${activityPruneBatchLimit}`
      return sql`DELETE FROM vitehub_env_activity WHERE ctid IN (${candidates})`
    }
    else {
      const olderThanCutoff = sql`${activityScope} AND json_valid(payload) AND json_extract(payload, '$.timestamp') < ${cutoff}`
      const where = checkMaxRecords && agePruneDue
        ? sql`(${pastMaxRecords}) OR (${olderThanCutoff})`
        : checkMaxRecords
          ? pastMaxRecords
          : olderThanCutoff
      return sql`DELETE FROM vitehub_env_activity WHERE sequence IN (SELECT sequence FROM vitehub_env_activity WHERE ${where} LIMIT ${activityPruneBatchLimit})`
    }
  }
  const access: EnvAccessStore = retention === false
    ? envStore.access
    : {
        ...envStore.access,
        async append(event) {
          if (event.outcome === "started") {
            await envStore.access.append(event)
            return
          }
          await initialize()
          const prune = pruneQuery(retention)
          if (!prune) return envStore.access.append(event)
          if (prune.agePruneDue) agePruneInProgress = true
          try {
            const driver = options.db
            const batch = Reflect.get(driver, "batch")
            if (activityIndexesReady && !db.postgres && typeof batch === "function" && !("execute" in driver)) {
              const insert = driver.run(sql`INSERT INTO vitehub_env_activity (namespace, key, id, payload) VALUES (${namespace}, ${event.key}, ${event.id}, ${JSON.stringify(event)})`)
              if (isLazySqlQuery(insert)) {
                try {
                  const remove = driver.run(prune.query)
                  if (isLazySqlQuery(remove)) {
                    await Reflect.apply(batch, driver, [[insert, remove]])
                  }
                  else {
                    await remove
                    await insert
                  }
                }
                catch (error: unknown) {
                  await envStore.access.append(event)
                  console.warn("[vitehub] Connections could not prune old activity. The next prune retries.", error)
                  return
                }
                if (prune.agePruneDue) lastAgePrunedAt = prune.now
                return
              }
              await insert
            }
            else {
              await envStore.access.append(event)
            }
            try {
              await (activityIndexes ??= createActivityIndexes().catch((error: unknown) => {
                activityIndexes = undefined
                throw error
              }))
              await db.run(prune.query)
              if (prune.agePruneDue) lastAgePrunedAt = prune.now
            }
            catch (error: unknown) {
              console.warn("[vitehub] Connections could not prune old activity. The next prune retries.", error)
            }
          }
          finally {
            if (prune.agePruneDue) agePruneInProgress = false
          }
        },
      }
  if (retention !== false) {
    aliasBatchedAuditRead(envStore.secrets.read, envStore.access.append, envStore.secrets.read, access.append)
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
  const stateConflictUpdate = sql`ON CONFLICT (${ownerColumn}name) DO UPDATE SET status = excluded.status, account_id = excluded.account_id, account_email = excluded.account_email, scopes = excluded.scopes, connected_at = excluded.connected_at, refreshed_at = excluded.refreshed_at, updated_at = excluded.updated_at, chatgpt = excluded.chatgpt`
  const stateValues = (state: ConnectionState) => sql`${state.name}, ${state.status}, ${state.accountId ?? null}, ${state.accountEmail ?? null}, ${JSON.stringify(state.scopes)}, ${state.connectedAt ?? null}, ${state.refreshedAt ?? null}, ${state.updatedAt}, ${state.chatgpt ? JSON.stringify(state.chatgpt) : null}`
  const authorizationColumns = sql`state, name, actor, verifier, redirect_uri, expires_at, chatgpt, client, url`
  function pruneApprovals(before: string) {
    const expired = sql`status = 'pending' AND execution_expires_at <= ${before}`
    if (!retention) return sql`DELETE FROM ${approvalTable} WHERE ${scope}${expired}`
    const finished = sql`status IN ('executed', 'failed', 'denied')`
    const cutoff = new Date(Date.parse(before) - retention.maxAgeMs).toISOString()
    return sql`DELETE FROM ${approvalTable} WHERE ${scope}((${expired}) OR (${finished} AND (
      created_at <= ${cutoff} OR sequence < (
        SELECT sequence FROM ${approvalTable} WHERE ${scope}${finished} ORDER BY sequence DESC LIMIT 1 OFFSET ${retention.maxRecords - 1}
      )
    )))`
  }
  const approvalColumns = sql`id, name, actor, action, input, status, trace_id, invocation_id, created_at, decided_at, decided_by, error`
  const encoder = new TextEncoder()
  let keyring: Promise<{ id: string, key: SealKey }[]> | undefined
  function keys() {
    return keyring ??= Promise.all(options.encryptionKeys.map(async raw => ({ id: await sealKeyId(raw), key: await importSealKey(raw) })))
  }
  function authorizationData(row: Pick<ConnectionAuthorization, "state" | "actor" | "name">) {
    return encoder.encode(JSON.stringify([namespace, "verifier", row.state, row.actor, row.name]))
  }
  function approvalData(row: Pick<ConnectionApproval, "id" | "actor" | "name" | "action">, createdAt: string) {
    return encoder.encode(JSON.stringify([namespace, "input", row.id, row.actor, row.name, row.action, createdAt]))
  }
  async function seal(data: Uint8Array<ArrayBuffer>, value: string) {
    const current = (await keys())[0]!
    return `v1:${current.id}:${await sealWithKey(current.key, data, value)}`
  }
  async function unseal(data: Uint8Array<ArrayBuffer>, value: string) {
    if (!value.startsWith("v1:")) return value
    const match = (await keys()).find(key => key.id === value.slice(3, 19))
    if (!match) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_STORED_DATA({ problem: "data" })
    return await unsealWithKey(match.key, data, value.slice(20))
  }

  async function authorizationFromRow(row: unknown): Promise<ConnectionAuthorization> {
    const stored = v.parse(authorizationRow, row)
    return { ...(stored.chatgpt ? { chatgpt: v.parse(chatgptAuthorizationSchema, parseJson(stored.chatgpt)) } : {}), ...(stored.client ? { client: v.parse(authorizationClientSchema, parseJson(stored.client)) } : {}), ...(stored.url ? { url: stored.url } : {}), actor: stored.actor, expiresAt: stored.expires_at, name: stored.name, redirectUri: stored.redirect_uri, state: stored.state, verifier: v.parse(identifier, await unseal(authorizationData(stored), stored.verifier)) }
  }

  async function toApproval(row: unknown): Promise<ConnectionApproval> {
    const stored = v.parse(approvalRow, row)
    return approvalWithInput(stored, parseJson(await unseal(approvalData(stored, stored.created_at), stored.input)))
  }

  function approvalWithInput(stored: v.InferOutput<typeof approvalRow>, input: unknown): ConnectionApproval {
    return {
      action: stored.action,
      actor: stored.actor,
      createdAt: new Date(stored.created_at),
      id: stored.id,
      input,
      name: stored.name,
      status: stored.status,
      ...(stored.decided_at ? { decidedAt: new Date(stored.decided_at) } : {}),
      ...(stored.decided_by ? { decidedBy: stored.decided_by } : {}),
      ...(stored.error ? { error: stored.error } : {}),
      ...(stored.invocation_id ? { invocationId: stored.invocation_id } : {}),
      ...(stored.trace_id ? { traceId: stored.trace_id } : {}),
    }
  }

  async function rotate() {
    const counts = await envStore.rotate()
    const prefix = `v1:${(await keys())[0]!.id}:`
    for (const kind of ["verifier", "input"]) {
      const verifier = kind === "verifier"
      const source = verifier ? authorizationTable : approvalTable
      const columns = verifier ? authorizationColumns : approvalColumns
      const idColumn = verifier ? sql`state` : sql`id`
      const payload = sql.identifier(kind)
      let cursor = ""
      for (;;) {
        const rows = await db.all(sql`SELECT ${columns} FROM ${source} WHERE ${scope}${idColumn} > ${cursor} ORDER BY ${idColumn} LIMIT 100`)
        for (const row of rows) {
          const stored = verifier ? v.parse(authorizationRow, row) : v.parse(approvalRow, row)
          cursor = "state" in stored ? stored.state : stored.id
          const value = "verifier" in stored ? stored.verifier : stored.input
          if (value.startsWith(prefix)) {
            counts.skipped++
            continue
          }
          const data = "state" in stored ? authorizationData(stored) : approvalData(stored, stored.created_at)
          const renewed = await seal(data, await unseal(data, value))
          const updated = await db.all(sql`UPDATE ${source} SET ${payload} = ${renewed} WHERE ${scope}${idColumn} = ${cursor} AND ${payload} = ${value} RETURNING ${idColumn}`)
          if (updated.length) counts.rotated++
          else counts.skipped++
        }
        if (rows.length < 100) break
      }
    }
    return counts
  }

  const defaultSecretsRead: EnvSecretStore["read"] = withInit((key: string) => envStore.secrets.read(key))
  const secrets: EnvSecretStore = {
    inspect: withInit((key: string) => envStore.secrets.inspect(key)),
    read: defaultSecretsRead,
    replace: withInit((input: Parameters<EnvSecretStore["replace"]>[0]) => envStore.secrets.replace(input)),
  }
  aliasBatchedAuditRead(envStore.secrets.read, envStore.access.append, secrets.read, access.append)

  const joinHelper = lookupSecretJoinRead(envStore.secrets.read)

  async function connectedUse<T>(input: ConnectedUseInput<T>): Promise<ConnectedUseResult<T>> {
    validateEnvOperation(input.operation)
    if (!joinHelper || db.postgres) return { handled: false }
    const driver = options.db
    if ("execute" in driver) return { handled: false }
    const batchFn: unknown = Reflect.get(driver, "batch")
    if (typeof batchFn !== "function") return { handled: false }
    await initialize()
    const key = `connection/${input.name}`
    const operationId = crypto.randomUUID()
    const baseEvent = {
      action: "use" as const,
      actor: { id: input.actor.id, kind: input.actor.kind },
      key,
      operation: input.operation,
      operationId,
      ...(input.traceId ? { traceId: input.traceId } : {}),
      ...(input.invocationId ? { invocationId: input.invocationId } : {}),
    }
    const makeEvent = (outcome: EnvActivity["outcome"], revision?: string): EnvActivity => ({
      ...baseEvent,
      id: crypto.randomUUID(),
      outcome,
      timestamp: new Date().toISOString(),
      ...(revision ? { revision } : {}),
    })
    const started = makeEvent("started")
    const joinRead = joinHelper.prepareJoinRead(key)
    const selectQuery = sql`SELECT s.status AS status, e.key AS secret_key, e.revision AS revision, ${joinRead.payloadExpr} AS payload FROM ${stateTable} s LEFT JOIN vitehub_env_secrets e ON e.namespace = ${namespace} AND e.key = ${key} WHERE ${scope}s.name = ${input.name}`
    const insertQuery = sql`INSERT INTO vitehub_env_activity (namespace, key, id, payload) SELECT ${namespace}, ${started.key}, ${started.id}, ${JSON.stringify(started)} WHERE EXISTS (SELECT 1 FROM ${stateTable} WHERE ${scope}name = ${input.name} AND status = 'connected')`
    const selectStmt = driver.all(selectQuery)
    let row: unknown
    if (!isLazySqlQuery(selectStmt)) {
      const rows = await selectStmt
      row = Array.isArray(rows) ? rows[0] : undefined
      const status = isRecord(row) ? row.status : undefined
      if (status !== "connected") {
        throw status === "reauth_required"
          ? connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ apiKey: input.apiKey, connection: input.name })
          : connectionsErrorDiagnostics.CONNECTIONS_NOT_CONNECTED({ apiKey: input.apiKey, connection: input.name })
      }
      try {
        await db.run(sql`INSERT INTO vitehub_env_activity (namespace, key, id, payload) VALUES (${namespace}, ${started.key}, ${started.id}, ${JSON.stringify(started)})`)
      }
      catch {
        throw envBridgeError("audit_failed")
      }
    }
    else {
      const insertStmt = driver.run(insertQuery)
      if (!isLazySqlQuery(insertStmt)) {
        const [selectSettled, insertSettled] = await Promise.allSettled([selectStmt, insertStmt])
        if (insertSettled.status === "rejected") throw envBridgeError("audit_failed")
        if (selectSettled.status === "rejected") throw selectSettled.reason
        row = Array.isArray(selectSettled.value) ? selectSettled.value[0] : undefined
      }
      else {
        let raw: unknown
        try {
          raw = await Reflect.apply(batchFn, driver, [[selectStmt, insertStmt]])
        }
        catch {
          throw envBridgeError("audit_failed")
        }
        const first: unknown = Array.isArray(raw) ? raw[0] : undefined
        row = Array.isArray(first) ? first[0] : undefined
      }
      const status = isRecord(row) ? row.status : undefined
      if (status !== "connected") {
        throw status === "reauth_required"
          ? connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ apiKey: input.apiKey, connection: input.name })
          : connectionsErrorDiagnostics.CONNECTIONS_NOT_CONNECTED({ apiKey: input.apiKey, connection: input.name })
      }
    }
    const persistTerminal = async (outcome: "failed" | "succeeded", revision?: string) => {
      try {
        await access.append(makeEvent(outcome, revision))
      }
      catch {
        throw envBridgeError("audit_failed")
      }
    }
    let revision: string | undefined
    let value: T
    let callbackFailure: unknown
    let hasCallbackFailure = false
    try {
      const record = isRecord(row) ? row : undefined
      const secret = !record || record.secret_key === null || record.secret_key === undefined
        ? await joinRead.decode(undefined)
        : await joinRead.decode({ payload: record.payload, revision: record.revision })
      if (!secret) throw envBridgeError("missing")
      revision = secret.revision
      try {
        value = await input.run(secret)
      }
      catch (error) {
        callbackFailure = error
        hasCallbackFailure = true
        throw error
      }
    }
    catch (error) {
      await persistTerminal("failed", revision)
      if (hasCallbackFailure) throw callbackFailure
      throw sanitizeEnvBridgeError(error)
    }
    await persistTerminal("succeeded", revision)
    return { handled: true, value }
  }

  let referencesReady: Promise<void> | undefined
  async function assertAtomicRemoval() {
    if (db.postgres) return
    const driver = options.db
    if ("execute" in driver || typeof Reflect.get(driver, "batch") !== "function") {
      throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "atomic-batch" })
    }
    for (const probe of [() => driver.run(sql`SELECT 1`), () => driver.all(sql`SELECT 1`)]) {
      const statement = probe()
      if (!isLazySqlQuery(statement)) {
        await Promise.resolve(statement).catch(() => undefined)
        throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "atomic-batch" })
      }
    }
  }

  async function removeSqlite(queries: drizzle.SQL[], verify: drizzle.SQL) {
    const driver = options.db
    const batch: unknown = Reflect.get(driver, "batch")
    if ("execute" in driver || typeof batch !== "function") throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "atomic-batch" })
    const prepared = [...queries.map(query => driver.run(query)), driver.all(verify)]
    if (!prepared.every(isLazySqlQuery)) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "atomic-batch" })
    const results: unknown = await Reflect.apply(batch, driver, [prepared])
    const rows: unknown = Array.isArray(results) ? results.at(-1) : undefined
    return Array.isArray(rows) ? rows : []
  }

  async function prepareReferences() {
    await initialize()
    await (referencesReady ??= db.define(sql`CREATE TABLE IF NOT EXISTS vitehub_connection_oauth_refs (namespace TEXT NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY (namespace, key, name))`).catch((error: unknown) => {
      referencesReady = undefined
      throw error
    }))
  }

  async function retain(name: string, key: string) {
    if (!key.startsWith("connections-client/") && !key.startsWith("connections-server/")) return
    await prepareReferences()
    await db.run(sql`INSERT INTO vitehub_connection_oauth_refs (namespace, name, key, revision) VALUES (${namespace}, ${name}, ${key}, ${crypto.randomUUID()}) ON CONFLICT (namespace, key, name) DO UPDATE SET revision = excluded.revision`)
  }

  async function retainMany(entries: ReadonlyArray<readonly [name: string, key: string]>) {
    const seen = new Set<string>()
    const unique: Array<readonly [string, string]> = []
    for (const [name, key] of entries) {
      if (!key.startsWith("connections-client/") && !key.startsWith("connections-server/")) continue
      const pair = JSON.stringify([name, key])
      if (seen.has(pair)) continue
      seen.add(pair)
      unique.push([name, key])
    }
    if (!unique.length) return
    if (unique.length === 1) {
      await retain(unique[0]![0], unique[0]![1])
      return
    }
    await prepareReferences()
    if (db.postgres) {
      const payload = JSON.stringify(unique.map(([name, key]) => ({ key, name, revision: crypto.randomUUID() })))
      await db.run(sql`INSERT INTO vitehub_connection_oauth_refs (namespace, name, key, revision) SELECT ${namespace}, r.name, r.key, r.revision FROM jsonb_to_recordset(${payload}::jsonb) AS r(name TEXT, key TEXT, revision TEXT) ON CONFLICT (namespace, key, name) DO UPDATE SET revision = excluded.revision`)
      return
    }
    const payload = JSON.stringify(unique.map(([name, key]) => [name, key, crypto.randomUUID()]))
    await db.run(sql`INSERT INTO vitehub_connection_oauth_refs (namespace, name, key, revision) SELECT ${namespace}, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(${payload}) WHERE true ON CONFLICT (namespace, key, name) DO UPDATE SET revision = excluded.revision`)
  }

  const noPendingDeadline = "9999-12-31T23:59:59.999Z"

  async function pruneLegacy(before: string, legacyTool?: LegacyToolMatcher) {
    const cutoff = new Date(Date.parse(before) - TOOL_APPROVAL_TTL_MS).toISOString()
    const legacy = sql`${scope}status = 'pending' AND action = 'fetch' AND execution_expires_at IS NULL AND created_at <= ${cutoff}`
    let after = ""
    for (;;) {
      const rows = await db.all(sql`SELECT ${approvalColumns} FROM ${approvalTable} WHERE ${legacy} AND id > ${after} ORDER BY id LIMIT 100`)
      for (const row of rows) {
        const stored = v.parse(approvalRow, row)
        after = stored.id
        const approval = await toApproval(stored).catch(() => undefined)
        if (!approval) continue
        const input = approval.input
        if (!isRecord(input) || input.kind !== "fetch") continue
        const tool = typeof input.tool === "string" || await legacyTool?.(approval)
        if (tool) {
          await db.run(sql`DELETE FROM ${approvalTable} WHERE ${legacy} AND id = ${stored.id} AND input = ${stored.input}`)
        }
        else if (tool === false) {
          await db.run(sql`UPDATE ${approvalTable} SET execution_expires_at = ${noPendingDeadline} WHERE ${legacy} AND id = ${stored.id} AND input = ${stored.input}`)
        }
      }
      if (rows.length < 100) break
    }
  }

  async function removeStored({ keepRevoked, keepSecret, leaseOwner, name, preserveDiscovery, revision }: {
    keepRevoked: boolean
    keepSecret?: boolean
    leaseOwner?: string
    name: string
    preserveDiscovery: boolean
    revision: string | null
  }) {
    await assertAtomicRemoval()
    await prepareReferences()
    const key = `connection/${name}`
    const matches = await envStore.revisionCondition(key, revision)
    const held = sql`${scope}name = ${name} AND owner = ${leaseOwner ?? null}`
    const current = leaseOwner === undefined ? matches : db.postgres
      ? sql`EXISTS (SELECT 1 FROM removed_lease)`
      : sql`${matches} AND EXISTS (SELECT 1 FROM ${leaseTable} WHERE ${held})`
    const owned = sql`namespace = ${namespace} AND name = ${name}`
    const revoked: ConnectionState = { name, scopes: [], status: "revoked", updatedAt: new Date().toISOString() }
    const state = keepRevoked
      ? sql`INSERT INTO ${stateTable} (${ownerColumn}${stateColumns}) SELECT ${ownerValue}${stateValues(revoked)} WHERE ${current} ${stateConflictUpdate}`
      : sql`DELETE FROM ${stateTable} WHERE ${scope}name = ${name} AND ${current}`
    const requests = sql`DELETE FROM ${authorizationTable} WHERE ${scope}name = ${name} AND ${current}`
    const decisions = sql`DELETE FROM ${approvalTable} WHERE ${scope}name = ${name} AND ${current}`
    const lease = sql`DELETE FROM ${leaseTable} WHERE ${held} AND ${matches} RETURNING name`
    const references = sql`DELETE FROM vitehub_connection_oauth_refs WHERE ${owned} AND ${current}`
    const remove = sql`DELETE FROM vitehub_env_secrets WHERE namespace = ${namespace} AND ${current} AND (
      ${keepSecret ? sql`` : sql`key = ${key} OR `}(
        (key LIKE 'connections-client/%' OR (${preserveDiscovery ? 1 : 0} = 0 AND key LIKE 'connections-server/%'))
        AND key NOT IN (SELECT key FROM vitehub_connection_oauth_refs WHERE namespace = ${namespace} AND name <> ${name})
      )
    )`
    const settled = keepSecret ? matches : await envStore.revisionCondition(key, null)
    const verified = db.postgres
      ? await db.all(sql`WITH removed_lease AS (${lease}), removed_state AS (${state}), removed_requests AS (${requests}),
        removed_decisions AS (${decisions}), removed_refs AS (${references}),
        removed_secrets AS (${remove} RETURNING key)
        SELECT 1 WHERE (${current} AND ${settled}) OR EXISTS (SELECT 1 FROM removed_secrets WHERE key = ${key})`)
      : await removeSqlite([state, requests, decisions, references, remove], leaseOwner === undefined
          ? sql`SELECT 1 WHERE ${settled}`
          : sql`DELETE FROM ${leaseTable} WHERE ${held} AND ${settled} RETURNING name`)
    if (!verified?.length) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "revocation" })
  }

  const store: ConnectionStore = {
    ...envStore,
    access,
    rotate: withInit(rotate),
    secrets,
    bridge,
    removal: {
      ...ownerRemoval({ activityScope, db, namespace, prepare: prepareReferences, scope, secrets, tables: [stateTable, authorizationTable, approvalTable], leaseTable }),
      retain,
      async authorizationName(state) {
        await initialize()
        const [row] = await db.all(sql`SELECT name FROM ${authorizationTable} WHERE ${scope}state = ${state}`)
        return row === undefined ? undefined : v.parse(v.object({ name: identifier }), row).name
      },
      async reconcile(target, now, serverKey) {
        await prepareReferences()
        const refs = await db.all(sql`SELECT name, key, revision FROM vitehub_connection_oauth_refs WHERE namespace = ${namespace} AND name <> ${target}`)
        const live = new Set<string>()
        const unresolved = new Set<string>()
        const toRetain: Array<readonly [string, string]> = []
        const serverKeys = new Map<string, string | undefined>()
        async function restore(name: string, client?: { key: string }) {
          let server: string | undefined
          if (serverKeys.has(name)) {
            server = serverKeys.get(name)
          }
          else {
            server = await serverKey(name).catch((error: unknown) => {
              if (name === target) throw error
              unresolved.add(name)
              return undefined
            })
            serverKeys.set(name, server)
          }
          for (const key of [client?.key, server]) {
            if (!key) continue
            live.add(JSON.stringify([name, key]))
            toRetain.push([name, key])
          }
        }
        const pending = await db.all(sql`SELECT name, client FROM ${authorizationTable} WHERE ${scope}(expires_at > ${now} OR name = ${target})`)
        for (const row of pending) {
          const { name, client } = v.parse(v.object({ name: identifier, client: v.nullable(v.string()) }), row)
          await restore(name, client ? v.parse(authorizationClientSchema, parseJson(client)) : undefined)
        }
        const useBatchedRead = !!joinHelper && secrets.read === defaultSecretsRead
        const tokens = useBatchedRead
          ? await db.all(sql`SELECT key, payload, revision FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key LIKE 'connection/%'`)
          : await db.all(sql`SELECT key FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key LIKE 'connection/%'`)
        for (const row of tokens) {
          const { key, payload, revision } = useBatchedRead
            ? v.parse(v.object({ key: identifier, payload: v.unknown(), revision: v.unknown() }), row)
            : { ...v.parse(v.object({ key: identifier }), row), payload: undefined, revision: undefined }
          const token = await (useBatchedRead ? joinHelper.prepareJoinRead(key).decode({ payload, revision }) : secrets.read(key)).catch((error: unknown) => {
            if (key === `connection/${target}`) throw error
            return null
          })
          if (token === null) {
            await retainMany(toRetain)
            return { preserveDiscovery: true }
          }
          if (!token) continue
          const value = v.safeParse(v.pipe(v.string(), v.parseJson(), v.object({ accessToken: v.string(), client: v.optional(authorizationClientSchema) })), token.value)
          if (value.success) await restore(key.slice("connection/".length), value.output.client)
        }
        await retainMany(toRetain)
        for (const row of refs) {
          const { name, key, revision } = v.parse(v.object({ name: identifier, key: identifier, revision: identifier }), row)
          if (live.has(JSON.stringify([name, key])) || (unresolved.has(name) && key.startsWith("connections-server/"))) continue
          await db.run(sql`DELETE FROM vitehub_connection_oauth_refs WHERE namespace = ${namespace} AND name = ${name} AND key = ${key} AND revision = ${revision} AND key IN (SELECT key FROM vitehub_connection_oauth_refs WHERE namespace = ${namespace} AND name = ${target}) AND NOT EXISTS (SELECT 1 FROM ${leaseTable} WHERE ${scope}name = ${name})`)
        }
        return { preserveDiscovery: unresolved.size > 0 }
      },
      async assertLease(name, owner, revision) {
        const [held] = await db.all(sql`SELECT 1 FROM ${leaseTable} WHERE ${scope}name = ${name} AND owner = ${owner} AND revision = ${revision}`)
        if (!held) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "revocation" })
      },
      async finishRevocation(name, owner) {
        await initialize()
        await db.run(sql`UPDATE ${leaseTable} SET owner = ${"finished:" + owner} WHERE ${scope}name = ${name} AND owner = ${owner}`)
      },
      async recoverRevocation(name, now = Date.now()) {
        await assertAtomicRemoval()
        await initialize()
        const [lease] = await db.all(sql`SELECT owner FROM ${leaseTable} WHERE ${scope}name = ${name} AND (owner LIKE 'finished:%' OR expires_at <= ${now})`)
        if (!lease) return
        const { owner } = v.parse(v.object({ owner: identifier }), lease)
        const key = `connection/${name}`
        const token = await secrets.read(key)
        if (!token && owner.startsWith("disconnect:")) {
          const absent = await envStore.revisionCondition(key, null)
          await db.run(sql`DELETE FROM ${leaseTable} WHERE ${scope}name = ${name} AND owner = ${owner} AND expires_at <= ${now} AND ${absent}`)
          return
        }
        if (!token?.revision || token.value !== JSON.stringify({ revoked: true })) return
        const revoked = await envStore.revisionCondition(key, token.revision)
        await db.run(sql`DELETE FROM ${leaseTable} WHERE ${scope}name = ${name} AND owner = ${owner} AND (revision <> ${token.revision} OR ((owner LIKE 'disconnect:%' OR owner LIKE 'finished:disconnect:%') AND expires_at <= ${now})) AND ${revoked}`)
      },
      forget: (name, revision, keepRevoked, preserveDiscovery, leaseOwner) => removeStored({ keepRevoked, leaseOwner, name, preserveDiscovery, revision }),
      forgetUnresolved: (name, revision, keepRevoked, preserveDiscovery) => removeStored({ keepRevoked, keepSecret: true, name, preserveDiscovery, revision }),
    },
    refreshLeases: {
      async claim(input) {
        await initialize()
        if (db.postgres) {
          const rows = await db.all(sql`WITH inserted AS (INSERT INTO ${leaseTable} (${ownerColumn}name, owner, revision, expires_at) VALUES (${ownerValue}${input.name}, ${input.owner}, ${input.revision}, ${input.expiresAt}) ON CONFLICT (${ownerColumn}name) DO NOTHING RETURNING name) SELECT 1 AS acquired, NULL::TEXT AS owner, NULL::BIGINT AS expires_at FROM inserted UNION ALL SELECT 0 AS acquired, owner, expires_at FROM ${leaseTable} WHERE ${scope}name = ${input.name} AND NOT EXISTS (SELECT 1 FROM inserted)`)
          const row = rows[0]
          if (isRecord(row) && Number(row.acquired) === 1) return "acquired"
          return await refuseClaim({ db, leaseTable, scope, secrets }, input, row)
        }
        const [inserted, existing] = await db.batch([
          { kind: "all", query: sql`INSERT INTO ${leaseTable} (${ownerColumn}name, owner, revision, expires_at) VALUES (${ownerValue}${input.name}, ${input.owner}, ${input.revision}, ${input.expiresAt}) ON CONFLICT (${ownerColumn}name) DO NOTHING RETURNING name` },
          { kind: "all", query: sql`SELECT owner, expires_at FROM ${leaseTable} WHERE ${scope}name = ${input.name}` },
        ])
        if (inserted!.length === 1) return "acquired"
        return await refuseClaim({ db, leaseTable, scope, secrets }, input, existing![0])
      },
      async release(name, owner) {
        await initialize()
        await db.run(sql`DELETE FROM ${leaseTable} WHERE ${scope}name = ${name} AND owner = ${owner}`)
      },
    },
    state: {
      async get(name) {
        await initialize()
        const row = (await db.all(sql`SELECT ${stateColumns} FROM ${stateTable} WHERE ${scope}name = ${name}`))[0]
        return row === undefined ? undefined : stateFromRow(row)
      },
      async getMany(names) {
        await initialize()
        const states: Record<string, ConnectionState> = Object.create(null)
        const distinct = [...new Set(names)]
        if (!distinct.length) return states
        const statements: EnvSqlBatchStatement[] = []
        for (let offset = 0; offset < distinct.length; offset += SQL_IN_CHUNK) {
          const batch = distinct.slice(offset, offset + SQL_IN_CHUNK)
          statements.push({
            kind: "all",
            query: sql`SELECT ${stateColumns} FROM ${stateTable} WHERE ${scope}name IN (${sql.join(batch.map(name => sql`${name}`), sql`, `)})`,
          })
        }
        const chunks = await db.batch(statements)
        for (const rows of chunks) {
          for (const row of rows) {
            const state = stateFromRow(row)
            states[state.name] = state
          }
        }
        return states
      },
      async put(state) {
        await initialize()
        await db.run(sql`INSERT INTO ${stateTable} (${ownerColumn}${stateColumns}) VALUES (${ownerValue}${stateValues(state)}) ${stateConflictUpdate}`)
      },
      async putForToken(state, revision, leaseOwner) {
        await initialize()
        const matches = await envStore.revisionCondition(`connection/${state.name}`, revision)
        const condition = leaseOwner === undefined ? matches : sql`${matches} AND EXISTS (
          SELECT 1 FROM ${leaseTable} WHERE ${scope}name = ${state.name} AND owner = ${leaseOwner} ${db.postgres ? sql`FOR UPDATE` : sql``}
        )`
        const rows = await db.all(sql`INSERT INTO ${stateTable} (${ownerColumn}${stateColumns}) SELECT ${ownerValue}${stateValues(state)} WHERE ${condition} ${stateConflictUpdate} WHERE ${condition} RETURNING name`)
        return rows.length === 1
      },
    },
    authorizations: {
      async put(authorization, revision) {
        await initialize()
        const current = revision === undefined ? sql`1 = 1` : await envStore.revisionCondition(`connection/${authorization.name}`, revision)
        const [, inserted] = await db.batch([
          { kind: "run", query: sql`DELETE FROM ${authorizationTable} WHERE ${scope}expires_at <= ${Date.now()}` },
          { kind: "all", query: sql`INSERT INTO ${authorizationTable} (${ownerColumn}${authorizationColumns}) SELECT ${ownerValue}${authorization.state}, ${authorization.name}, ${authorization.actor}, ${await seal(authorizationData(authorization), authorization.verifier)}, ${authorization.redirectUri}, ${authorization.expiresAt}, ${authorization.chatgpt ? JSON.stringify(authorization.chatgpt) : null}, ${authorization.client ? JSON.stringify(authorization.client) : null}, ${authorization.url ?? null} WHERE ${current} RETURNING state` },
        ])
        if (!inserted?.length) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "authorization" })
      },
      async pending(input) {
        await initialize()
        const row = (await db.all(sql`SELECT ${authorizationColumns} FROM ${authorizationTable} WHERE ${scope}name = ${input.name} AND actor = ${input.actor} AND redirect_uri = ${input.redirectUri} AND expires_at > ${input.now} AND url IS NOT NULL AND state LIKE 'console\\_%' ESCAPE '\\' ORDER BY expires_at DESC LIMIT 1`))[0]
        return row === undefined ? undefined : authorizationFromRow(row)
      },
      async take(state) {
        await initialize()
        for (;;) {
          const row = (await db.all(sql`SELECT ${authorizationColumns} FROM ${authorizationTable} WHERE ${scope}state = ${state}`))[0]
          if (row === undefined) return undefined
          const stored = v.parse(authorizationRow, row)
          const authorization = await authorizationFromRow(stored)
          if (authorization.client) await retain(authorization.name, authorization.client.key)
          const deleted = await db.all(sql`DELETE FROM ${authorizationTable} WHERE ${scope}state = ${state} AND verifier = ${stored.verifier} RETURNING state`)
          if (deleted.length) return authorization
        }
      },
    },
    approvals: {
      async recover(before, legacyTool) {
        await initialize()
        await pruneLegacy(before, legacyTool)
        await db.batch([
          { kind: "run", query: sql`UPDATE ${approvalTable} SET status = 'failed', error = 'CONNECTIONS_EXECUTION_UNKNOWN' WHERE ${scope}status = 'approved' AND (execution_expires_at <= ${before} OR (execution_expires_at IS NULL AND (decided_at IS NULL OR decided_at <= ${new Date(Date.parse(before) - 5 * 60_000).toISOString()})))` },
          { kind: "run", query: pruneApprovals(before) },
        ])
      },
      async renew(id, expiresAt) {
        await initialize()
        const rows = await db.all(
          sql`UPDATE ${approvalTable} SET execution_expires_at = ${expiresAt} WHERE ${scope}id = ${id} AND status = 'approved' RETURNING id`,
        )
        return rows.length > 0
      },
      async create(approval, legacyTool) {
        await initialize()
        const createdAt = approval.createdAt.toISOString()
        await pruneLegacy(createdAt, legacyTool)
        const expiresAt = isRecord(approval.input) && approval.input.kind === "fetch" && typeof approval.input.tool === "string"
          ? new Date(approval.createdAt.getTime() + TOOL_APPROVAL_TTL_MS).toISOString()
          : legacyTool && approval.action === "fetch" && approval.status === "pending" ? noPendingDeadline : null
        const [, created] = await db.batch([
          { kind: "run", query: pruneApprovals(createdAt) },
          { kind: "all", query: sql`INSERT INTO ${approvalTable} (${ownerColumn}id, name, actor, action, input, status, trace_id, invocation_id, created_at, execution_expires_at) SELECT ${ownerValue}${approval.id}, ${approval.name}, ${approval.actor}, ${approval.action}, ${await seal(approvalData(approval, createdAt), JSON.stringify(approval.input ?? null))}, ${approval.status}, ${approval.traceId ?? null}, ${approval.invocationId ?? null}, ${createdAt}, ${expiresAt} WHERE (SELECT COUNT(*) FROM ${approvalTable} WHERE ${scope}status = 'pending' AND name = ${approval.name} AND actor = ${approval.actor}) < ${WAITING_APPROVALS_LIMIT} RETURNING id` },
        ])
        if (!created?.length) throw connectionsErrorDiagnostics.CONNECTIONS_DENIED({ action: approval.action, actor: approval.actor, connection: approval.name, waiting: WAITING_APPROVALS_LIMIT })
      },
      async get(id) {
        await initialize()
        const row = (await db.all(sql`SELECT ${approvalColumns} FROM ${approvalTable} WHERE ${scope}id = ${id}`))[0]
        return row === undefined ? undefined : toApproval(row)
      },
      async list({ before, name, status }) {
        await initialize()
        const rows = await db.all(sql`SELECT ${approvalColumns} FROM ${approvalTable} WHERE ${scope}1 = 1 ${name ? sql`AND name = ${name}` : sql``} ${status ? sql`AND status = ${status}` : sql``} ${before ? sql`AND sequence < (SELECT sequence FROM ${approvalTable} WHERE ${scope}id = ${before})` : sql``} ORDER BY sequence DESC LIMIT 101`)
        const approvals = await Promise.all(rows.slice(0, 100).map(toApproval))
        const nextCursor = rows.length > 100 ? approvals.at(-1)?.id : undefined
        return nextCursor ? { approvals, nextCursor } : { approvals }
      },
      async pendingCounts(names) {
        await initialize()
        const counts: Record<string, number> = Object.create(null)
        const distinct = [...new Set(names)]
        if (!distinct.length) return counts
        const statements: EnvSqlBatchStatement[] = []
        for (let offset = 0; offset < distinct.length; offset += SQL_IN_CHUNK) {
          const batch = distinct.slice(offset, offset + SQL_IN_CHUNK)
          statements.push({
            kind: "all",
            query: sql`SELECT name, COUNT(*) AS count FROM ${approvalTable} WHERE ${scope}status = 'pending' AND name IN (${sql.join(batch.map(name => sql`${name}`), sql`, `)}) GROUP BY name`,
          })
        }
        const chunks = await db.batch(statements)
        for (const rows of chunks) {
          for (const row of rows) {
            const stored = v.parse(v.object({ name: identifier, count: v.pipe(databaseInteger, v.minValue(0)) }), row)
            counts[stored.name] = stored.count
          }
        }
        return counts
      },
      async transition(id, from, to, patch = {}) {
        await initialize()
        const deciding = from === "pending" && to === "approved"
        const decidedAt = patch.decidedAt ?? new Date().toISOString()
        const match = sql`${scope}id = ${id} AND status = ${from}`
        const eligible = deciding ? sql`${match} AND (execution_expires_at IS NULL OR execution_expires_at > ${decidedAt})` : match
        for (;;) {
          const current = (await db.all(sql`SELECT ${approvalColumns} FROM ${approvalTable} WHERE ${eligible}`))[0]
          if (current === undefined) {
            if (deciding) {
              const expired = await db.all(sql`DELETE FROM ${approvalTable} WHERE ${match} AND execution_expires_at <= ${decidedAt} RETURNING id`)
              if (expired.length) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_APPROVAL({ problem: "tool" })
            }
            return undefined
          }
          const stored = v.parse(approvalRow, current)
          const approval = await toApproval(stored)
          const input = approval.input
          if (deciding && Date.parse(decidedAt) >= approval.createdAt.getTime() + TOOL_APPROVAL_TTL_MS && isRecord(input) && input.kind === "fetch" && (typeof input.tool === "string" || await patch.legacyTool?.(approval))) {
            const deleted = await db.all(sql`DELETE FROM ${approvalTable} WHERE ${match} AND input = ${stored.input} RETURNING id`)
            if (deleted.length) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_APPROVAL({ problem: "tool" })
            continue
          }
          const row = (await db.all(sql`UPDATE ${approvalTable} SET status = ${to}, decided_at = COALESCE(${patch.decidedAt ?? null}, decided_at), decided_by = COALESCE(${patch.decidedBy ?? null}, decided_by), error = COALESCE(${patch.error ?? null}, error), execution_expires_at = COALESCE(${patch.executionExpiresAt ?? null}, NULLIF(execution_expires_at, ${noPendingDeadline})) WHERE ${eligible} AND input = ${stored.input} RETURNING ${approvalColumns}`))[0]
          if (row !== undefined) return approvalWithInput(v.parse(approvalRow, row), approval.input)
        }
      },
    },
  }
  registerConnectedUse(store, {
    accessAppend: store.access.append,
    bridgeUse: store.bridge.use,
    run: connectedUse,
    secretsRead: store.secrets.read,
    stateGet: store.state.get,
  })
  return store
}
