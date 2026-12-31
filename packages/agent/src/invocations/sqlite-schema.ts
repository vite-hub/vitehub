import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { summaryUsageFields } from "../usage-summary.ts"
import { peakInputTokens } from "./observation-projection.ts"
import { parsedObservation } from "./observation-rows.ts"

import { sqlTrimWhitespaceLiteral } from "./sql-whitespace.ts"

import type { AgentInvocationRecord, AgentInvocationSummary } from "../invocations.ts"
import type { Client, InStatement, Row } from "@libsql/client"
import type { ObservationRow } from "./observation-rows.ts"

export const searchVersion = 3
export const terminalStatuses = ["completed", "failed", "cancelled"] as const

export function tableName(prefix = "vitehub_agent_"): string {
  const name = `${prefix}invocations`
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw agentDiagnostics.AGENT_R0628({ message: `[vitehub] Invalid SQLite Agent Invocation table name "${name}". Use an alphanumeric tablePrefix.` })
  }
  return name
}

export function numberValue(value: unknown): number {
  return typeof value === "bigint" ? Number(value) : Number(value)
}

export function stringify(value: unknown): string {
  try {
    return JSON.stringify(value)
  }
  catch {
    return JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? String(item) : item)
  }
}

export function serialize(record: Omit<AgentInvocationRecord, "cursor">): string {
  return stringify(record)
}

export function observationRows(rows: readonly Row[]): ObservationRow[] {
  return rows.flatMap((row) => {
    const observation = parsedObservation(row.observation)
    return observation ? [{ observation, position: numberValue(row.position) }] : []
  })
}

export function withObservationRows(record: AgentInvocationRecord, rows: readonly Row[]): AgentInvocationRecord {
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

export function deserialize(value: unknown, cursor: unknown): AgentInvocationRecord | undefined {
  const record = parsedRecord(value)
  if (!record || !("observations" in record) || !Array.isArray(record.observations)) return
  return { ...record, cursor: String(cursor) }
}

export function deserializeSummary(value: unknown, cursor: unknown): AgentInvocationSummary | undefined {
  const record = parsedRecord(value)
  if (!record) return
  const { observations: _observations, ...summary } = record
  return { ...summary, cursor: String(cursor) }
}

export function capabilityIdsProjection(table: string): string {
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

export function triggeredByProjection(): string {
  return `CASE WHEN json_type(summary, '$.annotations.triggeredBy') = 'text'
    THEN json_extract(summary, '$.annotations.triggeredBy') END`
}

export function journalSchema(table: string): { columns: Record<string, string[]>, indexes: string[], tables: string[], triggers: string[] } {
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
      `CREATE INDEX IF NOT EXISTS ${table}_updated_at_sequence ON ${table} (updated_at, sequence DESC)`,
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
      `CREATE INDEX IF NOT EXISTS ${table}_triggered_by_trimmed
        ON ${table} (trim(json_extract(summary, '$.annotations.triggeredBy'), ${sqlTrimWhitespaceLiteral}), sequence DESC)
        WHERE json_type(summary, '$.annotations.triggeredBy') = 'text'`,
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

export async function hasCurrentJournalSchema(client: Client, table: string): Promise<boolean> {
  const schema = journalSchema(table)
  const [objects, ...columns] = await client.batch([
    `SELECT type, lower(name) AS name FROM sqlite_master
      WHERE tbl_name COLLATE NOCASE IN ('${table}', '${table}_claims', '${table}_superseded_claims', '${table}_observations', '${table}_steps')`,
    ...Object.keys(schema.columns).map(name => `PRAGMA table_info(${name})`),
  ], "read")
  const names = new Set(objects!.rows.map(row => `${row.type}:${row.name}`))
  return [...schema.tables, ...schema.triggers, ...schema.indexes].every((sql) => {
    const object = /^CREATE (TABLE|INDEX|TRIGGER) IF NOT EXISTS (\w+)/.exec(sql)
    if (object?.[2] === `${table}_conversation_sequence` || object?.[2] === `${table}_auth_user_id` || object?.[2] === `${table}_triggered_by_trimmed` || object?.[2] === `${table}_updated_at_sequence`) return true
    return !object || object[2] === `${table}_schema` || names.has(`${object[1]}:${object[2]}`.toLowerCase())
  })
    && Object.values(schema.columns).every((expected, index) => expected.every(name => columns[index]!.rows.some(row => row.name === name)))
}

export async function schemaFingerprint(schema: ReturnType<typeof journalSchema>): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(schema)))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
}

export function serializedSummary(record: Omit<AgentInvocationRecord, "cursor">): string {
  const { observations: _observations, ...summary } = record
  return stringify({ ...summary, inputTokens: peakInputTokens(_observations), ...summaryUsageFields(record) })
}

export function agentNameRecord(record: Omit<AgentInvocationRecord, "cursor">): string {
  return record.agentName || ""
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, match => `\\${match}`)
}

export function statementTextLength(statement: InStatement): number {
  if (typeof statement === "string" || !Array.isArray(statement.args)) return 0
  return statement.args.reduce<number>((length, value) => length + (typeof value === "string" ? value.length : 0), 0)
}

export function retentionError(message: string): Error {
  return agentDiagnostics.AGENT_R0632({ message: `[vitehub] ${message}` })
}

export function hasSqliteCode(error: unknown, code: string): boolean {
  let current = error
  while (isNativeError(current)) {
    // SAFETY: libSQL errors extend Error with the conventional SQLite error code.
    if ((current as Error & { code?: unknown }).code === code) return true
    current = current.cause
  }
  return false
}

export function isolatedSqliteUpdateResult(record: AgentInvocationRecord): AgentInvocationRecord {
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
