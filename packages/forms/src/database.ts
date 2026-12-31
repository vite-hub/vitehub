import { isRecord } from "@vite-hub/internal/object"
import { canStageHubEvent, emitCommittedHubEvent, emitHubEvent, hasHubEventListeners, stageHubEvent } from "@vite-hub/runtime/internal/hub-events"
import { and, asc, desc, eq, is, isNotNull, lte, ne, sql } from "drizzle-orm"
import { bigint, index as pgIndex, PgAsyncDatabase, pgTable, text as pgText } from "drizzle-orm/pg-core"
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import * as v from "valibot"

import { formsDiagnostics, isFormsDiagnostic } from "./errors.ts"

import type { AnyRelations } from "drizzle-orm"
import type { PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"
import type {
  FormAnchor,
  FormReservation,
  FormReservationPhase,
  FormsStoreWithReservations,
  FormStatus,
  FormSubmission,
  FormUser,
  ListFormReservationsOptions,
  ListFormSubmissionsOptions,
  ResolveFormReservationOptions,
  ResolveFormReservationResult,
} from "./types.ts"

/**
 * One row for each submission of every form. `data`, `anchor`, and `user` hold JSON, so a change to a form schema
 * needs no migration. Times are milliseconds since the epoch.
 */
export const formSubmissions = sqliteTable("vitehub_form_submissions", {
  id: text("id").primaryKey(),
  form: text("form").notNull(),
  data: text("data").notNull(),
  page: text("page"),
  anchor: text("anchor"),
  user: text("user"),
  status: text("status", { enum: ["open", "done", "spam", "pending"] }).notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, table => [
  index("vitehub_form_submissions_created").on(table.createdAt, table.id),
  index("vitehub_form_submissions_form").on(table.form, table.createdAt, table.id),
  index("vitehub_form_submissions_status").on(table.status, table.createdAt, table.id),
  index("vitehub_form_submissions_form_status").on(table.form, table.status, table.createdAt, table.id),
  index("vitehub_form_submissions_user_id").on(sql`json_extract(user, '$.id')`).where(sql`user IS NOT NULL`),
])

/** The same table for a Postgres Database. Times are `bigint` columns that read as numbers. */
export const formSubmissionsPostgres = pgTable("vitehub_form_submissions", {
  id: pgText("id").primaryKey(),
  form: pgText("form").notNull(),
  data: pgText("data").notNull(),
  page: pgText("page"),
  anchor: pgText("anchor"),
  user: pgText("user"),
  status: pgText("status", { enum: ["open", "done", "spam", "pending"] }).notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, table => [
  pgIndex("vitehub_form_submissions_created").on(table.createdAt, table.id),
  pgIndex("vitehub_form_submissions_form").on(table.form, table.createdAt, table.id),
  pgIndex("vitehub_form_submissions_status").on(table.status, table.createdAt, table.id),
  pgIndex("vitehub_form_submissions_form_status").on(table.form, table.status, table.createdAt, table.id),
  pgIndex("vitehub_form_submissions_user_id").on(sql`(("user")::jsonb ->> 'id')`).where(sql`"user" IS NOT NULL`),
])

/** The tables of Forms, for `defineDatabase({ schema })` or a Database contribution. */
export const formsSchema = { formSubmissions }

/** The tables of Forms for a Postgres Database. */
export const formsPostgresSchema = { formSubmissions: formSubmissionsPostgres }

export { formsTableNames } from "./table-names.ts"

/** The tables of `formsSchema` as SQLite statements that are safe to run on every start. */
export const formsTables: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS `vitehub_form_submissions` (`id` text PRIMARY KEY NOT NULL, `form` text NOT NULL, `data` text NOT NULL, `page` text, `anchor` text, `user` text, `status` text NOT NULL, `created_at` integer NOT NULL, `updated_at` integer NOT NULL)",
  "CREATE INDEX IF NOT EXISTS `vitehub_form_submissions_created` ON `vitehub_form_submissions` (`created_at`,`id`)",
  "CREATE INDEX IF NOT EXISTS `vitehub_form_submissions_form` ON `vitehub_form_submissions` (`form`,`created_at`,`id`)",
  "CREATE INDEX IF NOT EXISTS `vitehub_form_submissions_status` ON `vitehub_form_submissions` (`status`,`created_at`,`id`)",
  "CREATE INDEX IF NOT EXISTS `vitehub_form_submissions_form_status` ON `vitehub_form_submissions` (`form`,`status`,`created_at`,`id`)",
  "CREATE INDEX IF NOT EXISTS `vitehub_form_submissions_user_id` ON `vitehub_form_submissions` (json_extract(`user`, '$.id')) WHERE `user` IS NOT NULL",
]

/** The tables of `formsPostgresSchema` as Postgres statements that are safe to run on every start. */
export const formsPostgresTables: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS \"vitehub_form_submissions\" (\"id\" text PRIMARY KEY NOT NULL, \"form\" text NOT NULL, \"data\" text NOT NULL, \"page\" text, \"anchor\" text, \"user\" text, \"status\" text NOT NULL, \"created_at\" bigint NOT NULL, \"updated_at\" bigint NOT NULL)",
  "CREATE INDEX IF NOT EXISTS \"vitehub_form_submissions_created\" ON \"vitehub_form_submissions\" (\"created_at\",\"id\")",
  "CREATE INDEX IF NOT EXISTS \"vitehub_form_submissions_form\" ON \"vitehub_form_submissions\" (\"form\",\"created_at\",\"id\")",
  "CREATE INDEX IF NOT EXISTS \"vitehub_form_submissions_status\" ON \"vitehub_form_submissions\" (\"status\",\"created_at\",\"id\")",
  "CREATE INDEX IF NOT EXISTS \"vitehub_form_submissions_form_status\" ON \"vitehub_form_submissions\" (\"form\",\"status\",\"created_at\",\"id\")",
  "CREATE INDEX IF NOT EXISTS \"vitehub_form_submissions_user_id\" ON \"vitehub_form_submissions\" (((\"user\")::jsonb ->> 'id')) WHERE \"user\" IS NOT NULL",
]

type FormsSqliteDatabase = SQLiteAsyncDatabase<"async", unknown, AnyRelations>

/** A Drizzle Postgres Database, such as `node-postgres`, `postgres-js`, or PGlite. */
export type FormsPostgresDatabase = PgAsyncDatabase<PgQueryResultHKT, AnyRelations>

/** A Drizzle Database of a ViteHub app: SQLite (libSQL, D1) or Postgres. */
export type FormsDatabase = FormsSqliteDatabase | FormsPostgresDatabase

type Row = typeof formSubmissions.$inferSelect

const formAnchorSchema = v.object({
  exact: v.string(),
  prefix: v.string(),
  selector: v.string(),
  suffix: v.string(),
})

const formUserSchema = v.object({
  email: v.optional(v.string()),
  id: v.string(),
  name: v.optional(v.string()),
})

function parse<T>(value: string | null, schema: v.GenericSchema<unknown, T>): T | null {
  if (value === null) return null
  const raw: unknown = JSON.parse(value)
  return v.parse(schema, raw)
}

function toSubmission(row: Row): FormSubmission | undefined {
  if (row.status === "pending") return undefined
  const data: unknown = JSON.parse(row.data)
  return {
    id: row.id,
    form: row.form,
    data,
    page: row.page,
    anchor: parse<FormAnchor>(row.anchor, formAnchorSchema),
    user: parse<FormUser>(row.user, formUserSchema),
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

interface PendingReservationEnvelope {
  readonly "~reservation": 1
  phase: FormReservationPhase
  revision: string
  data: unknown
}

function encodePending(phase: FormReservationPhase, revision: string, data: unknown): string {
  const envelope: PendingReservationEnvelope = { "~reservation": 1, phase, revision, data }
  return JSON.stringify(envelope)
}

function parsePending(row: Row): { phase: FormReservationPhase, revision: string, hasPayload: boolean, data: unknown } {
  const legacy = { phase: "reserved" as const, revision: `legacy:${row.updatedAt}`, hasPayload: false, data: null }
  let parsed: unknown
  try {
    parsed = JSON.parse(row.data)
  }
  catch {
    return legacy
  }
  if (isRecord(parsed) && parsed["~reservation"] === 1) {
    const { phase, revision } = parsed
    if ((phase === "reserved" || phase === "publishing") && typeof revision === "string" && revision.length > 0) {
      return { phase, revision, hasPayload: Object.hasOwn(parsed, "data"), data: parsed.data }
    }
  }
  return legacy
}

function toReservation(row: Row, now: number): FormReservation {
  const { phase, revision } = parsePending(row)
  return {
    id: row.id,
    form: row.form,
    phase,
    ageMs: Math.max(0, now - row.createdAt),
    revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function toRow(submission: FormSubmission): Row {
  return {
    ...submission,
    data: JSON.stringify(submission.data),
    anchor: submission.anchor ? JSON.stringify(submission.anchor) : null,
    user: submission.user ? JSON.stringify(submission.user) : null,
  }
}

function isMissingTable(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    if (/no such table:?\s*[`"']?vitehub_form_submissions|relation "vitehub_form_submissions" does not exist/i.test(current.message)) return true
  }
  return false
}

async function guarded<T>(action: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  }
  catch (cause) {
    if (isFormsDiagnostic(cause)) throw cause
    if (isMissingTable(cause)) throw formsDiagnostics.FORMS_TABLES_MISSING({ action, cause })
    throw formsDiagnostics.FORMS_R0001({ message: `[vitehub] Forms could not ${action}.`, cause })
  }
}

async function writeWithEvent<Row>(db: FormsSqliteDatabase, submission: { id: string, form: string }, write: (target: FormsSqliteDatabase) => PromiseLike<Row[]>): Promise<Row[]> {
  const event = { form: submission.form, submission: submission.id }
  if (!hasHubEventListeners("forms.submit")) return await write(db)
  const options = { database: db, key: submission.id }
  if (canStageHubEvent("forms.submit", db)) {
    const batch: unknown = Reflect.get(db, "batch")
    if (typeof batch === "function" && !is(db, PgAsyncDatabase)) {
      const { statements } = await stageHubEvent("forms.submit", event, { ...options, ifChanged: true })
      // SAFETY: the first result of a SQLite batch contains the rows of the first statement, write(db).
      const [rows] = await Reflect.apply(batch, db, [[write(db), ...statements]]) as [Row[], ...unknown[]]
      return rows
    }
    if (typeof db.transaction === "function") return await db.transaction(async (tx) => {
      const rows = await write(tx)
      if (rows.length > 0) await emitHubEvent("forms.submit", event, { ...options, transaction: tx })
      return rows
    })
  }
  const rows = await write(db)
  if (rows.length > 0) await emitCommittedHubEvent("forms.submit", event, submission.id)
  return rows
}

/**
 * Submissions in a Drizzle Database, SQLite or Postgres. Pass a function when the Database connects per request, as D1
 * does on Cloudflare.
 */
export function createDrizzleFormsStore(database: FormsDatabase | (() => FormsDatabase)): FormsStoreWithReservations {
  const connect = typeof database === "function" ? database : () => database
  const postgres = () => is(connect(), PgAsyncDatabase)
  // SAFETY: Both tables have the same columns and the same query builder methods, so one store serves both dialects.
  const table = () => (postgres() ? formSubmissionsPostgres : formSubmissions) as typeof formSubmissions
  // SAFETY: The Database of a dialect runs the builder calls of the table of the same dialect.
  const db = () => connect() as FormsSqliteDatabase
  const insertRow = (row: () => Row, announce = false) => guarded("store a submission", async () => {
    const values = row()
    const insert = (target: FormsSqliteDatabase) => target.insert(table()).values(values).onConflictDoNothing().returning({ id: table().id })
    const rows = announce ? await writeWithEvent(db(), values, insert) : await insert(db())
    return rows.length > 0
  })
  return {
    insert: submission => insertRow(() => toRow(submission), true),
    async insertWith(submission, beforeInsert) {
      const { id } = submission
      const reservedData = encodePending("reserved", crypto.randomUUID(), submission.data)
      if (!await insertRow(() => ({ ...toRow(submission), id, status: "pending", data: reservedData }))) return false

      const pending = and(eq(table().id, id), eq(table().status, "pending"), eq(table().data, reservedData))
      const release = () => guarded("release a submission reservation", async () => {
        await db().delete(table()).where(pending)
      })
      let accepted = false
      try {
        accepted = await beforeInsert()
      }
      finally {
        if (!accepted) await release()
      }
      if (!accepted) return false
      try {
        return await guarded("finish storing a submission", async () => {
          const rows = await writeWithEvent(db(), submission, target => target.update(table()).set({ ...toRow(submission), id }).where(pending).returning({ id: table().id }))
          return rows.length > 0
        })
      }
      catch (error) {
        await release().catch(() => undefined)
        throw error
      }
    },
    list: (options: ListFormSubmissionsOptions = {}) => guarded("list submissions", async () => {
      const limit = Math.min(Math.max(options.limit ?? 100, 1), 500)
      const { before } = options
      const submissions = table()
      const where = and(
        ne(submissions.status, "pending"),
        options.form ? eq(submissions.form, options.form) : undefined,
        options.status ? eq(submissions.status, options.status) : undefined,
        before ? sql`(${submissions.createdAt}, ${submissions.id}) < (${before.createdAt}, ${before.id})` : undefined,
      )
      const rows = await db().select().from(submissions).where(where).orderBy(desc(submissions.createdAt), desc(submissions.id)).limit(limit)
      return rows.map(toSubmission).filter(row => row !== undefined)
    }),
    get: id => guarded("read a submission", async () => {
      const [row] = await db().select().from(table()).where(eq(table().id, id)).limit(1)
      return row ? toSubmission(row) : undefined
    }),
    setStatus: (id, status: FormStatus, now) => guarded("change a submission", async () => {
      const [row] = await db().update(table()).set({ status, updatedAt: now }).where(and(eq(table().id, id), ne(table().status, "pending"))).returning()
      return row ? toSubmission(row) : undefined
    }),
    deleteUser: userId => guarded("delete the submissions of a user", async () => {
      await db().delete(table()).where(and(
        isNotNull(table().user),
        postgres() ? sql`((${table().user})::jsonb ->> 'id') = ${userId}` : sql`json_extract(${table().user}, '$.id') = ${userId}`,
      ))
    }),
    reservations: {
      list: (options: ListFormReservationsOptions = {}) => guarded("list submission reservations", async () => {
        const now = options.now ?? Date.now()
        const limit = Math.min(Math.max(options.limit ?? 100, 1), 500)
        const cutoff = options.minAgeMs !== undefined ? now - Math.max(0, options.minAgeMs) : undefined
        const where = and(
          eq(table().status, "pending"),
          options.form ? eq(table().form, options.form) : undefined,
          cutoff !== undefined ? lte(table().createdAt, cutoff) : undefined,
        )
        const rows = await db().select().from(table()).where(where).orderBy(asc(table().createdAt), asc(table().id)).limit(limit)
        return rows.map(row => toReservation(row, now))
      }),
      resolve: (id: string, options: ResolveFormReservationOptions) => guarded("resolve a submission reservation", async (): Promise<ResolveFormReservationResult> => {
        const [row] = await db().select().from(table()).where(and(eq(table().id, id), eq(table().status, "pending"))).limit(1)
        if (!row) return { resolved: false, reason: "not_found" }
        const parsed = parsePending(row)
        if (parsed.revision !== options.expectedRevision) return { resolved: false, reason: "revision_mismatch" }
        const match = and(
          eq(table().id, id),
          eq(table().status, "pending"),
          eq(table().data, row.data),
          eq(table().updatedAt, row.updatedAt),
        )
        const unresolved = async (): Promise<ResolveFormReservationResult> => {
          const [remaining] = await db().select({ id: table().id }).from(table()).where(and(eq(table().id, id), eq(table().status, "pending"))).limit(1)
          return { resolved: false, reason: remaining ? "revision_mismatch" : "not_found" }
        }
        if (options.action === "release") {
          const deleted = await db().delete(table()).where(match).returning({ id: table().id })
          return deleted.length > 0 ? { resolved: true, action: "release", id } : unresolved()
        }
        if (!parsed.hasPayload) return { resolved: false, reason: "payload_missing" }
        const now = options.now ?? Date.now()
        const [updated] = await writeWithEvent(db(), row, target => target.update(table()).set({ status: "open", data: JSON.stringify(parsed.data), updatedAt: now }).where(match).returning())
        const submission = updated ? toSubmission(updated) : undefined
        return submission ? { resolved: true, action: "commit", id, submission } : unresolved()
      }),
    },
  }
}
