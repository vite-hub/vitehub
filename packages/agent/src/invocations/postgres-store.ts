import { invariantError } from "@vite-hub/internal/invariant"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { utf8ByteLength } from "../internal/invocation-observation-bytes.ts"
import { schemaIdentity } from "../internal/schema-identity.ts"
import { applyAgentInvocationStoreUpdateWithBudget, markAtomicTerminalReleaseStore, markBatchObservationUpdatesStore, serializedObservationsByteLength, terminalStatus } from "../invocations.ts"
import { summaryUsageFields } from "../usage-summary.ts"
import { fetchByIds } from "./batch-ids.ts"
import { d1AgentInvocationRetention } from "./d1-retention.ts"
import { normalizeAgentInvocationListOptions } from "./list-options.ts"
import { observationRowChanges, parsedObservation } from "./observation-rows.ts"
import { postgresSummaryMatch } from "./postgres-summary.ts"
import { postgresAgentInvocationTableNames } from "./postgres-table-names.ts"
import { countRetentionDue, createAgeRetentionCadence } from "./retention.ts"
import { commitIncrementalSearchState, incrementalSearchableAgentInvocationText, isAppendedObservationPrefix } from "./search.ts"
import { sqlTrimWhitespace, sqlTrimWhitespaceLiteral } from "./sql-whitespace.ts"
import { registerCreateAndClaimOwner } from "./store-capabilities.ts"
import { parseStoredAgentInvocationRecord, parseStoredAgentInvocationSummary, serializeStoredAgentInvocation, storedRecord } from "./stored-record.ts"

import type { AgentInvocationGetOptions, AgentInvocationObservationBudgetState, AgentInvocationRecord, AgentInvocationStore, AgentInvocationSummary } from "../invocations.ts"
import type { AgentRetentionPolicy } from "../retention.ts"
import type { ObservationRow } from "./observation-rows.ts"
import type { IncrementalSearchDelta, IncrementalSearchState } from "./search.ts"
import type { TraceEventLogEntry } from "@vite-hub/runtime"

type PostgresValue = boolean | number | string | null
type PostgresRow = Record<string, unknown>

/** The postgres.js calls that the journal uses. A postgres.js `Sql` client and its transaction client satisfy it. */
export interface AgentInvocationPostgresQuery {
  unsafe(query: string, parameters?: PostgresValue[]): PromiseLike<readonly PostgresRow[]>
}

export interface AgentInvocationPostgresClient extends AgentInvocationPostgresQuery {
  begin<T>(run: (sql: AgentInvocationPostgresQuery) => Promise<T>): PromiseLike<T>
}

export interface PostgresAgentInvocationStoreOptions extends AgentRetentionPolicy {
  /** Resolved once per operation, so a host can give each request its own client. */
  client: () => AgentInvocationPostgresClient | Promise<AgentInvocationPostgresClient>
  /** ViteHub Database name, for diagnostics. */
  database?: string
  maxRecords?: false | number
  /** Not supported. The Database holds other tables. Use maxRecords or maxAge. */
  maxSize?: false
  tablePrefix?: string
}

const terminalStatuses = ["completed", "failed", "cancelled"] as const
const terminal = terminalStatuses.map(status => `'${status}'`).join(", ")
const observationInsertChunkSize = 200
const maxCachedActiveInvocations = 64
const maxCachedObservationBytes = 32 * 1024 * 1024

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

interface CachedActiveInvocation {
  bytes: number
  capabilityState?: CapabilityState
  client: WeakRef<object>
  maxPosition: number
  observationBytes: number
  revision: number
  searchState?: IncrementalSearchState
  stored: AgentInvocationRecord
  tableId: string
  id: string
  lastSearch: string
  lastCapabilities: string
  rawRecord: string
  rows: ObservationRow[]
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

function serialize(value: unknown): string {
  try {
    return JSON.stringify(value)
  }
  catch {
    return JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? String(item) : item)
  }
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

function plainText(value: string): string {
  return value.includes("\u0000") ? value.replaceAll("\u0000", "") : value
}

function normalizePgCapabilityId(value: unknown): string | undefined {
  const id = typeof value === "string" ? value.trim() : ""
  return id && !id.includes("\u0000") ? id : undefined
}

function sameCapabilityPrefix(previous: readonly string[], next: readonly string[] | undefined): boolean {
  if (previous.length === 0) return true
  if (!next || next.length < previous.length) return false
  for (let index = 0; index < previous.length; index++) {
    if (next[index] !== previous[index]) return false
  }
  return true
}

function capabilityIds(
  record: Omit<AgentInvocationRecord, "cursor">,
  previousState?: CapabilityState,
  previousSearch?: IncrementalSearchState,
): CapabilityDelta {
  if (
    previousState
    && previousSearch
    && isAppendedObservationPrefix(previousSearch.observations, record.observations)
    && sameCapabilityPrefix(previousState.list, record.capabilityIds)
  ) {
    const added: string[] = []
    const addedSet = new Set<string>()
    const add = (value: unknown) => {
      const id = normalizePgCapabilityId(value)
      if (!id || previousState.values.has(id) || addedSet.has(id)) return
      addedSet.add(id)
      added.push(id)
    }
    if (record.capabilityIds) {
      for (let index = previousState.list.length; index < record.capabilityIds.length; index++) {
        add(record.capabilityIds[index])
      }
    }
    for (let index = previousSearch.indexedCount; index < record.observations.length; index++) {
      add(record.observations[index]?.attributes?.["capability.id"])
    }
    return {
      added,
      base: previousState,
      list: added.length ? [...previousState.list, ...added] : previousState.list,
    }
  }
  const ids = new Set<string>()
  const add = (value: unknown) => {
    const id = normalizePgCapabilityId(value)
    if (id) ids.add(id)
  }
  for (const id of record.capabilityIds ?? []) add(id)
  for (const observation of record.observations) add(observation.attributes?.["capability.id"])
  return { added: [], list: [...ids], values: ids }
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

function triggeredBy(record: Omit<AgentInvocationRecord, "cursor">): string | null {
  const value = record.annotations?.triggeredBy
  return typeof value === "string" ? plainText(value) : null
}

function summaryText(record: Omit<AgentInvocationRecord, "cursor">): string {
  const { observations: _observations, ...summary } = record
  return serializeInvocation({ ...summary, ...summaryUsageFields(record) })
}

function recordValues(
  record: Omit<AgentInvocationRecord, "cursor">,
  recordRow: Omit<AgentInvocationRecord, "cursor"> = record,
  previousSearch?: IncrementalSearchState,
  previousCapability?: CapabilityState,
): { capabilityDelta: CapabilityDelta, searchDelta: IncrementalSearchDelta, values: PostgresValue[] } {
  const search = incrementalSearchableAgentInvocationText(record, previousSearch)
  const capabilityDelta = capabilityIds(record, previousCapability, previousSearch)
  return {
    capabilityDelta,
    searchDelta: search.delta,
    values: [
      record.status,
      plainText(record.agentName || ""),
      plainText(record.traceId),
      search.text,
      summaryText(record),
      JSON.stringify(capabilityDelta.list),
      triggeredBy(record),
      record.updatedAt,
      serializeInvocation(recordRow),
    ],
  }
}

const recordColumns = ["status", "agent_name", "trace_id", "search", "summary", "capability_ids", "triggered_by", "updated_at", "record"]

function parseRecord(value: unknown, sequence: unknown): AgentInvocationRecord {
  if (typeof value !== "string") throw invariantError("Postgres Agent Invocation rows must hold the record as text.")
  return parseStoredAgentInvocationRecord(value, sequence, "Postgres")
}

function parseSummary(value: unknown, sequence: unknown): AgentInvocationSummary {
  if (typeof value !== "string") throw invariantError("Postgres Agent Invocation rows must hold the summary as text.")
  return parseStoredAgentInvocationSummary(value, sequence, "Postgres")
}

function parseAppended(value: string): TraceEventLogEntry[] {
  const parsed: unknown = JSON.parse(`[${value}]`)
  if (!Array.isArray(parsed)) return []
  return parsed.filter((item): item is TraceEventLogEntry => typeof item === "object" && item !== null && typeof Reflect.get(item, "name") === "string")
}

function observationRows(rows: readonly PostgresRow[]): ObservationRow[] {
  return rows.flatMap((row) => {
    const observation = parsedObservation(row.observation)
    return observation ? [{ observation, position: Number(row.position) }] : []
  })
}

function jsonProjectionSafe(column: string): string {
  return `strpos(${column}, chr(92) || 'u0000') = 0 AND strpos(${column}, chr(92) || 'ud') = 0 AND strpos(${column}, chr(92) || 'uD') = 0`
}

const jsonbSafeRecordCheck = jsonProjectionSafe("r.record")
const inlineObservationNameParamLimit = 64

function observationProjectionClauses(
  observationTable: string,
  options: AgentInvocationGetOptions | undefined,
  startParamIndex: number,
): { appendedExpr: string, fromLateral: string, params: PostgresValue[], recordExpr: string } {
  const observationNames = options?.observationNames
  const afterSequence = options?.afterSequence
  const filterNames = observationNames !== undefined && !observationNames.some(name => name.includes("\u0000"))
  const params: PostgresValue[] = []
  if (filterNames && observationNames.length === 0) {
    return {
      appendedExpr: "NULL::text AS appended",
      fromLateral: "",
      params,
      recordExpr: `CASE WHEN ${jsonbSafeRecordCheck} THEN jsonb_set(r.record::jsonb, '{observations}', '[]'::jsonb)::text ELSE r.record END AS record`,
    }
  }
  if (!filterNames && afterSequence === undefined) {
    return {
      appendedExpr: `(SELECT string_agg(o.observation, ',' ORDER BY o.position) FROM ${observationTable} o WHERE o.invocation_sequence = r.sequence) AS appended`,
      fromLateral: "",
      params,
      recordExpr: "r.record",
    }
  }
  const elemConditions: string[] = []
  const obsConditions: string[] = []
  const addParam = (value: PostgresValue) => {
    params.push(value)
    return `$${startParamIndex + params.length - 1}`
  }
  if (filterNames) {
    if (observationNames.length === 1) {
      const nameParam = addParam(observationNames[0]!)
      elemConditions.push(`obs.elem ->> 'name' = ${nameParam}`)
      obsConditions.push(` AND md5(o.name) = md5(${nameParam}) AND o.name = ${nameParam}`)
    }
    else if (observationNames.length <= inlineObservationNameParamLimit) {
      const placeholders = observationNames.map(name => addParam(name))
      const nameParams = placeholders.join(", ")
      elemConditions.push(`obs.elem ->> 'name' IN (${nameParams})`)
      obsConditions.push(` AND md5(o.name) IN (${placeholders.map(param => `md5(${param})`).join(", ")}) AND o.name IN (${nameParams})`)
    }
    else {
      const namesParam = addParam(JSON.stringify(observationNames))
      elemConditions.push(`obs.elem ->> 'name' = ANY(ARRAY(SELECT jsonb_array_elements_text(${namesParam}::text::jsonb)))`)
      obsConditions.push(` AND md5(o.name) = ANY(ARRAY(SELECT md5(value) FROM jsonb_array_elements_text(${namesParam}::text::jsonb))) AND o.name = ANY(ARRAY(SELECT jsonb_array_elements_text(${namesParam}::text::jsonb)))`)
    }
  }
  if (afterSequence !== undefined) {
    const seqParam = addParam(afterSequence)
    elemConditions.push(`CASE WHEN jsonb_typeof(obs.elem -> 'sequence') = 'number' THEN (obs.elem ->> 'sequence')::double precision > ${seqParam}::double precision ELSE false END`)
    obsConditions.push(` AND CASE WHEN NOT (${jsonProjectionSafe("o.observation")}) THEN true WHEN json_typeof(o.observation::json -> 'sequence') = 'number' THEN (o.observation::json ->> 'sequence')::double precision > ${seqParam}::double precision ELSE false END`)
  }
  return {
    appendedExpr: `(SELECT string_agg(o.observation, ',' ORDER BY o.position) FROM ${observationTable} o WHERE o.invocation_sequence = r.sequence${obsConditions.join("")}) AS appended`,
    fromLateral: ` LEFT JOIN LATERAL (SELECT CASE WHEN ${jsonbSafeRecordCheck} THEN r.record::jsonb END AS doc OFFSET 0) projected ON true`,
    params,
    recordExpr: `CASE WHEN projected.doc IS NULL THEN r.record WHEN jsonb_array_length(projected.doc -> 'observations') = 0 THEN r.record ELSE jsonb_set(projected.doc, '{observations}', COALESCE((SELECT jsonb_agg(obs.elem ORDER BY obs.ord) FROM jsonb_array_elements(projected.doc -> 'observations') WITH ORDINALITY AS obs(elem, ord) WHERE ${elemConditions.join(" AND ")}), '[]'::jsonb))::text END AS record`,
  }
}

function hydrateReadRow(
  row: PostgresRow,
  selected: ReadonlySet<string> | undefined,
  afterSequence: number | undefined,
): AgentInvocationRecord {
  const parsed = parseRecord(row.record, row.sequence)
  const appended = typeof row.appended === "string" ? parseAppended(row.appended) : []
  let observations = appended.length ? [...parsed.observations, ...appended] : parsed.observations
  if (selected) observations = observations.filter(observation => selected.has(observation.name))
  if (afterSequence !== undefined) observations = observations.filter(observation => observation.sequence > afterSequence)
  return observations === parsed.observations ? parsed : { ...parsed, observations }
}

/**
 * Agent Invocation journal on a Postgres Database. The tables come from `postgresAgentInvocationTables()` and the
 * Database migrations. The store does not create them. A Database without the steps table keeps no step log. Claims expire by the database clock, and each update locks
 * its record row in a transaction.
 */
export function createPostgresAgentInvocationStore(options: PostgresAgentInvocationStoreOptions): Required<Omit<AgentInvocationStore, "open">> {
  const names = postgresAgentInvocationTableNames(options.tablePrefix)
  const table = names.invocations
  const observationTable = names.observations
  const stepTable = names.steps
  const { maxAgeMs, maxRecords } = d1AgentInvocationRetention(options)
  const checkedSchemas = new WeakSet<object>()
  const checking = new WeakMap<AgentInvocationPostgresClient, Promise<void>>()
  const withSteps = new WeakSet<object>()
  const client = async () => {
    const sql = await options.client()
    const key = schemaIdentity(sql)
    if (checkedSchemas.has(key)) return sql
    let ready = checking.get(sql)
    if (!ready) {
      ready = (async () => {
        const [row] = await sql.unsafe(`SELECT to_regclass($1) IS NOT NULL AS invocations, to_regclass($2) IS NOT NULL AS observations, to_regclass($3) IS NOT NULL AS steps,
          EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass($1) AND attname = 'superseded_claim_ids' AND NOT attisdropped) AS fenced`, [table, observationTable, stepTable])
        const missing = [
          row?.invocations === true ? undefined : table,
          row?.invocations === true && row.fenced !== true ? `${table}.superseded_claim_ids` : undefined,
          row?.observations === true ? undefined : observationTable,
        ].filter(name => name !== undefined)
        if (missing.length) throw agentDiagnostics.AGENT_INVOCATION_POSTGRES_TABLES_MISSING({ database: options.database ?? "default", tables: missing })
        if (row?.steps === true) withSteps.add(key)
        checkedSchemas.add(key)
      })().finally(() => {
        if (checking.get(sql) === ready) checking.delete(sql)
      })
      checking.set(sql, ready)
    }
    await ready
    return sql
  }

  const read = async (sql: AgentInvocationPostgresQuery, id: string, getOptions?: AgentInvocationGetOptions): Promise<AgentInvocationRecord | undefined> => {
    const projection = observationProjectionClauses(observationTable, getOptions, 2)
    const [row] = await sql.unsafe(
      `SELECT r.sequence::text AS sequence, ${projection.recordExpr}, ${projection.appendedExpr}
      FROM ${table} r${projection.fromLateral} WHERE r.id = $1`,
      [id, ...projection.params],
    )
    if (!row) return
    const selected = getOptions?.observationNames === undefined ? undefined : new Set(getOptions.observationNames)
    return hydrateReadRow(row, selected, getOptions?.afterSequence)
  }

  const runClaim = async (
    sql: AgentInvocationPostgresQuery,
    id: string,
    claimId: string,
    leaseMs: number,
    claimOptions?: Parameters<AgentInvocationStore["claim"]>[3],
  ): Promise<boolean> => {
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) throw agentDiagnostics.AGENT_R0916({ message: "[vitehub] Postgres Agent Invocation leaseMs must be a positive safe integer." })
    if (utf8ByteLength(claimId) > 512) throw agentDiagnostics.AGENT_R0917({ message: "[vitehub] Postgres Agent Invocation claimId must be at most 512 UTF-8 bytes." })
    if (claimOptions?.expectedCursor !== undefined && !/^[1-9]\d{0,15}$/.test(claimOptions.expectedCursor)) return false
    const expectedClaimIds = claimOptions?.expectedClaimIds === undefined ? null : JSON.stringify(claimOptions.expectedClaimIds)
    const rows = await sql.unsafe(`UPDATE ${table}
      SET revision = revision + 1, claim_id = $2, claim_token = $3, claim_expires_at = now() + $4::bigint * interval '1 millisecond',
        superseded_claim_ids = CASE WHEN claim_id IS NOT NULL AND claim_id <> $2 THEN superseded_claim_ids || jsonb_build_array(claim_id) ELSE superseded_claim_ids END
      WHERE id = $1 AND ($5::bigint IS NULL OR sequence = $5::bigint) AND ($6::text IS NULL OR trace_id = $6::text)
        AND NOT superseded_claim_ids @> jsonb_build_array($2::text) AND (claim_id IS NULL
        OR ($7::text::jsonb IS NOT NULL AND $7::text::jsonb @> jsonb_build_array(claim_id))
        OR ($7::text::jsonb IS NULL AND ($8::boolean OR claim_id = $2 OR claim_expires_at <= now() OR ($9::text IS NOT NULL AND claim_token = $9::text))))
      RETURNING 1 AS claimed`, [
      id,
      claimId,
      crypto.randomUUID(),
      leaseMs,
      claimOptions?.expectedCursor ?? null,
      claimOptions?.expectedTraceId ?? null,
      expectedClaimIds,
      claimOptions?.replaceExisting === true,
      claimOptions?.replaceClaimToken ?? null,
    ])
    return rows.length > 0
  }

  const ageRetention = createAgeRetentionCadence(maxAgeMs)
  const ageSelection = (updatedBefore: string) => ({ values: [updatedBefore], where: `status IN (${terminal}) AND updated_at < $1` })
  const countSelection = (limit: number) => ({
    values: [limit - 1],
    where: `status IN (${terminal}) AND sequence < (SELECT sequence FROM (
      ${terminalStatuses.map(status => `SELECT sequence FROM ${table} WHERE status = '${status}'`).join(" UNION ALL ")}
    ) terminal_sequences ORDER BY sequence DESC LIMIT 1 OFFSET $1::bigint)`,
  })
  const pruneSelections = (count: boolean, updatedBefore?: string, now = Date.now(), age = true) => {
    if (updatedBefore !== undefined) return [ageSelection(updatedBefore)]
    return [
      ...(count && maxRecords !== false ? [countSelection(maxRecords)] : []),
      ...(age && maxAgeMs !== false ? [ageSelection(new Date(now - maxAgeMs).toISOString())] : []),
    ]
  }
  const deleteSelection = (selection: { values: PostgresValue[], where: string }) =>
    `DELETE FROM ${table} WHERE sequence IN (SELECT sequence FROM ${table} WHERE ${selection.where} FOR UPDATE SKIP LOCKED) RETURNING id`
  const prune = async (sql: AgentInvocationPostgresQuery, count: boolean, age = true, now = Date.now()): Promise<string[]> => {
    const ids: string[] = []
    for (const selection of pruneSelections(count, undefined, now, age)) {
      const rows = await sql.unsafe(deleteSelection(selection), selection.values)
      for (const row of rows) if (typeof row.id === "string") ids.push(row.id)
    }
    return ids
  }
  const insertObservations = async (
    sql: AgentInvocationPostgresQuery,
    sequence: string,
    observations: readonly TraceEventLogEntry[],
    serializedMap?: ReadonlyMap<TraceEventLogEntry, string>,
  ) => {
    const positions: number[] = []
    for (let start = 0; start < observations.length; start += observationInsertChunkSize) {
      const chunk = observations.slice(start, start + observationInsertChunkSize)
      const serialized = chunk.map(observation => serializedMap?.get(observation) ?? serialize(observation))
      const inserted = await sql.unsafe(
        `INSERT INTO ${observationTable} (invocation_sequence, name, observation) VALUES ${chunk.map((_, index) => `($1::bigint, $${index * 2 + 2}, $${index * 2 + 3})`).join(", ")} RETURNING position::text AS position`,
        [sequence, ...chunk.flatMap((observation, index) => [plainText(observation.name), serialized[index]!])],
      )
      for (const row of inserted) positions.push(Number(row.position))
    }
    return { positions }
  }
  const activeObservations = new Map<string, CachedActiveInvocation>()
  let cachedObservationBytes = 0
  const forgetActiveInvocation = (sequence: string) => {
    const previous = activeObservations.get(sequence)
    if (!previous) return
    cachedObservationBytes -= previous.bytes
    activeObservations.delete(sequence)
  }
  const rememberActiveInvocation = (sequence: string, entry: CachedActiveInvocation) => {
    forgetActiveInvocation(sequence)
    if (entry.bytes > maxCachedObservationBytes) return
    activeObservations.set(sequence, entry)
    cachedObservationBytes += entry.bytes
    while (activeObservations.size > maxCachedActiveInvocations || cachedObservationBytes > maxCachedObservationBytes) {
      const oldest = activeObservations.keys().next().value
      if (oldest === undefined) break
      forgetActiveInvocation(oldest)
    }
  }

  const store: Required<Omit<AgentInvocationStore, "open">> = {
    async create(input) {
      const sql = await client()
      const now = Date.now()
      const isTerminal = terminalStatus(input.status)
      const count = countRetentionDue(maxRecords)
      let runAge = ageRetention.due(now) || ageRetention.expired(input.status, input.updatedAt, now)
      const { values } = recordValues(input)
      const insertSql = `INSERT INTO ${table} (id, ${recordColumns.join(", ")}) VALUES ($1, ${recordColumns.map((column, index) => column === "capability_ids" ? `$${index + 2}::text::jsonb` : `$${index + 2}`).join(", ")})
        ON CONFLICT (id) DO NOTHING RETURNING sequence::text AS sequence`
      const insertParams: PostgresValue[] = [input.id, ...values]

      if (!count && !runAge) {
        const record = parseRecord(values.at(-1), "")
        const inserted = await sql.unsafe(insertSql, insertParams)
        if (inserted.length > 0) {
          return { created: true, record: { ...record, cursor: String(inserted[0]!.sequence) } }
        }
        const existing = await read(sql, input.id)
        if (existing && !ageRetention.expired(existing.status, existing.updatedAt, now)) {
          return { created: false, record: existing }
        }
        if (maxAgeMs !== false) runAge = true
      }

      const result = await sql.begin(async (transaction) => {
        await prune(transaction, count, runAge, now)
        let inserted = await transaction.unsafe(insertSql, insertParams)
        if (!inserted.length && !runAge && maxAgeMs !== false) {
          const existing = await read(transaction, input.id)
          if (existing && !ageRetention.expired(existing.status, existing.updatedAt, now)) {
            return { created: false, record: existing }
          }
          runAge = true
          await prune(transaction, false, true, now)
          inserted = await transaction.unsafe(insertSql, insertParams)
        }
        const created = inserted.length > 0
        if (isTerminal) {
          const prunedIds = await prune(transaction, count, runAge, now)
          if (created && prunedIds.includes(input.id)) {
            throw agentDiagnostics.AGENT_R0915({ message: `[vitehub] Postgres Agent Invocation ${JSON.stringify(input.id)} was removed by retention.` })
          }
        }
        if (created) {
          return { created: true, record: parseRecord(values.at(-1), inserted[0]!.sequence) }
        }
        const record = await read(transaction, input.id)
        if (!record) throw agentDiagnostics.AGENT_R0915({ message: `[vitehub] Postgres Agent Invocation ${JSON.stringify(input.id)} was removed by retention.` })
        return { created: false, record }
      })
      if (runAge) ageRetention.checked(now)
      return result
    },
    async createAndClaim(input, claimId, leaseMs, claimOptions) {
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) throw agentDiagnostics.AGENT_R0916({ message: "[vitehub] Postgres Agent Invocation leaseMs must be a positive safe integer." })
      if (utf8ByteLength(claimId) > 512) throw agentDiagnostics.AGENT_R0917({ message: "[vitehub] Postgres Agent Invocation claimId must be at most 512 UTF-8 bytes." })
      if (
        claimOptions?.expectedCursor !== undefined
        || (claimOptions?.expectedTraceId !== undefined && claimOptions.expectedTraceId !== input.traceId)
      ) {
        const created = await store.create(input)
        const claimed = await store.claim(created.record.id, claimId, leaseMs, claimOptions)
        return { ...created, claimed }
      }
      const sql = await client()
      const sqlKey = schemaIdentity(sql)
      const now = Date.now()
      const isTerminal = terminalStatus(input.status)
      const count = countRetentionDue(maxRecords)
      let runAge = ageRetention.due(now) || ageRetention.expired(input.status, input.updatedAt, now)
      const built = recordValues(input)
      const rawRecord = String(built.values.at(-1))
      const claimToken = crypto.randomUUID()
      const insertSql = `INSERT INTO ${table} (id, ${recordColumns.join(", ")}, claim_id, claim_token, claim_expires_at)
        VALUES ($1, ${recordColumns.map((column, index) => column === "capability_ids" ? `$${index + 2}::text::jsonb` : `$${index + 2}`).join(", ")}, $11, $12, now() + $13::bigint * interval '1 millisecond')
        ON CONFLICT (id) DO NOTHING
        RETURNING sequence::text AS sequence, revision::text AS revision, tableoid::text AS table_id`
      const insertParams: PostgresValue[] = [input.id, ...built.values, claimId, claimToken, leaseMs]
      const buildCreatedEntry = (insertedRow: PostgresRow) => {
        const sequence = String(insertedRow.sequence)
        const createdRecord: AgentInvocationRecord = input.error !== undefined
          ? parseRecord(rawRecord, sequence)
          : { ...input, cursor: sequence }
        if (isTerminal) return { createdRecord }
        const observationBytes = serializedObservationsByteLength(createdRecord.observations)
        if (observationBytes === undefined) return { createdRecord }
        const entry: CachedActiveInvocation = {
          bytes: observationBytes + utf8ByteLength(rawRecord),
          capabilityState: commitCapabilityDelta(built.capabilityDelta),
          client: new WeakRef(sqlKey),
          id: input.id,
          maxPosition: 0,
          observationBytes,
          lastSearch: String(built.values[3]),
          lastCapabilities: String(built.values[5]),
          rawRecord,
          revision: Number(insertedRow.revision),
          rows: [],
          searchState: commitIncrementalSearchState(built.searchDelta),
          stored: createdRecord,
          tableId: String(insertedRow.table_id),
        }
        return { createdRecord, entry, sequence }
      }

      if (!count && !runAge) {
        const inserted = await sql.unsafe(insertSql, insertParams)
        if (inserted.length > 0) {
          const { createdRecord, entry, sequence } = buildCreatedEntry(inserted[0]!)
          if (entry && sequence !== undefined) rememberActiveInvocation(sequence, entry)
          return { claimed: true, created: true, record: isTerminal ? createdRecord : isolatedUpdateResult(createdRecord) }
        }
        const existing = await read(sql, input.id)
        if (existing && !ageRetention.expired(existing.status, existing.updatedAt, now)) {
          const claimed = await runClaim(sql, input.id, claimId, leaseMs, claimOptions)
          return { claimed, created: false, record: existing }
        }
        if (maxAgeMs !== false) runAge = true
      }

      let rememberedEntry: { entry: CachedActiveInvocation, sequence: string } | undefined
      const result = await sql.begin(async (transaction) => {
        rememberedEntry = undefined
        await prune(transaction, count, runAge, now)
        let inserted = await transaction.unsafe(insertSql, insertParams)
        if (!inserted.length && !runAge && maxAgeMs !== false) {
          const existing = await read(transaction, input.id)
          if (existing && !ageRetention.expired(existing.status, existing.updatedAt, now)) {
            const claimed = await runClaim(transaction, input.id, claimId, leaseMs, claimOptions)
            return { claimed, created: false, record: existing }
          }
          runAge = true
          await prune(transaction, false, true, now)
          inserted = await transaction.unsafe(insertSql, insertParams)
        }
        const created = inserted.length > 0
        if (isTerminal) {
          const prunedIds = await prune(transaction, count, runAge, now)
          if (created && prunedIds.includes(input.id)) {
            throw agentDiagnostics.AGENT_R0915({ message: `[vitehub] Postgres Agent Invocation ${JSON.stringify(input.id)} was removed by retention.` })
          }
        }
        if (created) {
          const { createdRecord, entry, sequence } = buildCreatedEntry(inserted[0]!)
          if (entry && sequence !== undefined) rememberedEntry = { entry, sequence }
          return { claimed: true, created: true, record: isTerminal ? createdRecord : isolatedUpdateResult(createdRecord) }
        }
        const existing = await read(transaction, input.id)
        if (!existing) throw agentDiagnostics.AGENT_R0915({ message: `[vitehub] Postgres Agent Invocation ${JSON.stringify(input.id)} was removed by retention.` })
        const claimed = await runClaim(transaction, input.id, claimId, leaseMs, claimOptions)
        return { claimed, created: false, record: existing }
      })
      if (runAge) ageRetention.checked(now)
      if (rememberedEntry) rememberActiveInvocation(rememberedEntry.sequence, rememberedEntry.entry)
      return result
    },
    async delete(id) {
      const sql = await client()
      const deleted = await sql.unsafe(`DELETE FROM ${table} WHERE id = $1 AND status IN (${terminal}) RETURNING id`, [id])
      if (deleted.length) return "deleted"
      const [row] = await sql.unsafe(`SELECT 1 AS found FROM ${table} WHERE id = $1`, [id])
      return row ? "not-terminal" : "not-found"
    },
    async deleteUser(userId) {
      const sql = await client()
      const deleted = await sql.unsafe(`DELETE FROM ${table} WHERE ${postgresSummaryMatch("authUserId", "$1::text")} RETURNING id`, [JSON.stringify(userId)])
      return deleted.map(row => String(row.id))
    },
    async prune(pruneOptions) {
      const dryRun = pruneOptions.dryRun === true
      const selections = pruneSelections(true, pruneOptions.updatedBefore)
      if (!selections.length) return { dryRun, ids: [] }
      const sql = await client()
      const ids = new Set<string>()
      for (const selection of selections) {
        const rows = dryRun
          ? await sql.unsafe(`SELECT id FROM ${table} WHERE ${selection.where} ORDER BY sequence`, selection.values)
          : await sql.unsafe(deleteSelection(selection), selection.values)
        for (const row of rows) if (typeof row.id === "string") ids.add(row.id)
      }
      if (!dryRun && pruneOptions.updatedBefore === undefined && maxAgeMs !== false) ageRetention.checked(Date.now())
      return { dryRun, ids: [...ids] }
    },
    async get(id, getOptions) {
      return await read(await client(), id, getOptions)
    },
    async getMany(ids, getOptions) {
      const sql = await client()
      const selected = getOptions?.observationNames === undefined ? undefined : new Set(getOptions.observationNames)
      const afterSequence = getOptions?.afterSequence
      const projection = observationProjectionClauses(observationTable, getOptions, 2)
      return await fetchByIds(ids, async (chunk) => {
        const valid = chunk.filter(id => !id.includes("\u0000"))
        if (!valid.length) return []
        const rows = await sql.unsafe(
          `SELECT r.sequence::text AS sequence, ${projection.recordExpr}, ${projection.appendedExpr}
          FROM ${table} r${projection.fromLateral} WHERE r.id IN (SELECT jsonb_array_elements_text($1::text::jsonb))`,
          [JSON.stringify(valid), ...projection.params],
        )
        return rows.map(row => hydrateReadRow(row, selected, afterSequence))
      })
    },
    async getSummary(id) {
      const sql = await client()
      const [row] = await sql.unsafe(`SELECT sequence::text AS sequence, summary FROM ${table} WHERE id = $1`, [id])
      return row ? parseSummary(row.summary, row.sequence) : undefined
    },
    async getSummaries(ids) {
      const sql = await client()
      return await fetchByIds(ids, async (chunk) => {
        const valid = chunk.filter(id => !id.includes("\u0000"))
        if (!valid.length) return []
        const rows = await sql.unsafe(`SELECT sequence::text AS sequence, summary FROM ${table} WHERE id IN (SELECT jsonb_array_elements_text($1::text::jsonb))`, [JSON.stringify(valid)])
        return rows.map(row => parseSummary(row.summary, row.sequence))
      })
    },
    async claim(id, claimId, leaseMs, claimOptions) {
      return await runClaim(await client(), id, claimId, leaseMs, claimOptions)
    },
    async getClaimToken(id) {
      const sql = await client()
      const [row] = await sql.unsafe(`SELECT claim_token FROM ${table} WHERE id = $1`, [id])
      return typeof row?.claim_token === "string" ? row.claim_token : undefined
    },
    async release(id, claimId) {
      const sql = await client()
      await sql.unsafe(`UPDATE ${table} SET revision = revision + 1, claim_id = NULL, claim_token = NULL, claim_expires_at = NULL WHERE id = $1 AND claim_id = $2`, [id, claimId])
    },
    async update(id, input, claimId) {
      const sql = await client()
      const sqlKey = schemaIdentity(sql)
      const count = countRetentionDue(maxRecords)
      const remembered: {
        agePrunedAt?: number
        capabilityDelta?: CapabilityDelta
        entry?: Omit<CachedActiveInvocation, "capabilityState" | "searchState">
        searchDelta?: IncrementalSearchDelta
        searchObservations?: readonly TraceEventLogEntry[]
        sequence?: string
      } = {}
      const result = await sql.begin(async (transaction) => {
        remembered.agePrunedAt = remembered.capabilityDelta = remembered.entry = remembered.searchDelta = remembered.searchObservations = remembered.sequence = undefined
        const [row] = await transaction.unsafe(
          `SELECT r.sequence::text AS sequence, r.record, r.claim_id, r.revision::text AS revision, r.tableoid::text AS table_id,
            obs.observation_count, obs.observation_max_position
            FROM ${table} r
            LEFT JOIN LATERAL (
              SELECT count(*)::text AS observation_count, coalesce(max(position), 0)::text AS observation_max_position
              FROM ${observationTable} o WHERE o.invocation_sequence = r.sequence
            ) obs ON true
            WHERE r.id = $1 FOR UPDATE OF r`,
          [id],
        )
        if (!row || (claimId !== undefined && row.claim_id !== claimId)) return undefined
        const sequence = String(row.sequence)
        const revision = Number(row.revision)
        const observationCount = Number(row.observation_count)
        const observationMaxPosition = Number(row.observation_max_position)
        const cached = activeObservations.get(sequence)
        const cacheHit = cached !== undefined
          && cached.client.deref() === sqlKey
          && cached.tableId === row.table_id
          && cached.id === id
          && cached.revision === revision
          && cached.rawRecord === row.record
          && cached.rows.length === observationCount
          && cached.maxPosition === observationMaxPosition
        const stored = cacheHit ? cached.stored : parseRecord(row.record, sequence)
        const rows = cacheHit
          ? cached.rows
          : observationCount === 0 && revision === 0
            ? []
            : observationRows(await transaction.unsafe(
                `SELECT o.position::text AS position, o.observation FROM ${observationTable} o WHERE o.invocation_sequence = $1::bigint ORDER BY o.position`,
                [sequence],
              ))
        const record = rows.length ? { ...stored, observations: [...stored.observations, ...rows.map(item => item.observation)] } : stored
        const serializedAdded = new Map<TraceEventLogEntry, string>()
        const mayBecomeTerminal = terminalStatus(input.status ?? record.status) || input.cancelRequestedAt !== undefined
        const budgetState: AgentInvocationObservationBudgetState = {
          bytes: cacheHit
            ? cached.observationBytes
            : mayBecomeTerminal
              ? undefined
              : serializedObservationsByteLength(record.observations),
          serialized: serializedAdded,
        }
        const updated = applyAgentInvocationStoreUpdateWithBudget(record, input, budgetState)
        if (updated === record) {
          if (input.releaseClaim && claimId !== undefined && terminalStatus(record.status)) {
            await transaction.unsafe(
              `UPDATE ${table} SET revision = revision + 1, claim_id = NULL, claim_token = NULL, claim_expires_at = NULL WHERE sequence = $1::bigint AND claim_id = $2`,
              [sequence, claimId],
            )
          }
          return record
        }
        remembered.sequence = sequence
        const next = storedRecord(updated)
        const ended = terminalStatus(updated.status)
        const changes = ended ? undefined : observationRowChanges(stored.observations, rows, updated.observations)
        const recordRow = { ...next, observations: ended ? next.observations : changes ? stored.observations : [] }
        const built = recordValues(
          next,
          recordRow,
          cacheHit ? cached.searchState : undefined,
          cacheHit ? cached.capabilityState : undefined,
        )
        const releaseSql = ended && claimId !== undefined && input.releaseClaim === true
          ? ", claim_id = NULL, claim_token = NULL, claim_expires_at = NULL"
          : ""
        const params: PostgresValue[] = [sequence]
        const assignments: string[] = []
        for (const [index, column] of recordColumns.entries()) {
          const value = built.values[index]!
          if (cacheHit && column === "search" && value === cached.lastSearch) continue
          if (cacheHit && column === "capability_ids" && value === cached.lastCapabilities) continue
          params.push(value)
          assignments.push(`${column} = $${params.length}${column === "capability_ids" ? "::text::jsonb" : ""}`)
        }
        await transaction.unsafe(
          `UPDATE ${table} SET ${assignments.join(", ")}, revision = revision + 1${releaseSql}
            WHERE sequence = $1::bigint`,
          params,
        )
        if (changes) {
          if (changes.removed.length) {
            await transaction.unsafe(
              `DELETE FROM ${observationTable} WHERE invocation_sequence = $1::bigint AND position IN (SELECT jsonb_array_elements_text($2::text::jsonb)::bigint)`,
              [sequence, JSON.stringify(changes.removed)],
            )
          }
        }
        else if (rows.length) {
          await transaction.unsafe(`DELETE FROM ${observationTable} WHERE invocation_sequence = $1::bigint`, [sequence])
        }
        const added = ended ? [] : changes ? changes.added : updated.observations
        const inserted = await insertObservations(transaction, sequence, added, serializedAdded)
        if (ended && withSteps.has(sqlKey)) await transaction.unsafe(`DELETE FROM ${stepTable} WHERE invocation_sequence = $1::bigint`, [sequence])
        if (ended) {
          const now = Date.now()
          const ageDue = ageRetention.due(now)
          await prune(transaction, count, ageDue, now)
          if (ageDue) remembered.agePrunedAt = now
        }
        if (!ended && changes !== undefined && budgetState.bytes !== undefined && inserted.positions.length === added.length) {
          const rawRecord = String(built.values.at(-1))
          const removedSet = changes.removed.length ? new Set(changes.removed) : undefined
          const nextRows = removedSet ? rows.filter(item => !removedSet.has(item.position)) : rows.slice()
          for (let index = 0; index < added.length; index++) {
            const addedObservation = added[index]!
            const observation = parsedObservation(serializedAdded.get(addedObservation) ?? serialize(addedObservation))!
            nextRows.push({ observation, position: inserted.positions[index]! })
          }
          const nextStored: AgentInvocationRecord = { ...recordRow, cursor: sequence }
          remembered.capabilityDelta = built.capabilityDelta
          remembered.searchDelta = built.searchDelta
          remembered.searchObservations = nextRows.length
            ? [...nextStored.observations, ...nextRows.map(item => item.observation)]
            : nextStored.observations
          remembered.entry = {
            bytes: budgetState.bytes + utf8ByteLength(rawRecord),
            client: new WeakRef(sqlKey),
            id,
            maxPosition: nextRows.length ? nextRows.at(-1)!.position : 0,
            observationBytes: budgetState.bytes,
            lastSearch: String(built.values[3]),
            lastCapabilities: String(built.values[5]),
            rawRecord,
            revision: revision + 1,
            stored: nextStored,
            tableId: String(row.table_id),
            rows: nextRows,
          }
        }
        return updated
      })
      if (remembered.agePrunedAt !== undefined) ageRetention.checked(remembered.agePrunedAt)
      if (remembered.sequence !== undefined) {
        if (remembered.entry && remembered.searchDelta && remembered.capabilityDelta) {
          const committedSearch = commitIncrementalSearchState({
            ...remembered.searchDelta,
            observations: remembered.searchObservations ?? remembered.searchDelta.observations,
          })
          rememberActiveInvocation(remembered.sequence, {
            ...remembered.entry,
            capabilityState: commitCapabilityDelta(remembered.capabilityDelta),
            searchState: committedSearch,
          })
        }
        else forgetActiveInvocation(remembered.sequence)
      }
      return result && isolatedUpdateResult(result)
    },
    async putStep(id, claimId, step) {
      const sql = await client()
      if (!withSteps.has(schemaIdentity(sql))) throw agentDiagnostics.AGENT_INVOCATION_POSTGRES_TABLES_MISSING({ database: options.database ?? "default", tables: [stepTable] })
      const rows = await sql.unsafe(`INSERT INTO ${stepTable} (invocation_sequence, key, value)
        SELECT sequence, $3, $4 FROM ${table} WHERE id = $1 AND claim_id = $2 AND status NOT IN (${terminal}) FOR SHARE
        ON CONFLICT DO NOTHING RETURNING 1 AS put`, [id, claimId, step.key, step.value])
      return rows.length > 0
    },
    async getSteps(id) {
      const sql = await client()
      if (!withSteps.has(schemaIdentity(sql))) return []
      const rows = await sql.unsafe(`SELECT s.key, s.value FROM ${stepTable} s JOIN ${table} r ON r.sequence = s.invocation_sequence WHERE r.id = $1`, [id])
      return rows.flatMap(row => typeof row.key === "string" && typeof row.value === "string" ? [{ key: row.key, value: row.value }] : [])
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
      const statuses = listOptions.status === undefined ? [] : Array.isArray(listOptions.status) ? listOptions.status : [listOptions.status]
      if (Array.isArray(listOptions.status) && !statuses.length) return { invocations: [] }
      const filters: string[] = []
      const values: PostgresValue[] = []
      const parameter = (value: PostgresValue) => {
        values.push(value)
        return `$${values.length}`
      }
      if (listOptions.cursor !== undefined) filters.push(`sequence < ${parameter(listOptions.cursor)}::bigint`)
      if (statuses.length) filters.push(`status IN (${statuses.map(status => parameter(status)).join(", ")})`)
      if (typeof listOptions.updatedSince === "string") filters.push(`updated_at >= ${parameter(listOptions.updatedSince)}`)
      if (listOptions.agentName) filters.push(`agent_name = ${parameter(plainText(listOptions.agentName))}`)
      if (listOptions.conversation) {
        filters.push(postgresSummaryMatch("origin", parameter(JSON.stringify(listOptions.conversation.origin))))
        filters.push(postgresSummaryMatch("threadId", parameter(JSON.stringify(listOptions.conversation.threadId))))
      }
      if (listOptions.capabilityId) filters.push(`capability_ids @> ${parameter(JSON.stringify([plainText(listOptions.capabilityId)]))}::text::jsonb`)
      if (listOptions.triggeredBy) filters.push(`triggered_by IS NOT NULL AND btrim(triggered_by, ${sqlTrimWhitespaceLiteral}) = ${parameter(plainText(listOptions.triggeredBy))}`)
      if (listOptions.search) filters.push(`search LIKE ${parameter(`%${plainText(listOptions.search.toLowerCase()).replace(/[\\%_]/g, match => `\\${match}`)}%`)} ESCAPE '\\'`)
      const sql = await client()
      const rows = await sql.unsafe(
        `SELECT sequence::text AS sequence, summary FROM ${table}${filters.length ? ` WHERE ${filters.join(" AND ")}` : ""} ORDER BY ${table}.sequence DESC LIMIT ${parameter(listOptions.limit + 1)}`,
        values,
      )
      const invocations = rows.slice(0, listOptions.limit).map(row => parseSummary(row.summary, row.sequence))
      return { ...(rows.length > listOptions.limit ? { cursor: invocations.at(-1)!.cursor } : {}), invocations }
    },
    async listAgentNames() {
      const sql = await client()
      const rows = await sql.unsafe(`SELECT name FROM (SELECT DISTINCT agent_name AS name FROM ${table} WHERE agent_name <> '') names ORDER BY name COLLATE "C"`)
      return rows.flatMap(row => typeof row.name === "string" ? [row.name] : [])
    },
    async listCapabilityIds(agentName) {
      const sql = await client()
      const selectedAgent = agentName?.trim()
      const rows = await sql.unsafe(`SELECT capability_id FROM (SELECT DISTINCT capability.value AS capability_id
        FROM ${table}, jsonb_array_elements_text(capability_ids) AS capability(value)${selectedAgent ? " WHERE agent_name = $1" : ""}) ids
        ORDER BY capability_id COLLATE "C"`, selectedAgent ? [plainText(selectedAgent)] : [])
      return rows.flatMap(row => typeof row.capability_id === "string" ? [row.capability_id] : [])
    },
    async listTriggeredBy(agentName) {
      const sql = await client()
      const selectedAgent = agentName?.trim()
      const rows = await sql.unsafe(`SELECT triggered_by FROM (SELECT DISTINCT triggered_by FROM ${table}
        WHERE triggered_by IS NOT NULL AND btrim(triggered_by, $1) <> ''${selectedAgent ? " AND agent_name = $2" : ""}) labels
        ORDER BY triggered_by COLLATE "C"`, selectedAgent ? [sqlTrimWhitespace, plainText(selectedAgent)] : [sqlTrimWhitespace])
      return rows.flatMap(row => typeof row.triggered_by === "string" ? [row.triggered_by] : [])
    },
  }
  return markAtomicTerminalReleaseStore(markBatchObservationUpdatesStore(registerCreateAndClaimOwner(store)))
}
