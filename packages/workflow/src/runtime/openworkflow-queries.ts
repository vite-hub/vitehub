/**
 * Direct SQL queries against OpenWorkflow's SQLite (`db`) and Postgres (`pg`) connections for operations where
 * OpenWorkflow's backend API would scan, paginate, or issue one transaction per run:
 * - Sargable `UNION ALL` lookups for `findRunId` and `findRuns`, with a lazy partial index on
 *   `("namespace_id", "idempotency_key") WHERE "idempotency_key" IS NOT NULL`.
 * - Single-query projected replay metadata (`workflow_runs.idempotency_key` + failed-step attempt metadata).
 * - Batched SQLite transactional inserts for `startBatch()`, reusing existing runs for duplicate custom IDs.
 *
 * Callers pass `missingConnection` so connection-absence errors stay on the existing invariant path in
 * `openworkflow.ts`. Replay metadata and batch inserts return `undefined` when a test double lacks the raw handle.
 */
import { randomUUID } from "node:crypto"

import { isRecord } from "@vite-hub/internal/object"

export interface OpenWorkflowReplayAttempt {
  finishedAt: Date | null
  id: string
  status: string
  stepName: string
}

export interface OpenWorkflowReplayMetadata {
  attempts: OpenWorkflowReplayAttempt[]
  idempotencyKey: string | null
}

export interface StoredRunIdentity {
  id: string
  workflow: string
}

export interface OpenWorkflowBatchInsertItem {
  customId: boolean
  id: string
  rawPayload: unknown
  startAt?: number
}

export interface OpenWorkflowBatchRow {
  createdAt: Date
  error: unknown
  finishedAt: Date | null
  id: string
  idempotencyKey: string | null
  namespaceId: string
  output: unknown
  startedAt: Date | null
  status: string
  version: string | null
  workerId: string | null
  workflowName: string
}

export type OpenWorkflowQueryStorage =
  | { backend: "postgres", namespaceId: string, schema: string }
  | { backend: "sqlite", namespaceId: string }

interface SqliteStatement {
  all?: (...values: unknown[]) => unknown[]
  get: (...values: unknown[]) => unknown
  run?: (...values: unknown[]) => unknown
}

interface SqliteHandle {
  exec?: (sql: string) => void
  prepare: (sql: string) => SqliteStatement
}

interface PostgresHandle {
  (strings: TemplateStringsArray, ...values: unknown[]): PromiseLike<unknown[]>
  (identifier: string): unknown
}

function isSqliteHandle(value: unknown): value is SqliteHandle {
  return typeof value === "object" && value !== null && "prepare" in value && typeof value.prepare === "function"
}

function isPostgresHandle(value: unknown): value is PostgresHandle {
  return typeof value === "function"
}

function readRowId(row: unknown): string | undefined {
  if (!isRecord(row)) return undefined
  return typeof row.id === "string" ? row.id : undefined
}

function readStoredRunIdentity(row: unknown): StoredRunIdentity | undefined {
  if (!isRecord(row)) return undefined
  const id = readRowId(row)
  return id !== undefined && typeof row.workflowName === "string" ? { id, workflow: row.workflowName } : undefined
}

function isDate(value: unknown): value is Date {
  if (typeof value !== "object" || value === null) return false
  try {
    return Number.isFinite(Date.prototype.getTime.call(value))
  }
  catch {
    return false
  }
}

function toOptionalDate(value: unknown): Date | null {
  if (isDate(value)) return new Date(Date.prototype.getTime.call(value))
  return typeof value === "string" && value ? new Date(value) : null
}

function parseSqliteJson(value: unknown): unknown {
  if (typeof value !== "string") return null
  return JSON.parse(value)
}

function toSqliteJson(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value)
}

function readSqliteBatchRow(row: unknown): OpenWorkflowBatchRow | undefined {
  if (!isRecord(row)) return undefined
  if (typeof row.id !== "string" || typeof row.workflow_name !== "string" || typeof row.status !== "string" || typeof row.namespace_id !== "string") return undefined
  return {
    createdAt: toOptionalDate(row.created_at) ?? new Date(),
    error: parseSqliteJson(row.error),
    finishedAt: toOptionalDate(row.finished_at),
    id: row.id,
    idempotencyKey: typeof row.idempotency_key === "string" ? row.idempotency_key : null,
    namespaceId: row.namespace_id,
    output: parseSqliteJson(row.output),
    startedAt: toOptionalDate(row.started_at),
    status: row.status,
    version: typeof row.version === "string" ? row.version : null,
    workerId: typeof row.worker_id === "string" ? row.worker_id : null,
    workflowName: row.workflow_name,
  }
}

const idempotencyKeyIndexName = "vitehub_workflow_runs_ns_idempotency_key_idx"
const sqliteParamChunkSize = 200

export interface OpenWorkflowQueries {
  findRunId: (name: string, key: string) => Promise<string | undefined>
  findRuns: (id: string, name?: string) => Promise<StoredRunIdentity[]>
  insertSqliteBatch: (name: string, items: readonly OpenWorkflowBatchInsertItem[]) => { created: boolean, rows: OpenWorkflowBatchRow[] } | undefined
  loadReplayMetadata: (runId: string) => Promise<OpenWorkflowReplayMetadata | undefined>
  retireRunKey: (name: string, runId: string, key: string) => Promise<void>
}

export function createOpenWorkflowQueries(
  backend: object,
  options: OpenWorkflowQueryStorage,
  missingConnection: () => never,
): OpenWorkflowQueries {
  const connection: unknown = Reflect.get(backend, options.backend === "sqlite" ? "db" : "pg")
  let sqliteIndexEnsured = false
  let postgresIndexEnsured: Promise<void> | undefined

  async function ensureIdempotencyKeyIndex(): Promise<void> {
    if (options.backend === "sqlite") {
      if (sqliteIndexEnsured || !isSqliteHandle(connection) || typeof connection.exec !== "function") return
      connection.exec(`CREATE INDEX IF NOT EXISTS "${idempotencyKeyIndexName}" ON "workflow_runs" ("namespace_id", "idempotency_key") WHERE "idempotency_key" IS NOT NULL`)
      sqliteIndexEnsured = true
      return
    }
    if (!isPostgresHandle(connection)) return
    postgresIndexEnsured ??= (async () => {
      const qualifiedIndex = `"${options.schema}"."${idempotencyKeyIndexName}"`
      const qualifiedTable = `"${options.schema}"."workflow_runs"`
      const [existsRow] = await connection`SELECT to_regclass(${qualifiedIndex}) IS NOT NULL AS "exists"`
      if (isRecord(existsRow) && existsRow.exists) return
      const [roleRow] = await connection`SELECT pg_has_role(relowner, 'USAGE') AS "allowed" FROM pg_class WHERE oid = to_regclass(${qualifiedTable})`
      if (isRecord(roleRow) && roleRow.allowed) {
        await connection`CREATE INDEX IF NOT EXISTS ${connection(idempotencyKeyIndexName)} ON ${connection(options.schema)}.${connection("workflow_runs")} ("namespace_id", "idempotency_key") WHERE "idempotency_key" IS NOT NULL`
      }
    })().catch((error: unknown) => {
      postgresIndexEnsured = undefined
      throw error
    })
    await postgresIndexEnsured
  }

  return {
    async findRunId(name, key) {
      if (options.backend === "sqlite" && isSqliteHandle(connection)) {
        return readRowId(connection.prepare(`SELECT "id" FROM (
          SELECT "id", 0 AS "priority", "created_at" FROM "workflow_runs"
            WHERE "namespace_id" = ? AND "workflow_name" = ? AND "idempotency_key" = ?
          UNION ALL
          SELECT "id", 1 AS "priority", "created_at" FROM "workflow_runs"
            WHERE "namespace_id" = ? AND "id" = ? AND "workflow_name" = ?
        ) ORDER BY "priority", "created_at" ASC, "id" ASC LIMIT 1`)
          .get(options.namespaceId, name, key, options.namespaceId, key, name))
      }
      if (options.backend === "postgres" && isPostgresHandle(connection)) {
        const [row] = await connection`SELECT "id" FROM (
          SELECT "id", 0 AS "priority", "created_at" FROM ${connection(options.schema)}.${connection("workflow_runs")}
            WHERE "namespace_id" = ${options.namespaceId} AND "workflow_name" = ${name} AND "idempotency_key" = ${key}
          UNION ALL
          SELECT "id", 1 AS "priority", "created_at" FROM ${connection(options.schema)}.${connection("workflow_runs")}
            WHERE "namespace_id" = ${options.namespaceId} AND "id" = ${key} AND "workflow_name" = ${name}
        ) AS "matches" ORDER BY "priority", "created_at" ASC, "id" ASC LIMIT 1`
        return readRowId(row)
      }
      return missingConnection()
    },

    async findRuns(id, name) {
      if (name === undefined) await ensureIdempotencyKeyIndex()
      let rows: unknown[]
      if (options.backend === "sqlite" && isSqliteHandle(connection)) {
        const stmt = name === undefined
          ? connection.prepare(`SELECT "id", "workflow_name" AS "workflowName" FROM (
              SELECT "id", "workflow_name", 0 AS "priority", "created_at" FROM "workflow_runs"
                WHERE "namespace_id" = ? AND "id" = ?
              UNION ALL
              SELECT "id", "workflow_name", 1 AS "priority", "created_at" FROM "workflow_runs"
                WHERE "namespace_id" = ? AND "idempotency_key" = ?
            ) ORDER BY "workflow_name", "priority", "created_at", "id"`)
          : connection.prepare(`SELECT "id", "workflow_name" AS "workflowName" FROM (
              SELECT "id", "workflow_name", 0 AS "priority", "created_at" FROM "workflow_runs"
                WHERE "namespace_id" = ? AND "id" = ? AND "workflow_name" = ?
              UNION ALL
              SELECT "id", "workflow_name", 1 AS "priority", "created_at" FROM "workflow_runs"
                WHERE "namespace_id" = ? AND "workflow_name" = ? AND "idempotency_key" = ?
            ) ORDER BY "workflow_name", "priority", "created_at", "id"`)
        if (typeof stmt.all !== "function") return missingConnection()
        rows = name === undefined
          ? stmt.all(options.namespaceId, id, options.namespaceId, id)
          : stmt.all(options.namespaceId, id, name, options.namespaceId, name, id)
      }
      else if (options.backend === "postgres" && isPostgresHandle(connection)) {
        rows = name === undefined
          ? await connection`SELECT "id", "workflow_name" AS "workflowName" FROM (
              SELECT "id", "workflow_name", 0 AS "priority", "created_at" FROM ${connection(options.schema)}.${connection("workflow_runs")}
                WHERE "namespace_id" = ${options.namespaceId} AND "id" = ${id}
              UNION ALL
              SELECT "id", "workflow_name", 1 AS "priority", "created_at" FROM ${connection(options.schema)}.${connection("workflow_runs")}
                WHERE "namespace_id" = ${options.namespaceId} AND "idempotency_key" = ${id}
            ) AS "matches" ORDER BY "workflow_name", "priority", "created_at", "id"`
          : await connection`SELECT "id", "workflow_name" AS "workflowName" FROM (
              SELECT "id", "workflow_name", 0 AS "priority", "created_at" FROM ${connection(options.schema)}.${connection("workflow_runs")}
                WHERE "namespace_id" = ${options.namespaceId} AND "id" = ${id} AND "workflow_name" = ${name}
              UNION ALL
              SELECT "id", "workflow_name", 1 AS "priority", "created_at" FROM ${connection(options.schema)}.${connection("workflow_runs")}
                WHERE "namespace_id" = ${options.namespaceId} AND "workflow_name" = ${name} AND "idempotency_key" = ${id}
            ) AS "matches" ORDER BY "workflow_name", "priority", "created_at", "id"`
      }
      else {
        return missingConnection()
      }
      const matches = new Map<string, StoredRunIdentity>()
      for (const row of rows) {
        const run = readStoredRunIdentity(row)
        if (run && !matches.has(run.workflow)) matches.set(run.workflow, run)
      }
      return [...matches.values()]
    },

    insertSqliteBatch(name, items) {
      if (options.backend !== "sqlite" || !isSqliteHandle(connection) || typeof connection.exec !== "function") return undefined
      const insertStmt = connection.prepare(`INSERT INTO "workflow_runs" (
        "namespace_id", "id", "workflow_name", "version", "status", "idempotency_key",
        "config", "context", "input", "attempts", "parent_step_attempt_namespace_id",
        "parent_step_attempt_id", "available_at", "deadline_at", "created_at", "updated_at"
      ) VALUES (?, ?, ?, NULL, 'pending', ?, '{}', NULL, ?, 0, NULL, NULL, ?, NULL, ?, ?)`)
      if (typeof insertStmt.run !== "function") return undefined

      const uniqueCustomIds = [...new Set(items.filter(item => item.customId).map(item => item.id))]
      const existingByKey = new Map<string, OpenWorkflowBatchRow>()
      const existingById = new Map<string, OpenWorkflowBatchRow>()
      const rows: OpenWorkflowBatchRow[] = []
      let created = false

      connection.exec("BEGIN IMMEDIATE")
      try {
        for (let offset = 0; offset < uniqueCustomIds.length; offset += sqliteParamChunkSize) {
          const chunk = uniqueCustomIds.slice(offset, offset + sqliteParamChunkSize)
          const placeholders = chunk.map(() => "?").join(", ")
          const selectStmt = connection.prepare(`SELECT "id", "namespace_id", "workflow_name", "version", "status", "idempotency_key", "output", "error", "worker_id", "started_at", "finished_at", "created_at", 0 AS "priority"
            FROM "workflow_runs" WHERE "namespace_id" = ? AND "workflow_name" = ? AND "idempotency_key" IN (${placeholders})
            UNION ALL
            SELECT "id", "namespace_id", "workflow_name", "version", "status", "idempotency_key", "output", "error", "worker_id", "started_at", "finished_at", "created_at", 1 AS "priority"
            FROM "workflow_runs" WHERE "namespace_id" = ? AND "workflow_name" = ? AND "id" IN (${placeholders})
            ORDER BY "priority" ASC, "created_at" ASC, "id" ASC`)
          if (typeof selectStmt.all !== "function") {
            connection.exec("ROLLBACK")
            return undefined
          }
          const found = selectStmt.all(options.namespaceId, name, ...chunk, options.namespaceId, name, ...chunk)
          for (const rawRow of found) {
            const parsed = readSqliteBatchRow(rawRow)
            if (!parsed) continue
            if (parsed.idempotencyKey !== null && !existingByKey.has(parsed.idempotencyKey)) existingByKey.set(parsed.idempotencyKey, parsed)
            if (!existingById.has(parsed.id)) existingById.set(parsed.id, parsed)
          }
        }

        for (const item of items) {
          if (item.customId) {
            const existing = existingByKey.get(item.id) ?? existingById.get(item.id)
            if (existing) {
              rows.push(existing)
              continue
            }
          }
          const id = randomUUID()
          const nowDate = new Date()
          const nowIso = nowDate.toISOString()
          const availableIso = item.startAt === undefined ? nowIso : new Date(item.startAt).toISOString()
          const idempotencyKey = item.customId ? item.id : null
          insertStmt.run(options.namespaceId, id, name, idempotencyKey, toSqliteJson(item.rawPayload), availableIso, nowIso, nowIso)
          const row: OpenWorkflowBatchRow = {
            createdAt: nowDate,
            error: null,
            finishedAt: null,
            id,
            idempotencyKey,
            namespaceId: options.namespaceId,
            output: null,
            startedAt: null,
            status: "pending",
            version: null,
            workerId: null,
            workflowName: name,
          }
          if (item.customId) existingByKey.set(item.id, row)
          rows.push(row)
          created = true
        }
        connection.exec("COMMIT")
        return { created, rows }
      }
      catch (error) {
        try {
          connection.exec("ROLLBACK")
        }
        catch {
          // Ignore rollback failure so the original insert error is preserved.
        }
        throw error
      }
    },

    async loadReplayMetadata(runId) {
      let rows: unknown[]
      if (options.backend === "sqlite" && isSqliteHandle(connection)) {
        const stmt = connection.prepare(`SELECT 0 AS "kind", "idempotency_key" AS "id", NULL AS "stepName", NULL AS "status", NULL AS "finishedAt", NULL AS "createdAt", -1 AS "stepIndex"
          FROM "workflow_runs" WHERE "namespace_id" = ? AND "id" = ?
          UNION ALL
          SELECT 1 AS "kind", "id", "step_name" AS "stepName", "status", "finished_at" AS "finishedAt", "created_at" AS "createdAt", COALESCE("step_index", -1) AS "stepIndex"
          FROM "step_attempts"
          WHERE "namespace_id" = ? AND "workflow_run_id" = ?
            AND "step_name" IN (
              SELECT DISTINCT "step_name" FROM "step_attempts"
              WHERE "namespace_id" = ? AND "workflow_run_id" = ? AND "status" = 'failed'
            )
          ORDER BY "kind" ASC, "createdAt" ASC, "stepIndex" ASC, "id" ASC`)
        if (typeof stmt.all !== "function") return undefined
        rows = stmt.all(options.namespaceId, runId, options.namespaceId, runId, options.namespaceId, runId)
      }
      else if (options.backend === "postgres" && isPostgresHandle(connection)) {
        rows = await connection`SELECT 0 AS "kind", "idempotency_key" AS "id", NULL::text AS "stepName", NULL::text AS "status", NULL::timestamptz AS "finishedAt", NULL::timestamptz AS "createdAt", -1 AS "stepIndex"
          FROM ${connection(options.schema)}.${connection("workflow_runs")} WHERE "namespace_id" = ${options.namespaceId} AND "id" = ${runId}
          UNION ALL
          SELECT 1 AS "kind", "id", "step_name" AS "stepName", "status", "finished_at" AS "finishedAt", "created_at" AS "createdAt", COALESCE("step_index", -1) AS "stepIndex"
          FROM ${connection(options.schema)}.${connection("step_attempts")}
          WHERE "namespace_id" = ${options.namespaceId} AND "workflow_run_id" = ${runId}
            AND "step_name" IN (
              SELECT DISTINCT "step_name" FROM ${connection(options.schema)}.${connection("step_attempts")}
              WHERE "namespace_id" = ${options.namespaceId} AND "workflow_run_id" = ${runId} AND "status" = 'failed'
            )
          ORDER BY "kind" ASC, "createdAt" ASC, "stepIndex" ASC, "id" ASC`
      }
      else {
        return undefined
      }

      let idempotencyKey: string | null = null
      const attempts: OpenWorkflowReplayAttempt[] = []
      for (const row of rows) {
        if (!isRecord(row)) continue
        if (Number(row.kind) === 0) {
          idempotencyKey = typeof row.id === "string" ? row.id : null
          continue
        }
        if (typeof row.id === "string" && typeof row.stepName === "string" && typeof row.status === "string") {
          attempts.push({
            finishedAt: toOptionalDate(row.finishedAt),
            id: row.id,
            status: row.status,
            stepName: row.stepName,
          })
        }
      }
      return { attempts, idempotencyKey }
    },

    async retireRunKey(name, runId, key) {
      if (options.backend === "sqlite" && isSqliteHandle(connection)) {
        const stmt = connection.prepare(`UPDATE "workflow_runs" SET "idempotency_key" = ? WHERE "namespace_id" = ? AND "workflow_name" = ? AND "id" = ?`)
        if (typeof stmt.run !== "function") return missingConnection()
        stmt.run(key, options.namespaceId, name, runId)
      }
      else if (options.backend === "postgres" && isPostgresHandle(connection)) {
        await connection`UPDATE ${connection(options.schema)}.${connection("workflow_runs")} SET "idempotency_key" = ${key} WHERE "namespace_id" = ${options.namespaceId} AND "workflow_name" = ${name} AND "id" = ${runId}`
      }
      else {
        missingConnection()
      }
    },
  }
}
