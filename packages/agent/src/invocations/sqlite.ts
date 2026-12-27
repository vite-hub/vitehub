import { normalizeAgentInvocationListOptions } from "./list-options.ts"

import { applyAgentInvocationStoreUpdateWithBudget, markInstanceLocalAgentInvocationStore, serializedObservationsByteLength } from "../invocations.ts"
import { summaryUsageFields } from "../usage.ts"
import { fetchByIds } from "./batch-ids.ts"
import { countRetentionDue, createAgeRetentionCadence, createSizeRetentionCadence } from "./retention.ts"
import { normalizeRetention } from "../internal/retention-policy.ts"
import { searchableAgentInvocationText } from "./search.ts"
import { inputTokensProjection, observationRecordProjection, peakInputTokens } from "./observation-projection.ts"
import { observationRowChanges, parsedObservation } from "./observation-rows.ts"
import { sqlTrimWhitespace } from "./sql-whitespace.ts"
import { storedRecord } from "./stored-record.ts"

import type {
  AgentInvocationGetOptions,
  AgentInvocationListOptions,
  AgentInvocationListResult,
  AgentInvocationObservationBudgetState,
  AgentInvocationPruneResult,
  AgentInvocationRecord,
  AgentInvocationSummary,
  AgentInvocationStore,
  AgentInvocationStoreCreateInput,
  AgentInvocationStoreUpdateInput,
} from "../invocations.ts"
import type { Client, Config, InStatement, Row } from "@libsql/client"
import type { TraceEventLogEntry } from "@vite-hub/runtime"
import type { RetentionSizeLimit } from "../internal/retention-policy.ts"
import type { ObservationRow } from "./observation-rows.ts"
import type { AgentRetentionPolicy } from "../retention.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { isSqliteBusy, retrySqliteBusy, withSqliteBusyTimeout } from "../internal/sqlite-busy.ts"
import { startWalCheckpointer } from "../internal/sqlite-wal-checkpointer.ts"

export interface LibsqlAgentInvocationStoreOptions extends AgentRetentionPolicy {
  authToken?: string
  client?: Client
  /** Maximum age of terminal invocation records, such as `"14d"` or a number of milliseconds. Defaults to 30 days. Set to false to disable age-based retention. */
  maxAge?: AgentRetentionPolicy["maxAge"]
  /** Maximum number of terminal invocation records. Defaults to 10,000. Set to false to disable count-based retention. Writes apply it on about 1 in `ceil(maxRecords / 100)` prunes, so the count can exceed it by about 1%. */
  maxRecords?: false | number
  /**
   * Maximum live bytes of the database file, such as `"500MB"`, `"30%"` of its volume, or a number of bytes. Defaults to false.
   * It counts every table in the file, so give the journal its own file. Only a local SQLite file supports it.
   * Writes check it on a cadence and delete the oldest terminal records. Freed pages return to the file system only in files
   * that use `auto_vacuum = INCREMENTAL`, which the store sets on new files.
   */
  maxSize?: AgentRetentionPolicy["maxSize"]
  tablePrefix?: string
  url?: string
}

const defaultMaxAgeMs = 30 * 24 * 60 * 60 * 1000
const defaultMaxRecords = 10_000
const incrementalVacuumPages = 1000
const walSizeLimitBytes = 64 * 1024 * 1024
const backfillPageSize = 100
const observationInsertChunkSize = 200
const maxCachedActiveInvocations = 64
const maxCachedObservationBytes = 32 * 1024 * 1024
const searchVersion = 3
const terminalStatuses = ["completed", "failed", "cancelled"] as const

function tableName(prefix = "vitehub_agent_"): string {
  const name = `${prefix}invocations`
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw agentDiagnostics.AGENT_R0628({ message: `[vitehub] Invalid SQLite Agent Invocation table name "${name}". Use an alphanumeric tablePrefix.` })
  }
  return name
}

function numberValue(value: unknown): number {
  return typeof value === "bigint" ? Number(value) : Number(value)
}

function stringify(value: unknown): string {
  try {
    return JSON.stringify(value)
  }
  catch {
    return JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? String(item) : item)
  }
}

function serialize(record: Omit<AgentInvocationRecord, "cursor">): string {
  return stringify(record)
}

function observationRows(rows: readonly Row[]): ObservationRow[] {
  return rows.flatMap((row) => {
    const observation = parsedObservation(row.observation)
    return observation ? [{ observation, position: numberValue(row.position) }] : []
  })
}

function withObservationRows(record: AgentInvocationRecord, rows: readonly Row[]): AgentInvocationRecord {
  if (!rows.length) return record
  return { ...record, observations: [...record.observations, ...observationRows(rows).map(row => row.observation)] }
}

function parsedRecord(value: unknown): Omit<AgentInvocationRecord, "cursor"> | undefined {
  if (typeof value !== "string") return
  const parsed: unknown = JSON.parse(value)
  if (
    parsed === null
    || typeof parsed !== "object"
    || !("id" in parsed)
    || typeof parsed.id !== "string"
    || !("status" in parsed)
    || (parsed.status !== "pending" && parsed.status !== "running" && parsed.status !== "completed" && parsed.status !== "failed" && parsed.status !== "cancelled")
    || !("traceId" in parsed)
    || typeof parsed.traceId !== "string"
    || !("createdAt" in parsed)
    || typeof parsed.createdAt !== "string"
    || !("updatedAt" in parsed)
    || typeof parsed.updatedAt !== "string"
  ) return
  // SAFETY: SQLite values are written by serialize(), and required invocation identity/lifecycle fields were validated.
  return parsed as Omit<AgentInvocationRecord, "cursor">
}

function deserialize(value: unknown, cursor: unknown): AgentInvocationRecord | undefined {
  const record = parsedRecord(value)
  if (!record || !("observations" in record) || !Array.isArray(record.observations)) return
  return { ...record, cursor: String(cursor) }
}

function deserializeSummary(value: unknown, cursor: unknown): AgentInvocationSummary | undefined {
  const record = parsedRecord(value)
  if (!record) return
  const { observations: _observations, ...summary } = record
  return { ...summary, cursor: String(cursor) }
}

function capabilityIdsProjection(table: string) {
  return `(SELECT json_group_array(capability_id) FROM (
    SELECT trim(capability.value) AS capability_id
      FROM json_each(CASE WHEN json_valid(record) THEN record ELSE '{}' END, '$.capabilityIds') AS capability
      WHERE typeof(capability.value) = 'text' AND trim(capability.value) <> ''
    UNION
    SELECT trim(json_extract(observation.value, '$."attributes"."capability.id"')) AS capability_id
      FROM json_each(CASE WHEN json_valid(record) THEN record ELSE '{}' END, '$.observations') AS observation
      WHERE json_type(observation.value, '$."attributes"."capability.id"') = 'text'
        AND trim(json_extract(observation.value, '$."attributes"."capability.id"')) <> ''
    UNION
    SELECT trim(json_extract(appended.observation, '$."attributes"."capability.id"')) AS capability_id
      FROM ${table}_observations AS appended
      WHERE appended.invocation_sequence = ${table}.sequence AND json_valid(appended.observation)
        AND json_type(appended.observation, '$."attributes"."capability.id"') = 'text'
        AND trim(json_extract(appended.observation, '$."attributes"."capability.id"')) <> ''
  ))`
}

function triggeredByProjection() {
  return `CASE WHEN json_type(summary, '$.annotations.triggeredBy') = 'text'
    THEN json_extract(summary, '$.annotations.triggeredBy') END`
}

function journalSchema(table: string) {
  const claimsTable = `${table}_claims`
  const supersededTable = `${table}_superseded_claims`
  const observationTable = `${table}_observations`
  const stepsTable = `${table}_steps`
  return {
    tables: [
      `CREATE TABLE IF NOT EXISTS ${table} (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        agent_name TEXT NOT NULL DEFAULT '',
        search TEXT,
        search_version INTEGER NOT NULL DEFAULT 0,
        summary TEXT,
        capability_ids TEXT,
        updated_at TEXT NOT NULL DEFAULT '',
        record TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS ${claimsTable} (
        id TEXT PRIMARY KEY,
        claim_id TEXT NOT NULL,
        claimed_at INTEGER NOT NULL DEFAULT 0,
        claim_token TEXT NOT NULL DEFAULT '',
        expires_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS ${observationTable} (
        position INTEGER PRIMARY KEY AUTOINCREMENT,
        invocation_sequence INTEGER NOT NULL,
        observation TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS ${supersededTable} (
        id TEXT NOT NULL,
        claim_id TEXT NOT NULL,
        PRIMARY KEY (id, claim_id)
      )`,
      `CREATE TABLE IF NOT EXISTS ${stepsTable} (
        id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (id, key)
      )`,
      `CREATE TABLE IF NOT EXISTS ${table}_schema (id INTEGER PRIMARY KEY CHECK (id = 1), fingerprint TEXT NOT NULL)`,
    ],
    triggers: [
      `CREATE TRIGGER IF NOT EXISTS ${table}_capability_ids_update_v2
        AFTER UPDATE OF record ON ${table}
        WHEN NEW.capability_ids IS NOT NULL
        BEGIN
          UPDATE ${table} SET capability_ids = NULL WHERE sequence = NEW.sequence;
        END`,
      `CREATE TRIGGER IF NOT EXISTS ${table}_stale_search_update
        AFTER UPDATE OF search, record ON ${table}
        WHEN NEW.search_version = OLD.search_version AND NEW.search_version <> 0
        BEGIN
          UPDATE ${table} SET search_version = 0 WHERE sequence = NEW.sequence;
        END`,
    ],
    indexes: [
      `CREATE INDEX IF NOT EXISTS ${table}_status_sequence ON ${table} (status, sequence DESC)`,
      `CREATE INDEX IF NOT EXISTS ${table}_status_updated_at ON ${table} (status, updated_at)`,
      `CREATE INDEX IF NOT EXISTS ${table}_agent_name_sequence ON ${table} (agent_name, sequence DESC)`,
      `CREATE INDEX IF NOT EXISTS ${table}_conversation ON ${table} (json_extract(summary, '$.origin'), json_extract(summary, '$.threadId'), agent_name, sequence DESC) WHERE json_extract(summary, '$.threadId') IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS ${table}_stale_search_v${searchVersion}
        ON ${table} (sequence) WHERE search IS NULL OR search_version < ${searchVersion}`,
      `CREATE INDEX IF NOT EXISTS ${table}_agent_name_capability_ids
        ON ${table} (agent_name, capability_ids) WHERE capability_ids IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS ${table}_sequence_capability_ids
        ON ${table} (sequence DESC, capability_ids, status, agent_name, updated_at)`,
      `CREATE INDEX IF NOT EXISTS ${table}_triggered_by_agent_name
        ON ${table} (${triggeredByProjection()}, agent_name)`,
      `CREATE INDEX IF NOT EXISTS ${table}_conversation_sequence
        ON ${table} (json_extract(summary, '$.origin'), json_extract(summary, '$.threadId'), sequence DESC)
        WHERE json_extract(summary, '$.origin') IS NOT NULL AND json_extract(summary, '$.threadId') IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS ${table}_auth_user_id
        ON ${table} (json_extract(summary, '$.authUserId'))
        WHERE json_extract(summary, '$.authUserId') IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS ${observationTable}_invocation
        ON ${observationTable} (invocation_sequence, position)`,
      `CREATE INDEX IF NOT EXISTS ${observationTable}_invocation_name
        ON ${observationTable} (invocation_sequence, json_extract(observation, '$.name'), position)`,
      `CREATE INDEX IF NOT EXISTS ${observationTable}_invocation_sequence
        ON ${observationTable} (invocation_sequence, json_extract(observation, '$.sequence'))`,
      `CREATE TRIGGER IF NOT EXISTS ${observationTable}_delete
        AFTER DELETE ON ${table}
        BEGIN
          DELETE FROM ${observationTable} WHERE invocation_sequence = OLD.sequence;
        END`,
      `CREATE TRIGGER IF NOT EXISTS ${claimsTable}_delete
        AFTER DELETE ON ${table}
        BEGIN
          DELETE FROM ${claimsTable} WHERE id = OLD.id;
        END`,
      `CREATE TRIGGER IF NOT EXISTS ${claimsTable}_supersede
        AFTER UPDATE OF claim_id ON ${claimsTable}
        WHEN OLD.claim_id <> NEW.claim_id
        BEGIN
          INSERT OR IGNORE INTO ${supersededTable} (id, claim_id) VALUES (OLD.id, OLD.claim_id);
        END`,
      `CREATE TRIGGER IF NOT EXISTS ${supersededTable}_delete
        AFTER DELETE ON ${table}
        BEGIN
          DELETE FROM ${supersededTable} WHERE id = OLD.id;
        END`,
      `CREATE TRIGGER IF NOT EXISTS ${stepsTable}_delete
        AFTER DELETE ON ${table}
        BEGIN
          DELETE FROM ${stepsTable} WHERE id = OLD.id;
        END`,
      `CREATE TRIGGER IF NOT EXISTS ${stepsTable}_terminal
        AFTER UPDATE OF status ON ${table}
        WHEN NEW.status IN ('completed', 'failed', 'cancelled')
        BEGIN
          DELETE FROM ${stepsTable} WHERE id = NEW.id;
        END`,
    ],
    columns: {
      [table]: ["search", "agent_name", "search_version", "summary", "capability_ids", "updated_at"],
      [claimsTable]: ["claimed_at", "claim_token"],
    },
  }
}

async function hasCurrentJournalSchema(client: Client, table: string): Promise<boolean> {
  const schema = journalSchema(table)
  const [objects, ...columns] = await client.batch([
    `SELECT type, lower(name) AS name FROM sqlite_master
      WHERE tbl_name COLLATE NOCASE IN ('${table}', '${table}_claims', '${table}_superseded_claims', '${table}_observations', '${table}_steps')`,
    ...Object.keys(schema.columns).map(name => `PRAGMA table_info(${name})`),
  ], "read")
  const names = new Set(objects!.rows.map(row => `${row.type}:${row.name}`))
  return [...schema.tables, ...schema.triggers, ...schema.indexes].every((sql) => {
    const object = /^CREATE (TABLE|INDEX|TRIGGER) IF NOT EXISTS (\w+)/.exec(sql)
    if (object?.[2] === `${table}_conversation_sequence` || object?.[2] === `${table}_auth_user_id`) return true
    return !object || object[2] === `${table}_schema` || names.has(`${object[1]}:${object[2]}`.toLowerCase())
  })
    && Object.values(schema.columns).every((expected, index) => expected.every(name => columns[index]!.rows.some(row => row.name === name)))
}

async function schemaFingerprint(schema: ReturnType<typeof journalSchema>): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(schema)))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
}

function serializedSummary(record: Omit<AgentInvocationRecord, "cursor">): string {
  const { observations: _observations, ...summary } = record
  return stringify({ ...summary, inputTokens: peakInputTokens(_observations), ...summaryUsageFields(record) })
}

function agentNameRecord(record: Omit<AgentInvocationRecord, "cursor">): string {
  return record.agentName || ""
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, match => `\\${match}`)
}

function statementTextLength(statement: InStatement): number {
  if (typeof statement === "string" || !Array.isArray(statement.args)) return 0
  return statement.args.reduce<number>((length, value) => length + (typeof value === "string" ? value.length : 0), 0)
}

function retentionError(message: string): Error {
  return agentDiagnostics.AGENT_R0632({ message: `[vitehub] ${message}` })
}

function hasSqliteCode(error: unknown, code: string): boolean {
  let current = error
  while (current instanceof Error) {
    // SAFETY: libSQL errors extend Error with the conventional SQLite error code.
    if ((current as Error & { code?: unknown }).code === code) return true
    current = current.cause
  }
  return false
}

interface PendingUpdate {
  input: AgentInvocationStoreUpdateInput
  reject: (error: unknown) => void
  resolve: (record: AgentInvocationRecord | undefined) => void
}

function isolatedUpdateResult(record: AgentInvocationRecord): AgentInvocationRecord {
  let observations: AgentInvocationRecord["observations"] | undefined
  return {
    ...record,
    get observations() {
      return observations ??= structuredClone(record.observations)
    },
    set observations(value) {
      observations = value
    },
  }
}

interface CachedActiveInvocation {
  maxPosition: number
  observationBytes: number
  rawRecord: string
  rows: ObservationRow[]
  id: string
}

const ownedClients = new WeakSet<Client>()

function isLocalLibsqlStore({ client, url }: LibsqlAgentInvocationStoreOptions): boolean {
  return client ? client.protocol === "file" : url !== undefined && (url === ":memory:" || /^file:/i.test(url))
}

/** Marks a libSQL client created for the journal as owned by ViteHub. */
export function markOwnedLibsqlClient(client: Client): Client {
  ownedClients.add(client)
  return client
}

/** Lazily loads `@libsql/client` and creates an owned libSQL client. */
export async function createOwnedLibsqlClientAsync(config: Config): Promise<Client> {
  const { createClient } = await import("@libsql/client")
  return markOwnedLibsqlClient(createClient(withSqliteBusyTimeout(config)))
}

export function createLibsqlAgentInvocationStore(options: LibsqlAgentInvocationStoreOptions = {}): Required<AgentInvocationStore> {
  const store = createSqliteJournalStore(options)
  return isLocalLibsqlStore(options) ? markInstanceLocalAgentInvocationStore(store) : store
}

export function createFileBackedWasmJournalStore(options: LibsqlAgentInvocationStoreOptions & { client: Client }, backingFile: string): Required<AgentInvocationStore> {
  return markInstanceLocalAgentInvocationStore(createSqliteJournalStore(options, backingFile))
}

function createSqliteJournalStore(options: LibsqlAgentInvocationStoreOptions, backingFile?: string): Required<AgentInvocationStore> {
  if (!options.client && !options.url) {
    throw agentDiagnostics.AGENT_R0633({ message: "[vitehub] SQLite Agent Invocations require url or client." })
  }
  const { maxAgeMs, maxRecords, maxSize } = normalizeRetention({ maxAge: options.maxAge, maxRecords: options.maxRecords, maxSize: options.maxSize }, {
    label: "SQLite Agent Invocation",
    defaults: { maxAgeMs: defaultMaxAgeMs, maxRecords: defaultMaxRecords, maxSize: false },
    size: "any",
    error: retentionError,
  })
  if (maxSize !== false && !isLocalLibsqlStore(options)) {
    throw retentionError("SQLite Agent Invocation maxSize needs a local SQLite file. Remote libSQL databases do not support it.")
  }
  let activeClient: Client | undefined = options.client
  let clientPromise: Promise<Client> | undefined
  const getClient = async (): Promise<Client> => {
    if (activeClient) return activeClient
    if (!clientPromise) {
      clientPromise = createOwnedLibsqlClientAsync({
        ...(options.authToken ? { authToken: options.authToken } : {}),
        url: options.url!,
      }).then((created) => {
        activeClient = created
        return created
      }, (error: unknown) => {
        clientPromise = undefined
        throw error
      })
    }
    return await clientPromise
  }
  const table = tableName(options.tablePrefix)
  const observationTable = `${table}_observations`
  const insertObservationRows = (
    sequence: number,
    observations: readonly TraceEventLogEntry[],
    serialized?: ReadonlyMap<TraceEventLogEntry, string>,
    returningPosition = false,
  ): InStatement[] => {
    const statements: InStatement[] = []
    for (let start = 0; start < observations.length; start += observationInsertChunkSize) {
      const chunk = observations.slice(start, start + observationInsertChunkSize)
      statements.push({
        args: chunk.flatMap(observation => [sequence, serialized?.get(observation) ?? stringify(observation)]),
        sql: `INSERT INTO ${observationTable} (invocation_sequence, observation) VALUES ${chunk.map(() => "(?, ?)").join(", ")}${returningPosition ? " RETURNING position" : ""}`,
      })
    }
    return statements
  }
  const observationRowsStatement = (id: string, options: AgentInvocationGetOptions = {}): InStatement => {
    const conditions: string[] = []
    const args: (number | string)[] = [id]
    if (options.observationNames) {
      conditions.push(" AND json_extract(observation, '$.name') IN (SELECT value FROM json_each(?))")
      args.push(JSON.stringify(options.observationNames))
    }
    if (options.afterSequence !== undefined) {
      conditions.push(" AND json_extract(observation, '$.sequence') > ?")
      args.push(options.afterSequence)
    }
    return {
      args,
      sql: `SELECT position, observation FROM ${observationTable}
      WHERE invocation_sequence = (SELECT sequence FROM ${table} WHERE id = ?)${conditions.join("")} ORDER BY ${conditions.length ? "+position" : "position"}`,
    }
  }
  let initialized: Promise<void> | undefined
  let storePath: string | undefined
  let synchronousNormal = false
  const walSizeLimit = `PRAGMA journal_size_limit = ${walSizeLimitBytes}`
  const batchWrite = async (statements: InStatement[]) => {
    const client = await getClient()
    if (!synchronousNormal) return await client.batch(statements, "write")
    const results = await client.batch([walSizeLimit, ...statements], "write")
    return results.slice(1)
  }
  const executeWrite = async (statement: InStatement) => {
    if (!synchronousNormal) return await (await getClient()).execute(statement)
    return (await batchWrite([statement]))[0]!
  }
  let searchBackfill: Promise<void> | undefined
  let writes = Promise.resolve()
  const write = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = writes.then(operation, operation)
    writes = result.then(() => undefined, () => undefined)
    return result
  }
  const activeObservations = new Map<number, CachedActiveInvocation>()
  let cachedObservationBytes = 0
  const forgetActiveInvocation = (sequence: number) => {
    const previous = activeObservations.get(sequence)
    if (!previous) return
    cachedObservationBytes -= previous.observationBytes
    activeObservations.delete(sequence)
  }
  const rememberActiveInvocation = (sequence: number, entry: CachedActiveInvocation) => {
    forgetActiveInvocation(sequence)
    if (entry.observationBytes > maxCachedObservationBytes) return
    activeObservations.set(sequence, entry)
    cachedObservationBytes += entry.observationBytes
    while (activeObservations.size > maxCachedActiveInvocations || cachedObservationBytes > maxCachedObservationBytes) {
      const oldest = activeObservations.keys().next().value
      if (oldest === undefined) break
      forgetActiveInvocation(oldest)
    }
  }
  const forgetActiveInvocationById = (id: string) => {
    for (const [sequence, entry] of activeObservations) {
      if (entry.id === id) forgetActiveInvocation(sequence)
    }
  }
  const pendingUpdates = new Map<string, Map<string | undefined, PendingUpdate[]>>()
  const applyUpdateBatch = async (id: string, claimId: string | undefined, inputs: AgentInvocationStoreUpdateInput[]): Promise<Array<AgentInvocationRecord | Error | undefined>> => {
    const client = await initialize()
    const mayBecomeTerminal = inputs.some(input => input.status === "completed" || input.status === "failed" || input.status === "cancelled" || input.cancelRequestedAt !== undefined)
    return await retrySqliteBusy(async () => {
      const transaction = await client.transaction("write")
      try {
        if (synchronousNormal) await transaction.execute(walSizeLimit)
        const result = await transaction.execute({
          args: claimId === undefined ? [id] : [id, id, claimId],
          sql: `SELECT sequence, search_version, record,
            (SELECT count(*) FROM ${observationTable} WHERE invocation_sequence = ${table}.sequence) AS observation_count,
            (SELECT COALESCE(max(position), 0) FROM ${observationTable} WHERE invocation_sequence = ${table}.sequence) AS observation_max_position
            FROM ${table} WHERE id = ?${claimId === undefined
              ? ""
              : ` AND EXISTS (SELECT 1 FROM ${table}_claims WHERE id = ? AND claim_id = ?)`} LIMIT 1`,
        })
        const row = result.rows[0]
        if (!row) {
          await transaction.commit()
          return inputs.map(() => undefined)
        }
        const sequence = numberValue(row.sequence)
        const rawRecord = typeof row.record === "string" ? row.record : undefined
        const obsCount = numberValue(row.observation_count)
        const obsMaxPosition = numberValue(row.observation_max_position)
        const cached = activeObservations.get(sequence)
        const cacheHit = cached !== undefined
          && cached.id === id
          && rawRecord !== undefined
          && cached.rawRecord === rawRecord
          && cached.rows.length === obsCount
          && cached.maxPosition === obsMaxPosition
        const stored = deserialize(row.record, row.sequence)
        if (!stored) {
          await transaction.commit()
          return inputs.map(() => undefined)
        }
        const rows = cacheHit
          ? cached.rows
          : obsCount === 0
            ? []
            : observationRows((await transaction.execute({
                args: [sequence],
                sql: `SELECT position, observation FROM ${observationTable} WHERE invocation_sequence = ? ORDER BY position`,
              })).rows)
        const record = rows.length ? { ...stored, observations: [...stored.observations, ...rows.map(item => item.observation)] } : stored
        const serializedAdded = new Map<TraceEventLogEntry, string>()
        const budgetState: AgentInvocationObservationBudgetState = {
          bytes: cacheHit
            ? cached.observationBytes
            : mayBecomeTerminal
              ? undefined
              : serializedObservationsByteLength(record.observations),
          serialized: serializedAdded,
        }
        let updated = record
        const results = inputs.map((input) => {
          try {
            updated = applyAgentInvocationStoreUpdateWithBudget(updated, input, budgetState)
            return updated
          }
          catch (error) {
            return error instanceof Error ? error : new Error(String(error))
          }
        })
        if (updated === record) {
          await transaction.commit()
          return results
        }
        const next = storedRecord(updated)
        const terminal = updated.status === "completed" || updated.status === "failed" || updated.status === "cancelled"
        const changes = terminal ? undefined : observationRowChanges(stored.observations, rows, updated.observations)
        const recordRow = { ...next, observations: terminal ? next.observations : changes ? stored.observations : [] }
        const freshSearch = terminal && numberValue(row.search_version) !== searchVersion
        const serializedRow = serialize(recordRow)
        await transaction.execute(freshSearch
          ? {
              args: [updated.status, agentNameRecord(next), searchableAgentInvocationText(next), searchVersion, serializedSummary(next), updated.updatedAt, serializedRow, id],
              sql: `UPDATE ${table} SET status = ?, agent_name = ?, search = ?, search_version = ?, summary = ?, updated_at = ?, record = ?, capability_ids = NULL WHERE id = ?`,
            }
          : {
              args: [updated.status, agentNameRecord(next), serializedSummary(next), updated.updatedAt, serializedRow, id],
              sql: `UPDATE ${table} SET status = ?, agent_name = ?, search_version = 0, summary = ?, updated_at = ?, record = ?, capability_ids = NULL WHERE id = ?`,
            })
        if (changes) {
          if (changes.removed.length) {
            await transaction.execute({
              args: [JSON.stringify(changes.removed)],
              sql: `DELETE FROM ${observationTable} WHERE position IN (SELECT value FROM json_each(?))`,
            })
          }
        }
        else if (rows.length) {
          await transaction.execute({ args: [sequence], sql: `DELETE FROM ${observationTable} WHERE invocation_sequence = ?` })
        }
        const addedObservations = terminal ? [] : changes ? changes.added : updated.observations
        const canCacheAfterCommit = !terminal && changes !== undefined && budgetState.bytes !== undefined
        const inserted = insertObservationRows(sequence, addedObservations, serializedAdded, canCacheAfterCommit)
        const insertedPositions: number[] = []
        for (const statement of inserted) {
          const insertedResult = await transaction.execute(statement)
          if (canCacheAfterCommit) {
            for (const insertedRow of insertedResult.rows) {
              insertedPositions.push(numberValue(insertedRow.position))
            }
          }
        }
        const retentionNow = terminal ? Date.now() : 0
        const ageDue = terminal && ageRetention.due(retentionNow)
        if (terminal) {
          await prune(transaction, ageDue, retentionNow)
        }
        await transaction.commit()
        if (ageDue) ageRetention.checked(retentionNow)
        if (canCacheAfterCommit && insertedPositions.length === addedObservations.length) {
          const removedSet = changes.removed.length ? new Set(changes.removed) : undefined
          const nextRows = removedSet ? rows.filter(item => !removedSet.has(item.position)) : rows.slice()
          for (let index = 0; index < addedObservations.length; index++) {
            const added = addedObservations[index]!
            const observation = parsedObservation(serializedAdded.get(added) ?? stringify(added))!
            nextRows.push({ observation, position: insertedPositions[index]! })
          }
          rememberActiveInvocation(sequence, {
            maxPosition: nextRows.length ? nextRows.at(-1)!.position : 0,
            observationBytes: budgetState.bytes!,
            rawRecord: serializedRow,
            rows: nextRows,
            id,
          })
        }
        else {
          forgetActiveInvocation(sequence)
        }
        recordWrite(serializedRow.length + inserted.reduce((bytes, statement) => bytes + statementTextLength(statement), 0), terminal)
        return results
      }
      catch (error) {
        await transaction.rollback().catch(() => undefined)
        throw error
      }
      finally {
        await transaction.close()
      }
    })
  }
  const backfillSearch = async () => {
    const client = await getClient()
    while (true) {
      let backfillSequence = 0
      let projected = false
      while (true) {
        const missingSearch = await client.execute({
          args: [backfillSequence, backfillPageSize],
          sql: `SELECT sequence, record FROM ${table}
            WHERE (search IS NULL OR search_version < ${searchVersion}) AND sequence > ? ORDER BY sequence LIMIT ?`,
        })
        if (!missingSearch.rows.length) break
        const appended = await client.execute({
          args: [JSON.stringify(missingSearch.rows.map(row => numberValue(row.sequence)))],
          sql: `SELECT invocation_sequence, position, observation FROM ${observationTable}
            WHERE invocation_sequence IN (SELECT value FROM json_each(?)) ORDER BY position`,
        })
        const appendedRows = new Map<number, Row[]>()
        for (const row of appended.rows) {
          const sequence = numberValue(row.invocation_sequence)
          const group = appendedRows.get(sequence)
          if (group) group.push(row)
          else appendedRows.set(sequence, [row])
        }
        const searchUpdates = missingSearch.rows.flatMap((row) => {
          backfillSequence = Math.max(backfillSequence, numberValue(row.sequence))
          const rows = appendedRows.get(numberValue(row.sequence)) ?? []
          const stored = deserialize(row.record, row.sequence)
          const record = stored && withObservationRows(stored, rows)
          return record
            ? [{
                args: [
                  searchableAgentInvocationText(storedRecord(record)),
                  searchVersion,
                  numberValue(row.sequence),
                  searchVersion,
                  String(row.record),
                  numberValue(row.sequence),
                  `${rows.length}:${rows.length ? numberValue(rows.at(-1)!.position) : 0}`,
                ],
                sql: `UPDATE ${table} SET search = ?, search_version = ?
                  WHERE sequence = ? AND (search IS NULL OR search_version < ?) AND record = ?
                    AND (SELECT count(*) || ':' || COALESCE(max(position), 0) FROM ${observationTable} WHERE invocation_sequence = ?) = ?`,
              }]
            : []
        })
        if (searchUpdates.length) {
          await batchWrite(searchUpdates)
          projected = true
        }
      }
      if (!projected) break
    }
  }
  const ensureSearchBackfill = () => {
    if (!searchBackfill) searchBackfill = backfillSearch().finally(() => {
      searchBackfill = undefined
    })
    return searchBackfill
  }
  const initialize = async (): Promise<Client> => {
    const client = await getClient()
    if (!initialized) initialized = (async () => {
      if (client.protocol === "file") {
        const pages = await client.execute("PRAGMA page_count")
        if (numberValue(pages.rows[0]?.page_count) === 0) {
          await client.execute("PRAGMA auto_vacuum = INCREMENTAL").catch((error: unknown) => {
            if (!hasSqliteCode(error, "SQLITE_READONLY")) throw error
          })
        }
        const mode = await retrySqliteBusy(async () => await client.execute("PRAGMA journal_mode = WAL")).catch((error: unknown) => {
          if (hasSqliteCode(error, "SQLITE_READONLY")) return undefined
          throw error
        })
        synchronousNormal = mode?.rows[0]?.journal_mode === "wal"
      }
      const checkpoints = synchronousNormal && ownedClients.has(client)
      const file = checkpoints || (maxSize !== false && !backingFile)
        ? (await client.execute("PRAGMA database_list")).rows.find(row => row.name === "main")?.file
        : undefined
      if (checkpoints && typeof file === "string" && file) startWalCheckpointer(file)
      if (maxSize !== false) {
        storePath = backingFile ?? (typeof file === "string" ? file : undefined)
        if (!storePath) {
          throw retentionError("SQLite Agent Invocation maxSize needs a database file. In-memory databases do not support it.")
        }
      }
      const schema = journalSchema(table)
      const fingerprint = await schemaFingerprint(schema)
      const storedFingerprint = await client.execute(`SELECT fingerprint FROM ${table}_schema WHERE id = 1`)
        .then(result => result.rows[0]?.fingerprint, () => undefined)
      if (storedFingerprint === fingerprint) {
        if (synchronousNormal) {
          await retrySqliteBusy(async () => await client.executeMultiple(`PRAGMA synchronous = NORMAL;\n${walSizeLimit};`)).catch((error: unknown) => {
            if (!hasSqliteCode(error, "SQLITE_READONLY")) throw error
          })
        }
        return
      }
      await retrySqliteBusy(async () => {
        const statements = [
          ...schema.tables,
          ...schema.triggers,
          ...schema.indexes,
          `INSERT INTO ${table}_schema (id, fingerprint) VALUES (1, '${fingerprint}') ON CONFLICT(id) DO UPDATE SET fingerprint = excluded.fingerprint`,
        ]
        if (!synchronousNormal) await client.batch(statements, "write")
        else await client.executeMultiple(`PRAGMA synchronous = NORMAL;\n${walSizeLimit};\nBEGIN IMMEDIATE;\n${statements.map(sql => `${sql};\n`).join("")}COMMIT;`)
      })
    })().catch(async (error: unknown) => {
      if (hasSqliteCode(error, "SQLITE_READONLY") && await hasCurrentJournalSchema(client, table).catch(() => false)) return
      initialized = undefined
      throw error
    })
    await initialized
    return client
  }
  const read: AgentInvocationStore["get"] = async (id, options) => {
    const client = await initialize()
    const projection = observationRecordProjection(options)
    const [result, rows] = await client.batch([
      { args: [...projection.args, id], sql: `SELECT sequence, ${projection.sql} AS record FROM ${table} WHERE id = ? LIMIT 1` },
      observationRowsStatement(id, options),
    ], "read")
    const row = result!.rows[0]
    const record = row ? deserialize(row.record, row.sequence) : undefined
    return record && withObservationRows(record, rows!.rows)
  }
  const readMany: NonNullable<AgentInvocationStore["getMany"]> = async (ids, options) => {
    const client = await initialize()
    const projection = observationRecordProjection(options)
    const obsFilter = `${options?.observationNames ? " AND json_extract(observation, '$.name') IN (SELECT value FROM json_each(?))" : ""}${options?.afterSequence !== undefined ? " AND json_extract(observation, '$.sequence') > ?" : ""}`
    const obsArgs: Array<number | string> = [
      ...(options?.observationNames ? [JSON.stringify(options.observationNames)] : []),
      ...(options?.afterSequence !== undefined ? [options.afterSequence] : []),
    ]
    return await fetchByIds(ids, async (chunk) => {
      const encoded = JSON.stringify(chunk)
      const [result, rows] = await client.batch([
        { args: [...projection.args, encoded], sql: `SELECT sequence, ${projection.sql} AS record FROM ${table} WHERE id IN (SELECT value FROM json_each(?))` },
        { args: [encoded, ...obsArgs], sql: `SELECT invocation_sequence, position, observation FROM ${observationTable} WHERE invocation_sequence IN (SELECT sequence FROM ${table} WHERE id IN (SELECT value FROM json_each(?)))${obsFilter} ORDER BY invocation_sequence, position` },
      ], "read")
      const bySequence = new Map<number, Row[]>()
      for (const row of rows!.rows) {
        const sequence = numberValue(row.invocation_sequence)
        const group = bySequence.get(sequence)
        if (group) group.push(row)
        else bySequence.set(sequence, [row])
      }
      return result!.rows.flatMap((row) => {
        const record = deserialize(row.record, row.sequence)
        return record ? [withObservationRows(record, bySequence.get(numberValue(row.sequence)) ?? [])] : []
      })
    })
  }
  const readSummary = async (id: string): Promise<AgentInvocationSummary | undefined> => {
    const client = await initialize()
    const result = await client.execute({
      args: [id],
      sql: `SELECT sequence, summary FROM ${table} WHERE id = ? LIMIT 1`,
    })
    const row = result.rows[0]
    return row ? deserializeSummary(row.summary, row.sequence) : undefined
  }
  const readSummaries: NonNullable<AgentInvocationStore["getSummaries"]> = async (ids) => {
    const client = await initialize()
    return await fetchByIds(ids, async (chunk) => {
      const result = await client.execute({ args: [JSON.stringify(chunk)], sql: `SELECT sequence, summary FROM ${table} WHERE id IN (SELECT value FROM json_each(?))` })
      return result.rows.flatMap(row => { const s = deserializeSummary(row.summary, row.sequence); return s ? [s] : [] })
    })
  }
  const terminalPlaceholders = terminalStatuses.map(() => "?").join(", ")
  const ageSelection = (updatedBefore: string) => ({
    args: [...terminalStatuses, updatedBefore],
    where: `status IN (${terminalPlaceholders}) AND updated_at < ?`,
  })
  const countSelection = (limit: number) => ({
    args: [...terminalStatuses, ...terminalStatuses, limit - 1],
    where: `status IN (${terminalPlaceholders}) AND sequence < (
      ${terminalStatuses.map(() => `SELECT sequence FROM ${table} WHERE status = ?`).join(" UNION ALL ")}
      ORDER BY sequence DESC LIMIT 1 OFFSET ?
    )`,
  })
  const ageRetention = createAgeRetentionCadence(maxAgeMs)
  const pruneSelections = (count: boolean, updatedBefore?: string, now = Date.now(), age = true) => {
    if (updatedBefore !== undefined) return [ageSelection(updatedBefore)]
    return [
      ...(count && maxRecords !== false ? [countSelection(maxRecords)] : []),
      ...(age && maxAgeMs !== false ? [ageSelection(new Date(now - maxAgeMs).toISOString())] : []),
    ]
  }
  const pruneStatements = (count: boolean, now = Date.now(), age = true) => {
    const selections = pruneSelections(count, undefined, now, age)
    return selections.map(selection => ({ args: selection.args, sql: `DELETE FROM ${table} WHERE ${selection.where}` }))
  }
  const prune = async (executor: Pick<Client, "execute">, age = true, now = Date.now()) => {
    for (const statement of pruneStatements(countRetentionDue(maxRecords), now, age)) await executor.execute(statement)
  }
  let liveBytesStatement: "pragma-functions" | "pragmas" = "pragma-functions"
  const liveBytes = async (executor: Pick<Client, "execute">): Promise<number> => {
    if (liveBytesStatement === "pragma-functions") {
      try {
        const result = await executor.execute(`SELECT (page_count - freelist_count) * page_size AS bytes
          FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()`)
        return numberValue(result.rows[0]?.bytes)
      }
      catch (error) {
        if (isSqliteBusy(error)) throw error
        liveBytesStatement = "pragmas"
      }
    }
    const pages = numberValue((await executor.execute("PRAGMA page_count")).rows[0]?.page_count)
    const free = numberValue((await executor.execute("PRAGMA freelist_count")).rows[0]?.freelist_count)
    const pageSize = numberValue((await executor.execute("PRAGMA page_size")).rows[0]?.page_size)
    return (pages - free) * pageSize
  }
  const budgetBytes = async (limit: RetentionSizeLimit): Promise<number> => {
    if ("bytes" in limit) return limit.bytes
    const { retentionBudgetBytes } = await import("../internal/retention-volume.ts")
    return await retentionBudgetBytes(limit, storePath!)
  }
  const pruneSize = async (executor: Pick<Client, "execute">, budget: number) => {
    let bytes = await liveBytes(executor)
    const ids: string[] = []
    if (bytes <= budget) return { afterBytes: bytes, ids }

    let rows = numberValue((await executor.execute(`SELECT count(*) AS count FROM ${table}`)).rows[0]?.count)
    while (bytes > budget && rows > 0) {
      const averageRowBytes = bytes / Math.max(1, rows)
      const batch = Math.min(500, Math.max(1, Math.ceil((bytes - budget) / averageRowBytes * 1.1)))
      const deleted = await executor.execute({
        args: [...terminalStatuses, batch],
        sql: `DELETE FROM ${table} WHERE sequence IN (
          SELECT sequence FROM ${table} WHERE status IN (${terminalPlaceholders}) ORDER BY sequence LIMIT ?
        ) RETURNING id`,
      })
      if (!deleted.rows.length) break
      for (const row of deleted.rows) if (typeof row.id === "string") ids.push(row.id)
      rows -= deleted.rows.length
      bytes = await liveBytes(executor)
    }
    return { afterBytes: bytes, ids }
  }
  const vacuumFreePages = async () => {
    try {
      const client = await getClient()
      if (client.protocol !== "file" || !Number((await client.execute("PRAGMA freelist_count")).rows[0]?.freelist_count)) return
      const vacuum = `PRAGMA incremental_vacuum(${incrementalVacuumPages})`
      await client.executeMultiple(synchronousNormal ? `${walSizeLimit};\n${vacuum}` : vacuum)
    }
    catch (error) {
      console.warn(`[vitehub] SQLite Agent Invocation incremental vacuum failed. The next prune frees the remaining pages: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const sizeCadence = createSizeRetentionCadence()
  let knownBudgetBytes: number | undefined
  let sizeRetentionQueued = false
  let overBudget = false
  const applySizeRetention = async (limit: RetentionSizeLimit) => {
    const client = await getClient()
    const budget = await budgetBytes(limit)
    knownBudgetBytes = budget
    if (await liveBytes(client) <= budget) {
      overBudget = false
      return
    }
    const transaction = await client.transaction("write")
    let result: Awaited<ReturnType<typeof pruneSize>>
    try {
      if (synchronousNormal) await transaction.execute(walSizeLimit)
      result = await pruneSize(transaction, budget)
      await transaction.commit()
    }
    catch (error) {
      await transaction.rollback().catch(() => undefined)
      throw error
    }
    finally {
      await transaction.close()
    }
    if (result.afterBytes > budget && !overBudget) {
      console.warn(`[vitehub] SQLite Agent Invocation journal uses ${result.afterBytes} live bytes, above its maxSize budget of ${budget} bytes. Only pending and running records remain to delete.`)
    }
    overBudget = result.afterBytes > budget
  }
  const recordWrite = (bytes: number, check: boolean) => {
    if (maxSize === false && maxAgeMs === false && maxRecords === false) return
    sizeCadence.record(bytes)
    if (!check || sizeRetentionQueued || !sizeCadence.due(knownBudgetBytes)) return
    sizeRetentionQueued = true
    void write(async () => {
      try {
        if (maxSize !== false) await retrySqliteBusy(async () => await applySizeRetention(maxSize))
        await vacuumFreePages()
      }
      catch (error) {
        console.warn(`[vitehub] SQLite Agent Invocation size retention failed and will run again after later writes: ${error instanceof Error ? error.message : String(error)}`)
      }
      finally {
        sizeRetentionQueued = false
        sizeCadence.checked()
      }
    })
  }
  const pruneWithSize = async (limit: RetentionSizeLimit, dryRun: boolean, updatedBefore?: string): Promise<AgentInvocationPruneResult> => {
    const client = await getClient()
    const budget = await budgetBytes(limit)
    knownBudgetBytes = budget
    const result = await retrySqliteBusy(async () => {
      const transaction = await client.transaction("write")
      try {
        if (synchronousNormal) await transaction.execute(walSizeLimit)
        const beforeBytes = await liveBytes(transaction)
        const ids: string[] = []
        for (const selection of pruneSelections(true, updatedBefore)) {
          const deleted = await transaction.execute({ args: selection.args, sql: `DELETE FROM ${table} WHERE ${selection.where} RETURNING id` })
          for (const row of deleted.rows) if (typeof row.id === "string") ids.push(row.id)
        }
        const size = await pruneSize(transaction, budget)
        ids.push(...size.ids)
        if (dryRun) await transaction.rollback()
        else await transaction.commit()
        return { dryRun, ids, size: { beforeBytes, afterBytes: size.afterBytes, budgetBytes: budget } }
      }
      catch (error) {
        await transaction.rollback().catch(() => undefined)
        throw error
      }
      finally {
        await transaction.close()
      }
    })
    if (!dryRun) {
      if (updatedBefore === undefined && maxAgeMs !== false) ageRetention.checked(Date.now())
      overBudget = result.size.afterBytes > budget
      await vacuumFreePages()
    }
    return result
  }
  return {
    async open() { await initialize() },
    async claim(id, claimId, leaseMs, options) {
      return write(async () => {
        await initialize()
        const claimToken = globalThis.crypto.randomUUID()
        const expectedClaimIds = options?.expectedClaimIds === undefined ? null : JSON.stringify(options.expectedClaimIds)
        const expectedTraceId = options?.expectedTraceId ?? null
        const expectedCursor = options?.expectedCursor === undefined ? null : Number(options.expectedCursor)
        const result = await executeWrite({
          args: [id, claimId, claimToken, leaseMs, id, expectedCursor, expectedCursor, expectedTraceId, expectedTraceId, id, claimId, expectedClaimIds, expectedClaimIds, expectedClaimIds, options?.replaceExisting ? 1 : 0, options?.replaceClaimToken ?? null, options?.replaceClaimToken ?? null],
          sql: `INSERT INTO ${table}_claims (id, claim_id, claim_token, claimed_at, expires_at)
            SELECT ?, ?, ?, CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER) + ? WHERE EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND (? IS NULL OR sequence = ?) AND (? IS NULL OR json_extract(record, '$.traceId') = ?))
              AND NOT EXISTS (SELECT 1 FROM ${table}_superseded_claims WHERE id = ? AND claim_id = ?)
            ON CONFLICT(id) DO UPDATE SET claim_id = excluded.claim_id, claim_token = excluded.claim_token, claimed_at = excluded.claimed_at, expires_at = excluded.expires_at
            WHERE (? IS NOT NULL AND ${table}_claims.claim_id IN (SELECT value FROM json_each(?)))
              OR (? IS NULL AND (? = 1 OR (? IS NOT NULL AND ${table}_claims.claim_token = ?) OR ${table}_claims.claim_id = excluded.claim_id
                OR ${table}_claims.expires_at <= CAST(unixepoch('subsec') * 1000 AS INTEGER)))`,
        })
        return result.rowsAffected > 0
      })
    },
    async create(input: AgentInvocationStoreCreateInput) {
      return write(async () => {
        await initialize()
        return await retrySqliteBusy(async () => {
          const retentionNow = Date.now()
          const serializedInput = serialize(input)
          const count = countRetentionDue(maxRecords)
          const runCreate = async (ageDue: boolean) => {
            const prePrune = pruneStatements(count, retentionNow, ageDue)
            const insertIndex = prePrune.length
            const statements: InStatement[] = [
              ...prePrune,
              {
                args: [input.id, input.status, agentNameRecord(input), searchableAgentInvocationText(input), searchVersion, serializedSummary(input), input.updatedAt, serializedInput],
                sql: `INSERT OR IGNORE INTO ${table} (id, status, agent_name, search, search_version, summary, updated_at, record) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              },
            ]
            if (input.status === "completed" || input.status === "failed" || input.status === "cancelled") statements.push(...pruneStatements(count, retentionNow, ageDue))
            statements.push({ args: [input.id], sql: `SELECT sequence, record FROM ${table} WHERE id = ? LIMIT 1` }, observationRowsStatement(input.id))
            const results = await batchWrite(statements)
            if (ageDue) ageRetention.checked(retentionNow)
            const row = results.at(-2)?.rows[0]
            const stored = row ? deserialize(row.record, row.sequence) : undefined
            const record = stored && withObservationRows(stored, results.at(-1)?.rows ?? [])
            if (!record) throw agentDiagnostics.AGENT_R0634({ message: `[vitehub] SQLite Agent Invocation ${JSON.stringify(input.id)} was removed by retention.` })
            return { created: results[insertIndex]!.rowsAffected > 0, record }
          }
          const initialAgeDue = ageRetention.due(retentionNow) || ageRetention.expired(input.status, input.updatedAt, retentionNow)
          let outcome = await runCreate(initialAgeDue)
          if (!outcome.created && !initialAgeDue && ageRetention.expired(outcome.record.status, outcome.record.updatedAt, retentionNow)) {
            outcome = await runCreate(true)
          }
          if (outcome.created) recordWrite(serializedInput.length, true)
          return outcome
        })
      })
    },
    async getClaimToken(id) {
      const client = await initialize()
      const claimToken = (await client.execute({ args: [id], sql: `SELECT claim_token FROM ${table}_claims WHERE id = ?` })).rows[0]?.claim_token
      return typeof claimToken === "string" ? claimToken : undefined
    },
    get: read,
    getMany: readMany,
    async getSteps(id) {
      const client = await initialize()
      const result = await client.execute({ args: [id], sql: `SELECT key, value FROM ${table}_steps WHERE id = ? ORDER BY rowid` })
      return result.rows.map(row => ({ key: String(row.key), value: String(row.value) }))
    },
    getSummary: readSummary,
    getSummaries: readSummaries,
    async list(input: AgentInvocationListOptions = {}): Promise<AgentInvocationListResult> {
      const client = await initialize()
      const listOptions = normalizeAgentInvocationListOptions(input, {
        sequenceCursor: true,
        diagnostics: {
          limit: agentDiagnostics.AGENT_R0629,
          searchType: agentDiagnostics.AGENT_R0630,
          searchLength: agentDiagnostics.AGENT_R0631,
          cursor: agentDiagnostics.AGENT_R0635,
        },
      })
      const { limit, search } = listOptions
      const statuses = listOptions.status === undefined ? [] : Array.isArray(listOptions.status) ? listOptions.status : [listOptions.status]
      if (Array.isArray(listOptions.status) && listOptions.status.length === 0) return { invocations: [] }
      const before = listOptions.cursor === undefined ? undefined : numberValue(listOptions.cursor)
      const filters: string[] = []
      const args: Array<number | string> = []
      if (before !== undefined) {
        filters.push("sequence < ?")
        args.push(before)
      }
      if (statuses.length) {
        filters.push(`status IN (${statuses.map(() => "?").join(", ")})`)
        args.push(...statuses)
      }
      const updatedSince = typeof listOptions.updatedSince === "string" ? listOptions.updatedSince : undefined
      if (updatedSince !== undefined) {
        filters.push("updated_at >= ?")
        args.push(updatedSince)
      }
      const agentName = listOptions.agentName?.trim()
      if (agentName) {
        filters.push("agent_name = ?")
        args.push(agentName)
      }
      if (listOptions.conversation) {
        filters.push("json_extract(summary, '$.threadId') = ? AND json_extract(summary, '$.origin') = ?")
        args.push(listOptions.conversation.threadId, listOptions.conversation.origin)
      }
      const capabilityId = listOptions.capabilityId?.trim()
      if (capabilityId) {
        filters.push(`(capability_ids IS NULL OR EXISTS (
          SELECT 1 FROM json_each(capability_ids) AS capability WHERE capability.value = ?
        ))`)
        args.push(capabilityId)
        filters.push(`(EXISTS (SELECT 1
          FROM json_each(CASE WHEN json_valid(record) THEN record ELSE '{}' END, '$.capabilityIds') AS capability
          WHERE capability.value = ?)
          OR EXISTS (SELECT 1
          FROM json_each(CASE WHEN json_valid(record) THEN record ELSE '{}' END, '$.observations') AS observation
          WHERE json_extract(observation.value, '$."attributes"."capability.id"') = ?)
          OR EXISTS (SELECT 1 FROM ${observationTable} AS appended
          WHERE appended.invocation_sequence = ${table}.sequence AND json_valid(appended.observation)
            AND json_extract(appended.observation, '$."attributes"."capability.id"') = ?))`)
        args.push(capabilityId, capabilityId, capabilityId)
      }
      const triggeredBy = listOptions.triggeredBy?.trim()
      if (triggeredBy) {
        filters.push("json_type(summary, '$.annotations.triggeredBy') = 'text' AND trim(json_extract(summary, '$.annotations.triggeredBy'), ?) = ?")
        args.push(sqlTrimWhitespace, triggeredBy)
      }
      if (search) {
        await ensureSearchBackfill()
        filters.push("search LIKE ? ESCAPE '\\'")
        args.push(`%${escapeLike(search.toLowerCase())}%`)
      }
      args.push(limit + 1)
      const where = filters.length ? ` WHERE ${filters.join(" AND ")}` : ""
      const selectedTable = capabilityId && !agentName && !listOptions.conversation && updatedSince === undefined ? `${table} INDEXED BY ${table}_sequence_capability_ids` : table
      const result = await client.execute({
        args,
        sql: `SELECT sequence, summary${listOptions.includeInputTokens ? `, ${inputTokensProjection(table)}` : ""}
          FROM ${selectedTable}${updatedSince === undefined
            ? `${where} ORDER BY sequence DESC LIMIT ?`
            : ` WHERE sequence IN (SELECT sequence FROM ${table}${where} ORDER BY sequence DESC LIMIT ?) ORDER BY sequence DESC`}`,
      })
      const records = result.rows
        .map(row => {
          const summary = deserializeSummary(row.summary, row.sequence)
          if (summary && typeof row.input_tokens === "number") summary.inputTokens = row.input_tokens
          return summary
        })
        .filter((record): record is AgentInvocationSummary => Boolean(record))
      const page = records.slice(0, limit)
      return {
        ...(records.length > limit && page.length ? { cursor: page.at(-1)!.cursor } : {}),
        invocations: page,
      }
    },
    async listAgentNames() {
      const client = await initialize()
      const result = await client.execute(`SELECT DISTINCT agent_name FROM ${table} INDEXED BY ${table}_agent_name_sequence WHERE agent_name <> '' ORDER BY agent_name`)
      return result.rows.flatMap(row => typeof row.agent_name === "string" ? [row.agent_name] : [])
    },
    async listCapabilityIds(agentName) {
      const client = await initialize()
      const selectedAgent = agentName?.trim()
      const args = selectedAgent ? [selectedAgent] : []
      const filter = selectedAgent ? "agent_name = ?" : "1 = 1"
      await write(async () => await retrySqliteBusy(async () => await executeWrite({
        args,
        sql: `UPDATE ${table} SET capability_ids = ${capabilityIdsProjection(table)}
          WHERE capability_ids IS NULL AND ${filter}`,
      })))
      const rows = selectedAgent
        ? `SELECT capability_ids AS ids FROM ${table} WHERE agent_name = ? AND capability_ids IS NOT NULL
          UNION ALL SELECT ${capabilityIdsProjection(table)} FROM ${table} WHERE agent_name = ? AND capability_ids IS NULL`
        : `SELECT capability_ids AS ids FROM ${table} WHERE capability_ids IS NOT NULL
          UNION ALL SELECT ${capabilityIdsProjection(table)} FROM ${table} WHERE capability_ids IS NULL`
      const result = await client.execute({
        args: selectedAgent ? [selectedAgent, selectedAgent] : [],
        sql: `SELECT DISTINCT capability.value AS capability_id
          FROM (${rows}) AS invocation, json_each(invocation.ids) AS capability ORDER BY capability_id`,
      })
      return result.rows.flatMap((row) => {
        return typeof row.capability_id === "string" ? [row.capability_id] : []
      })
    },
    async listTriggeredBy(agentName) {
      const client = await initialize()
      const selectedAgent = agentName?.trim()
      const triggeredBy = triggeredByProjection()
      const labels = `SELECT ${triggeredBy} AS triggered_by FROM ${table} INDEXED BY ${table}_triggered_by_agent_name
        WHERE ${triggeredBy} IS NOT NULL`
      const rows = selectedAgent ? `${labels} AND agent_name = ?` : labels
      const result = await client.execute({
        args: selectedAgent ? [selectedAgent] : [],
        sql: `SELECT DISTINCT triggered_by FROM (${rows}) WHERE trim(triggered_by) <> '' ORDER BY triggered_by`,
      })
      return result.rows.flatMap(row => typeof row.triggered_by === "string" ? [row.triggered_by] : [])
    },
    async delete(id) {
      return write(async () => {
        await initialize()
        return await retrySqliteBusy(async () => {
          const terminalPlaceholders = terminalStatuses.map(() => "?").join(", ")
          const results = await batchWrite([
            { args: [id, ...terminalStatuses], sql: `DELETE FROM ${table} WHERE id = ? AND status IN (${terminalPlaceholders})` },
            { args: [id], sql: `SELECT 1 FROM ${table} WHERE id = ? LIMIT 1` },
          ])
          if (results[0]!.rowsAffected > 0) {
            forgetActiveInvocationById(id)
            return "deleted"
          }
          return results[1]!.rows.length ? "not-terminal" : "not-found"
        })
      })
    },
    async deleteUser(userId) {
      return write(async () => {
        await initialize()
        return await retrySqliteBusy(async () => {
          const result = await executeWrite({
            args: [userId],
            sql: `DELETE FROM ${table} WHERE json_extract(summary, '$.authUserId') = ? RETURNING id`,
          })
          const ids = result.rows.flatMap(row => typeof row.id === "string" ? [row.id] : [])
          ids.forEach(forgetActiveInvocationById)
          return ids
        })
      })
    },
    async prune(pruneOptions) {
      const dryRun = pruneOptions.dryRun === true
      return write(async () => {
        const client = await initialize()
        if (maxSize !== false) return await pruneWithSize(maxSize, dryRun, pruneOptions.updatedBefore)
        return await retrySqliteBusy(async () => {
          const selections = pruneSelections(true, pruneOptions.updatedBefore)
          if (!selections.length) return { dryRun, ids: [] }
          const results = dryRun
            ? await client.batch([{
                args: selections.flatMap<number | string>(selection => selection.args),
                sql: `${selections.map(selection => `SELECT id, sequence FROM ${table} WHERE ${selection.where}`).join(" UNION ")} ORDER BY sequence`,
              }], "write")
            : await batchWrite(selections.map(selection => ({ args: selection.args, sql: `DELETE FROM ${table} WHERE ${selection.where} RETURNING id` })))
          const ids = results.slice(0, selections.length).flatMap(result => result.rows.flatMap(row => typeof row.id === "string" ? [row.id] : []))
          if (!dryRun) {
            if (pruneOptions.updatedBefore === undefined && maxAgeMs !== false) ageRetention.checked(Date.now())
            await vacuumFreePages()
          }
          return { dryRun, ids }
        })
      })
    },
    async release(id, claimId) {
      await write(async () => {
        await initialize()
        await executeWrite({
          args: [id, claimId],
          sql: `DELETE FROM ${table}_claims WHERE id = ? AND claim_id = ?`,
        })
      })
    },
    async putStep(id, claimId, step) {
      return write(async () => {
        await initialize()
        const result = await executeWrite({
          args: [id, step.key, step.value, id, claimId, id],
          sql: `INSERT OR IGNORE INTO ${table}_steps (id, key, value)
            SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM ${table}_claims WHERE id = ? AND claim_id = ?)
              AND EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND status NOT IN ('completed', 'failed', 'cancelled'))`,
        })
        return result.rowsAffected > 0
      })
    },
    async update(id, input, claimId) {
      let updatesByClaim = pendingUpdates.get(id)
      if (!updatesByClaim) {
        updatesByClaim = new Map()
        pendingUpdates.set(id, updatesByClaim)
      }
      let batch = updatesByClaim.get(claimId)
      if (!batch) {
        const items: PendingUpdate[] = []
        batch = items
        updatesByClaim.set(claimId, items)
        void write(async () => {
          if (updatesByClaim?.get(claimId) === items) updatesByClaim.delete(claimId)
          if (updatesByClaim?.size === 0 && pendingUpdates.get(id) === updatesByClaim) pendingUpdates.delete(id)
          try {
            const results = await applyUpdateBatch(id, claimId, items.map(item => item.input))
            items.forEach((item, index) => {
              const result = results[index]
              if (result instanceof Error) item.reject(result)
              else item.resolve(result && isolatedUpdateResult(result))
            })
          }
          catch (error) {
            for (const item of items) item.reject(error)
          }
        })
      }
      const items = batch
      return await new Promise<AgentInvocationRecord | undefined>((resolve, reject) => {
        items.push({ input, reject, resolve })
      })
    },
  }
}
