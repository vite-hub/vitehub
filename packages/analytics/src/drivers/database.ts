import { parseDuration } from "@vite-hub/runtime"
import { and, count, countDistinct, desc, eq, gte, inArray, is, isNotNull, isNull, lt, min, or, sql } from "drizzle-orm"
import { PgAsyncDatabase } from "drizzle-orm/pg-core"

import { compareGroups, intervalMs, orderGroupedRows, sessionGap, weekOffset } from "../aggregate.ts"
import { analyticsEvents, analyticsEventsPostgres, analyticsSalts, analyticsSaltsPostgres } from "../database.ts"
import { analyticsErrors } from "../errors.ts"

import type { AnalyticsDriver, AnalyticsField, AnalyticsInterval, AnalyticsProperty, AnalyticsRange, AnalyticsRow, ResolvedAnalyticsQuery } from "../types.ts"
import type { Duration } from "@vite-hub/runtime"
import type { AnyRelations, SQL } from "drizzle-orm"
import type { PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"

type AnalyticsSqliteDatabase = SQLiteAsyncDatabase<"async", unknown, AnyRelations>

/** A Drizzle Database of a ViteHub app: SQLite (libSQL, D1) or Postgres. */
export type AnalyticsDatabase = AnalyticsSqliteDatabase | PgAsyncDatabase<PgQueryResultHKT, AnyRelations>

export interface DatabaseAnalyticsOptions {
  /** How long to keep events. Default `"365d"`. */
  retention?: Duration
}

const retentionDeleteLimit = 1_000

function isMissingTable(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    // provider-message-match: SQLite, D1 and Postgres error codes do not identify which Analytics table is missing.
    if (/no such table:?\s*[`"']?vitehub_analytics_|relation "vitehub_analytics_\w+" does not exist/i.test(current.message)) return true
  }
  return false
}

/**
 * Keeps events in a Drizzle Database, SQLite or Postgres. Pass a function when the Database connects per request, as D1
 * does on Cloudflare.
 */
export function createDatabaseAnalyticsDriver(database: AnalyticsDatabase | (() => AnalyticsDatabase), options: DatabaseAnalyticsOptions = {}): AnalyticsDriver {
  const connect = typeof database === "function" ? database : () => database
  const retention = parseDuration(options.retention ?? "365d", "retention")
  const postgres = () => is(connect(), PgAsyncDatabase)
  // SAFETY: The tables of both dialects have the same columns and query builder methods, so one driver serves both.
  const events = () => (postgres() ? analyticsEventsPostgres : analyticsEvents) as typeof analyticsEvents
  // SAFETY: As for the events table.
  const salts = () => (postgres() ? analyticsSaltsPostgres : analyticsSalts) as typeof analyticsSalts
  // SAFETY: The Database of a dialect runs the builder calls of the table of the same dialect.
  const db = () => connect() as AnalyticsSqliteDatabase
  const guarded = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    }
    catch (cause) {
      throw isMissingTable(cause) ? analyticsErrors.ANALYTICS_TABLES_MISSING({ cause }) : cause
    }
  }

  const inRange = (range: AnalyticsRange) => {
    const table = salts()
    const latest = sql`(select max(${table.day}) from ${table})`
    const midnight = postgres()
      ? sql`(extract(epoch from ${latest}::date::timestamp) * 1000)::bigint`
      : sql`unixepoch(${latest}) * 1000`
    const cutoff = sql`coalesce(${midnight} - ${retention}, ${range.since})`
    return and(gte(events().time, range.since), gte(events().time, cutoff), lt(events().time, range.until))
  }

  const field = (name: AnalyticsField): SQL<string | null> => {
    const table = events()
    // SAFETY: a field without `props.` is a column of the table, and every one of them holds text like `name`.
    if (!name.startsWith("props.")) return sql<string | null>`${table[name as "name"]}`
    const key = name.slice(6)
    if (postgres()) return sql<string | null>`(${table.props}::jsonb ->> ${key}::text)`
    const path = `$."${key}"`
    return sql<string | null>`(case json_type(${table.props}, ${path}) when 'true' then 'true' when 'false' then 'false' else cast(json_extract(${table.props}, ${path}) as text) end)`
  }

  const step = (every: AnalyticsInterval): SQL<number> => {
    const { time } = events()
    if (every !== "month") {
      const offset = every === "week" ? weekOffset : 0
      return sql<number>`${time} - (${time} - ${sql.raw(String(offset))}) % ${sql.raw(String(intervalMs[every]))}`.mapWith(Number)
    }
    return postgres()
      ? sql<number>`(extract(epoch from date_trunc('month', to_timestamp(${time} / 1000.0), 'UTC')) * 1000)::bigint`.mapWith(Number)
      : sql<number>`cast(strftime('%s', ${time} / 1000, 'unixepoch', 'start of month') as integer) * 1000`.mapWith(Number)
  }

  const equals = ([name, value]: readonly [AnalyticsField, AnalyticsProperty]) => value === null ? isNull(field(name)) : eq(field(name), String(value))

  const filters = (query: ResolvedAnalyticsQuery) => and(query.event === undefined ? undefined : eq(events().name, query.event), ...query.where.map(equals))

  const sessionStarts = (query: ResolvedAnalyticsQuery, group: SQL, time: SQL, matches: SQL | undefined) => {
    const table = events()
    const order = sql`over (partition by ${table.visitor} order by ${table.time}, ${table.id})`
    const user = query.where.find(([field, value]) => field === "user" && value !== null)
    const visitors = user && db().select({ visitor: table.visitor }).from(table).where(and(inRange(query), equals(user), isNotNull(table.visitor)))
    const activity = (condition?: SQL) => db().select({
      matches: (matches ?? sql`true`).as("matches"),
      group: group.as("grouped"),
      step: time.as("step"),
      id: table.id,
      visitor: table.visitor,
      time: table.time,
      starts: sql<number>`case when ${table.time} - lag(${table.time}) ${order} < ${sql.raw(String(sessionGap))} then 0 else 1 end`.as("starts"),
    }).from(table).where(and(inRange(query), condition))
    const identified = visitors ? inArray(table.visitor, visitors) : query.every ? undefined : isNotNull(table.visitor)
    const anonymous = user && query.every ? and(isNull(table.visitor), equals(user)) : undefined
    const separatePostgresBranch = anonymous && postgres()
    const rows = activity(separatePostgresBranch ? identified : or(identified, anonymous))
    if (separatePostgresBranch) rows.unionAll(activity(anonymous))
    const marked = rows.as("marked")
    return db().select({
      matches: marked.matches,
      group: marked.group,
      step: marked.step,
      session: sql<string>`${marked.visitor} || ':' || sum(${marked.starts}) over (partition by ${marked.visitor} order by ${marked.time}, ${marked.id})`.as("session"),
    }).from(marked).as("sessions")
  }

  const read = async (query: ResolvedAnalyticsQuery, groups?: readonly (string | null)[]): Promise<AnalyticsRow[]> => {
    const { by, every, metric } = query
    const table = events()
    const group = by ? field(by) : sql<null>`null`
    const time = every ? step(every) : sql<null>`null`
    const wanted = groups?.filter(name => name !== null)
    const inGroups = groups && or(wanted?.length ? inArray(group, wanted) : undefined, groups.includes(null) ? isNull(group) : undefined)
    const matches = and(filters(query), inGroups)
    const sessions = metric === "sessions" ? sessionStarts(query, group, time, matches) : undefined
    const value = sessions ? countDistinct(sessions.session) : metric === "events" ? count() : countDistinct(metric === "users" ? table.user : table.visitor)
    const selection = db().select({
      group: sql<string | null>`${sessions && by ? sessions.group : group}`.as("grouped"),
      time: sql<number | null>`${sessions && every ? sessions.step : time}`.as("step"),
      value: value.as("value"),
    }).from(sessions ?? table)
    const grouped = selection.where(sessions ? sql`${sessions.matches}` : and(inRange(query), matches)).groupBy(...by ? [sql`grouped`] : [], ...every ? [sql`step`] : [])
    const rows = await (by && !every ? grouped.orderBy(desc(sql`value`), sql`grouped asc nulls last`).limit(query.limit) : grouped)
    return rows.map(row => ({
      ...every ? { time: new Date(Number(row.time)).toISOString() } : {},
      ...by ? { group: row.group } : {},
      value: Number(row.value),
    }))
  }

  let pendingRetentionCutoff: number | undefined

  const pruneExpired = async (cutoff: number): Promise<void> => {
    const table = events()
    const deleted = postgres()
      ? await db().delete(table).where(sql`ctid = any(array(select ctid from ${table} where ${lt(table.time, cutoff)} limit ${retentionDeleteLimit}))`).returning({ id: table.id })
      : await db().delete(table).where(inArray(sql`rowid`, db().select({ rowId: sql`rowid` }).from(table).where(lt(table.time, cutoff)).limit(retentionDeleteLimit))).returning({ id: table.id })
    if (deleted.length === retentionDeleteLimit) return
    if (postgres()) {
      const [expired] = await db().select({ id: table.id }).from(table).where(lt(table.time, cutoff)).limit(1)
      if (expired) return
    }
    if (pendingRetentionCutoff === cutoff) pendingRetentionCutoff = undefined
  }

  return {
    name: "database",
    write: added => guarded(async () => {
      if (pendingRetentionCutoff !== undefined) await pruneExpired(pendingRetentionCutoff)
      await db().insert(events()).values(added.map(event => ({ ...event, props: JSON.stringify(event.props) }))).onConflictDoNothing()
    }),
    salt: day => guarded(async () => {
      const created = await db().insert(salts()).values({ day, salt: crypto.randomUUID() }).onConflictDoNothing().returning({ salt: salts().salt })
      const cutoff = Date.parse(day) - retention
      if (pendingRetentionCutoff === undefined || cutoff > pendingRetentionCutoff) pendingRetentionCutoff = cutoff
      if (created[0]) {
        await db().delete(salts()).where(lt(salts().day, day))
        await pruneExpired(cutoff)
        return created[0].salt
      }
      const [row] = await db().select({ salt: salts().salt }).from(salts()).where(eq(salts().day, day))
      return row?.salt ?? crypto.randomUUID()
    }),
    query: query => guarded(async () => {
      if (!query.by || !query.every) return (await read(query)).filter(row => !query.by || row.value > 0)
      const top = (await read({ ...query, every: undefined })).filter(row => row.value > 0).sort(compareGroups)
      if (!top.length) return []
      const names = top.map(row => row.group ?? null)
      const rows = await read(query, names)
      return orderGroupedRows(names, rows, row => row.group)
    }),
    funnel: query => guarded(async () => {
      const table = events()
      const [first = "", ...rest] = query.steps
      const reach = (name: string) => and(inRange(query), eq(table.name, name), isNotNull(table.visitor))
      const visitor = sql<string>`${table.visitor}`.as("visitor")
      const reached = min(table.time).as("reached")
      const alias = (index: number): string => `step${index}`
      const ctes = [
        db().$with(alias(0)).as(db().select({ visitor, reached }).from(table).where(reach(first)).groupBy(table.visitor)),
      ]
      for (const [index, name] of rest.entries()) {
        const previous = ctes[index]!
        const matched = and(eq(table.name, name), eq(table.visitor, previous.visitor), gte(table.time, previous.reached), lt(table.time, query.until))
        const selection = { visitor: sql<string>`${previous.visitor}`.as("visitor"), reached }
        const joined = postgres()
          ? db().select(selection).from(previous).innerJoin(table, and(matched, gte(table.time, query.since)))
          : db().select(selection).from(previous).crossJoin(table).where(matched)
        ctes.push(db().$with(alias(index + 1)).as(joined.groupBy(previous.visitor)))
      }
      const fields = Object.fromEntries(
        ctes.map((_, index) => [
          `s${index}`,
          index === 0 ? count().as("s0") : sql<number>`(select count(*) from ${sql.identifier(alias(index))})`.as(`s${index}`),
        ]),
      )
      const [row] = await db().with(...ctes).select(fields).from(ctes[0]!)
      return query.steps.map((event, index) => ({ event, visitors: Number(row?.[`s${index}`] ?? 0) }))
    }),
    deleteUser: user => guarded(async () => {
      const table = events()
      await db().update(table).set({ user: null }).where(and(eq(table.user, user), isNotNull(table.user)))
    }),
  }
}

export default createDatabaseAnalyticsDriver
