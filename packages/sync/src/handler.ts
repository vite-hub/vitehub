import { and, asc, eq, gt, lt, max, sql } from "drizzle-orm"
import { applicationRequestOrigin } from "@vite-hub/internal/runtime/request-origin"
import { standardIssuePath } from "@vite-hub/internal/standard-schema"
import { isRuntimeDiagnostic } from "@vite-hub/runtime"
import * as v from "valibot"

import { applyMutations, rowColumns, rowObjectSql } from "./batch-push.ts"
import { accountOf, canonical, fingerprint, jsonReplacer, toJson } from "./canonical.ts"
import { captureChanges } from "./capture.ts"
import { compressedJsonResponse } from "./compress.ts"
import { syncChanges, syncMutations, syncState } from "./database.ts"
import { describeSyncTable, isSyncDefinition, syncTableVersion } from "./define.ts"
import { syncErrors } from "./errors.ts"
import { liveChanges } from "./live-changes.ts"
import { liveResponse, wakeLiveStreams } from "./live.ts"
import { syncPushBytes, syncPushLimit } from "./protocol.ts"
import { allows, column, decode, mergeSubset, readSubset, readWhere, rowInScope, scopeSql } from "./scope.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { SQL } from "drizzle-orm"
import type { BatchItem, BatchResponse } from "drizzle-orm/batch"
import type { SQLiteTable } from "drizzle-orm/sqlite-core"
import type { PrefetchedRow } from "./batch-push.ts"
import type { SyncDatabase } from "./database.ts"
import type { SyncTable } from "./define.ts"
import type { SyncKey, SyncLiveEvent, SyncMutation, SyncMutationResult, SyncPullDelta, SyncPullResponse, SyncRow, SyncScope, SyncValues, SyncWireError } from "./protocol.ts"
import type { SyncActionContext, SyncActionRows, SyncContext, SyncDefinition, SyncUser } from "./types.ts"

const pageSize = 500
const day = 86_400_000
const mutationRetention = 7 * day
const exitRetention = 30 * day
const compactionInterval = 3_600_000

/** The signed-in caller, from ViteHub Auth. */
export interface SyncCaller {
  user: SyncUser | null
  session: unknown
}

/** What `handleSyncRequest()` uses. Create it once and pass the same object to each request. */
export interface SyncServices {
  /** The Database of the table. Pass a function when the Database connects per request, as D1 does on Cloudflare. */
  db: SyncDatabase | (() => SyncDatabase)
  /** The signed-in caller of a request. Without it, `user` and `session` are `null`. */
  identify?: (request: Request) => Promise<SyncCaller | null>
  /** Milliseconds since the epoch. Tests pass a fixed clock. */
  now?: () => number
  /**
   * Live streams. `interval` is the time in milliseconds between two checks of the change log (default 1000).
   * `seconds` is the time until the server ends a stream (default 25, which fits the limits of Vercel and Netlify).
   * `calls` is the most Database calls of one stream, where a batch is one call (default 40). A check makes at most 3,
   * and the stream ends before a check that could pass `calls`. The browser then opens a new stream, which is a new
   * Worker invocation. On the Workers Free plan, D1 allows 50 calls in an invocation, so 40 leaves 10 for the session
   * and the trigger checks of the request. On the Workers Paid plan, D1 allows 1000.
   */
  live?: { interval?: number, seconds?: number, calls?: number }
  /**
   * Pushes. `calls` is the most Database calls of one push, where a batch is one call (default 40). A plain write makes
   * 2: the read of its row and its batch. The server applies the mutations in order. Before a call that would leave no
   * room for the answer, it stops, and the mutation that it was checking goes in the next push with the others, which is
   * a new Worker invocation. The budget does not count request setup or stop the first mutation, so a long queue
   * can drain when each mutation fits in its own Worker invocation.
   */
  push?: { calls?: number }
  /**
   * The Sync definitions of the app by name, so an action can write another one with `sync(name)`, and the live stream
   * serves each of them. A ViteHub app passes every definition of `server/sync/`. They all use the Database of `db`.
   */
  definitions?: Readonly<Record<string, Pick<SyncDefinition, "~sync">>>
}

/** What `handleSyncLiveRequest()` uses: the services of every route, with every definition that the stream serves. */
export type SyncLiveServices = SyncServices & Required<Pick<SyncServices, "definitions">>

interface Resolved {
  name: string
  definition: SyncDefinition
  table: SyncTable
  db: SyncDatabase
  now: number
  version: string
  services: SyncServices
  calls: { count: number, limit: number }
}

interface Scoped extends Resolved {
  context: SyncContext
  scope: SyncScope
  account: string
}

interface Held {
  cursor?: number | undefined
  scope?: string | undefined
  version?: string | undefined
  paged?: boolean | undefined
  after?: SyncKey | undefined
}

const compactions = new WeakMap<SyncServices, Map<string, number>>()

const headers = { "content-type": "application/json", "cache-control": "private, no-store" }

function json(status: number, body: unknown, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(body, jsonReplacer), { status, headers: { ...headers, ...extra } })
}

interface Diagnostic {
  code: SyncWireError["code"]
  message: string
  fix?: string | undefined
  docs?: string | undefined
}

interface Refusal {
  error: Diagnostic
  issues?: SyncWireError["issues"]
}

function wire({ error, issues }: Refusal): SyncWireError {
  return { code: error.code, message: error.message, ...(issues ? { issues } : {}) }
}

function fail(status: number, error: Diagnostic, extra?: Record<string, string>): Response {
  return json(status, { ...wire({ error }), fix: error.fix, docs: error.docs }, extra)
}

function badRequest(message: string, status = 400, extra?: Record<string, string>): Response {
  return fail(status, syncErrors.SYNC_BAD_REQUEST({ message }), extra)
}

function resolveDb(services: SyncServices): SyncDatabase {
  const db = typeof services.db === "function" ? services.db() : services.db
  if (typeof Reflect.get(Object(db), "batch") !== "function") {
    throw syncErrors.SYNC_NO_DATABASE({ message: "[vitehub] Sync needs a SQLite Database with atomic `batch()`, such as libSQL, D1, or the local default Database. This Database has no `batch()`." })
  }
  return db
}

const rowSchema = v.record(v.string(), v.unknown())

function parseRow(text: string): Record<string, unknown> {
  return v.parse(rowSchema, JSON.parse(text))
}

function rowJson(row: Record<string, unknown>): Record<string, unknown> {
  return parseRow(JSON.stringify(row, jsonReplacer))
}

interface Stop {
  status: number
  error: Diagnostic
}

async function resolveScope(resolved: Resolved, request: Request, services: SyncServices, subset: SyncValues): Promise<[Stop, undefined] | [undefined, Scoped]> {
  const context = await callerContext(resolved, request, services)
  const [refused, whereValues] = await whereOf(resolved, context)
  if (refused) return [{ status: context.user ? 403 : 401, error: refused.error }, undefined]
  const subsets: readonly string[] = resolved.definition.options.subsets ?? []
  for (const name of Object.keys(subset)) {
    if (!(name in whereValues) && !subsets.includes(name)) {
      return [{ status: 400, error: syncErrors.SYNC_BAD_REQUEST({ message: `The subset column \`${name}\` is not in \`subsets\`. Add "${name}" to \`subsets\` in \`server/sync/${resolved.name}.ts\`, such as \`defineSync({ subsets: ["${name}"] })\`.` }) }, undefined]
    }
  }
  const [outside, values] = mergeSubset(whereValues, subset)
  if (outside !== undefined) return [{ status: 403, error: syncErrors.SYNC_OUT_OF_SCOPE({ column: outside }) }, undefined]
  await captureScope(resolved, whereValues)
  const scope: SyncScope = { id: await fingerprint(`${resolved.name}\n${canonical(values)}`), values }
  const id = accountId(resolved, context, whereValues)
  const account = id === null ? scope.id : accountOf(id)
  return [undefined, { ...resolved, context, scope, account }]
}

async function whereOf(resolved: Resolved, context: SyncContext): Promise<[Refusal, undefined] | [undefined, SyncValues]> {
  const where: unknown = await resolved.definition.options.where(context)
  if (where === false) return [{ error: context.user ? syncErrors.SYNC_FORBIDDEN({ reason: "where" }) : syncErrors.SYNC_UNAUTHORIZED() }, undefined]
  if (!where || typeof where !== "object" || Array.isArray(where)) {
    throw syncErrors.SYNC_INVALID_DEFINITION({ message: `[vitehub] server/sync/${resolved.name}: \`where\` must return an object of column values, \`{}\`, or \`false\`.` })
  }
  return [undefined, readWhere(resolved.name, resolved.table, where)]
}

async function captureScope(resolved: Resolved, whereValues: SyncValues, reserve?: (calls: number) => void): Promise<void> {
  const { table } = resolved
  const subsets: readonly string[] = resolved.definition.options.subsets ?? []
  await captureChanges(resolved.services.db, resolved.db, table.name, column(table, table.key).name, [...new Set([...Object.keys(whereValues), ...subsets])].map(name => column(table, name).name), reserve)
}

function definitionOf(scoped: Scoped, name: string): SyncDefinition {
  const { definitions } = scoped.services
  const found: unknown = name === scoped.name ? scoped.definition : definitions && Object.hasOwn(definitions, name) ? definitions[name] : undefined
  if (!isSyncDefinition(found)) throw syncErrors.SYNC_UNKNOWN_NAME({ name })
  return found
}

async function otherScope(scoped: Scoped, name: string): Promise<[Refusal, undefined] | [undefined, Scoped]> {
  const { services } = scoped
  const found = definitionOf(scoped, name)
  const table = describeSyncTable(found.options.table)
  const resolved: Resolved = { name, definition: found, table, db: scoped.db, now: scoped.now, version: await syncTableVersion(table), services, calls: scoped.calls }
  const context = found.options.identify === scoped.definition.options.identify ? scoped.context : await callerContext(resolved, scoped.context.request, services)
  const [refused, values] = await whereOf(resolved, context)
  if (refused) return [refused, undefined]
  await captureScope(resolved, values, calls => spend(scoped, calls))
  return [undefined, { ...resolved, context, scope: { id: await fingerprint(`${name}\n${canonical(values)}`), values }, account: scoped.account }]
}

async function callerContext(resolved: Resolved, request: Request, services: SyncServices): Promise<SyncContext> {
  const { identify } = resolved.definition.options
  if (!identify) {
    const caller = services.identify ? await services.identify(request) : null
    return { request, user: caller?.user ?? null, session: caller?.session ?? null }
  }
  const user: unknown = await identify({ request })
  if (user === null || user === undefined) return { request, user: null, session: null }
  const id: unknown = typeof user === "object" ? Reflect.get(user, "id") : undefined
  if (typeof id !== "string" || !id) {
    throw syncErrors.SYNC_INVALID_DEFINITION({ message: `[vitehub] server/sync/${resolved.name}: \`identify\` must return a user with an \`id\` text, such as \`{ id: session.userId }\`, or \`null\`.` })
  }
  // SAFETY: an object with a text `id` is a `SyncUser`.
  return { request, user: user as SyncUser, session: null }
}

const accountWarnings = new Set<string>()

function isDevelopment(): boolean {
  const mode = typeof process === "undefined" ? undefined : process.env.NODE_ENV
  return mode !== undefined && mode !== "production"
}

function accountId(resolved: Resolved, context: SyncContext, where: SyncValues): string | null {
  if (context.user) return context.user.id
  if (!resolved.definition.options.identify && Object.values(where).some(Array.isArray) && !accountWarnings.has(resolved.name) && isDevelopment()) {
    accountWarnings.add(resolved.name)
    console.warn(`[vitehub] server/sync/${resolved.name}: \`where\` returns a list, such as teams, and the caller has no user, so the account of the queued writes is the scope. When the caller joins or leaves a team, the scope changes, and the browser holds back its queued writes. Return the caller's user from \`identify\` in server/sync/${resolved.name}.ts, such as \`identify: ({ request }) => getUser(request)\`.`)
  }
  return null
}

function headQuery(db: SyncDatabase, table: string) {
  return db.select({ seq: max(syncChanges.seq) }).from(syncChanges).where(eq(syncChanges.tableName, table))
}

type Statement = BatchItem<"sqlite">

interface Part<R> {
  statements: readonly Statement[]
  read: (results: readonly unknown[]) => R
}

function part<const T extends readonly [Statement, ...Statement[]], R>(statements: T, read: (results: BatchResponse<T>) => R): Part<R> {
  // SAFETY: `runParts()` gives each part the results of its own statements, in order.
  return { statements, read: results => read(results as BatchResponse<T>) }
}

async function runParts<R>(db: SyncDatabase, parts: readonly Part<R>[]): Promise<R[]> {
  const [first, ...rest] = parts.flatMap(item => item.statements)
  if (!first) return []
  const results: readonly unknown[] = await db.batch([first, ...rest])
  let offset = 0
  return parts.map(item => item.read(results.slice(offset, offset += item.statements.length)))
}

function floorQuery(db: SyncDatabase, table: string) {
  return db.select({ floor: syncState.floor }).from(syncState).where(eq(syncState.tableName, table))
}

function pageQuery(scoped: Scoped, after: SyncKey | undefined) {
  const keyColumn = column(scoped.table, scoped.table.key)
  return scoped.db.select(rowColumns(scoped.table)).from(scoped.table.table)
    .where(and(scopeSql(scoped.table, scoped.scope.values), after === undefined ? undefined : gt(keyColumn, after)))
    .orderBy(asc(keyColumn))
    .limit(pageSize + 1)
}

function pageOf(rows: Record<string, unknown>[], key: string): { rows: Record<string, unknown>[], after: SyncKey | null } {
  const page = rows.slice(0, pageSize)
  return { rows: page, after: rows.length > pageSize ? String(page.at(-1)![key]) : null }
}

function snapshotPart(scoped: Scoped, paged = false): Part<SyncPullResponse> {
  const { db, scope, account, version } = scoped
  const { table, name, key, defaults } = scoped.table
  const answer = (state: { floor: number }[], last: { seq: number | null }[]) => ({ key, scope, account, version, defaults, cursor: Math.max(last[0]?.seq ?? 0, state[0]?.floor ?? 0), reset: true, deleted: [] })
  if (paged) {
    return part([floorQuery(db, name), headQuery(db, name), pageQuery(scoped, undefined)], ([state, last, rows]) => {
      const page = pageOf(rows, key)
      return { ...answer(state, last), ...page, more: page.after !== null }
    })
  }
  return part([floorQuery(db, name), headQuery(db, name), db.select(rowColumns(scoped.table)).from(table).where(scopeSql(scoped.table, scope.values))], ([state, last, rows]) => (
    { ...answer(state, last), rows, more: false }
  ))
}

function snapshotPagePart(scoped: Scoped, cursor: number, after: SyncKey): Part<SyncPullResponse | undefined> {
  const { db, scope, account, version } = scoped
  const { name, key, defaults } = scoped.table
  return part([floorQuery(db, name), headQuery(db, name), pageQuery(scoped, after)], ([state, last, rows]) => {
    const lowest = state[0]?.floor ?? 0
    const highest = Math.max(last[0]?.seq ?? 0, lowest)
    if (cursor < lowest || cursor > highest) return undefined
    const page = pageOf(rows, key)
    return { key, scope, account, version, defaults, cursor, reset: false, ...page, deleted: [], more: page.after !== null || highest > cursor }
  })
}

function pullPart(scoped: Scoped, held: Held): Part<SyncPullResponse | undefined> {
  const { db, scope, account, version } = scoped
  const { table, name, key, defaults } = scoped.table
  const { cursor } = held
  if (cursor === undefined || held.scope !== scope.id || held.version !== version) return snapshotPart(scoped, held.paged)
  if (held.paged && held.after !== undefined) return snapshotPagePart(scoped, cursor, held.after)
  const keyColumn = column(scoped.table, key)
  const where = scopeSql(scoped.table, scope.values)
  const used = new Set(Object.values(scoped.table.columns).map(target => target.name))
  const alias = (base: string) => {
    let candidate = `vitehub_sync_${base}`
    while (used.has(candidate)) candidate = `_${candidate}`
    return candidate
  }
  return part([
    floorQuery(db, name),
    headQuery(db, name),
    db.select({
      seq: sql<number>`${syncChanges.seq}`.as(alias("seq")),
      key: sql<string>`${syncChanges.key}`.as(alias("key")),
      op: sql<"put" | "delete" | "move">`${syncChanges.op}`.as(alias("op")),
      row: sql<string | null>`${syncChanges.row}`.as(alias("row")),
      putRow: rowColumns(scoped.table),
    })
      .from(syncChanges)
      .leftJoin(table, and(eq(keyColumn, syncChanges.key), where))
      .where(and(eq(syncChanges.tableName, name), gt(syncChanges.seq, cursor)))
      .orderBy(asc(syncChanges.seq))
      .limit(pageSize + 1),
  ], ([state, last, page]) => {
    const lowest = state[0]?.floor ?? 0
    const highest = Math.max(last[0]?.seq ?? 0, lowest)
    if (cursor < lowest || cursor > highest) return undefined
    const stored = exitValues(scoped.table, scope.values)
    const changes = page.slice(0, pageSize)
    const next = changes.at(-1)?.seq ?? cursor
    const deleted = new Set<SyncKey>()
    const rows = new Map<SyncKey, Record<string, unknown>>()
    for (const change of changes) {
      const current: Record<string, unknown> | null = change.putRow
      if (change.op === "put") {
        if (current !== null) {
          const rowKey = Object.hasOwn(current, key) ? String(current[key]) : change.key
          rows.delete(rowKey)
          rows.set(rowKey, current)
        }
      }
      else if (current === null && change.row !== null && rowInScope(parseRow(change.row), stored)) {
        deleted.add(change.key)
      }
    }
    return {
      key,
      scope,
      account,
      version,
      defaults,
      cursor: next,
      reset: false,
      rows: [...rows.values()],
      deleted: [...deleted],
      more: page.length > pageSize,
    }
  })
}

async function pullAll(db: SyncDatabase, pulls: readonly { scoped: Scoped, held: Held }[]): Promise<{ answers: SyncPullResponse[], calls: number }> {
  const answers = await runParts(db, pulls.map(({ scoped, held }) => pullPart(scoped, held)))
  const snapshots = await runParts(db, pulls.flatMap(({ scoped, held }, index) => answers[index] ? [] : [snapshotPart(scoped, held.paged)]))
  const calls = (pulls.length ? 1 : 0) + (snapshots.length ? 1 : 0)
  return { answers: answers.map(answer => answer ?? snapshots.shift()!), calls }
}

async function pull(scoped: Scoped, held: Held): Promise<SyncPullResponse> {
  const { answers: [answer] } = await pullAll(scoped.db, [{ scoped, held }])
  return answer!
}

function rejected(id: string, refusal: Refusal): SyncMutationResult {
  return { id, status: "rejected", error: wire(refusal) }
}

function invalid(message: string, issues?: SyncWireError["issues"]): Refusal {
  return { error: syncErrors.SYNC_INVALID({ message }), ...(issues ? { issues } : {}) }
}

function wireIssue(issue: StandardSchemaV1.Issue): NonNullable<SyncWireError["issues"]>[number] {
  const path = standardIssuePath(issue).join(".")
  return { message: issue.message, ...(path ? { path } : {}) }
}

function storedValue(table: SyncTable, name: string, value: unknown): unknown {
  if (value === null || value === undefined) return null
  const target = column(table, name)
  const stored: unknown = target.mapToDriverValue(decode(table, name, value))
  if (stored instanceof Uint8Array) return new TextDecoder().decode(stored)
  if (typeof stored === "boolean") return stored ? 1 : 0
  if (typeof stored === "bigint") return Number.isSafeInteger(Number(stored)) ? Number(stored) : stored.toString()
  return toJson(stored) ?? null
}

function exitValues(table: SyncTable, values: SyncValues): SyncValues {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [column(table, name).name, Array.isArray(value) ? value.map(item => storedValue(table, name, item)) : storedValue(table, name, value)]))
}

type Reads = Map<string, { scoped: Scoped, key: SyncKey, scopedOnly: boolean, json: string | null }>

async function readRow(scoped: Scoped, key: SyncKey, scopedOnly: boolean, reads?: Reads, prefetched?: ReadonlyMap<SyncKey, PrefetchedRow>): Promise<Record<string, unknown> | undefined> {
  const read = `${scoped.name}:${scoped.scope.id}:${scopedOnly ? "scoped" : "any"}:${key}`
  if (prefetched) {
    const cached = prefetched.get(key)
    const visible = cached && (!scopedOnly || cached.inScope) ? cached : undefined
    if (reads && !reads.has(read)) reads.set(read, { scoped, key, scopedOnly, json: visible?.json ?? null })
    return visible?.row
  }
  const { db, table } = scoped
  spend(scoped)
  const [found] = await db.select({ row: rowColumns(table), json: sql<string>`${rowObjectSql(table)}` }).from(table.table)
    .where(and(eq(column(table, table.key), key), scopedOnly ? scopeSql(table, scoped.scope.values) : undefined))
    .limit(1)
  if (reads && !reads.has(read)) reads.set(read, { scoped, key, scopedOnly, json: found?.json ?? null })
  return found?.row
}

function guardSql(reads: Reads): SQL | undefined {
  const found = new Map<string, { table: SyncTable, rows: [SyncKey, string][] }>()
  const missing = new Map<string, { table: SyncTable, values: SyncValues | undefined, keys: SyncKey[] }>()
  for (const { scoped: { name, table, scope }, key, scopedOnly, json } of reads.values()) {
    if (json !== null) {
      let group = found.get(name)
      if (!group) found.set(name, group = { table, rows: [] })
      group.rows.push([key, json])
      continue
    }
    const id = scopedOnly ? `${table.name}\n${scope.id}` : table.name
    let group = missing.get(id)
    if (!group) missing.set(id, group = { table, values: scopedOnly ? scope.values : undefined, keys: [] })
    group.keys.push(key)
  }
  const read = sql.identifier("vitehub_read")
  const guards: SQL[] = []
  for (const { table, rows } of found.values()) {
    const target: SQLiteTable = table.table
    guards.push(sql`NOT EXISTS (SELECT 1 FROM json_each(${JSON.stringify(rows)}) AS ${read} WHERE NOT EXISTS (SELECT 1 FROM ${target} WHERE ${column(table, table.key)} = json_extract(${read}.value, '$[0]') AND ${rowObjectSql(table)} = json_extract(${read}.value, '$[1]')))`)
  }
  for (const { table, values, keys } of missing.values()) {
    const target: SQLiteTable = table.table
    guards.push(sql`NOT EXISTS (SELECT 1 FROM ${target} WHERE ${and(sql`${column(table, table.key)} IN (SELECT value FROM json_each(${JSON.stringify(keys)}))`, values ? scopeSql(table, values) : undefined)})`)
  }
  return guards.length ? and(...guards) : undefined
}

function ledgerStatement({ db, name, now }: Scoped, id: string, guard: SQL | undefined, result: unknown): Statement {
  const text = result === undefined ? null : JSON.stringify(result)
  if (!guard) return db.insert(syncMutations).values({ id, name, result: text, createdAt: now })
  return db.run(sql`INSERT INTO ${syncMutations} (${sql.identifier("id")}, ${sql.identifier("name")}, ${sql.identifier("result")}, ${sql.identifier("created_at")}) VALUES (${id}, CASE WHEN ${guard} THEN ${name} END, ${text}, ${now})`)
}

async function guardHolds(scoped: Scoped, guard: SQL): Promise<boolean> {
  spend(scoped)
  const row = await scoped.db.get<{ ok: number }>(sql`SELECT CASE WHEN ${guard} THEN 1 ELSE 0 END AS ok`)
  return row?.ok === 1
}

function rowErrorMessage(error: unknown): string | undefined {
  for (let cause = error, depth = 0; cause && typeof cause === "object" && depth < 5; cause = Reflect.get(cause, "cause"), depth++) {
    const message: unknown = Reflect.get(cause, "message")
    const code: unknown = Reflect.get(cause, "code")
    if (typeof message === "string" && /constraint failed|datatype mismatch/i.test(message)) return message.replace(/^D1_ERROR:\s*/, "")
    if (typeof code === "string" && /^SQLITE_(CONSTRAINT|MISMATCH)/.test(code) && typeof message === "string") return message
  }
  return undefined
}

type Overlay = Map<SyncKey, Record<string, unknown> | null>

async function currentRow(scoped: Scoped, overlay: Overlay, key: SyncKey, scopedOnly: boolean, reads: Reads, prefetched?: ReadonlyMap<SyncKey, PrefetchedRow>): Promise<Record<string, unknown> | undefined> {
  if (!overlay.has(key)) return await readRow(scoped, key, scopedOnly, reads, prefetched)
  const row = overlay.get(key)
  if (!row || (scopedOnly && !rowInScope(rowJson(row), scoped.scope.values))) return undefined
  return row
}

function readColumns(scoped: Scoped, input: SyncRow, key: SyncKey | undefined): [Refusal, undefined] | [undefined, Record<string, unknown>] {
  const { table, scope } = scoped
  const values: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(input)) {
    if (value === undefined) continue
    if (!(name in table.columns)) return [invalid(`\`${name}\` is not a column of the table "${table.name}".`), undefined]
    if (name === table.key && key !== undefined && value !== key) return [invalid(`The primary key \`${name}\` cannot change.`), undefined]
    if (name in scope.values && !allows(scope.values[name], value)) return [{ error: syncErrors.SYNC_OUT_OF_SCOPE({ column: name }) }, undefined]
    try {
      values[name] = decode(table, name, value)
      if (values[name] instanceof Date && !Number.isFinite(values[name].getTime())) return [invalid(`Invalid date for column ${name}.`), undefined]
    }
    catch {
      return [invalid(`\`${name}\` has a value that the column cannot store.`), undefined]
    }
  }
  return [undefined, values]
}

async function check(scoped: Scoped, op: "insert" | "update" | "delete", row: Record<string, unknown>): Promise<Refusal | undefined> {
  const { schema, write } = scoped.definition.options
  if (write === undefined && !scoped.context.user) return { error: syncErrors.SYNC_FORBIDDEN({ reason: "visitor" }) }
  if (schema && op !== "delete") {
    const result = await schema["~standard"].validate(row)
    if (result.issues) {
      return invalid("The row does not match the schema of this Sync definition.", result.issues.map(wireIssue))
    }
  }
  if (typeof write === "function" && !await write({ ...scoped.context, op, row })) return { error: syncErrors.SYNC_FORBIDDEN({ reason: "write" }) }
  return undefined
}

type Write =
  | { op: "insert", value: SyncRow }
  | { op: "update", key: SyncKey, patch: SyncRow }
  | { op: "delete", key: SyncKey }

async function plan(scoped: Scoped, write: Write, overlay: Overlay, reads: Reads, prefetched?: ReadonlyMap<SyncKey, PrefetchedRow>): Promise<[Refusal, undefined] | [undefined, Statement[]]> {
  const { db, table, scope } = scoped
  const keyColumn = column(table, table.key)
  const target: SQLiteTable = table.table
  if (write.op === "insert") {
    const key: unknown = write.value[table.key]
    if (typeof key !== "string" || !key) return [invalid(`An insert needs the primary key \`${table.key}\` as a text value, such as \`crypto.randomUUID()\`.`), undefined]
    const [refused, values] = readColumns(scoped, write.value, undefined)
    if (refused) return [refused, undefined]
    const row = { ...values }
    for (const [name, value] of Object.entries(scope.values)) {
      if (!Array.isArray(value)) row[name] = decode(table, name, value)
      else if (!(name in row)) return [{ error: syncErrors.SYNC_OUT_OF_SCOPE({ column: name }) }, undefined]
    }
    if (await currentRow(scoped, overlay, key, false, reads, prefetched)) return [{ error: syncErrors.SYNC_KEY_EXISTS({ key }) }, undefined]
    const stopped = await check(scoped, "insert", row)
    if (stopped) return [stopped, undefined]
    overlay.set(key, row)
    return [undefined, [db.insert(target).values(row)]]
  }
  const { key } = write
  if (typeof key !== "string" || !key) return [invalid("An update or a delete needs `key`."), undefined]
  const current = await currentRow(scoped, overlay, key, true, reads, prefetched)
  const inScope = and(eq(keyColumn, key), scopeSql(table, scope.values))
  if (write.op === "delete") {
    if (!current) return [undefined, []]
    const stopped = await check(scoped, "delete", current)
    if (stopped) return [stopped, undefined]
    overlay.set(key, null)
    return [undefined, [db.delete(target).where(inScope)]]
  }
  if (!current) return [{ error: syncErrors.SYNC_NOT_FOUND({ message: `No row with the key ${JSON.stringify(key)} is in the scope of the caller.` }) }, undefined]
  const [refused, values] = readColumns(scoped, write.patch, key)
  if (refused) return [refused, undefined]
  const { [table.key]: _key, ...patch } = values
  const row = { ...current, ...patch }
  const stopped = await check(scoped, "update", row)
  if (stopped) return [stopped, undefined]
  if (!Object.keys(patch).length) return [undefined, []]
  overlay.set(key, row)
  return [undefined, [db.update(target).set(patch).where(inScope)]]
}

const deferred = new Error("The push reached its Database call budget.")

function spend(scoped: Scoped, calls = 1): void {
  if (scoped.calls.count + calls > scoped.calls.limit) {
    scoped.calls.limit = scoped.calls.count
    throw deferred
  }
  scoped.calls.count += calls
}

function duplicateOf(id: string, result: string | null): SyncMutationResult {
  return result === null ? { id, status: "duplicate" } : { id, status: "duplicate", result: JSON.parse(result) }
}

async function duplicate(scoped: Scoped, id: string): Promise<SyncMutationResult | undefined> {
  spend(scoped)
  const [done] = await scoped.db.select({ result: syncMutations.result }).from(syncMutations).where(eq(syncMutations.id, id)).limit(1)
  return done ? duplicateOf(id, done.result) : undefined
}

async function duplicates(scoped: Scoped, ids: readonly string[]): Promise<Map<string, SyncMutationResult>> {
  if (!ids.length) return new Map()
  spend(scoped)
  const done = await scoped.db.select({ id: syncMutations.id, result: syncMutations.result }).from(syncMutations)
    .where(sql`${syncMutations.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`)
  return new Map(done.map(({ id, result }) => [id, duplicateOf(id, result)]))
}

type LooseAction = (context: SyncActionContext<Record<string, unknown>>, args: unknown) => unknown

function isAction(value: unknown): value is LooseAction {
  return typeof value === "function"
}

function isSchema(value: unknown): value is StandardSchemaV1 {
  return Boolean(value) && typeof value === "object" && typeof Reflect.get(Object(Reflect.get(Object(value), "~standard")), "validate") === "function"
}

function actionOf(definition: SyncDefinition, name: string): { run: LooseAction, args?: StandardSchemaV1 } | undefined {
  const actions: unknown = definition.options.actions
  const action: unknown = actions && typeof actions === "object" && Object.hasOwn(actions, name) ? Reflect.get(actions, name) : undefined
  if (isAction(action)) return { run: action }
  const run: unknown = Reflect.get(Object(action), "run")
  const args: unknown = Reflect.get(Object(action), "args")
  return isAction(run) && isSchema(args) ? { run, args } : undefined
}

function errorIssues(error: unknown): SyncWireError["issues"] {
  const issues: unknown = error && typeof error === "object" ? Reflect.get(error, "issues") : undefined
  if (!Array.isArray(issues) || !issues.length) return undefined
  const found: NonNullable<SyncWireError["issues"]> = []
  for (const issue of issues) {
    const message: unknown = issue && typeof issue === "object" ? Reflect.get(issue, "message") : undefined
    if (typeof message !== "string") return undefined
    const path: unknown = Reflect.get(issue, "path")
    found.push(wireIssue({ message, path: Array.isArray(path) ? path : undefined }))
  }
  return found
}

function httpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined
  const status: unknown = Reflect.get(error, "status") ?? Reflect.get(error, "statusCode")
  return typeof status === "number" ? status : undefined
}

class ActionRefusal {
  constructor(readonly message: string) {}
}

function actionRefusal(name: string, error: unknown): Refusal {
  if (error instanceof ActionRefusal) return { error: syncErrors.SYNC_ACTION_REFUSED({ message: error.message }) }
  const issues = errorIssues(error)
  const status = httpStatus(error)
  const message: unknown = error instanceof Error ? error.message : undefined
  if (typeof message === "string" && message && (isRuntimeDiagnostic(error) || (status !== undefined && status < 500) || issues)) {
    return { error: syncErrors.SYNC_ACTION_REFUSED({ message }), ...(issues ? { issues } : {}) }
  }
  console.error(`[vitehub] The Sync action "${name}" failed.`, error)
  return { error: syncErrors.SYNC_ACTION_REFUSED({ message: "The action failed." }) }
}

async function runAction(scoped: Scoped, mutation: Extract<SyncMutation, { op: "action" }>, reads: Reads): Promise<[Refusal, undefined] | [undefined, { statements: Statement[], result: unknown, tables: Set<string> }]> {
  const action = actionOf(scoped.definition, mutation.name)
  if (!action) return [invalid(`This Sync definition has no action named ${JSON.stringify(mutation.name)}.`), undefined]
  const writes: { target: string | undefined, write: Write }[] = []
  const others = new Map<string, Promise<[Refusal, undefined] | [undefined, Scoped]>>()
  const scopeOf = (target: string) => {
    let found = others.get(target)
    if (!found) others.set(target, found = otherScope(scoped, target))
    return found
  }
  let open = true
  const rows = (target: string | undefined, keyColumn: string, get: SyncActionRows<Record<string, unknown>>["get"]): SyncActionRows<Record<string, unknown>> => {
    const collect = (write: Write) => {
      if (!open) throw syncErrors.SYNC_INVALID_DEFINITION({ message: `[vitehub] The Sync action "${mutation.name}" wrote after it returned. Await every write before the action returns.` })
      writes.push({ target, write })
    }
    return {
      get,
      insert: (value) => {
        const given: unknown = value[keyColumn]
        const key = typeof given === "string" && given ? given : crypto.randomUUID()
        collect({ op: "insert", value: { ...value, [keyColumn]: key } })
        return key
      },
      update: (key, patch) => collect({ op: "update", key, patch }),
      delete: key => collect({ op: "delete", key }),
    }
  }
  const context: SyncActionContext<Record<string, unknown>> = {
    ...scoped.context,
    ...rows(undefined, scoped.table.key, async key => await readRow(scoped, key, true, reads)),
    // SAFETY: the handler reads and writes every table with loose rows. The type of each name comes from its table.
    sync: ((name: string) => {
      const found = definitionOf(scoped, name)
      return rows(name, describeSyncTable(found.options.table).key, async (key) => {
        const [refused, other] = await scopeOf(name)
        return refused ? undefined : await readRow(other, key, true, reads)
      })
    }) as SyncActionContext<Record<string, unknown>>["sync"],
    refuse: (message) => {
      throw new ActionRefusal(message)
    },
  }
  let result: unknown
  try {
    let args = mutation.args
    if (action.args) {
      const checked = await action.args["~standard"].validate(args)
      if (checked.issues) {
        const issues = checked.issues.map(wireIssue)
        return [{ error: syncErrors.SYNC_ACTION_REFUSED({ message: `The arguments of the action "${mutation.name}" do not match its schema.` }), issues }, undefined]
      }
      args = checked.value
    }
    result = await action.run(context, args)
  }
  catch (error) {
    if (error === deferred) throw error
    return [actionRefusal(mutation.name, error), undefined]
  }
  finally {
    open = false
  }
  const overlays = new Map<string, Overlay>()
  const statements: Statement[] = []
  const tables = new Set<string>()
  for (const { target, write } of writes) {
    const [refused, into] = target === undefined ? [undefined, scoped] : await scopeOf(target)
    if (refused) return [refused, undefined]
    if (into.name !== scoped.name && into.definition.options.write === false) return [{ error: syncErrors.SYNC_READ_ONLY() }, undefined]
    let overlay = overlays.get(into.table.name)
    if (!overlay) overlays.set(into.table.name, overlay = new Map())
    const [stopped, planned] = await plan(into, write, overlay, reads)
    if (stopped) return [stopped, undefined]
    statements.push(...planned)
    if (into.table.name !== scoped.table.name) tables.add(into.table.name)
  }
  return [undefined, { statements, result: toJson(result), tables }]
}

const maxConflicts = 3

async function apply(scoped: Scoped, mutation: SyncMutation, touched: Set<string>, applied: Map<string, SyncMutationResult>): Promise<SyncMutationResult> {
  const { id } = mutation
  const before = applied.get(id)
  if (before) return before
  if (mutation.op !== "action" && scoped.definition.options.write === false) return rejected(id, { error: syncErrors.SYNC_READ_ONLY() })
  const refuse = async (refusal: Refusal) => await duplicate(scoped, id) ?? rejected(id, refusal)
  for (let attempt = 1; ; attempt++) {
    const reads: Reads = new Map()
    let statements: Statement[]
    let result: unknown
    let tables = new Set<string>()
    if (mutation.op === "action") {
      const [refused, done] = await runAction(scoped, mutation, reads)
      if (refused) return await refuse(refused)
      statements = done.statements
      result = done.result
      tables = done.tables
    }
    else {
      const [refused, planned] = await plan(scoped, mutation, new Map(), reads)
      if (refused) return await refuse(refused)
      statements = planned
    }
    const guard = guardSql(reads)
    spend(scoped)
    try {
      await scoped.db.batch([ledgerStatement(scoped, id, guard, result), ...statements])
      for (const table of tables) touched.add(table)
      applied.set(id, result === undefined ? { id, status: "duplicate" } : { id, status: "duplicate", result })
      return result === undefined ? { id, status: "applied" } : { id, status: "applied", result }
    }
    catch (error) {
      const raced = await duplicate(scoped, id)
      if (raced) return raced
      if (guard && !await guardHolds(scoped, guard)) {
        if (attempt < maxConflicts) continue
        throw syncErrors.SYNC_SERVER_ERROR({ message: `Other writes changed the rows of the mutation ${JSON.stringify(id)} ${maxConflicts} times while it was checked. Send it again.` })
      }
      const message = rowErrorMessage(error)
      if (message) return rejected(id, invalid(`The Database refused the row: ${message}`))
      throw error
    }
  }
}

async function commitHook(scoped: Scoped, mutations: SyncMutation[]): Promise<void> {
  const { onCommit } = scoped.definition.options
  if (!onCommit) return
  try {
    await onCommit({ ...scoped.context, mutations })
  }
  catch (error) {
    console.error(`[vitehub] \`onCommit\` of the Sync definition "${scoped.name}" failed. The writes are saved.`, error)
  }
}

async function compact(scoped: Scoped): Promise<void> {
  const { db, name, now } = scoped
  spend(scoped)
  const table = scoped.table.name
  const removable = and(eq(syncChanges.tableName, table), sql`${syncChanges.op} <> 'put'`, lt(syncChanges.createdAt, now - exitRetention))
  await db.batch([
    db.delete(syncMutations).where(and(eq(syncMutations.name, name), lt(syncMutations.createdAt, now - mutationRetention))),
    db.run(sql`INSERT INTO ${syncState} (${sql.identifier("table_name")}, ${sql.identifier("floor")}) SELECT ${table}, max(${syncChanges.seq}) FROM ${syncChanges} WHERE ${removable} GROUP BY ${syncChanges.tableName} ON CONFLICT (${sql.identifier("table_name")}) DO UPDATE SET ${sql.identifier("floor")} = max(${sql.identifier("floor")}, excluded.${sql.identifier("floor")})`),
    db.delete(syncChanges).where(removable),
  ])
}

async function maybeCompact(scoped: Scoped, services: SyncServices): Promise<void> {
  let last = compactions.get(services)
  if (!last) compactions.set(services, last = new Map())
  const previous = last.get(scoped.name)
  if (previous !== undefined && scoped.now - previous < compactionInterval) return
  last.set(scoped.name, scoped.now)
  await compact(scoped)
}

const mutationId = v.pipe(v.string(), v.minLength(1), v.maxLength(200))

const mutationSchema = v.variant("op", [
  v.object({ id: mutationId, op: v.literal("insert"), value: v.record(v.string(), v.unknown()) }),
  v.object({ id: mutationId, op: v.literal("update"), key: v.pipe(v.string(), v.minLength(1)), patch: v.record(v.string(), v.unknown()) }),
  v.object({ id: mutationId, op: v.literal("delete"), key: v.pipe(v.string(), v.minLength(1)) }),
  v.object({ id: mutationId, op: v.literal("action"), name: v.pipe(v.string(), v.minLength(1), v.maxLength(200)), args: v.optional(v.unknown()) }),
])

const pushSchema = v.object({
  account: v.string(),
  cursor: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
  scope: v.optional(v.string()),
  version: v.optional(v.string()),
  where: v.optional(v.unknown()),
  paged: v.optional(v.boolean()),
  after: v.optional(v.pipe(v.string(), v.minLength(1))),
  mutations: v.array(v.unknown()),
})

async function readText(request: Request, limit: number): Promise<string | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) return undefined
  if (!request.body) return ""
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      reader.cancel().catch(() => {})
      return undefined
    }
    chunks.push(value)
  }
  const decoder = new TextDecoder()
  return chunks.map(chunk => decoder.decode(chunk, { stream: true })).join("") + decoder.decode()
}

function parseCursor(value: string | null): number | undefined | false {
  if (value === null || value === "") return undefined
  return /^\d{1,15}$/.test(value) ? Number(value) : false
}

function parseSubsetQuery(table: SyncTable, value: string | null): [string, undefined] | [undefined, SyncValues] {
  if (value === null || value === "") return [undefined, {}]
  let input: unknown
  try {
    input = JSON.parse(value)
  }
  catch {
    return ["`where` must be JSON, such as `{\"issueId\":\"i1\"}`.", undefined]
  }
  return readSubset(table, input)
}

async function readJson(request: Request, what: string, smaller: string): Promise<[Response, undefined] | [undefined, unknown]> {
  const origin = request.headers.get("origin")
  if (origin && origin !== applicationRequestOrigin(request)) return [fail(403, syncErrors.SYNC_FORBIDDEN({ reason: "origin" })), undefined]
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return [badRequest(`Send the ${what} as JSON.`, 415), undefined]
  const text = await readText(request, syncPushBytes)
  if (text === undefined) return [badRequest(`The ${what} is larger than ${syncPushBytes} bytes. ${smaller}`, 413), undefined]
  try {
    return [undefined, JSON.parse(text)]
  }
  catch {
    return [badRequest("The body is not JSON."), undefined]
  }
}

const liveSchema = v.object({
  pulls: v.array(v.object({
    name: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
    where: v.optional(v.record(v.string(), v.unknown())),
    cursor: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    scope: v.optional(v.string()),
    version: v.optional(v.string()),
    paged: v.optional(v.boolean()),
  })),
  delta: v.optional(v.boolean()),
})

interface LiveEntry {
  scoped: Scoped
  held: Held
  store: { name: string, where?: SyncValues }
  more: boolean
  sentStatic: boolean
}

function toLivePull(answer: SyncPullResponse, trim: boolean): SyncPullResponse | SyncPullDelta {
  if (!trim || answer.reset) return answer
  return {
    cursor: answer.cursor,
    reset: false,
    rows: answer.rows,
    deleted: answer.deleted,
    more: answer.more,
    ...(answer.after !== undefined ? { after: answer.after } : {}),
  }
}

/**
 * Answers the live stream of several stores: `POST <base>_vitehub/sync` with a `SyncLiveRequest`. Each store is
 * checked as its pull is, with the `where` of its definition. A store that the caller may not see gets an `error`
 * event, and the others stream on. One read of the change log each interval serves every store of the stream, and one
 * batch pulls the stores whose table changed. The stream ends before it could pass `services.live.calls`.
 */
export async function handleSyncLiveRequest(request: Request, services: SyncLiveServices): Promise<Response> {
  const { definitions } = services
  const shape = "`{ pulls: [{ name, where?, cursor?, scope?, version? }] }`"
  if (request.method !== "POST") return badRequest(`Open a live stream with POST and the JSON body ${shape}.`, 405, { allow: "POST" })
  const [refused, raw] = await readJson(request, "live request", "Open fewer stores in one stream.")
  if (refused) return refused
  const body = v.safeParse(liveSchema, raw)
  if (!body.success) return badRequest(`The body must be a \`SyncLiveRequest\`: ${shape}.`)
  const delta = body.output.delta === true
  const db = resolveDb(services)
  const { identify } = services
  let caller: Promise<SyncCaller | null> | undefined
  const once: SyncServices = identify ? { ...services, identify: request => caller ??= identify(request) } : services
  const entries: LiveEntry[] = []
  const refusals: SyncLiveEvent[] = []
  for (const { name, where, cursor, scope, version, paged } of body.output.pulls) {
    const store = { name, ...(where ? { where } : {}) }
    const refuse = (error: Diagnostic) => refusals.push({ type: "error", ...store, error: wire({ error }) })
    const definition = Object.hasOwn(definitions, name) ? definitions[name] : undefined
    if (!definition) {
      refuse(syncErrors.SYNC_BAD_REQUEST({ message: `No Sync definition is named ${JSON.stringify(name)}.` }))
      continue
    }
    const resolved = await resolve(name, definition, services, db)
    if (resolved.definition.options.live === false) {
      refuse(syncErrors.SYNC_BAD_REQUEST({ message: `The Sync definition "${name}" has \`live: false\`. Pull it with GET.` }))
      continue
    }
    const [wrong, subset] = readSubset(resolved.table, where)
    if (wrong !== undefined) {
      refuse(syncErrors.SYNC_BAD_REQUEST({ message: wrong }))
      continue
    }
    const [stopped, scoped] = await resolveScope(resolved, request, once, subset)
    if (stopped) refuse(stopped.error)
    else entries.push({ scoped, held: { cursor, scope, version, paged }, store, more: false, sentStatic: false })
  }
  let seen = 0
  let calls = 0
  const budget = services.live?.calls ?? 40
  const interval = services.live?.interval ?? 1000
  return liveResponse({
    key: services.db,
    tables: [...new Set(entries.map(entry => entry.scoped.table.name))],
    signal: request.signal,
    interval,
    seconds: services.live?.seconds ?? 25,
    async check(first) {
      if (!entries.length) return { events: refusals, end: true }
      if (!first && calls + 3 > budget) return { end: true }
      let due = entries
      calls++
      if (first) {
        const [head] = await db.select({ seq: max(syncChanges.seq) }).from(syncChanges)
        seen = head?.seq ?? 0
      }
      else {
        const { tables, cursor } = await liveChanges(db, seen, interval)
        seen = cursor
        due = entries.filter(entry => entry.more || tables.has(entry.scoped.table.name))
      }
      const events: SyncLiveEvent<true>[] = first ? [...refusals, { type: "open" }] : []
      const pulled = await pullAll(db, due)
      calls += pulled.calls
      for (const [index, entry] of due.entries()) {
        const answer = pulled.answers[index]!
        entry.held = { cursor: answer.cursor, scope: answer.scope.id, version: answer.version, paged: entry.held.paged }
        entry.more = answer.after ? false : answer.more
        if (answer.reset || answer.rows.length || answer.deleted.length) {
          const trim = delta && entry.sentStatic && !answer.reset
          entry.sentStatic = true
          events.push({ type: "pull", ...entry.store, pull: toLivePull(answer, trim) })
        }
      }
      return { events, again: entries.some(entry => entry.more) }
    },
  })
}

async function resolve(name: string, definition: unknown, services: SyncServices, db: SyncDatabase): Promise<Resolved> {
  if (!isSyncDefinition(definition)) throw syncErrors.SYNC_INVALID_DEFINITION({ message: `[vitehub] server/sync/${name} must default-export defineSync({ table, where }).` })
  const table = describeSyncTable(definition.options.table)
  return { name, definition, table, db, now: services.now?.() ?? Date.now(), version: await syncTableVersion(table), services, calls: { count: 0, limit: Number.POSITIVE_INFINITY } }
}

/**
 * Answers one Sync request. See `protocol.ts` for the wire contract.
 *
 * - `GET ?cursor&scope&version&where` pulls the changes since `cursor`.
 * - `POST` with a `SyncPushRequest` applies the writes in order and answers with the results and a pull.
 *
 * `handleSyncLiveRequest()` answers the live stream of every definition.
 */
export async function handleSyncRequest<TTable, TRow, TArgs, TInputs>(name: string, definition: SyncDefinition<TTable, TRow, TArgs, string, TInputs>, request: Request, services: SyncServices): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") return badRequest("Use GET to pull and POST to push.", 405, { allow: "GET, POST" })
  const resolved = await resolve(name, definition, services, resolveDb(services))
  const { table } = resolved
  if (request.method === "GET") {
    const url = new URL(request.url)
    const cursor = parseCursor(url.searchParams.get("cursor"))
    if (cursor === false) return badRequest("`cursor` must be the `cursor` of an earlier pull.")
    const [wrong, subset] = parseSubsetQuery(table, url.searchParams.get("where"))
    if (wrong !== undefined) return badRequest(wrong)
    const [stopped, scoped] = await resolveScope(resolved, request, services, subset)
    if (stopped) return fail(stopped.status, stopped.error)
    const after = url.searchParams.get("after") || undefined
    const answer = await pull(scoped, { cursor, scope: url.searchParams.get("scope") ?? undefined, version: url.searchParams.get("version") ?? undefined, paged: url.searchParams.get("paged") === "1", after })
    if (url.searchParams.get("claim") === "1" && resolved.definition.options.identify && services.identify) {
      const auth = await services.identify(request)
      answer.authAccount = auth?.user ? accountOf(auth.user.id) : null
    }
    return await compressedJsonResponse(request, 200, answer, headers)
  }

  const [refused, raw] = await readJson(request, "push", "Send fewer mutations in one push.")
  if (refused) return refused
  const body = v.safeParse(pushSchema, raw)
  if (!body.success) return badRequest("The body must be a `SyncPushRequest`: `{ account, cursor?, scope?, version?, where?, mutations }`.")
  const { account, cursor, scope: clientScope, version, paged, after, mutations: input } = body.output
  if (input.length > syncPushLimit) return fail(413, syncErrors.SYNC_TOO_MANY_MUTATIONS({ count: input.length, limit: syncPushLimit }))
  const mutations: SyncMutation[] = []
  for (const item of input) {
    const mutation = v.safeParse(mutationSchema, item)
    if (!mutation.success) return badRequest("Each mutation must be `{ id, op: \"insert\", value }`, `{ id, op: \"update\", key, patch }`, `{ id, op: \"delete\", key }`, or `{ id, op: \"action\", name, args }`.")
    const { output } = mutation
    mutations.push(output.op === "action" ? { ...output, args: output.args } : output)
  }
  const [wrong, subset] = readSubset(table, body.output.where)
  if (wrong !== undefined) return badRequest(wrong)
  const [stopped, scoped] = await resolveScope(resolved, request, services, subset)
  if (stopped) return fail(stopped.status, stopped.error)
  if (account !== scoped.account) return fail(409, syncErrors.SYNC_ACCOUNT_CHANGED())
  const results: SyncMutationResult[] = []
  const committed: SyncMutation[] = []
  const touched = new Set<string>()
  const applied = await duplicates(scoped, mutations.map(mutation => mutation.id))
  const columnCount = Object.keys(table.columns).length
  try {
    try {
      await applyMutations<Reads, Refusal>(mutations, {
        db: scoped.db, table, scope: scoped.scope, readOnly: scoped.definition.options.write === false, applied,
        pushLimit: (services.push?.calls ?? 40) - 3, calls: scoped.calls, spend: calls => spend(scoped, calls),
        createReads: () => new Map(),
        mergeReads: (target, source) => { for (const [k, v] of source) if (!target.has(k)) target.set(k, v) },
        async planOne(mutation, overlay, reads, prefetched) {
          const [refusal, statements] = await plan(scoped, mutation, overlay, reads, prefetched)
          if (refusal) return { refusal }
          const rawKey = mutation.op === "insert" ? mutation.value[table.key] : undefined
          const insertedKey = typeof rawKey === "string" ? rawKey : undefined
          const insertedRow = insertedKey ? overlay.get(insertedKey) : undefined
          return { statements, insertedKey, insertedIncomplete: Boolean(insertedRow && Object.keys(insertedRow).length < columnCount) }
        },
        guardSql, ledgerStatement: (id, guard) => ledgerStatement(scoped, id, guard, undefined),
        duplicates: ids => duplicates(scoped, ids), rejected,
        readOnlyRefusal: () => ({ error: syncErrors.SYNC_READ_ONLY() }),
        applyOne: mutation => apply(scoped, mutation, touched, applied),
        applyAction: mutation => apply(scoped, mutation, touched, applied),
      }, results, committed)
    }
    catch (error) {
      if (error !== deferred) throw error
    }
    scoped.calls.limit = Number.POSITIVE_INFINITY
    if (committed.length) {
      for (const name of [table.name, ...touched]) wakeLiveStreams(services.db, name)
      await maybeCompact(scoped, services)
    }
  }
  finally {
    if (committed.length) await commitHook(scoped, committed)
  }
  return await compressedJsonResponse(request, 200, { results, pull: await pull(scoped, { cursor, scope: clientScope, version, paged, after }) }, headers)
}
