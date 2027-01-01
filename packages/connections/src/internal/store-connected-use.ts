/** Single-round-trip connected secret read and started-audit persistence for SQLite batches and Postgres CTEs. */
import {
  envBridgeError,
  isLazySqlQuery,
  sanitizeEnvBridgeError,
  validateEnvOperation,
  type SecretJoinReadHelper,
} from "@vite-hub/env/internal/connections"
import { isRecord } from "@vite-hub/internal/object"
import * as drizzle from "drizzle-orm"

import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"

import type { EnvAccessStore, EnvActivity } from "@vite-hub/env/bridge"
import type { EnvSqlRunner, EnvStoreDatabase } from "@vite-hub/env/database"
import type { SQL, SQLWrapper } from "drizzle-orm"
import type { ConnectedUse, ConnectedUseInput, ConnectedUseResult } from "./store-fast-path.ts"

const sql = drizzle.sql

export function createConnectedUse(options: {
  access: EnvAccessStore
  db: EnvSqlRunner
  driver: EnvStoreDatabase
  initialize: () => Promise<void>
  joinHelper: SecretJoinReadHelper | undefined
  namespace: string
  scope: SQL
  stateTable: SQLWrapper
}): ConnectedUse {
  const { access, db, driver, initialize, joinHelper, namespace, scope, stateTable } = options

  return async function connectedUse<T>(input: ConnectedUseInput<T>): Promise<ConnectedUseResult<T>> {
    validateEnvOperation(input.operation)
    if (!joinHelper) return { handled: false }
    if (!db.postgres && ("execute" in driver || typeof Reflect.get(driver, "batch") !== "function")) return { handled: false }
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
    let row: unknown
    if (db.postgres) {
      try {
        const rows = await db.all(sql`WITH target AS (${selectQuery}), started AS (INSERT INTO vitehub_env_activity (namespace, key, id, payload) SELECT ${namespace}, ${started.key}, ${started.id}, ${JSON.stringify(started)} FROM target WHERE target.status = 'connected') SELECT status, secret_key, revision, payload FROM target`)
        row = rows[0]
      }
      catch {
        throw envBridgeError("audit_failed")
      }
      const status = isRecord(row) ? row.status : undefined
      if (status !== "connected") {
        throw status === "reauth_required"
          ? connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ apiKey: input.apiKey, connection: input.name })
          : connectionsErrorDiagnostics.CONNECTIONS_NOT_CONNECTED({ apiKey: input.apiKey, connection: input.name })
      }
    }
    else {
      if ("execute" in driver) return { handled: false }
      const insertQuery = sql`INSERT INTO vitehub_env_activity (namespace, key, id, payload) SELECT ${namespace}, ${started.key}, ${started.id}, ${JSON.stringify(started)} WHERE EXISTS (SELECT 1 FROM ${stateTable} WHERE ${scope}name = ${input.name} AND status = 'connected')`
      const selectStmt = driver.all(selectQuery)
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
          const batchFn: unknown = Reflect.get(driver, "batch")
          if (typeof batchFn !== "function") return { handled: false }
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
}
