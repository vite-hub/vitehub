import { invariant } from '@vite-hub/internal/invariant'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SQLInputValue } from 'node:sqlite'
import { isRuntimeNumber, isRuntimeRecord, isRuntimeString } from '../../internal/runtime-type.ts'

import type { ClaimState } from './claim-state.ts'
import type { SqliteAgentStateExtension, SqliteAgentStateExtensionExecutor, SqliteAgentStateRow } from '@vite-hub/agent/state'

export type PullRequestInboxRow = SqliteAgentStateRow
export type PullRequestInboxExecutor = SqliteAgentStateExtensionExecutor
export interface PullRequestInboxTables { pullRequests: string; deliveries: string; meta: string; schemaVersion: string }

export const snapshotBatchSize = 32

export const ciEvidencePrefix = 'ci-evidence:v1:'
export const ciEvidenceAtPrefix = 'ci-evidence-at:v1:'

export async function writeMetaRows(tx: PullRequestInboxExecutor, table: string, scope: string, entries: readonly (readonly [string, unknown])[], signal?: AbortSignal): Promise<void> {
  const rows: string[][] = []
  const flush = async () => {
    signal?.throwIfAborted()
    await tx.execute(`INSERT INTO ${table} (scope, key, value) VALUES ${rows.map(() => '(?,?,?)').join(',')}
      ON CONFLICT(scope, key) DO UPDATE SET value=excluded.value WHERE value IS NOT excluded.value`, rows.flat())
    rows.length = 0
  }
  for (const [key, value] of entries) {
    rows.push([scope, key, JSON.stringify(value)])
    if (rows.length === snapshotBatchSize) await flush()
    if (key.startsWith(ciEvidencePrefix) && isRuntimeRecord(value) && isRuntimeNumber(value.fetchedAt)) {
      rows.push([scope, ciEvidenceAtPrefix + key.slice(ciEvidencePrefix.length), JSON.stringify(value.fetchedAt)])
      if (rows.length === snapshotBatchSize) await flush()
    }
  }
  if (rows.length) await flush()
}

export async function readSnapshotRow(tx: PullRequestInboxExecutor, table: string, scope: string, repository: string, number: number, mode: 'full' | 'unlessLeased' = 'full'): Promise<PullRequestInboxRow | undefined> {
  const columns = mode === 'full'
    ? 'value, summary, status, generation'
    : `CASE WHEN lease IS NULL THEN value END AS value,
       CASE WHEN lease IS NULL THEN summary END AS summary`
  const [row] = await tx.execute(`SELECT ${columns} FROM ${table} WHERE scope=? AND repository=? AND number=?`, [scope, repository, number])
  return row
}

export async function readClaimState(tx: PullRequestInboxExecutor, table: string, scope: string, repository: string, number: number): Promise<ClaimState | undefined> {
  const [row] = await tx.execute(`SELECT lease, lease_until, status, state, head_sha FROM ${table} WHERE scope=? AND repository=? AND number=?`, [scope, repository, number])
  if (!row) return undefined
  const status = String(row.status)
  if (status !== 'ready' && status !== 'working' && status !== 'waiting' && status !== 'terminal') return undefined
  return { lease: row.lease === null ? null : String(row.lease), leaseUntil: Number(row.lease_until), status, state: row.state === null ? undefined : String(row.state), headSha: row.head_sha === null ? undefined : String(row.head_sha) }
}

export async function readSnapshotRows(tx: PullRequestInboxExecutor, table: string, scope: string, repository: string, numbers: number[]): Promise<Map<number, PullRequestInboxRow>> {
  const rows = await tx.execute(`SELECT number, value, summary, status, generation FROM ${table} WHERE scope=? AND repository=? AND number IN (${numbers.map(() => '?').join(',')})`, [scope, repository, ...numbers])
  return new Map(rows.map(row => [Number(row.number), row]))
}

/**
 * Creates inbox tables on a fresh database. Upgrades schema v2 databases to v3 with derived claim columns,
 * v3 databases to v4 with the lease index, and v4 databases to v5 with the partial wait-head index.
 */
export async function initPullRequestInboxSchema(tx: PullRequestInboxExecutor, t: PullRequestInboxTables): Promise<void> {
  await tx.execute(`CREATE TABLE IF NOT EXISTS ${t.schemaVersion} (version INTEGER PRIMARY KEY)`)
  const [row] = await tx.execute(`SELECT COALESCE(MAX(version), 0) AS version FROM ${t.schemaVersion}`)
  const version = Number(row?.version ?? 0)
  if (version >= 5) return
  const addLeaseIndex = async () => {
    await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.pullRequests}_lease ON ${t.pullRequests}(scope, lease_until) WHERE lease IS NOT NULL`)
    await tx.execute(`INSERT OR IGNORE INTO ${t.schemaVersion} (version) VALUES (4)`)
  }
  const addWaitHeadIndex = async () => {
    await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.pullRequests}_wait_head ON ${t.pullRequests}(scope, repository, wait_head) WHERE state = 'open' AND wait_head IS NOT NULL`)
    await tx.execute(`INSERT OR IGNORE INTO ${t.schemaVersion} (version) VALUES (5)`)
  }
  if (version < 2) {
    const columns = `scope TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL, status TEXT NOT NULL,
      generation INTEGER NOT NULL, handled INTEGER NOT NULL, dirty_at INTEGER NOT NULL, next_at INTEGER NOT NULL, lease TEXT,
      lease_until INTEGER NOT NULL, waiting INTEGER NOT NULL, progress_blocked INTEGER NOT NULL, state TEXT, head_sha TEXT,
      head_ref TEXT, base_ref TEXT, wait_head TEXT, lease_heads TEXT,
      revision INTEGER NOT NULL DEFAULT 0, recovery_head TEXT, head_repo TEXT, base_repo TEXT, labels TEXT,
      summary TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY(scope, repository, number)`
    await tx.execute(`CREATE TABLE IF NOT EXISTS ${t.pullRequests} (${columns})`)
    await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.pullRequests}_head ON ${t.pullRequests}(scope, repository, state, head_sha)`)
    await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.pullRequests}_refs ON ${t.pullRequests}(scope, repository, state, head_ref, base_ref)`)
    await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.pullRequests}_base ON ${t.pullRequests}(scope, repository, state, base_ref)`)
    await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.pullRequests}_queue ON ${t.pullRequests}(scope, status, dirty_at)`)
    await tx.execute(`CREATE TABLE IF NOT EXISTS ${t.deliveries} (scope TEXT NOT NULL, id TEXT NOT NULL, event TEXT, received INTEGER NOT NULL,
      payload TEXT, result TEXT, PRIMARY KEY(scope, id))`)
    await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.deliveries}_received ON ${t.deliveries}(scope, received)`)
    await tx.execute(`CREATE TABLE IF NOT EXISTS ${t.meta} (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT, PRIMARY KEY(scope, key))`)
    await tx.execute(`INSERT OR IGNORE INTO ${t.schemaVersion} (version) VALUES (2)`)
    await tx.execute(`INSERT OR IGNORE INTO ${t.schemaVersion} (version) VALUES (3)`)
    await addLeaseIndex()
    await addWaitHeadIndex()
    return
  }
  if (version === 3) {
    await addLeaseIndex()
    await addWaitHeadIndex()
    return
  }
  if (version === 4) {
    await addWaitHeadIndex()
    return
  }
  const existing = new Set((await tx.execute(`PRAGMA table_info(${t.pullRequests})`)).map(col => isRuntimeString(col.name) ? col.name : String(col.name)))
  if (!existing.has('revision')) await tx.execute(`ALTER TABLE ${t.pullRequests} ADD COLUMN revision INTEGER NOT NULL DEFAULT 0`)
  if (!existing.has('recovery_head')) await tx.execute(`ALTER TABLE ${t.pullRequests} ADD COLUMN recovery_head TEXT`)
  if (!existing.has('head_repo')) await tx.execute(`ALTER TABLE ${t.pullRequests} ADD COLUMN head_repo TEXT`)
  if (!existing.has('base_repo')) await tx.execute(`ALTER TABLE ${t.pullRequests} ADD COLUMN base_repo TEXT`)
  if (!existing.has('labels')) await tx.execute(`ALTER TABLE ${t.pullRequests} ADD COLUMN labels TEXT`)
  await tx.execute(`UPDATE ${t.pullRequests} SET
    revision = COALESCE(CASE WHEN json_valid(value) AND json_type(value, '$.revision') IN ('integer', 'real') THEN CAST(json_extract(value, '$.revision') AS INTEGER) END, 0),
    recovery_head = CASE WHEN json_valid(value) AND json_type(value, '$.recoveryHead') = 'text' THEN json_extract(value, '$.recoveryHead') END,
    head_repo = CASE WHEN json_valid(value) AND json_type(value, '$.pr.head.repo.full_name') = 'text' THEN json_extract(value, '$.pr.head.repo.full_name') END,
    base_repo = CASE WHEN json_valid(value) AND json_type(value, '$.pr.base.repo.full_name') = 'text' THEN json_extract(value, '$.pr.base.repo.full_name') END,
    labels = CASE WHEN json_valid(value) AND json_type(value, '$.pr.labels') = 'array' THEN NULLIF((
      SELECT json_group_array(lower(CASE WHEN l.type='text' THEN l.value ELSE json_extract(l.value, '$.name') END))
      FROM json_each(${t.pullRequests}.value, '$.pr.labels') l
      WHERE l.type='text' OR (l.type='object' AND json_type(l.value, '$.name') = 'text')
    ), '[]') END`)
  await tx.execute(`CREATE INDEX IF NOT EXISTS ${t.pullRequests}_base ON ${t.pullRequests}(scope, repository, state, base_ref)`)
  await tx.execute(`INSERT OR IGNORE INTO ${t.schemaVersion} (version) VALUES (3)`)
  await addLeaseIndex()
  await addWaitHeadIndex()
}

/**
 * SQL access for the PR inbox. `agentState.extension("babysitter")` from
 * `@vite-hub/agent/state` satisfies it on SQLite Agent State and keeps the inbox in the Agent State database.
 * The inbox SQL is SQLite, so the inbox rejects an extension on Postgres Agent State.
 */
export interface PullRequestInboxStorage extends Pick<SqliteAgentStateExtension, 'execute' | 'tablePrefix' | 'transaction'> {
  readonly dialect?: SqliteAgentStateExtension['dialect']
  close?: () => Promise<void>
}

function isBusy(error: unknown): boolean {
  return error instanceof Error && ('errcode' in error && (error.errcode === 5 || error.errcode === 6) || /database is (?:locked|busy)/i.test(error.message))
}

/** A private `node:sqlite` file for hosts without Agent State. `:memory:` is accepted for tests. */
export function createNodeSqliteInboxStorage(path: string): PullRequestInboxStorage {
  let database: import('node:sqlite').DatabaseSync | undefined
  let closed = false
  let tail: Promise<void> = Promise.resolve()
  const open = async () => {
    if (database) return database
    const { DatabaseSync } = await import('node:sqlite')
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    database = new DatabaseSync(path)
    database.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=0;')
    return database
  }
  const serialize = async <T>(run: () => Promise<T>): Promise<T> => {
    const previous = tail
    let release!: () => void
    tail = new Promise(resolve => { release = resolve })
    await previous
    try { return await run() }
    finally { release() }
  }
  const runStatement = async (statement: string, args: unknown[] = []): Promise<PullRequestInboxRow[]> => {
    const db = await open()
    const prepared = db.prepare(statement)
    // SAFETY: inbox statements bind only strings, numbers, and null.
    const values = args as SQLInputValue[]
    if (/^\s*(?:select|with|pragma)\b|\breturning\b/i.test(statement)) return prepared.all(...values)
    prepared.run(...values)
    return []
  }
  return {
    tablePrefix: 'vitehub_babysitter_',
    execute: async (sql, args) => {
      invariant(!closed, 'the runtime closes the inbox storage only at shutdown, after its last pass')
      return await serialize(async () => await runStatement(sql, args))
    },
    transaction: async run => {
      invariant(!closed, 'the runtime closes the inbox storage only at shutdown, after its last pass')
      return await serialize(async () => {
      const db = await open()
      for (let delay = 1, waited = 0; ; delay = Math.min(delay * 2, 50)) {
        try {
          db.exec('BEGIN IMMEDIATE')
          break
        }
        catch (error) {
          if (!isBusy(error) || waited >= 10_000) throw error
          waited += delay
          await new Promise(resolve => setTimeout(resolve, delay))
        }
      }
      try {
        const result = await run({ execute: runStatement })
        db.exec('COMMIT')
        return result
      }
      catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      })
    },
    async close() {
      closed = true
      await tail
      database?.close()
      database = undefined
    },
  }
}
