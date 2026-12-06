import { invariantError } from "@vite-hub/internal/invariant"

import type { WorkflowConcurrencySlots } from "../types.ts"

const table = "vitehub_workflow_slots"
const endedStatuses = ["completed", "succeeded", "failed", "canceled"]
/**
 * How long a canceled run keeps its place while its code runs. OpenWorkflow lets the body of a canceled run go on until
 * its next step. `runInWorkflowPlace` sets `running_since` while the body runs and clears it when the body stops, so a
 * canceled run that sleeps or waits frees its place at once. The hold frees the place when the server stopped before
 * it cleared the mark.
 */
export const canceledRunHoldMs = 5 * 60_000

interface SqliteConnection {
  exec: (sql: string) => void
  prepare: (sql: string) => { get: (...values: unknown[]) => unknown, run: (...values: unknown[]) => unknown }
}

interface PostgresTransaction {
  (strings: TemplateStringsArray, ...values: unknown[]): PromiseLike<unknown[]>
  (identifier: string): unknown
}

interface PostgresConnection extends PostgresTransaction {
  begin: <T>(run: (sql: PostgresTransaction) => Promise<T>) => Promise<T>
}

export type OpenWorkflowSlotStorage =
  | { backend: "sqlite", namespaceId: string }
  | { backend: "postgres", namespaceId: string, schema: string }

function isSqliteConnection(value: unknown): value is SqliteConnection {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "prepare") === "function" && typeof Reflect.get(value, "exec") === "function"
}

function isPostgresConnection(value: unknown): value is PostgresConnection {
  return typeof value === "function" && typeof Reflect.get(value, "begin") === "function"
}

function readCount(row: unknown): number {
  const count: unknown = typeof row === "object" && row !== null ? Reflect.get(row, "count") : undefined
  return Number(count ?? 0)
}

function createSqliteSlots(db: SqliteConnection, namespaceId: string): (workflow: string, run: string) => WorkflowConcurrencySlots {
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
      db.exec(`CREATE TABLE IF NOT EXISTS "${table}" ("namespace_id" TEXT NOT NULL, "workflow_name" TEXT NOT NULL, "workflow_run_id" TEXT NOT NULL, "acquired_at" TEXT NOT NULL, "running_since" TEXT, PRIMARY KEY ("namespace_id", "workflow_name", "workflow_run_id"))`)
      if (!db.prepare(`SELECT 1 AS "found" FROM pragma_table_info('${table}') WHERE "name" = 'running_since'`).get()) db.exec(`ALTER TABLE "${table}" ADD COLUMN "running_since" TEXT`)
    })
    ready = true
  }
  const transaction = <T>(run: () => T): T => {
    prepare()
    return immediate(run)
  }
  const ended = endedStatuses.map(status => `'${status}'`).join(", ")
  return (workflow, run) => ({
    acquire: async limit => transaction(() => {
      db.prepare(`DELETE FROM "${table}" WHERE "namespace_id" = ? AND "workflow_name" = ? AND NOT EXISTS (SELECT 1 FROM "workflow_runs" WHERE "workflow_runs"."namespace_id" = "${table}"."namespace_id" AND "workflow_runs"."id" = "${table}"."workflow_run_id" AND ("workflow_runs"."status" NOT IN (${ended}) OR ("workflow_runs"."status" = 'canceled' AND "${table}"."running_since" IS NOT NULL AND "workflow_runs"."finished_at" > ?)))`)
        .run(namespaceId, workflow, new Date(Date.now() - canceledRunHoldMs).toISOString())
      if (db.prepare(`SELECT 1 AS "held" FROM "${table}" WHERE "namespace_id" = ? AND "workflow_name" = ? AND "workflow_run_id" = ?`).get(namespaceId, workflow, run)) return true
      if (readCount(db.prepare(`SELECT COUNT(*) AS "count" FROM "${table}" WHERE "namespace_id" = ? AND "workflow_name" = ?`).get(namespaceId, workflow)) >= limit) return false
      db.prepare(`INSERT INTO "${table}" ("namespace_id", "workflow_name", "workflow_run_id", "acquired_at") VALUES (?, ?, ?, ?)`).run(namespaceId, workflow, run, new Date().toISOString())
      return true
    }),
    release: async () => {
      prepare()
      db.prepare(`DELETE FROM "${table}" WHERE "namespace_id" = ? AND "workflow_name" = ? AND "workflow_run_id" = ?`).run(namespaceId, workflow, run)
    },
    enter: async () => {
      prepare()
      return db.prepare(`UPDATE "${table}" SET "running_since" = ? WHERE "namespace_id" = ? AND "workflow_name" = ? AND "workflow_run_id" = ? RETURNING 1 AS "held"`)
        .get(new Date().toISOString(), namespaceId, workflow, run) !== undefined
    },
    leave: async () => {
      prepare()
      db.prepare(`UPDATE "${table}" SET "running_since" = NULL WHERE "namespace_id" = ? AND "workflow_name" = ? AND "workflow_run_id" = ?`).run(namespaceId, workflow, run)
    },
  })
}

function createPostgresSlots(sql: PostgresConnection, namespaceId: string, schema: string): (workflow: string, run: string) => WorkflowConcurrencySlots {
  let ready: Promise<void> | undefined
  const slots = () => sql(schema)
  const runs = () => sql("workflow_runs")
  const slotTable = () => sql(table)
  const prepare = () => ready ??= sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`${schema}.${table}`}))`
    await tx`CREATE TABLE IF NOT EXISTS ${slots()}.${slotTable()} ("namespace_id" TEXT NOT NULL, "workflow_name" TEXT NOT NULL, "workflow_run_id" TEXT NOT NULL, "acquired_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "running_since" TIMESTAMPTZ, PRIMARY KEY ("namespace_id", "workflow_name", "workflow_run_id"))`
    await tx`ALTER TABLE ${slots()}.${slotTable()} ADD COLUMN IF NOT EXISTS "running_since" TIMESTAMPTZ`
  }).catch((error: unknown) => {
    ready = undefined
    throw error
  })
  return (workflow, run) => ({
    acquire: async (limit) => {
      await prepare()
      return await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${`${schema}.${table}:${namespaceId}:${workflow}`}))`
        await tx`DELETE FROM ${slots()}.${slotTable()} AS "slot" WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow} AND NOT EXISTS (SELECT 1 FROM ${slots()}.${runs()} AS "run" WHERE "run"."namespace_id" = "slot"."namespace_id" AND "run"."id"::text = "slot"."workflow_run_id" AND ("run"."status"::text <> ALL(${endedStatuses}::text[]) OR ("run"."status"::text = 'canceled' AND "slot"."running_since" IS NOT NULL AND "run"."finished_at" > now() - ${`${canceledRunHoldMs} milliseconds`}::interval)))`
        const [held] = await tx`SELECT 1 AS "held" FROM ${slots()}.${slotTable()} WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow} AND "workflow_run_id" = ${run}`
        if (held) return true
        const [row] = await tx`SELECT COUNT(*) AS "count" FROM ${slots()}.${slotTable()} WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow}`
        if (readCount(row) >= limit) return false
        await tx`INSERT INTO ${slots()}.${slotTable()} ("namespace_id", "workflow_name", "workflow_run_id") VALUES (${namespaceId}, ${workflow}, ${run})`
        return true
      })
    },
    release: async () => {
      await prepare()
      await sql`DELETE FROM ${slots()}.${slotTable()} WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow} AND "workflow_run_id" = ${run}`
    },
    enter: async () => {
      await prepare()
      const rows = await sql`UPDATE ${slots()}.${slotTable()} SET "running_since" = now() WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow} AND "workflow_run_id" = ${run} RETURNING 1 AS "held"`
      return rows.length > 0
    },
    leave: async () => {
      await prepare()
      await sql`UPDATE ${slots()}.${slotTable()} SET "running_since" = NULL WHERE "namespace_id" = ${namespaceId} AND "workflow_name" = ${workflow} AND "workflow_run_id" = ${run}`
    },
  })
}

/**
 * Keeps the places of the Workflows that set `concurrency` in the OpenWorkflow database, next to `workflow_runs`, through
 * the connection that the backend keeps in `db` (SQLite) or `pg` (Postgres). A place belongs to a run id. Each count first
 * drops the places of runs that ended or no longer exist, so a run that failed without `release()` frees its place. A
 * canceled run keeps its place only while `enter()` marks it in `running_since`, for at most `canceledRunHoldMs`,
 * because only then can its body still run. `prepare()` adds `running_since` to a table from an older version.
 *
 * SQLite is synchronous, so no other code of this process runs inside a transaction, and `BEGIN IMMEDIATE` keeps out the
 * other processes that share the file. Postgres takes an advisory lock per Workflow, and one more around `CREATE TABLE`,
 * because two servers that create the table at the same time can both fail on its type name.
 */
export function createOpenWorkflowSlots(backend: object, storage: OpenWorkflowSlotStorage): (workflow: string, run: string) => WorkflowConcurrencySlots {
  const connection: unknown = Reflect.get(backend, storage.backend === "sqlite" ? "db" : "pg")
  if (storage.backend === "sqlite" && isSqliteConnection(connection)) return createSqliteSlots(connection, storage.namespaceId)
  if (storage.backend === "postgres" && isPostgresConnection(connection)) return createPostgresSlots(connection, storage.namespaceId, storage.schema)
  throw invariantError(`OpenWorkflow backends keep their connection in \`db\` (SQLite) or \`pg\` (Postgres), but the ${storage.backend} backend has no connection that can count Workflow runs`)
}
