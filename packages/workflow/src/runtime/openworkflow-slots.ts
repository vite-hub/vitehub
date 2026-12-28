import { invariantError } from "@vite-hub/internal/invariant"

import type { WorkflowConcurrencySlots } from "../types.ts"

const table = "vitehub_workflow_slots"
const endedStatuses = ["completed", "succeeded", "failed", "canceled"]
const addedColumns = ["lease_until", "released_at"]
/**
 * How long the lease of a running body lasts. OpenWorkflow lets the body of a canceled run go on until its next step, so
 * a canceled run keeps its place while its lease runs. `runInWorkflowPlace` renews the lease while the body runs and
 * clears it when the body stops. The lease ends only when no server renews it, because the server that ran the body
 * stopped.
 */
export const slotLeaseMs: number = 2 * 60_000

export interface SqliteConnection {
  exec: (sql: string) => void
  prepare: (sql: string) => { get: (...values: unknown[]) => unknown, run: (...values: unknown[]) => unknown }
}

interface PostgresTransaction {
  (strings: TemplateStringsArray, ...values: unknown[]): PromiseLike<unknown[]>
  (identifier: string): unknown
}

export interface PostgresConnection extends PostgresTransaction {
  begin: <T>(run: (sql: PostgresTransaction) => Promise<T>) => Promise<T>
}

export type OpenWorkflowSlotStorage =
  | { backend: "sqlite", namespaceId: string, leaseMs?: number }
  | { backend: "postgres", namespaceId: string, schema: string, leaseMs?: number }

export function isSqliteConnection(value: unknown): value is SqliteConnection {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "prepare") === "function" && typeof Reflect.get(value, "exec") === "function"
}

export function isPostgresConnection(value: unknown): value is PostgresConnection {
  return typeof value === "function" && typeof Reflect.get(value, "begin") === "function"
}

function readColumnCount(row: unknown, column: string): number {
  const count: unknown = typeof row === "object" && row !== null ? Reflect.get(row, column) : undefined
  return Number(count ?? 0)
}

function createSqliteSlots(db: SqliteConnection, namespaceId: string, leaseMs: number): (workflow: string, run: string) => WorkflowConcurrencySlots {
  let ready = false
  const immediate = <T>(run: () => T): T => {
    db.exec("BEGIN IMMEDIATE")
    try {
      const value = run()
      db.exec("COMMIT")
      return value
    }
    catch (error) {
      db.exec("ROLLBACK")
      throw error
    }
  }
  const prepare = () => {
    if (ready) return
    immediate(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS "${table}" ("namespace_id" TEXT NOT NULL, "workflow_name" TEXT NOT NULL, "workflow_run_id" TEXT NOT NULL, "acquired_at" TEXT NOT NULL, "lease_until" TEXT, "released_at" TEXT, PRIMARY KEY ("namespace_id", "workflow_name", "workflow_run_id"))`)
      for (const column of addedColumns) {
        if (!db.prepare(`SELECT 1 AS "found" FROM pragma_table_info('${table}') WHERE "name" = ?`).get(column)) db.exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" TEXT`)
      }
    })
    ready = true
  }
  const transaction = <T>(run: () => T): T => {
    prepare()
    return immediate(run)
  }
  const ended = endedStatuses.map(status => `'${status}'`).join(", ")
  return (workflow, run) => ({
    lease: leaseMs,
    acquire: async limit => transaction(() => {
      if (db.prepare(`SELECT 1 AS "held" FROM "${table}" WHERE "namespace_id" = ? AND "workflow_name" = ? AND "workflow_run_id" = ?`).get(namespaceId, workflow, run)) return true
      const counts = db.prepare(`SELECT COALESCE(SUM(CASE WHEN "released_at" IS NULL THEN 1 ELSE 0 END), 0) AS "count", COUNT(*) AS "total" FROM "${table}" WHERE "namespace_id" = ? AND "workflow_name" = ?`).get(namespaceId, workflow)
      const active = readColumnCount(counts, "count")
      const released = readColumnCount(counts, "total") - active
      if (active >= limit || released >= Math.max(limit, 16)) {
        db.prepare(`DELETE FROM "${table}" WHERE "namespace_id" = ? AND "workflow_name" = ? AND NOT EXISTS (SELECT 1 FROM "workflow_runs" WHERE "workflow_runs"."namespace_id" = "${table}"."namespace_id" AND "workflow_runs"."id" = "${table}"."workflow_run_id" AND ("workflow_runs"."status" NOT IN (${ended}) OR ("workflow_runs"."status" = 'canceled' AND "${table}"."lease_until" > ?)))`)
          .run(namespaceId, workflow, new Date().toISOString())
        if (active >= limit && readColumnCount(db.prepare(`SELECT COUNT(*) AS "count" FROM "${table}" WHERE "namespace_id" = ? AND "workflow_name" = ? AND "released_at" IS NULL`).get(namespaceId, workflow), "count") >= limit) return false
      }
      db.prepare(`INSERT INTO "${table}" ("namespace_id", "workflow_name", "workflow_run_id", "acquired_at") VALUES (?, ?, ?, ?)`).run(namespaceId, workflow, run, new Date().toISOString())
      return true
    }),
    release: async () => {
      prepare()
      db.prepare(`UPDATE "${table}" SET "released_at" = ?, "lease_until" = NULL WHERE "namespace_id" = ? AND "workflow_name" = ? AND "workflow_run_id" = ?`).run(new Date().toISOString(), namespaceId, workflow, run)
    },
    enter: async () => {
      prepare()
      return db.prepare(`UPDATE "${table}" SET "lease_until" = ? WHERE "namespace_id" = ? AND "workflow_name" = ? AND "workflow_run_id" = ? RETURNING 1 AS "held"`)
        .get(new Date(Date.now() + leaseMs).toISOString(), namespaceId, workflow, run) !== undefined
    },
    leave: async () => {
      prepare()
      db.prepare(`UPDATE "${table}" SET "lease_until" = NULL WHERE "namespace_id" = ? AND "workflow_name" = ? AND "workflow_run_id" = ?`).run(namespaceId, workflow, run)
    },
  })
}

function createPostgresSlots(sql: PostgresConnection, namespaceId: string, schema: string, leaseMs: number): (workflow: string, run: string) => WorkflowConcurrencySlots {
  const lease = `${leaseMs} milliseconds`
  let ready: Promise<void> | undefined
  const slots = () => sql(schema)
  const runs = () => sql("workflow_runs")
  const slotTable = () => sql(table)
  const prepare = () => ready ??= sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`${schema}.${table}`}))`
    await tx`CREATE TABLE IF NOT EXISTS ${slots()}.${slotTable()} ("namespace_id" TEXT NOT NULL, "workflow_name" TEXT NOT NULL, "workflow_run_id" TEXT NOT NULL, "acquired_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "lease_until" TIMESTAMPTZ, "released_at" TIMESTAMPTZ, PRIMARY KEY ("namespace_id", "workflow_name", "workflow_run_id"))`
    const found = await tx`SELECT "column_name" FROM information_schema.columns WHERE "table_schema" = ${schema} AND "table_name" = ${table}`
    const columns = new Set(found.map(row => typeof row === "object" && row !== null ? Reflect.get(row, "column_name") : undefined))
    for (const column of addedColumns.filter(column => !columns.has(column))) await tx`ALTER TABLE ${slots()}.${slotTable()} ADD COLUMN IF NOT EXISTS ${sql(column)} TIMESTAMPTZ`
  }).catch((error: unknown) => {
    ready = undefined
    throw error
  })
  return (workflow, run) => ({
    lease: leaseMs,
    acquire: async (limit) => {
      await prepare()
      return await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${`${schema}.${table}:${namespaceId}:${workflow}`}))`
        const [held] = await tx`SELECT 1 AS "held" FROM ${slots()}.${slotTable()} WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow} AND "workflow_run_id" = ${run}`
        if (held) return true
        const [counts] = await tx`SELECT COALESCE(SUM(CASE WHEN "released_at" IS NULL THEN 1 ELSE 0 END), 0) AS "count", COUNT(*) AS "total" FROM ${slots()}.${slotTable()} WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow}`
        const active = readColumnCount(counts, "count")
        const released = readColumnCount(counts, "total") - active
        if (active >= limit || released >= Math.max(limit, 16)) {
          await tx`DELETE FROM ${slots()}.${slotTable()} AS "slot" WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow} AND NOT EXISTS (SELECT 1 FROM ${slots()}.${runs()} AS "run" WHERE "run"."namespace_id" = "slot"."namespace_id" AND "run"."id"::text = "slot"."workflow_run_id" AND ("run"."status"::text <> ALL(${endedStatuses}::text[]) OR ("run"."status"::text = 'canceled' AND "slot"."lease_until" > now())))`
          if (active >= limit) {
            const [row] = await tx`SELECT COUNT(*) AS "count" FROM ${slots()}.${slotTable()} WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow} AND "released_at" IS NULL`
            if (readColumnCount(row, "count") >= limit) return false
          }
        }
        await tx`INSERT INTO ${slots()}.${slotTable()} ("namespace_id", "workflow_name", "workflow_run_id") VALUES (${namespaceId}, ${workflow}, ${run})`
        return true
      })
    },
    release: async () => {
      await prepare()
      await sql`UPDATE ${slots()}.${slotTable()} SET "released_at" = now(), "lease_until" = NULL WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow} AND "workflow_run_id" = ${run}`
    },
    enter: async () => {
      await prepare()
      const rows = await sql`UPDATE ${slots()}.${slotTable()} SET "lease_until" = now() + ${lease}::interval WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow} AND "workflow_run_id" = ${run} RETURNING 1 AS "held"`
      return rows.length > 0
    },
    leave: async () => {
      await prepare()
      await sql`UPDATE ${slots()}.${slotTable()} SET "lease_until" = NULL WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow} AND "workflow_run_id" = ${run}`
    },
  })
}

/**
 * Keeps the places of the Workflows that set `concurrency` in the OpenWorkflow database, next to `workflow_runs`, through
 * the connection that the backend keeps in `db` (SQLite) or `pg` (Postgres). A place belongs to a run id. Each count first
 * drops the places of runs that ended or no longer exist, so a run that failed without `release()` frees its place. A
 * canceled run keeps its place while the lease in `lease_until` runs, because only then can its body still run. `enter()`
 * sets and renews the lease, and `leave()` clears it. `release()` marks the place released instead of deleting it: the
 * count skips it, and `enter()` still finds it, so a run that replays after its release step does not ask for a place
 * again. The place goes when the run ends. `prepare()` adds the columns that a table from an older version lacks, and
 * skips `ALTER TABLE` when they exist, because it locks the table.
 *
 * SQLite is synchronous, so no other code of this process runs inside a transaction, and `BEGIN IMMEDIATE` keeps out the
 * other processes that share the file. Postgres takes an advisory lock per Workflow, and one more around `CREATE TABLE`,
 * because two servers that create the table at the same time can both fail on its type name.
 */
export function createOpenWorkflowSlots(backend: object, storage: OpenWorkflowSlotStorage): (workflow: string, run: string) => WorkflowConcurrencySlots {
  const connection: unknown = Reflect.get(backend, storage.backend === "sqlite" ? "db" : "pg")
  if (storage.backend === "sqlite" && isSqliteConnection(connection)) return createSqliteSlots(connection, storage.namespaceId, storage.leaseMs ?? slotLeaseMs)
  if (storage.backend === "postgres" && isPostgresConnection(connection)) return createPostgresSlots(connection, storage.namespaceId, storage.schema, storage.leaseMs ?? slotLeaseMs)
  throw invariantError(`OpenWorkflow backends keep their connection in \`db\` (SQLite) or \`pg\` (Postgres), but the ${storage.backend} backend has no connection that can count Workflow runs`)
}
