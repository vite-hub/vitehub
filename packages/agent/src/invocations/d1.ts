import { normalizeAgentInvocationListOptions } from "./list-options.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { utf8ByteLength } from "../internal/invocation-observation-bytes.ts"
import { schemaIdentity } from "../internal/schema-identity.ts"
import { applyAgentInvocationStoreUpdateWithBudget, byteBoundedObservations, invocationCapabilityIds, isAppendedObservation, markAtomicTerminalReleaseStore, markBatchObservationUpdatesStore, MAX_CAPABILITY_IDS, observationLimits, serializedObservationsByteLength, terminalStatus } from "../invocations.ts"
import { summaryUsageFields } from "../usage-summary.ts"
import { fetchByIds } from "./batch-ids.ts"
import { countRetentionDue } from "./retention.ts"
import { d1AgentInvocationRetention } from "./d1-retention.ts"
import { normalizedCapabilityId, observationCapabilityId } from "./observation-priority.ts"
import { commitIncrementalSearchState, incrementalSearchableAgentInvocationText, isAppendedObservationPrefix } from "./search.ts"
import { observationRecordProjection } from "./observation-projection.ts"
import { sqlTrimWhitespaceLiteral } from "./sql-whitespace.ts"
import { registerCreateAndClaimOwner } from "./store-capabilities.ts"
import { parseStoredAgentInvocationRecord, parseStoredAgentInvocationSummary, serializeStoredAgentInvocation } from "./stored-record.ts"

import type { AgentRetentionPolicy } from "../retention.ts"
import type { AgentInvocationObservationBudgetState, AgentInvocationRecord, AgentInvocationStore, AgentInvocationStoreCreateInput, AgentInvocationSummary } from "../invocations.ts"
import type { IncrementalSearchDelta, IncrementalSearchState } from "./search.ts"

/** The D1 operations used by the journal. A Cloudflare D1Database satisfies this contract. */
export interface AgentInvocationD1Database {
  prepare(query: string): AgentInvocationD1Statement
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- Matches Cloudflare D1's batch contract; this adapter supplies result types from its own SQL projections.
  batch<T = Record<string, unknown>>(statements: AgentInvocationD1Statement[]): Promise<AgentInvocationD1Result<T>[]>
}

export interface AgentInvocationD1Statement {
  bind(...values: unknown[]): AgentInvocationD1Statement
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- Matches Cloudflare D1's all contract; this adapter supplies result types from its own SQL projections.
  all<T = Record<string, unknown>>(): Promise<AgentInvocationD1Result<T>>
}

export interface AgentInvocationD1Result<T> {
  results: T[]
  meta: { changes: number }
}

export interface D1AgentInvocationStoreOptions extends AgentRetentionPolicy {
  /** Resolved once per operation. Return the binding for the current request. */
  database: AgentInvocationD1Database | (() => AgentInvocationD1Database | Promise<AgentInvocationD1Database>)
  /** Maximum age of terminal records, such as `"14d"` or a number of milliseconds. Defaults to 30 days; false disables this limit. */
  maxAge?: AgentRetentionPolicy["maxAge"]
  /** Maximum count of terminal records. Defaults to 10,000; false disables this limit. Writes apply it on about 1 in `ceil(maxRecords / 100)` prunes, so the count can exceed it by about 1%. */
  maxRecords?: false | number
  /** Not supported. D1 reports the size of the whole app database, not the size of the journal. Use maxRecords or maxAge. */
  maxSize?: false
  /** Create the table and indexes on first use of each binding in an isolate. Defaults to true. Set false when your own migrations apply `d1AgentInvocationSchema()`. */
  migrate?: boolean
  tablePrefix?: string
}

const maximumObservationBytes = 1_000_000
const maximumRowBytes = 1_900_000
const maxCachedInvocations = 64
const maxCachedBytes = 16 * 1024 * 1024
const agePruneIntervalMs = 60_000

interface CapabilityState {
  list: string[]
  values: Set<string>
}

interface CapabilityDelta {
  added: string[]
  base?: CapabilityState
  list: string[]
  values?: Set<string>
}

interface CachedD1Invocation {
  bytes: number
  capabilityState?: CapabilityState
  observationBytes?: number
  record: AgentInvocationRecord
  revision: number
  searchState?: IncrementalSearchState
  sequence: number
}

function isolatedUpdateResult(record: AgentInvocationRecord): AgentInvocationRecord {
  let observations: AgentInvocationRecord["observations"] | undefined
  return {
    ...record,
    ...(record.workflow ? { workflow: { ...record.workflow } } : {}),
    ...(record.annotations ? { annotations: { ...record.annotations } } : {}),
    ...(record.capabilityIds ? { capabilityIds: [...record.capabilityIds] } : {}),
    ...(record.observationLimits ? { observationLimits: { ...record.observationLimits } } : {}),
    ...(record.error ? { error: structuredClone(record.error) } : {}),
    get observations() {
      return observations ??= structuredClone(record.observations)
    },
    set observations(value) {
      observations = value
    },
  }
}

const terminal = "'completed', 'failed', 'cancelled'"
const clock = "(CAST(strftime('%s', 'now') AS INTEGER) * 1000 + CAST(substr(strftime('%f', 'now'), 4) AS INTEGER))"

function tableName(prefix = "vitehub_agent_") {
  const table = `${prefix}invocations`
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) {
    throw agentDiagnostics.AGENT_R0910({ message: "[vitehub] D1 Agent Invocation tablePrefix must form an SQL identifier." })
  }
  return table
}

const needsCapabilityFallback = `(json_type(summary, '$.usageIncomplete') IS NULL OR json_array_length(summary, '$.capabilityIds') >= ${MAX_CAPABILITY_IDS})`

/** Idempotent statements that create the journal table. The store applies them on first use unless `migrate` is false. */
export function d1AgentInvocationSchema(options: Pick<D1AgentInvocationStoreOptions, "tablePrefix"> = {}): readonly string[] {
  const table = tableName(options.tablePrefix)
  return [
    `CREATE TABLE IF NOT EXISTS ${table} (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      search TEXT NOT NULL,
      summary TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      record TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0,
      claim_id TEXT,
      claim_token TEXT,
      claim_expires_at INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS ${table}_status_sequence ON ${table} (status, sequence DESC)`,
    `CREATE INDEX IF NOT EXISTS ${table}_status_updated_at ON ${table} (status, updated_at)`,
    `CREATE INDEX IF NOT EXISTS ${table}_updated_at_sequence ON ${table} (updated_at, sequence DESC)`,
    `CREATE INDEX IF NOT EXISTS ${table}_agent_name_sequence ON ${table} (agent_name, sequence DESC)`,
    `CREATE INDEX IF NOT EXISTS ${table}_agent_name_status_sequence ON ${table} (agent_name, status, sequence DESC)`,
    `CREATE INDEX IF NOT EXISTS ${table}_conversation_sequence ON ${table} (json_extract(summary, '$.origin'), json_extract(summary, '$.threadId'), sequence DESC) WHERE json_extract(summary, '$.origin') IS NOT NULL AND json_extract(summary, '$.threadId') IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS ${table}_auth_user_id ON ${table} (json_extract(summary, '$.authUserId')) WHERE json_extract(summary, '$.authUserId') IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS ${table}_conversation ON ${table} (json_extract(summary, '$.origin'), json_extract(summary, '$.threadId'), agent_name, sequence DESC) WHERE json_extract(summary, '$.threadId') IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS ${table}_triggered_by_agent_name ON ${table} (json_extract(summary, '$.annotations.triggeredBy'), agent_name) WHERE json_type(summary, '$.annotations.triggeredBy') = 'text'`,
    `CREATE INDEX IF NOT EXISTS ${table}_triggered_by_trimmed ON ${table} (trim(json_extract(summary, '$.annotations.triggeredBy'), ${sqlTrimWhitespaceLiteral}), sequence DESC) WHERE json_type(summary, '$.annotations.triggeredBy') = 'text'`,
    `CREATE INDEX IF NOT EXISTS ${table}_capability_fallback ON ${table} (agent_name) WHERE ${needsCapabilityFallback}`,
    `CREATE INDEX IF NOT EXISTS ${table}_agent_name_capability_ids ON ${table} (agent_name, json_extract(summary, '$.capabilityIds')) WHERE json_extract(summary, '$.capabilityIds') IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS ${table}_superseded_claims (
      id TEXT NOT NULL,
      claim_id TEXT NOT NULL,
      PRIMARY KEY (id, claim_id)
    )`,
    `CREATE TRIGGER IF NOT EXISTS ${table}_supersede_claim
      AFTER UPDATE OF claim_id ON ${table}
      WHEN OLD.claim_id IS NOT NULL AND NEW.claim_id IS NOT NULL AND OLD.claim_id <> NEW.claim_id
      BEGIN
        INSERT OR IGNORE INTO ${table}_superseded_claims (id, claim_id) VALUES (OLD.id, OLD.claim_id);
      END`,
    `CREATE TRIGGER IF NOT EXISTS ${table}_superseded_claims_delete
      AFTER DELETE ON ${table}
      BEGIN
        DELETE FROM ${table}_superseded_claims WHERE id = OLD.id;
      END`,
    `CREATE TABLE IF NOT EXISTS ${table}_steps (
      id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (id, key)
    )`,
    `CREATE TRIGGER IF NOT EXISTS ${table}_steps_delete
      AFTER DELETE ON ${table}
      BEGIN
        DELETE FROM ${table}_steps WHERE id = OLD.id;
      END`,
    `CREATE TRIGGER IF NOT EXISTS ${table}_steps_terminal
      AFTER UPDATE OF status ON ${table}
      WHEN NEW.status IN ('completed', 'failed', 'cancelled')
      BEGIN
        DELETE FROM ${table}_steps WHERE id = NEW.id;
      END`,
  ]
}

interface RecordRow {
  sequence: number
  record: string
  revision: number
}

function record(row: RecordRow): AgentInvocationRecord {
  return parseStoredAgentInvocationRecord(row.record, row.sequence, "D1")
}

function summary(row: { sequence: number, summary: string }): AgentInvocationSummary {
  return parseStoredAgentInvocationSummary(row.summary, row.sequence, "D1")
}

function serializeInvocation(input: Omit<AgentInvocationSummary, "cursor">): string {
  if (input.error !== undefined) return serializeStoredAgentInvocation(input)
  try {
    return JSON.stringify(input)
  }
  catch {
    return serializeStoredAgentInvocation(input)
  }
}

function sameCapabilityPrefix(previous: readonly string[], next: readonly string[] | undefined): boolean {
  if (previous.length === 0) return true
  if (!next || next.length < previous.length) return false
  for (let index = 0; index < previous.length; index++) {
    if (next[index] !== previous[index]) return false
  }
  return true
}

function incrementalCapabilityIds(
  input: AgentInvocationStoreCreateInput,
  previousState?: CapabilityState,
  previousSearch?: IncrementalSearchState,
): CapabilityDelta {
  if (
    previousState
    && previousSearch
    && isAppendedObservationPrefix(previousSearch.observations, input.observations)
    && sameCapabilityPrefix(previousState.list, input.capabilityIds)
  ) {
    const added: string[] = []
    const addedSet = new Set<string>()
    const add = (value: unknown) => {
      if (previousState.values.size + added.length >= MAX_CAPABILITY_IDS) return
      const id = normalizedCapabilityId(value)
      if (!id || previousState.values.has(id) || addedSet.has(id)) return
      addedSet.add(id)
      added.push(id)
    }
    if (input.capabilityIds) {
      for (let index = previousState.list.length; index < input.capabilityIds.length; index++) {
        add(input.capabilityIds[index])
      }
    }
    for (let index = previousSearch.indexedCount; index < input.observations.length; index++) {
      if (previousState.values.size + added.length >= MAX_CAPABILITY_IDS) break
      add(observationCapabilityId(input.observations[index]))
    }
    return {
      added,
      base: previousState,
      list: added.length ? [...previousState.list, ...added] : previousState.list,
    }
  }
  const list = invocationCapabilityIds(input)
  return { added: [], list, values: new Set(list) }
}

function commitCapabilityDelta(delta: CapabilityDelta): CapabilityState {
  if (delta.values) return { list: delta.list, values: delta.values }
  const state = delta.base!
  if (delta.added.length) {
    for (let index = 0; index < delta.added.length; index++) {
      const id = delta.added[index]!
      state.values.add(id)
      state.list.push(id)
    }
  }
  return state
}

function columns(
  input: AgentInvocationStoreCreateInput,
  previousSearch?: IncrementalSearchState,
  previousCapability?: CapabilityState,
): { capabilityDelta: CapabilityDelta, searchDelta: IncrementalSearchDelta, values: string[] } {
  const { observations: _observations, ...metadata } = input
  const capabilityDelta = incrementalCapabilityIds(input, previousCapability, previousSearch)
  const search = incrementalSearchableAgentInvocationText(input, previousSearch)
  const summaryMetadata: Omit<AgentInvocationSummary, "cursor"> = {
    ...metadata,
    ...(capabilityDelta.list.length ? { capabilityIds: capabilityDelta.list } : {}),
    ...summaryUsageFields(input),
  }
  return {
    capabilityDelta,
    searchDelta: search.delta,
    values: [input.status, input.agentName || "", search.text, serializeInvocation(summaryMetadata), input.updatedAt, serializeInvocation(input)],
  }
}

function computeRowBytes(id: string, values: readonly string[], recordBytes: number): number {
  return utf8ByteLength(id) + utf8ByteLength(values[0]!) + utf8ByteLength(values[1]!) + utf8ByteLength(values[2]!) + utf8ByteLength(values[3]!) + utf8ByteLength(values[4]!) + recordBytes
}

function fitRecord(
  input: AgentInvocationStoreCreateInput,
  append = false,
  budgetState?: AgentInvocationObservationBudgetState,
  previousSearch?: IncrementalSearchState,
  previousCapability?: CapabilityState,
) {
  const limits = observationLimits(input.observationLimits)
  limits.maxBytes = Math.min(limits.maxBytes, maximumObservationBytes)
  const retained = budgetState?.bytes !== undefined && budgetState.bytes <= limits.maxBytes
    ? { observations: input.observations, truncated: false }
    : byteBoundedObservations(input.observations, limits)
  if (append && retained.truncated) throw agentDiagnostics.AGENT_R0912({ message: "[vitehub] D1 Agent Invocation byte capacity reached; evidence was not appended." })
  let stored = {
    ...input,
    observationLimits: limits,
    observations: retained.observations,
    ...(retained.truncated ? { observationsTruncated: true } : {}),
  }
  let columnResult = columns(stored, retained.truncated ? undefined : previousSearch, retained.truncated ? undefined : previousCapability)
  let recordBytes = utf8ByteLength(columnResult.values[5]!)
  let totalRowBytes = computeRowBytes(stored.id, columnResult.values, recordBytes)
  let rowTrimmed = false
  if (totalRowBytes > maximumRowBytes) {
    if (append) throw agentDiagnostics.AGENT_R0913({ message: "[vitehub] D1 Agent Invocation row byte capacity reached; evidence was not appended." })
    stored = { ...stored, observations: stored.observations.filter(isAppendedObservation), observationsTruncated: true }
    columnResult = columns(stored)
    recordBytes = utf8ByteLength(columnResult.values[5]!)
    totalRowBytes = computeRowBytes(stored.id, columnResult.values, recordBytes)
    rowTrimmed = true
  }
  if (totalRowBytes > maximumRowBytes) {
    throw agentDiagnostics.AGENT_R0914({ message: "[vitehub] D1 Agent Invocation metadata exceeds the row byte limit while preserving appended evidence. Reduce metadata before storing this record." })
  }
  const observationBytes = rowTrimmed || retained.truncated
    ? serializedObservationsByteLength(stored.observations)
    : budgetState?.bytes
  return {
    capabilityDelta: columnResult.capabilityDelta,
    observationBytes,
    recordBytes,
    searchDelta: columnResult.searchDelta,
    stored,
    values: columnResult.values,
  }
}

/** D1 journal with atomic batches and optimistic updates across Worker isolates. Creates its table on first use unless `migrate` is false. */
export function createD1AgentInvocationStore(options: D1AgentInvocationStoreOptions): Required<Omit<AgentInvocationStore, "open">> {
  const table = tableName(options.tablePrefix)
  const schema = d1AgentInvocationSchema(options)
  const { maxAgeMs, maxRecords } = d1AgentInvocationRetention(options)
  const migrated = new WeakSet<object>()
  const caches = new WeakMap<object, Map<string, CachedD1Invocation>>()
  const cacheBytes = new WeakMap<object, number>()
  const lastAgePrunedAt = new WeakMap<object, number>()
  const activeCache = (key: object) => {
    let map = caches.get(key)
    if (!map) caches.set(key, map = new Map())
    return map
  }
  const cachedInvocation = (db: AgentInvocationD1Database, id: string) => caches.get(schemaIdentity(db))?.get(id)
  const forget = (db: AgentInvocationD1Database, id: string) => {
    const key = schemaIdentity(db)
    const map = caches.get(key)
    const previous = map?.get(id)
    if (!previous || !map) return
    map.delete(id)
    cacheBytes.set(key, Math.max(0, (cacheBytes.get(key) ?? 0) - previous.bytes))
  }
  const remember = (db: AgentInvocationD1Database, id: string, entry: CachedD1Invocation) => {
    forget(db, id)
    if (entry.bytes > maxCachedBytes) return
    const key = schemaIdentity(db)
    const map = activeCache(key)
    let total = (cacheBytes.get(key) ?? 0) + entry.bytes
    map.set(id, entry)
    while (map.size > maxCachedInvocations || total > maxCachedBytes) {
      const oldestKey = map.keys().next().value
      if (oldestKey === undefined) break
      const oldest = map.get(oldestKey)!
      map.delete(oldestKey)
      total = Math.max(0, total - oldest.bytes)
    }
    cacheBytes.set(key, total)
  }
  const ageRetentionDue = (db: AgentInvocationD1Database, now: number) => {
    if (maxAgeMs === false) return false
    const last = lastAgePrunedAt.get(schemaIdentity(db))
    return last === undefined || now - last >= agePruneIntervalMs
  }
  const markAgePruned = (db: AgentInvocationD1Database, now: number) => {
    lastAgePrunedAt.set(schemaIdentity(db), now)
  }
  const database = async () => {
    const db = typeof options.database === "function" ? await options.database() : options.database
    const key = schemaIdentity(db)
    if (options.migrate !== false && !migrated.has(key)) {
      await db.batch(schema.map(statement => db.prepare(statement)))
      migrated.add(key)
    }
    return db
  }
  const ageSelection = (updatedBefore: string) => ({ values: [updatedBefore], where: `status IN (${terminal}) AND updated_at < ?` })
  const countSelection = (limit: number) => ({
    values: [limit - 1],
    where: `status IN (${terminal}) AND sequence < (SELECT sequence FROM ${table} WHERE status = 'completed'
      UNION ALL SELECT sequence FROM ${table} WHERE status = 'failed'
      UNION ALL SELECT sequence FROM ${table} WHERE status = 'cancelled'
      ORDER BY sequence DESC LIMIT 1 OFFSET ?)`,
  })
  const pruneSelections = (count: boolean, updatedBefore?: string, age = true) => {
    if (updatedBefore !== undefined) return [ageSelection(updatedBefore)]
    return [
      ...(count && maxRecords !== false ? [countSelection(maxRecords)] : []),
      ...(age && maxAgeMs !== false ? [ageSelection(new Date(Date.now() - maxAgeMs).toISOString())] : []),
    ]
  }
  const prune = (db: AgentInvocationD1Database, count: boolean, age = true) =>
    pruneSelections(count, undefined, age).map(selection => db.prepare(`DELETE FROM ${table} WHERE ${selection.where}`).bind(...selection.values))
  const store: Required<Omit<AgentInvocationStore, "open">> = {
    async create(input) {
      const fitted = fitRecord(input)
      const db = await database()
      const now = Date.now()
      const count = countRetentionDue(maxRecords)
      const age = ageRetentionDue(db, now)
      const before = prune(db, count, age)
      const ended = terminalStatus(input.status)
      const results = await db.batch<RecordRow>([
        ...before,
        db.prepare(`INSERT OR IGNORE INTO ${table} (id, status, agent_name, search, summary, updated_at, record) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(fitted.stored.id, ...fitted.values),
        ...(ended ? prune(db, count, age) : []),
        db.prepare(`SELECT sequence, record, revision FROM ${table} WHERE id = ?`).bind(input.id),
      ])
      if (age) markAgePruned(db, now)
      const row = results.at(-1)?.results[0]
      if (!row) throw agentDiagnostics.AGENT_R0915({ message: `[vitehub] D1 Agent Invocation ${JSON.stringify(input.id)} was removed by retention.` })
      const created = results[before.length]!.meta.changes > 0
      const parsed = record(row)
      if (terminalStatus(parsed.status)) {
        forget(db, input.id)
        return { created, record: parsed }
      }
      remember(db, input.id, {
        bytes: utf8ByteLength(row.record),
        ...(created ? { capabilityState: commitCapabilityDelta(fitted.capabilityDelta), searchState: commitIncrementalSearchState({ ...fitted.searchDelta, observations: parsed.observations }) } : {}),
        observationBytes: serializedObservationsByteLength(parsed.observations),
        record: parsed,
        revision: row.revision,
        sequence: row.sequence,
      })
      return { created, record: isolatedUpdateResult(parsed) }
    },
    async createAndClaim(input, claimId, leaseMs, claimOptions) {
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) throw agentDiagnostics.AGENT_R0916({ message: "[vitehub] D1 Agent Invocation leaseMs must be a positive safe integer." })
      if (utf8ByteLength(claimId) > 512) throw agentDiagnostics.AGENT_R0917({ message: "[vitehub] D1 Agent Invocation claimId must be at most 512 UTF-8 bytes." })
      if (
        claimOptions?.expectedCursor !== undefined
        || (claimOptions?.expectedTraceId !== undefined && claimOptions.expectedTraceId !== input.traceId)
      ) {
        const created = await store.create(input)
        const claimed = await store.claim(created.record.id, claimId, leaseMs, claimOptions)
        return { ...created, claimed }
      }
      const fitted = fitRecord(input)
      const db = await database()
      const now = Date.now()
      const count = countRetentionDue(maxRecords)
      const age = ageRetentionDue(db, now)
      const before = prune(db, count, age)
      const ended = terminalStatus(input.status)
      const after = ended ? prune(db, count, age) : []
      const insertStatement = db.prepare(`INSERT OR IGNORE INTO ${table} (id, status, agent_name, search, summary, updated_at, record, claim_id, claim_token, claim_expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${clock} + ?) RETURNING sequence, revision`)
        .bind(fitted.stored.id, ...fitted.values, claimId, crypto.randomUUID(), leaseMs)
      let insertedRow: { sequence: number, revision: number } | undefined
      let survivedAfterPrune = true
      if (before.length === 0 && after.length === 0) {
        const result = await insertStatement.all<{ sequence: number, revision: number }>()
        insertedRow = result.results[0]
      }
      else {
        const statements = after.length
          ? [...before, insertStatement, ...after, db.prepare(`SELECT sequence, revision FROM ${table} WHERE id = ?`).bind(input.id)]
          : [...before, insertStatement]
        const results = await db.batch<{ sequence: number, revision: number }>(statements)
        insertedRow = results[before.length]?.results[0]
        if (after.length) survivedAfterPrune = Boolean(results.at(-1)?.results[0])
      }
      if (age) markAgePruned(db, now)
      if (insertedRow) {
        if (!survivedAfterPrune) {
          throw agentDiagnostics.AGENT_R0915({ message: `[vitehub] D1 Agent Invocation ${JSON.stringify(input.id)} was removed by retention.` })
        }
        const createdRecord: AgentInvocationRecord = fitted.stored.error !== undefined
          ? parseStoredAgentInvocationRecord(fitted.values[5]!, insertedRow.sequence, "D1")
          : { ...fitted.stored, cursor: String(insertedRow.sequence) }
        if (ended) {
          forget(db, input.id)
          return { claimed: true, created: true, record: createdRecord }
        }
        remember(db, input.id, {
          bytes: fitted.recordBytes,
          capabilityState: commitCapabilityDelta(fitted.capabilityDelta),
          observationBytes: fitted.observationBytes ?? serializedObservationsByteLength(createdRecord.observations),
          record: createdRecord,
          revision: insertedRow.revision,
          searchState: commitIncrementalSearchState(fitted.searchDelta),
          sequence: insertedRow.sequence,
        })
        return { claimed: true, created: true, record: isolatedUpdateResult(createdRecord) }
      }
      const selected = await db.prepare(`SELECT sequence, record, revision FROM ${table} WHERE id = ?`).bind(input.id).all<RecordRow>()
      const row = selected.results[0]
      if (!row) throw agentDiagnostics.AGENT_R0915({ message: `[vitehub] D1 Agent Invocation ${JSON.stringify(input.id)} was removed by retention.` })
      const existing = record(row)
      if (terminalStatus(existing.status)) {
        forget(db, input.id)
      }
      else {
        remember(db, input.id, {
          bytes: utf8ByteLength(row.record),
          observationBytes: serializedObservationsByteLength(existing.observations),
          record: existing,
          revision: row.revision,
          sequence: row.sequence,
        })
      }
      const claimed = await store.claim(input.id, claimId, leaseMs, claimOptions)
      return { claimed, created: false, record: terminalStatus(existing.status) ? existing : isolatedUpdateResult(existing) }
    },
    async delete(id) {
      const db = await database()
      forget(db, id)
      const results = await db.batch<{ id: string }>([
        db.prepare(`DELETE FROM ${table} WHERE id = ? AND status IN (${terminal})`).bind(id),
        db.prepare(`SELECT id FROM ${table} WHERE id = ?`).bind(id),
      ])
      if (results[0]!.meta.changes > 0) return "deleted"
      return results[1]!.results.length ? "not-terminal" : "not-found"
    },
    async deleteUser(userId) {
      const db = await database()
      const result = await db.prepare(`DELETE FROM ${table} WHERE json_extract(summary, '$.authUserId') = ? RETURNING id`).bind(userId).all<{ id: string }>()
      const ids = result.results.map(row => row.id)
      for (const id of ids) forget(db, id)
      return ids
    },
    async prune(pruneOptions) {
      const dryRun = pruneOptions.dryRun === true
      const selections = pruneSelections(true, pruneOptions.updatedBefore)
      if (!selections.length) return { dryRun, ids: [] }
      const db = await database()
      if (dryRun) {
        const result = await db.prepare(`${selections.map(selection => `SELECT id, sequence FROM ${table} WHERE ${selection.where}`).join(" UNION ")} ORDER BY sequence`)
          .bind(...selections.flatMap<number | string>(selection => selection.values)).all<{ id: string }>()
        return { dryRun, ids: result.results.map(row => row.id) }
      }
      const results = await db.batch<{ id: string }>(selections.map(selection => db.prepare(`DELETE FROM ${table} WHERE ${selection.where} RETURNING id`).bind(...selection.values)))
      const ids = results.flatMap(result => result.results.map(row => row.id))
      for (const id of ids) forget(db, id)
      return { dryRun, ids }
    },
    async get(id, options) {
      const db = await database()
      const projection = observationRecordProjection(options)
      const result = await db.prepare(`SELECT sequence, ${projection.sql} AS record, revision FROM ${table} WHERE id = ?`).bind(...projection.args, id).all<RecordRow>()
      return result.results[0] ? record(result.results[0]) : undefined
    },
    async getMany(ids, options) {
      const db = await database()
      const projection = observationRecordProjection(options)
      return await fetchByIds(ids, async (chunk) => {
        const result = await db.prepare(`SELECT sequence, ${projection.sql} AS record, revision FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`).bind(...projection.args, JSON.stringify(chunk)).all<RecordRow>()
        return result.results.map(record)
      })
    },
    async getSummary(id) {
      const db = await database()
      const result = await db.prepare(`SELECT sequence, summary FROM ${table} WHERE id = ?`).bind(id).all<{ sequence: number, summary: string }>()
      return result.results[0] ? summary(result.results[0]) : undefined
    },
    async getSummaries(ids) {
      const db = await database()
      return await fetchByIds(ids, async (chunk) => {
        const result = await db.prepare(`SELECT sequence, summary FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(chunk)).all<{ sequence: number, summary: string }>()
        return result.results.map(summary)
      })
    },
    async claim(id, claimId, leaseMs, claimOptions) {
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) throw agentDiagnostics.AGENT_R0916({ message: "[vitehub] D1 Agent Invocation leaseMs must be a positive safe integer." })
      if (utf8ByteLength(claimId) > 512) throw agentDiagnostics.AGENT_R0917({ message: "[vitehub] D1 Agent Invocation claimId must be at most 512 UTF-8 bytes." })
      const db = await database()
      const expectedClaimIds = claimOptions?.expectedClaimIds === undefined ? null : JSON.stringify(claimOptions.expectedClaimIds)
      const expectedTraceId = claimOptions?.expectedTraceId ?? null
      const expectedCursor = claimOptions?.expectedCursor === undefined ? null : Number(claimOptions.expectedCursor)
      const result = await db.prepare(`UPDATE ${table} SET revision = revision + 1, claim_id = ?, claim_token = ?, claim_expires_at = ${clock} + ?
        WHERE id = ? AND (? IS NULL OR sequence = ?) AND (? IS NULL OR json_extract(record, '$.traceId') = ?)
          AND NOT EXISTS (SELECT 1 FROM ${table}_superseded_claims WHERE id = ? AND claim_id = ?) AND (claim_id IS NULL
          OR (? IS NOT NULL AND claim_id IN (SELECT value FROM json_each(?)))
          OR (? IS NULL AND (? = 1 OR claim_id = ? OR claim_expires_at <= ${clock} OR (? IS NOT NULL AND claim_token = ?))))
        RETURNING sequence, revision`)
        .bind(claimId, crypto.randomUUID(), leaseMs, id, expectedCursor, expectedCursor, expectedTraceId, expectedTraceId, id, claimId, expectedClaimIds, expectedClaimIds, expectedClaimIds, claimOptions?.replaceExisting ? 1 : 0, claimId, claimOptions?.replaceClaimToken ?? null, claimOptions?.replaceClaimToken ?? null).all<{ sequence: number, revision: number }>()
      const claimed = result.meta.changes > 0 || result.results.length > 0
      if (claimed) {
        const row = result.results[0]
        const cached = cachedInvocation(db, id)
        if (row && cached && cached.sequence === row.sequence && cached.revision + 1 === row.revision) {
          cached.revision = row.revision
        }
        else forget(db, id)
      }
      return claimed
    },
    async getClaimToken(id) {
      const db = await database()
      const result = await db.prepare(`SELECT claim_token FROM ${table} WHERE id = ?`).bind(id).all<{ claim_token: string | null }>()
      return result.results[0]?.claim_token ?? undefined
    },
    async release(id, claimId) {
      const db = await database()
      forget(db, id)
      await db.prepare(`UPDATE ${table} SET revision = revision + 1, claim_id = NULL, claim_token = NULL, claim_expires_at = NULL WHERE id = ? AND claim_id = ?`).bind(id, claimId).all()
    },
    async update(id, input, claimId) {
      const db = await database()
      const claimFilter = claimId === undefined ? "" : " AND claim_id = ?"
      const identity = claimId === undefined ? [id] : [id, claimId]
      const count = countRetentionDue(maxRecords)
      const writeRow = async (
        row: { sequence: number, revision: number },
        current: AgentInvocationRecord,
        optimistic: boolean,
        cachedEntry?: CachedD1Invocation,
      ): Promise<{ record: AgentInvocationRecord } | undefined> => {
        const budgetState: AgentInvocationObservationBudgetState = {
          bytes: cachedEntry?.observationBytes ?? serializedObservationsByteLength(current.observations),
        }
        const updated = applyAgentInvocationStoreUpdateWithBudget(current, input, budgetState)
        if (updated === current) {
          if (optimistic) return undefined
          return { record: isolatedUpdateResult(current) }
        }
        const { cursor: _cursor, ...inputRecord } = updated
        let fitted: ReturnType<typeof fitRecord>
        try {
          fitted = fitRecord(
            inputRecord,
            input.appendObservation !== undefined || input.appendObservations !== undefined,
            budgetState,
            cachedEntry?.searchState,
            cachedEntry?.capabilityState,
          )
        }
        catch (error) {
          if (input.appendObservations && agentDiagnostics.is(error) && error.code === "AGENT_R0913") {
            if (optimistic) return undefined
            return { record: isolatedUpdateResult(current) }
          }
          throw error
        }
        const ended = terminalStatus(updated.status)
        const releaseSql = input.releaseClaim && claimId !== undefined && ended
          ? ", claim_id = NULL, claim_token = NULL, claim_expires_at = NULL"
          : ""
        const now = Date.now()
        const age = ended && ageRetentionDue(db, now)
        const updateStatement = db.prepare(`UPDATE ${table} SET status = ?, agent_name = ?, search = ?, summary = ?, updated_at = ?, record = ?, revision = revision + 1${releaseSql}
          WHERE id = ?${claimFilter} AND sequence = ? AND revision = ? RETURNING sequence, revision`).bind(...fitted.values, ...identity, row.sequence, row.revision)
        const pruneStatements = ended ? prune(db, count, age) : []
        const updateResult = pruneStatements.length
          ? (await db.batch<{ sequence: number, revision: number }>([updateStatement, ...pruneStatements]))[0]
          : await updateStatement.all<{ sequence: number, revision: number }>()
        const nextRow = updateResult?.results[0]
        if (!nextRow) {
          forget(db, id)
          return undefined
        }
        if (age) markAgePruned(db, now)
        const nextRecord: AgentInvocationRecord = { ...fitted.stored, cursor: String(nextRow.sequence) }
        if (ended) {
          forget(db, id)
          return { record: isolatedUpdateResult(nextRecord) }
        }
        remember(db, id, {
          bytes: fitted.recordBytes,
          capabilityState: commitCapabilityDelta(fitted.capabilityDelta),
          observationBytes: fitted.observationBytes,
          record: nextRecord,
          revision: nextRow.revision,
          searchState: commitIncrementalSearchState(fitted.searchDelta),
          sequence: nextRow.sequence,
        })
        return { record: isolatedUpdateResult(nextRecord) }
      }
      const cached = cachedInvocation(db, id)
      if (cached) {
        const fast = await writeRow({ sequence: cached.sequence, revision: cached.revision }, cached.record, true, cached)
        if (fast) return fast.record
        forget(db, id)
      }
      let sequence: number | undefined
      for (let attempt = 0; attempt < 32; attempt++) {
        const selected = await db.prepare(`SELECT sequence, record, revision FROM ${table} WHERE id = ?${claimFilter}`).bind(...identity).all<RecordRow>()
        const row = selected.results[0]
        if (!row || (sequence !== undefined && sequence !== row.sequence)) {
          forget(db, id)
          return undefined
        }
        sequence = row.sequence
        const current = record(row)
        const written = await writeRow(row, current, false)
        if (written) return written.record
      }
      throw agentDiagnostics.AGENT_R0918({ message: `[vitehub] D1 Agent Invocation ${JSON.stringify(id)} update exceeded 32 concurrent write retries.` })
    },
    async putStep(id, claimId, step) {
      const db = await database()
      const result = await db.prepare(`INSERT OR IGNORE INTO ${table}_steps (id, key, value)
        SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND claim_id = ? AND status NOT IN ('completed', 'failed', 'cancelled'))`)
        .bind(id, step.key, step.value, id, claimId).all()
      return result.meta.changes > 0
    },
    async getSteps(id) {
      const db = await database()
      const result = await db.prepare(`SELECT key, value FROM ${table}_steps WHERE id = ? ORDER BY rowid`).bind(id).all<{ key: string, value: string }>()
      return result.results.map(row => ({ key: row.key, value: row.value }))
    },
    async list(input = {}) {
      const listOptions = normalizeAgentInvocationListOptions(input, {
        sequenceCursor: true,
        diagnostics: {
          limit: agentDiagnostics.AGENT_R0919,
          searchType: agentDiagnostics.AGENT_R0619,
          searchLength: agentDiagnostics.AGENT_R0921,
          cursor: agentDiagnostics.AGENT_R0920,
        },
      })
      const { limit: pageSize, search } = listOptions
      const before = listOptions.cursor === undefined ? undefined : Number(listOptions.cursor)
      const statuses = listOptions.status === undefined ? [] : Array.isArray(listOptions.status) ? listOptions.status : [listOptions.status]
      if (Array.isArray(listOptions.status) && !statuses.length) return { invocations: [] }
      const updatedSince = typeof listOptions.updatedSince === "string" ? listOptions.updatedSince : undefined
      const agentName = listOptions.agentName?.trim()
      const triggeredBy = listOptions.triggeredBy?.trim()
      const useUpdatedSinceIndex = updatedSince !== undefined && updatedSince !== "" && !agentName && !listOptions.conversation && !triggeredBy
      const filters: string[] = []
      const values: (number | string)[] = []
      if (before !== undefined) {
        filters.push(useUpdatedSinceIndex ? "+sequence < ?" : "sequence < ?")
        values.push(before)
      }
      if (statuses.length) {
        filters.push(`status IN (${statuses.map(() => "?").join(", ")})`)
        values.push(...statuses)
      }
      if (updatedSince !== undefined) {
        filters.push("updated_at >= ?")
        values.push(updatedSince)
      }
      if (agentName) {
        filters.push("agent_name = ?")
        values.push(agentName)
      }
      if (listOptions.conversation) {
        filters.push("json_extract(summary, '$.threadId') = ? AND json_extract(summary, '$.origin') = ?")
        values.push(listOptions.conversation.threadId, listOptions.conversation.origin)
      }
      if (listOptions.capabilityId?.trim()) {
        filters.push(`(EXISTS (SELECT 1 FROM json_each(json_extract(summary, '$.capabilityIds')) WHERE value = ?)
          OR (${needsCapabilityFallback} AND EXISTS (
            SELECT 1 FROM json_each(record, '$.observations')
            WHERE json_extract(value, '$.attributes."capability.id"') = ?
          )))`)
        values.push(listOptions.capabilityId.trim(), listOptions.capabilityId.trim())
      }
      if (triggeredBy) {
        filters.push(`json_type(summary, '$.annotations.triggeredBy') = 'text' AND trim(json_extract(summary, '$.annotations.triggeredBy'), ${sqlTrimWhitespaceLiteral}) = ?`)
        values.push(triggeredBy)
      }
      if (search) {
        filters.push("search LIKE ? ESCAPE '\\'")
        values.push(`%${search.toLowerCase().replace(/[\\%_]/g, match => `\\${match}`)}%`)
      }
      const db = await database()
      const where = filters.length ? ` WHERE ${filters.join(" AND ")}` : ""
      const sql = useUpdatedSinceIndex
        ? `SELECT sequence, summary FROM ${table} WHERE sequence IN (SELECT sequence FROM ${table}${where} ORDER BY +sequence DESC LIMIT ?) ORDER BY sequence DESC`
        : `SELECT sequence, summary FROM ${table}${where} ORDER BY sequence DESC LIMIT ?`
      const result = await db.prepare(sql)
        .bind(...values, pageSize + 1).all<{ sequence: number, summary: string }>()
      const invocations = result.results.slice(0, pageSize).map(summary)
      return { ...(result.results.length > pageSize ? { cursor: invocations.at(-1)!.cursor } : {}), invocations }
    },
    async listAgentNames() {
      const db = await database()
      const result = await db.prepare(`SELECT DISTINCT agent_name FROM ${table} WHERE agent_name <> '' ORDER BY agent_name`).all<{ agent_name: string }>()
      return result.results.map(row => row.agent_name)
    },
    async listCapabilityIds(agentName) {
      const db = await database()
      const selectedAgent = agentName?.trim()
      const result = await db.prepare(`SELECT trim(capability.value) AS capability_id
        FROM ${table}, json_each(json_extract(summary, '$.capabilityIds')) AS capability
        WHERE json_extract(summary, '$.capabilityIds') IS NOT NULL
          AND capability.type = 'text'
          AND trim(capability.value) <> ''${selectedAgent ? " AND agent_name = ?" : ""}
        UNION
        SELECT trim(json_extract(observation.value, '$.attributes."capability.id"')) AS capability_id
        FROM ${table}, json_each(record, '$.observations') AS observation
        WHERE ${needsCapabilityFallback}
          AND json_type(observation.value, '$.attributes."capability.id"') = 'text'
          AND trim(json_extract(observation.value, '$.attributes."capability.id"')) <> ''${selectedAgent ? " AND agent_name = ?" : ""}
        ORDER BY capability_id`)
        .bind(...(selectedAgent ? [selectedAgent, selectedAgent] : [])).all<{ capability_id: string }>()
      return result.results.map(row => row.capability_id)
    },
    async listTriggeredBy(agentName) {
      const db = await database()
      const selectedAgent = agentName?.trim()
      const result = await db.prepare(`SELECT DISTINCT json_extract(summary, '$.annotations.triggeredBy') AS triggered_by
        FROM ${table}
        WHERE json_type(summary, '$.annotations.triggeredBy') = 'text'
          AND trim(json_extract(summary, '$.annotations.triggeredBy')) <> ''${selectedAgent ? " AND agent_name = ?" : ""}
        ORDER BY triggered_by`)
        .bind(...(selectedAgent ? [selectedAgent] : [])).all<{ triggered_by: string }>()
      return result.results.map(row => row.triggered_by)
    },
  }
  return markAtomicTerminalReleaseStore(markBatchObservationUpdatesStore(registerCreateAndClaimOwner(store)))
}
