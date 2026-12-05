/*
 * Keeps the events that `sendEvent()` sends before a run waits for them. OpenWorkflow drops a signal that no step
 * waits for, so an event with no waiter goes into `vitehub_workflow_events`, next to `workflow_runs`, through the
 * connection that the backend keeps in `db` (SQLite) or `pg` (Postgres).
 *
 * A wait takes the oldest matching event of its run with one `DELETE ... RETURNING`, so two waits never take the
 * same event. The wait records the result in a memoized step, so a replay returns the same event and takes no second one.
 *
 * Narrow race that stays: a wait checks the inbox and finds it empty. Then `sendEvent()` sends the signal, finds no
 * wait, and stores the event. Then the wait registers. This event stays in the inbox until the next wait of this run,
 * and the current wait does not see it. The second `sendSignal()` of `sendEvent()` closes the other order. It does not
 * close this one, because the wait registers after the second send.
 */
import { invariantError } from "@vite-hub/internal/invariant"

import { isPostgresConnection, isSqliteConnection } from "./openworkflow-slots.ts"
import type { OpenWorkflowSlotStorage, PostgresConnection, SqliteConnection } from "./openworkflow-slots.ts"

const table = "vitehub_workflow_events"

export interface OpenWorkflowEventInbox {
  /** Removes the event that `put()` stored. */
  discard: (run: string, id: string) => Promise<void>
  /** Stores the event JSON of `run`. Returns the ID of the stored event. */
  put: (run: string, type: string, data: string) => Promise<string>
  /** Removes the oldest event of `run` with this type (any type when `type` is `undefined`). Returns its JSON. */
  take: (run: string, type: string | undefined) => Promise<string | null>
}

function readColumn(row: unknown, column: string): unknown {
  return typeof row === "object" && row !== null ? Reflect.get(row, column) : undefined
}

function readData(row: unknown): string | null {
  const data = readColumn(row, "data")
  return typeof data === "string" ? data : null
}

function readId(row: unknown): string {
  return String(readColumn(row, "id"))
}

function createSqliteInbox(db: SqliteConnection, namespaceId: string): OpenWorkflowEventInbox {
  let ready = false
  const prepare = () => {
    if (ready) return
    db.exec(`CREATE TABLE IF NOT EXISTS "${table}" ("id" INTEGER PRIMARY KEY AUTOINCREMENT, "namespace_id" TEXT NOT NULL, "workflow_run_id" TEXT NOT NULL, "type" TEXT NOT NULL, "data" TEXT NOT NULL, "created_at" TEXT NOT NULL)`)
    db.exec(`CREATE INDEX IF NOT EXISTS "${table}_run" ON "${table}" ("namespace_id", "workflow_run_id", "id")`)
    ready = true
  }
  return {
    discard: async (run, id) => {
      prepare()
      db.prepare(`DELETE FROM "${table}" WHERE "namespace_id" = ? AND "workflow_run_id" = ? AND "id" = ?`).run(namespaceId, run, id)
    },
    put: async (run, type, data) => {
      prepare()
      return readId(db.prepare(`INSERT INTO "${table}" ("namespace_id", "workflow_run_id", "type", "data", "created_at") VALUES (?, ?, ?, ?, ?) RETURNING "id"`)
        .get(namespaceId, run, type, data, new Date().toISOString()))
    },
    take: async (run, type) => {
      prepare()
      return readData(db.prepare(`DELETE FROM "${table}" WHERE "id" = (SELECT "id" FROM "${table}" WHERE "namespace_id" = ? AND "workflow_run_id" = ? AND (? IS NULL OR "type" = ?) ORDER BY "id" LIMIT 1) RETURNING "data"`)
        .get(namespaceId, run, type ?? null, type ?? null))
    },
  }
}

function createPostgresInbox(sql: PostgresConnection, namespaceId: string, schema: string): OpenWorkflowEventInbox {
  let ready: Promise<void> | undefined
  const events = () => sql(schema)
  const eventTable = () => sql(table)
  const prepare = () => ready ??= sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`${schema}.${table}`}))`
    await tx`CREATE TABLE IF NOT EXISTS ${events()}.${eventTable()} ("id" BIGSERIAL PRIMARY KEY, "namespace_id" TEXT NOT NULL, "workflow_run_id" TEXT NOT NULL, "type" TEXT NOT NULL, "data" TEXT NOT NULL, "created_at" TIMESTAMPTZ NOT NULL DEFAULT now())`
    await tx`CREATE INDEX IF NOT EXISTS ${sql(`${table}_run`)} ON ${events()}.${eventTable()} ("namespace_id", "workflow_run_id", "id")`
  }).catch((error: unknown) => {
    ready = undefined
    throw error
  })
  return {
    discard: async (run, id) => {
      await prepare()
      await sql`DELETE FROM ${events()}.${eventTable()} WHERE "namespace_id" = ${namespaceId} AND "workflow_run_id" = ${run} AND "id" = ${id}`
    },
    put: async (run, type, data) => {
      await prepare()
      const [row] = await sql`INSERT INTO ${events()}.${eventTable()} ("namespace_id", "workflow_run_id", "type", "data") VALUES (${namespaceId}, ${run}, ${type}, ${data}) RETURNING "id"`
      return readId(row)
    },
    take: async (run, type) => {
      await prepare()
      const [row] = await sql`DELETE FROM ${events()}.${eventTable()} WHERE "id" = (SELECT "id" FROM ${events()}.${eventTable()} WHERE "namespace_id" = ${namespaceId} AND "workflow_run_id" = ${run} AND (${type ?? null}::text IS NULL OR "type" = ${type ?? null}) ORDER BY "id" LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING "data"`
      return readData(row)
    },
  }
}

export function createOpenWorkflowEventInbox(backend: object, storage: OpenWorkflowSlotStorage): OpenWorkflowEventInbox {
  const connection: unknown = Reflect.get(backend, storage.backend === "sqlite" ? "db" : "pg")
  if (storage.backend === "sqlite" && isSqliteConnection(connection)) return createSqliteInbox(connection, storage.namespaceId)
  if (storage.backend === "postgres" && isPostgresConnection(connection)) return createPostgresInbox(connection, storage.namespaceId, storage.schema)
  throw invariantError(`OpenWorkflow backends keep their connection in \`db\` (SQLite) or \`pg\` (Postgres), but the ${storage.backend} backend has no connection that can keep events`)
}
