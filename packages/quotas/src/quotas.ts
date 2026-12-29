/**
 * The Quotas engine on one Drizzle Database, SQLite (libSQL, D1) or Postgres.
 *
 * - A reserve is atomic. On SQLite it is one `INSERT ... SELECT ... WHERE used + n <= limit` in a batch that first
 *   frees the keys of the expired holds of the subject and deletes the holds that expired more than 24 hours ago. On
 *   Postgres it opens its own READ COMMITTED transaction that takes an advisory lock on the subject, and never joins a
 *   transaction of the caller.
 * - A count also deletes the older windows of the same subject and meter, so each counter keeps one row. A late commit
 *   into an old window deletes only the windows before it.
 * - A commit adds literal amounts to the counter rows and deletes the hold. It counts only while the hold row exists,
 *   so a second run of the same statements or a commit after the user was deleted counts nothing. An expired hold no
 *   longer counts as pending, but its row stays until a reserve of the same subject deletes the holds that expired at
 *   least 24 hours ago, so a late commit counts once while the row exists. The commit first updates the hold row, so
 *   on Postgres a batch and a commit of one hold at the same time wait for each other.
 * - A `when` condition becomes an insert that the `vitehub_quota_holds_when` CHECK refuses, so the whole batch rolls
 *   back. The same batch deletes the inserted row when the condition is true.
 * - A stock meter counts only in pending holds. After the commit, the rows of the app are the truth. A `per` meter counts
 *   only the pending holds that were created in its current window, because their commit counts in that window.
 */
import { is, sql } from "drizzle-orm"
import { DrizzleD1Database } from "drizzle-orm/d1"
import { PgAsyncDatabase } from "drizzle-orm/pg-core"

import { quotasErrors, quotasExceeded, quotasFailed, quotasInvalid } from "./errors.ts"
import { windowEnd, windowOf, windowStart } from "./windows.ts"

import type { AnyRelations, SQL } from "drizzle-orm"
import type { BatchItem } from "drizzle-orm/batch"
import type { PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"
import type { Result, ResultError } from "@vite-hub/runtime"
import type { QuotaHold, QuotaMeter, QuotaPeriod, Quotas, QuotasDefinition, QuotaState, QuotaStatement } from "./types.ts"

interface SqliteBatch {
  batch(statements: readonly BatchItem<"sqlite">[]): Promise<readonly unknown[]>
}

/** A Drizzle Database of a ViteHub app: SQLite with `batch()` (libSQL, D1) or Postgres. */
export type QuotasDatabase = (SQLiteAsyncDatabase<"async", unknown, AnyRelations> & SqliteBatch) | PgAsyncDatabase<PgQueryResultHKT, AnyRelations>

export interface CreateQuotasOptions {
  /** The Database. Pass a function when the Database connects per request, as D1 does on Cloudflare. */
  db: QuotasDatabase | (() => QuotasDatabase)
  /** `afterBatchCommit` of `vite-hub/database`: a hold in a committed `db.batch()` then needs no release query. */
  afterBatchCommit?: <T extends object>(statement: T, hook: () => unknown) => T
}

/** How long a hold that nobody settles keeps its amounts. */
export const quotaHoldTtlMs = 15 * 60 * 1000

const expiredHoldKeepMs = 24 * 60 * 60 * 1000

type Rows = Record<string, unknown>[]
type Amounts = Record<string, number>

function rowsOf(result: unknown): Rows {
  const rows: unknown = Array.isArray(result) ? result : Reflect.get(Object(result), "rows")
  // SAFETY: SQLite `all()` and Postgres `execute()` return an array of row objects, or an object with `rows`.
  return Array.isArray(rows) ? rows as Rows : []
}

function errorText(error: unknown): string {
  const parts: string[] = []
  for (let current = error, depth = 0; current instanceof Error && depth < 6; current = current.cause, depth++) parts.push(current.message)
  return parts.join("\n")
}

/** The `QUOTAS_ABORTED` error when `error` comes from a false `when` condition. */
export function abortedBy(error: unknown): ResultError<"QUOTAS_ABORTED"> | undefined {
  return /vitehub_quota_holds_when/.test(errorText(error)) ? quotasErrors.QUOTAS_ABORTED({ cause: error }) : undefined
}

function periodOf(meter: QuotaMeter | undefined): QuotaPeriod | undefined {
  return meter && "per" in meter ? meter.per : undefined
}

export function createQuotas(definition: QuotasDefinition, options: CreateQuotasOptions): Quotas {
  const database = options.db
  const connect = typeof database === "function" ? database : () => database
  const meters: Record<string, QuotaMeter> = definition.meters

  function meterFor(name: string) {
    return Object.hasOwn(meters, name) ? meters[name] : undefined
  }

  function adapter(db: QuotasDatabase = connect()) {
    if (is(db, PgAsyncDatabase)) {
      const pg = db
      return {
        postgres: true,
        rows: async (query: SQL) => rowsOf(await pg.execute(query)),
        statement: (query: SQL): BatchItem => pg.execute(query),
        run: async (queries: readonly SQL[]) => {
          await pg.transaction(async (tx) => {
            for (const query of queries) await tx.execute(query)
          })
        },
        reserve: async (subject: string, queries: readonly SQL[]) => await pg.transaction(async (tx) => {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`vitehub_quotas:${subject}`}, 0))`)
          let rows: Rows = []
          for (const query of queries) rows = rowsOf(await tx.execute(query))
          return rows
        }, { isolationLevel: "read committed" }),
      }
    }
    const lite = db
    return {
      postgres: false,
      rows: async (query: SQL) => rowsOf(await lite.all(query)),
      statement: (query: SQL): BatchItem => lite.run(query),
      run: async (queries: readonly SQL[]) => {
        if (queries.length) await lite.batch(queries.map(query => lite.run(query)))
      },
      reserve: async (_subject: string, queries: readonly SQL[]) => rowsOf((await lite.batch(queries.map((query, index) => index === queries.length - 1 ? lite.all(query) : lite.run(query)))).at(-1)),
    }
  }

  async function attempt<T>(action: string, run: () => Promise<T>): Promise<Result<T>> {
    try {
      return [undefined, await run()]
    }
    catch (error) {
      return [quotasFailed(action, error), undefined]
    }
  }

  /**
   * A copy of valid amounts, so a change of the caller's object after the call changes nothing. The copy has the meter
   * names in sorted order, so two Postgres transactions lock the same counter rows in the same order and cannot deadlock.
   */
  function check(amounts: unknown, allowed: (meter: string) => string | undefined): Result<Amounts> {
    if (!amounts || typeof amounts !== "object") return [quotasInvalid("The amounts must be an object, such as `{ publishes: 1 }`."), undefined]
    const copy: Amounts = {}
    for (const [name, amount] of Object.entries(amounts).sort(([left], [right]) => left < right ? -1 : 1)) {
      const issue = allowed(name)
      if (issue) return [quotasInvalid(issue), undefined]
      if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0) return [quotasInvalid(`The amount of \`${name}\` is ${JSON.stringify(amount)}. Use a whole number of 0 or more.`), undefined]
      copy[name] = amount
    }
    return [undefined, copy]
  }

  function checkSubject(subject: unknown): ResultError | undefined {
    if (typeof subject === "string" && subject !== "") return undefined
    return quotasInvalid(`The subject is ${subject === "" ? "an empty string" : typeof subject}. Pass the id of the user or team, such as \`user.id\`, so that each subject has its own counters.`)
  }

  const defined = (name: string) => Object.hasOwn(meters, name) ? undefined : `No meter is named \`${name}\`.`

  async function planOf(subject: string): Promise<Result<{ plan: string, limits: Readonly<Record<string, number | null>> }>> {
    let plan: string
    try {
      plan = await definition.plan(subject)
    }
    catch (cause) {
      return [quotasErrors.QUOTAS_PLAN_FAILED({ cause }), undefined]
    }
    const limits = Object.hasOwn(definition.plans, plan) ? definition.plans[plan] : undefined
    if (!limits) return [quotasErrors.QUOTAS_PLAN_UNKNOWN({ plan: String(plan) }), undefined]
    return [undefined, { plan, limits }]
  }

  function pending(postgres: boolean, subject: string, meter: string, now: number): SQL {
    const amount = postgres ? sql`(amounts::jsonb ->> ${meter})::bigint` : sql`json_extract(amounts, ${`$.${meter}`})`
    const period = periodOf(meterFor(meter))
    const window = period ? sql` AND created_at >= ${windowStart(period, now)}` : sql``
    return sql`(SELECT coalesce(sum(${amount}), 0) FROM vitehub_quota_holds WHERE subject = ${subject} AND expires_at > ${now}${window})`
  }

  function used(postgres: boolean, subject: string, name: string, now: number): SQL {
    const meter = meterFor(name)!
    const base = "per" in meter
      ? sql`(SELECT coalesce(sum(used), 0) FROM vitehub_quota_usage WHERE subject = ${subject} AND meter = ${name} AND "window" = ${windowOf(meter.per, now)})`
      : sql`(${meter.current(subject)})`
    return sql`(${base} + ${pending(postgres, subject, name, now)})`
  }

  async function readUsed(subject: string, names: readonly string[], now: number): Promise<Record<string, number>> {
    if (!names.length) return {}
    const db = adapter()
    const columns = sql.join(names.map((name, index) => sql`${used(db.postgres, subject, name, now)} AS ${sql.raw(`"m${index}"`)}`), sql`, `)
    const [row] = await db.rows(sql`SELECT ${columns}`)
    return Object.fromEntries(names.map((name, index) => [name, Number(row?.[`m${index}`] ?? 0)]))
  }

  /** With `hold`, the count needs the row of that hold. */
  function countQueries(subject: string, amounts: Amounts, time: number, hold?: string): SQL[] {
    return Object.entries(amounts).flatMap(([name, amount]) => {
      const period = periodOf(meterFor(name))
      if (!period || amount === 0) return []
      const window = windowOf(period, time)
      const values = hold === undefined
        ? sql`VALUES (${subject}, ${name}, ${window}, ${amount})`
        : sql`SELECT ${subject}, ${name}, ${window}, ${amount} WHERE EXISTS (SELECT 1 FROM vitehub_quota_holds WHERE id = ${hold})`
      return [
        sql`INSERT INTO vitehub_quota_usage (subject, meter, "window", used) ${values} ON CONFLICT (subject, meter, "window") DO UPDATE SET used = vitehub_quota_usage.used + excluded.used`,
        sql`DELETE FROM vitehub_quota_usage WHERE subject = ${subject} AND meter = ${name} AND "window" < ${window}`,
      ]
    })
  }

  function exceeded(name: string, value: number, limit: number, requested: number, now: number) {
    const period = periodOf(meterFor(name))
    const resetAt = period ? windowEnd(period, now) : null
    return quotasExceeded({ meter: name, used: value, limit, requested, resetAt, ...(resetAt ? { retryAfter: Math.max(1, Math.ceil((resetAt.getTime() - now) / 1000)) } : {}) })
  }

  function createHold(subject: string, amounts: Readonly<Amounts>, id: string, createdAt: number): QuotaHold {
    let state: "pending" | "committing" | "committed" | "released" = "pending"
    const expiresAt = createdAt + quotaHoldTtlMs
    const remove = sql`DELETE FROM vitehub_quota_holds WHERE id IN (${id}, ${`${id}:when`})`
    const queries = (postgres: boolean, counted: Amounts, when?: SQL) => [
      ...when ? [sql`INSERT INTO vitehub_quota_holds (id, subject, key, amounts, created_at, expires_at) VALUES (${`${id}:when`}, ${subject}, NULL, '{}', ${createdAt}, CASE WHEN (${when}) THEN 0 ELSE -1 END)`] : [],
      ...postgres ? [sql`UPDATE vitehub_quota_holds SET expires_at = expires_at WHERE id = ${id}`] : [],
      ...countQueries(subject, counted, createdAt, id),
      remove,
    ]
    const release = async () => {
      if (state !== "pending") return
      state = "released"
      await adapter().run([remove])
    }
    return {
      id,
      subject,
      amounts,
      createdAt,
      expiresAt,
      statements(statementOptions = {}) {
        if (state !== "pending") throw quotasErrors.QUOTAS_HOLD_SETTLED({ id })
        const { transaction, when } = statementOptions
        // SAFETY: a transaction of the app's Drizzle Database has the same query builders as the Database.
        const db = adapter(transaction as QuotasDatabase | undefined)
        const statements = queries(db.postgres, amounts, when).map(query => db.statement(query))
        if (!transaction && options.afterBatchCommit) options.afterBatchCommit(statements.at(-1)!, () => { state = "committed" })
        // SAFETY: the generated `.vitehub/quotas.d.ts` sets `QuotasDialect` to the dialect of the app's Database, which built them.
        return statements as QuotaStatement[]
      },
      async commit(actual) {
        if (state !== "pending") return [quotasErrors.QUOTAS_HOLD_SETTLED({ id }), undefined]
        const [issue, counted] = actual === undefined ? [undefined, {}] : check(actual, name => Object.hasOwn(amounts, name) ? undefined : `\`actual\` has \`${name}\`, but the hold did not reserve it.`)
        if (issue) return [issue, undefined]
        state = "committing"
        const result = await attempt("commit a hold", async () => {
          const db = adapter()
          await db.run(queries(db.postgres, { ...amounts, ...counted }))
        })
        state = result[0] ? "pending" : "committed"
        return result
      },
      release,
      async [Symbol.asyncDispose]() {
        try {
          await release()
        }
        catch (error) {
          console.error("[vitehub] Quotas could not release a hold. It stops counting after 15 minutes.", error)
        }
      },
    }
  }

  return {
    async reserve(subject, input, reserveOptions = {}) {
      const [issue, amounts] = check(input, defined)
      if (issue) return [issue, undefined]
      const subjectIssue = checkSubject(subject)
      if (subjectIssue) return [subjectIssue, undefined]
      const { key } = reserveOptions
      const [planError, planned] = await planOf(subject)
      if (planError) return [planError, undefined]
      const { limits } = planned
      for (let round = 0; round < 2; round++) {
        const now = Date.now()
        const id = crypto.randomUUID()
        let rows: Rows
        try {
          const db = adapter()
          const limited = Object.entries(amounts).filter(([name, amount]) => amount > 0 && limits[name] !== null)
          const condition = limited.length ? sql.join(limited.map(([name, amount]) => sql`${used(db.postgres, subject, name, now)} + ${amount} <= ${limits[name]}`), sql` AND `) : sql`1 = 1`
          rows = await db.reserve(subject, [
            sql`DELETE FROM vitehub_quota_holds WHERE subject = ${subject} AND expires_at <= ${now - expiredHoldKeepMs}`,
            sql`UPDATE vitehub_quota_holds SET key = NULL WHERE subject = ${subject} AND key IS NOT NULL AND expires_at <= ${now}`,
            sql`INSERT INTO vitehub_quota_holds (id, subject, key, amounts, created_at, expires_at) SELECT ${id}, ${subject}, ${key ?? null}, ${JSON.stringify(amounts)}, ${now}, ${now + quotaHoldTtlMs} WHERE ${condition} RETURNING id`,
          ])
          if (!rows.length && key !== undefined) {
            const [existing] = await db.rows(sql`SELECT id FROM vitehub_quota_holds WHERE subject = ${subject} AND key = ${key} AND expires_at > ${now}`)
            if (existing) return [quotasErrors.QUOTAS_BUSY({ key }), undefined]
          }
        }
        catch (error) {
          if (key !== undefined && /vitehub_quota_holds_key|vitehub_quota_holds\.key/.test(errorText(error))) return [quotasErrors.QUOTAS_BUSY({ key }), undefined]
          return [quotasFailed("reserve", error), undefined]
        }
        if (rows.length) return [undefined, createHold(subject, Object.freeze(amounts), id, now)]
        const names = Object.keys(amounts).filter(name => (amounts[name] ?? 0) > 0 && limits[name] !== null)
        const [error, values] = await attempt("read the usage", () => readUsed(subject, names, now))
        if (error) return [error, undefined]
        const over = names.find(name => values[name]! + amounts[name]! > limits[name]!)
        if (over) return [exceeded(over, values[over]!, limits[over]!, amounts[over]!, now), undefined]
      }
      return [quotasFailed("reserve", new Error("The usage changed during the reserve.")), undefined]
    },
    async record(subject, input) {
      const [issue, amounts] = check(input, name => defined(name) ?? (periodOf(meterFor(name)) ? undefined : `\`${name}\` is a stock meter. The rows of the app hold its value, so \`record()\` cannot count it.`))
      if (issue) return [issue, undefined]
      const subjectIssue = checkSubject(subject)
      if (subjectIssue) return [subjectIssue, undefined]
      return await attempt("record usage", () => adapter().run(countQueries(subject, amounts, Date.now())))
    },
    async read(subject) {
      const subjectIssue = checkSubject(subject)
      if (subjectIssue) return [subjectIssue, undefined]
      const [planError, planned] = await planOf(subject)
      if (planError) return [planError, undefined]
      const { plan, limits } = planned
      return await attempt("read the usage", async (): Promise<QuotaState> => {
        const now = Date.now()
        const values = await readUsed(subject, Object.keys(meters), now)
        return {
          plan,
          meters: Object.fromEntries(Object.keys(meters).map((name) => {
            const limit = limits[name] ?? null
            const value = values[name] ?? 0
            const period = periodOf(meterFor(name))
            return [name, { used: value, limit, remaining: limit === null ? null : Math.max(0, limit - value), resetAt: period ? windowEnd(period, now) : null }]
          })),
        }
      })
    },
    async list(listOptions = {}) {
      const names = listOptions.meter === undefined ? Object.keys(meters).filter(name => periodOf(meterFor(name))) : [listOptions.meter]
      const issue = names.map(name => defined(name) ?? (periodOf(meterFor(name)) ? undefined : `\`${name}\` is a stock meter.`)).find(Boolean)
      if (issue) return [quotasInvalid(issue), undefined]
      const limit = Math.min(Math.max(listOptions.limit ?? 20, 1), 500)
      if (!names.length) return [undefined, []]
      const now = Date.now()
      const filter = (name: string) => sql`(meter = ${name} AND "window" = ${windowOf(periodOf(meterFor(name))!, now)})`
      const select = (where: SQL) => sql`SELECT subject, meter, "window", used FROM vitehub_quota_usage WHERE ${where} ORDER BY used DESC, subject ASC LIMIT ${limit}`
      return await attempt("list the usage", async () => {
        const db = connect()
        const client: unknown = Reflect.get(db, "$client")
        const d1Http = typeof client === "object" && client !== null && "protocol" in client && client.protocol === "d1-http"
        const localD1ParameterLimit = 100
        const maxSqliteTerms = Math.floor((localD1ParameterLimit - 1) / 3)
        const maxTerms = is(db, PgAsyncDatabase) ? 500 : maxSqliteTerms
        const filters = names.map(filter)
        function mergeMeters() {
          const terms = filters.map((where, index) => sql`SELECT subject, meter, "window", used FROM (${select(where)}) AS ${sql.raw(`"m${index}"`)}`)
          if (d1Http || is(db, DrizzleD1Database)) {
            const maxCompoundTerms = 5
            while (terms.length > maxCompoundTerms) {
              const group = terms.splice(-maxCompoundTerms)
              terms.push(sql`SELECT * FROM (${sql.join(group, sql` UNION ALL `)})`)
            }
          }
          return sql`${sql.join(terms, sql` UNION ALL `)} ORDER BY used DESC, subject ASC LIMIT ${limit}`
        }
        const query = filters.length === 1 || filters.length > maxTerms ? select(sql.join(filters, sql` OR `)) : mergeMeters()
        return (await adapter(db).rows(query))
          .map(row => ({ subject: String(row.subject), meter: String(row.meter), window: String(row.window), used: Number(row.used) }))
      })
    },
    async reset(subject, meter) {
      const subjectIssue = checkSubject(subject)
      if (subjectIssue) return [subjectIssue, undefined]
      const period = periodOf(meterFor(meter))
      if (!period) return [quotasInvalid(defined(meter) ?? `\`${meter}\` is a stock meter. Remove the rows of the app to lower it.`), undefined]
      return await attempt("reset a meter", () => adapter().run([sql`DELETE FROM vitehub_quota_usage WHERE subject = ${subject} AND meter = ${meter} AND "window" = ${windowOf(period, Date.now())}`]))
    },
    aborted: abortedBy,
  }
}

/**
 * Removes the holds and counters of a subject in one transaction, for the user-data hook. The holds go first, so a
 * commit that runs at the same time counts nothing or is deleted with the counters.
 */
export async function deleteQuotaSubject(db: QuotasDatabase, subject: string): Promise<void> {
  const queries = [sql`DELETE FROM vitehub_quota_holds WHERE subject = ${subject}`, sql`DELETE FROM vitehub_quota_usage WHERE subject = ${subject}`]
  if (is(db, PgAsyncDatabase)) {
    await db.transaction(async (tx) => {
      for (const query of queries) await tx.execute(query)
    })
    return
  }
  await db.batch(queries.map(query => db.run(query)))
}
