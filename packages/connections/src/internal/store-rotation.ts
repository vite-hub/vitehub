/** Batched key rotation for sealed authorization verifiers and approval inputs across SQLite and Postgres. */
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import * as drizzle from "drizzle-orm"

import type { EnvSqlBatchStatement, EnvSqlRunner, EnvStoreRotation } from "@vite-hub/env/database"
import type { SQL, SQLWrapper } from "drizzle-orm"

const sql = drizzle.sql

/** Every sealed verifier and input starts with this. Anything else was not written by this store and is never read or sealed. */
export const SEALED = "v1:"
export const ROTATE_CRYPTO_CONCURRENCY = 16
export const ROTATE_BATCH_MAX_STATEMENTS = 50
export const ROTATE_BATCH_MAX_BYTES = 512 * 1024

export interface RotationTarget {
  readonly columns: SQL
  readonly idColumn: SQL
  readonly parse: (row: unknown) => { readonly data: Uint8Array<ArrayBuffer>, readonly id: string, readonly value: string }
  readonly payloadColumn: SQLWrapper
  readonly table: SQLWrapper
}

export async function rotateSealedTargets(options: {
  counts: EnvStoreRotation
  db: EnvSqlRunner
  prefix: string
  scope: SQL
  seal: (data: Uint8Array<ArrayBuffer>, value: string) => Promise<string>
  targets: readonly RotationTarget[]
  unseal: (data: Uint8Array<ArrayBuffer>, value: string) => Promise<string>
}): Promise<EnvStoreRotation> {
  const { counts, db, prefix, scope, seal, targets, unseal } = options
  for (const target of targets) {
    let cursor = ""
    for (;;) {
      const rows = await db.all(sql`SELECT ${target.columns} FROM ${target.table} WHERE ${scope}${target.idColumn} > ${cursor} ORDER BY ${target.idColumn} LIMIT 100`)
      const pending: Array<{ readonly data: Uint8Array<ArrayBuffer>, readonly id: string, readonly value: string }> = []
      for (const row of rows) {
        const item = target.parse(row)
        cursor = item.id
        if (item.value.startsWith(prefix) || !item.value.startsWith(SEALED)) {
          counts.skipped++
          continue
        }
        pending.push(item)
      }
      if (pending.length > 0) {
        const reencrypted = await mapWithLimit(pending, ROTATE_CRYPTO_CONCURRENCY, async item => ({
          id: item.id,
          next: await seal(item.data, await unseal(item.data, item.value)),
          prev: item.value,
        }))
        let chunk: typeof reencrypted = []
        let chunkBytes = 0
        const flushChunk = async () => {
          if (!chunk.length) return
          if (db.postgres) {
            const batchPayload = JSON.stringify(chunk)
            const updated = await db.all(sql`UPDATE ${target.table} AS target SET ${target.payloadColumn} = v.next FROM jsonb_to_recordset(${batchPayload}::jsonb) AS v(id TEXT, prev TEXT, next TEXT) WHERE ${scope}target.${target.idColumn} = v.id AND target.${target.payloadColumn} = v.prev RETURNING target.${target.idColumn}`)
            counts.rotated += updated.length
            counts.skipped += chunk.length - updated.length
          }
          else {
            const statements: EnvSqlBatchStatement[] = chunk.map(item => ({
              kind: "all",
              query: sql`UPDATE ${target.table} SET ${target.payloadColumn} = ${item.next} WHERE ${scope}${target.idColumn} = ${item.id} AND ${target.payloadColumn} = ${item.prev} RETURNING ${target.idColumn}`,
            }))
            const results = await db.batch(statements)
            for (const written of results) {
              if (written.length) counts.rotated++
              else counts.skipped++
            }
          }
          chunk = []
          chunkBytes = 0
        }
        for (const item of reencrypted) {
          const itemBytes = item.prev.length + item.next.length
          if (chunk.length >= ROTATE_BATCH_MAX_STATEMENTS || (chunk.length > 0 && chunkBytes + itemBytes > ROTATE_BATCH_MAX_BYTES)) {
            await flushChunk()
          }
          chunk.push(item)
          chunkBytes += itemBytes
        }
        await flushChunk()
      }
      if (rows.length < 100) break
    }
  }
  return counts
}
