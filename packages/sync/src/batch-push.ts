/**
 * Batched execution for contiguous runs of plain Sync mutations (`insert`, `update`, `delete`).
 *
 * Pre-fetches every key referenced by a run in one `json_each` query, plans consecutive plain mutations against a
 * shared in-memory overlay and read guard, and commits the whole run in one `db.batch()`. If the batch fails for any
 * reason (concurrent conflict, raced duplicate, or SQLite constraint failure), SQLite rolls back the batch atomically
 * and the caller falls back to the exact per-mutation `apply()` loop so partial failures, retries, and error codes stay
 * identical.
 */
import { sql } from "drizzle-orm"

import { column, scopeSql } from "./scope.ts"

import type { SQL } from "drizzle-orm"
import type { BatchItem } from "drizzle-orm/batch"
import type { SQLiteColumn } from "drizzle-orm/sqlite-core"
import type { SyncDatabase } from "./database.ts"
import type { SyncTable } from "./define.ts"
import type { SyncKey, SyncMutation, SyncMutationResult, SyncScope } from "./protocol.ts"

export type PlainMutation = Exclude<SyncMutation, { op: "action" }>

export interface PrefetchedRow {
  row: Record<string, unknown>
  json: string
  inScope: boolean
}

export interface PlainBatchPlanResult<TRefusal> {
  refusal?: TRefusal
  statements?: BatchItem<"sqlite">[]
  insertedKey?: SyncKey
  insertedIncomplete?: boolean
}

export function storedSql(target: SQLiteColumn): SQL {
  if (target.getSQLType() === "blob" || target.columnType.startsWith("SQLiteNumeric")) return sql`cast(${target} as text)`
  return sql`${target}`
}

export function rowColumns(table: SyncTable): Record<string, SQLiteColumn | SQL> {
  return Object.fromEntries(Object.entries(table.columns).map(([name, target]) =>
    [name, target.columnType.startsWith("SQLiteNumeric") ? sql`cast(${target} as text)`.mapWith(target) : target]))
}

function literal(text: string): SQL {
  return sql.raw(`'${text.replaceAll("'", "''")}'`)
}

export function rowObjectSql(table: SyncTable): SQL {
  const pairs = Object.entries(table.columns).map(([name, target]) => sql`${literal(name)}, ${storedSql(target)}`)
  let object: SQL | undefined
  for (let start = 0; start < pairs.length; start += 60) {
    const part = sql`json_object(${sql.join(pairs.slice(start, start + 60), sql`, `)})`
    object = object ? sql`json_patch(${object}, ${part})` : part
  }
  return object ?? sql`json_object()`
}

export interface PlainBatchContext<TReads, TRefusal> {
  db: SyncDatabase
  table: SyncTable
  scope: SyncScope
  readOnly: boolean
  applied: Map<string, SyncMutationResult>
  pushLimit: number
  calls: { count: number, limit: number }
  spend: (calls?: number) => void
  createReads: () => TReads
  mergeReads: (target: TReads, source: TReads) => void
  planOne: (
    mutation: PlainMutation,
    overlay: Map<SyncKey, Record<string, unknown> | null>,
    reads: TReads,
    prefetched: ReadonlyMap<SyncKey, PrefetchedRow>,
  ) => Promise<PlainBatchPlanResult<TRefusal>>
  guardSql: (reads: TReads) => SQL | undefined
  ledgerStatement: (id: string, guard: SQL | undefined) => BatchItem<"sqlite">
  duplicates: (ids: readonly string[]) => Promise<Map<string, SyncMutationResult>>
  rejected: (id: string, refusal: TRefusal) => SyncMutationResult
  readOnlyRefusal: () => TRefusal
  applyOne: (mutation: PlainMutation) => Promise<SyncMutationResult>
}

function mutationKey(mutation: PlainMutation, keyColumn: string): SyncKey | undefined {
  const key: unknown = mutation.op === "insert" ? mutation.value[keyColumn] : mutation.key
  return typeof key === "string" && key ? key : undefined
}

async function prefetchRows<TReads, TRefusal>(
  ctx: PlainBatchContext<TReads, TRefusal>,
  keys: readonly SyncKey[],
): Promise<Map<SyncKey, PrefetchedRow>> {
  const { db, table, scope } = ctx
  ctx.spend(1)
  const scopeFilter = scopeSql(table, scope.values)
  const found = await db.select({
    row: rowColumns(table),
    json: sql<string>`${rowObjectSql(table)}`,
    inScope: scopeFilter ? sql<number>`CASE WHEN ${scopeFilter} THEN 1 ELSE 0 END` : sql<number>`1`,
  })
    .from(table.table)
    .where(sql`${column(table, table.key)} IN (SELECT value FROM json_each(${JSON.stringify(keys)}))`)
  const map = new Map<SyncKey, PrefetchedRow>()
  for (const entry of found) map.set(String(entry.row[table.key]), { row: entry.row, json: entry.json, inScope: entry.inScope === 1 })
  return map
}

async function applyFallback<TReads, TRefusal>(
  mutations: readonly PlainMutation[],
  ctx: PlainBatchContext<TReads, TRefusal>,
  results: SyncMutationResult[],
  committed: SyncMutation[],
): Promise<void> {
  for (const mutation of mutations) {
    const result = await ctx.applyOne(mutation)
    results.push(result)
    if (result.status === "applied") committed.push(mutation)
    ctx.calls.limit = ctx.pushLimit
  }
}

export async function applyMutations<TReads, TRefusal>(
  mutations: readonly SyncMutation[],
  ctx: PlainBatchContext<TReads, TRefusal> & { applyAction: (mutation: Extract<SyncMutation, { op: "action" }>) => Promise<SyncMutationResult> },
  results: SyncMutationResult[],
  committed: SyncMutation[],
): Promise<void> {
  for (let index = 0; index < mutations.length;) {
    const first = mutations[index]!
    if (first.op === "action") {
      index++
      const result = await ctx.applyAction(first)
      results.push(result)
      if (result.status === "applied") committed.push(first)
      ctx.calls.limit = ctx.pushLimit
      continue
    }
    const run: PlainMutation[] = []
    while (index < mutations.length) {
      const candidate = mutations[index]!
      if (candidate.op === "action") break
      run.push(candidate)
      index++
    }
    await applyPlainRun(run, ctx, results, committed)
  }
}

async function applyPlainRun<TReads, TRefusal>(
  run: readonly PlainMutation[],
  ctx: PlainBatchContext<TReads, TRefusal>,
  results: SyncMutationResult[],
  committed: SyncMutation[],
): Promise<void> {
  if (ctx.readOnly) {
    for (const mutation of run) {
      results.push(ctx.applied.get(mutation.id) ?? ctx.rejected(mutation.id, ctx.readOnlyRefusal()))
    }
    return
  }

  let offset = 0
  while (offset < run.length) {
    const remaining = run.slice(offset)
    const pendingCount = remaining.filter(mutation => !ctx.applied.has(mutation.id)).length
    if (pendingCount < 2 || ctx.calls.count + 2 > ctx.pushLimit) {
      await applyFallback(remaining, ctx, results, committed)
      return
    }

    const keySet = new Set<SyncKey>()
    for (const mutation of remaining) {
      if (ctx.applied.has(mutation.id)) continue
      const key = mutationKey(mutation, ctx.table.key)
      if (key !== undefined) keySet.add(key)
    }
    const keys = [...keySet]
    const prefetched = keys.length ? await prefetchRows(ctx, keys) : new Map<SyncKey, PrefetchedRow>()

    const overlay = new Map<SyncKey, Record<string, unknown> | null>()
    const incompleteInserts = new Set<SyncKey>()
    const reads = ctx.createReads()
    const batchApplied = new Set<string>()
    const plannedWrites: Array<{ id: string, statements: BatchItem<"sqlite">[] }> = []
    const outcomes: Array<{ mutation: PlainMutation, result: SyncMutationResult, refused?: boolean }> = []
    let consumed = 0

    for (const mutation of remaining) {
      const existing = ctx.applied.get(mutation.id)
      if (existing) {
        outcomes.push({ mutation, result: existing })
        consumed++
        continue
      }
      if (batchApplied.has(mutation.id)) {
        outcomes.push({ mutation, result: { id: mutation.id, status: "duplicate" } })
        consumed++
        continue
      }
      const key = mutationKey(mutation, ctx.table.key)
      if (key !== undefined && incompleteInserts.has(key)) break

      const mutationReads = ctx.createReads()
      const planned = await ctx.planOne(mutation, overlay, mutationReads, prefetched)
      if (planned.refusal !== undefined) {
        outcomes.push({ mutation, result: ctx.rejected(mutation.id, planned.refusal), refused: true })
        consumed++
        continue
      }
      ctx.mergeReads(reads, mutationReads)
      batchApplied.add(mutation.id)
      if (planned.insertedKey && planned.insertedIncomplete) incompleteInserts.add(planned.insertedKey)
      plannedWrites.push({ id: mutation.id, statements: planned.statements ?? [] })
      outcomes.push({ mutation, result: { id: mutation.id, status: "applied" } })
      consumed++
    }

    const refusedIds: string[] = []
    for (const entry of outcomes) {
      if (entry.refused) refusedIds.push(entry.mutation.id)
    }
    const raced = refusedIds.length ? await ctx.duplicates(refusedIds) : undefined

    const slice = remaining.slice(0, consumed)
    if (plannedWrites.length > 0) {
      const guard = ctx.guardSql(reads)
      const [first, ...rest] = plannedWrites
      const statements: [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]] = [
        ctx.ledgerStatement(first!.id, guard),
        ...first!.statements,
        ...rest.flatMap(entry => [ctx.ledgerStatement(entry.id, undefined), ...entry.statements]),
      ]
      ctx.spend(1)
      try {
        await ctx.db.batch(statements)
      }
      catch {
        await applyFallback(slice, ctx, results, committed)
        offset += consumed
        continue
      }
      for (const entry of plannedWrites) {
        ctx.applied.set(entry.id, { id: entry.id, status: "duplicate" })
      }
    }

    for (const entry of outcomes) {
      const finalResult = entry.refused ? (raced?.get(entry.mutation.id) ?? entry.result) : entry.result
      results.push(finalResult)
      if (finalResult.status === "applied") committed.push(entry.mutation)
    }
    ctx.calls.limit = ctx.pushLimit
    offset += consumed
  }
}
