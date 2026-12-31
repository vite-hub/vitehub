/**
 * Schema creation and idempotent index backfill for the Postgres Queue jobs and dedupe tables.
 */
import { compile, raw, sql } from "./postgres-sql.ts"

import type { PostgresQueueDriver, PostgresQueueQuery } from "./postgres-driver.ts"
import type { SqlFragment } from "./postgres-sql.ts"

async function runSql(fragment: SqlFragment, query: PostgresQueueQuery) {
  const params: unknown[] = []
  return await query(compile(fragment, params), params)
}

export async function ensurePostgresQueueSchema(control: PostgresQueueDriver, table: string): Promise<void> {
  const jobsName = `"${table}"`
  const dedupeName = `"${table}_dedupe"`
  const dedupeUntilIndexName = `"${table}_dedupe_until"`
  const deadIndexName = `"${table}_dead"`
  const deadKeyIndexName = `"${table}_dead_key"`
  const queueListingIndexName = `"${table}_queue_listing"`
  const runningIndexName = `"${table}_running"`
  const t = raw(jobsName)
  const d = raw(dedupeName)

  async function existingTables(query: PostgresQueueQuery) {
    const { rows: [row] } = await runSql(sql`select
      to_regclass(${jobsName}) is not null as jobs,
      to_regclass(${dedupeName}) is not null as dedupe,
      to_regclass(${dedupeUntilIndexName}) is not null as dedupe_until,
      to_regclass(${deadIndexName}) is not null as dead_idx,
      to_regclass(${deadKeyIndexName}) is not null as dead_key_idx,
      to_regclass(${queueListingIndexName}) is not null as queue_listing_idx,
      to_regclass(${runningIndexName}) is not null as running_idx`, query)
    return row
  }

  const existing = await existingTables(control.query)
  if (existing?.jobs && existing.dedupe && existing.dedupe_until && existing.dead_idx && existing.dead_key_idx && existing.queue_listing_idx && existing.running_idx) return
  await control.begin(async (tx) => {
    await runSql(sql`select pg_advisory_xact_lock(hashtext(${`vitehub:queue:${table}`}))`, tx)
    const existing = await existingTables(tx)
    if (!existing?.dedupe) await runSql(sql`create table if not exists ${d} (
      queue text not null,
      idempotency_key text not null,
      message_id text not null,
      until timestamptz not null,
      primary key (queue, idempotency_key)
    )`, tx)
    if (!existing?.dedupe_until) {
      const canIndex = !existing?.dedupe || (await runSql(sql`select pg_has_role(relowner, 'USAGE') as allowed
        from pg_class where oid = to_regclass(${dedupeName})`, tx)).rows[0]?.allowed
      if (canIndex) await runSql(sql`create index if not exists ${raw(dedupeUntilIndexName)} on ${d} (until)`, tx)
    }
    if (existing?.jobs) {
      if (!existing.dead_idx || !existing.dead_key_idx || !existing.queue_listing_idx || !existing.running_idx) {
        const canIndex = (await runSql(sql`select pg_has_role(relowner, 'USAGE') as allowed
          from pg_class where oid = to_regclass(${jobsName})`, tx)).rows[0]?.allowed
        if (canIndex) {
          if (!existing.dead_idx) await runSql(sql`create index if not exists ${raw(deadIndexName)} on ${t} (queue, id) where status = 'dead'`, tx)
          if (!existing.dead_key_idx) await runSql(sql`create index if not exists ${raw(deadKeyIndexName)} on ${t} (queue, idempotency_key, failed_at desc, id desc) where status = 'dead' and idempotency_key is not null`, tx)
          if (!existing.queue_listing_idx) await runSql(sql`create index if not exists ${raw(queueListingIndexName)} on ${t} (queue, created_at desc, id desc)`, tx)
          if (!existing.running_idx) await runSql(sql`create index if not exists ${raw(runningIndexName)} on ${t} (queue, locked_until) where status = 'running'`, tx)
        }
      }
      return
    }
    await runSql(sql`create table if not exists ${t} (
      id uuid primary key,
      message_id text not null,
      queue text not null,
      payload jsonb,
      status text not null default 'pending' check (status in ('pending', 'running', 'dead')),
      attempts integer not null default 0,
      run_at timestamptz not null default now(),
      locked_until timestamptz,
      locked_by text,
      idempotency_key text,
      last_error jsonb,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      failed_at timestamptz
    )`, tx)
    await runSql(sql`create unique index if not exists ${raw(`"${table}_idempotency"`)} on ${t} (queue, idempotency_key) where idempotency_key is not null and status <> 'dead'`, tx)
    await runSql(sql`create index if not exists ${raw(`"${table}_due"`)} on ${t} (queue, run_at) where status <> 'dead'`, tx)
    await runSql(sql`create index if not exists ${raw(`"${table}_message"`)} on ${t} (message_id)`, tx)
    await runSql(sql`create index if not exists ${raw(`"${table}_listing"`)} on ${t} (created_at desc, id desc)`, tx)
    await runSql(sql`create index if not exists ${raw(queueListingIndexName)} on ${t} (queue, created_at desc, id desc)`, tx)
    await runSql(sql`create index if not exists ${raw(deadIndexName)} on ${t} (queue, id) where status = 'dead'`, tx)
    await runSql(sql`create index if not exists ${raw(deadKeyIndexName)} on ${t} (queue, idempotency_key, failed_at desc, id desc) where status = 'dead' and idempotency_key is not null`, tx)
    await runSql(sql`create index if not exists ${raw(runningIndexName)} on ${t} (queue, locked_until) where status = 'running'`, tx)
  })
}
