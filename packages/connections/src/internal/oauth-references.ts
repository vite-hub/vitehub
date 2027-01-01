/** Prepares the OAuth reference table and assigns a fresh revision to each distinct reference written for one owner. */
import * as drizzle from "drizzle-orm"

import type { EnvSqlRunner } from "@vite-hub/env/database"

import type { SQL, SQLWrapper } from "drizzle-orm"

const sql = drizzle.sql

export function oauthReferences(db: EnvSqlRunner, namespace: string, initialize: () => Promise<void>) {
  let referencesReady: Promise<void> | undefined

  async function prepareReferences() {
    await initialize()
    await (referencesReady ??= db.define(sql`CREATE TABLE IF NOT EXISTS vitehub_connection_oauth_refs (namespace TEXT NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY (namespace, key, name))`).catch((error: unknown) => {
      referencesReady = undefined
      throw error
    }))
  }

  async function retain(name: string, key: string) {
    if (!key.startsWith("connections-client/") && !key.startsWith("connections-server/")) return
    await prepareReferences()
    await db.run(sql`INSERT INTO vitehub_connection_oauth_refs (namespace, name, key, revision) VALUES (${namespace}, ${name}, ${key}, ${crypto.randomUUID()}) ON CONFLICT (namespace, key, name) DO UPDATE SET revision = excluded.revision`)
  }

  async function retainMany(entries: ReadonlyArray<readonly [name: string, key: string]>) {
    const seen = new Set<string>()
    const unique: Array<readonly [string, string]> = []
    for (const [name, key] of entries) {
      if (!key.startsWith("connections-client/") && !key.startsWith("connections-server/")) continue
      const pair = JSON.stringify([name, key])
      if (seen.has(pair)) continue
      seen.add(pair)
      unique.push([name, key])
    }
    if (!unique.length) return
    if (unique.length === 1) {
      await retain(unique[0]![0], unique[0]![1])
      return
    }
    await prepareReferences()
    if (db.postgres) {
      const payload = JSON.stringify(unique.map(([name, key]) => ({ key, name, revision: crypto.randomUUID() })))
      await db.run(sql`INSERT INTO vitehub_connection_oauth_refs (namespace, name, key, revision) SELECT ${namespace}, r.name, r.key, r.revision FROM jsonb_to_recordset(${payload}::text::jsonb) AS r(name TEXT, key TEXT, revision TEXT) ON CONFLICT (namespace, key, name) DO UPDATE SET revision = excluded.revision`)
      return
    }
    const payload = JSON.stringify(unique.map(([name, key]) => [name, key, crypto.randomUUID()]))
    await db.run(sql`INSERT INTO vitehub_connection_oauth_refs (namespace, name, key, revision) SELECT ${namespace}, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(${payload}) WHERE true ON CONFLICT (namespace, key, name) DO UPDATE SET revision = excluded.revision`)
  }

  async function removeStale(target: string, stale: readonly { name: string, key: string, revision: string }[], leaseTable: SQLWrapper, scope: SQL) {
    if (!stale.length) return
    const payload = JSON.stringify(stale)
    const candidates = db.postgres
      ? sql`SELECT name, key, revision FROM jsonb_to_recordset(${payload}::text::jsonb) AS r(name TEXT, key TEXT, revision TEXT)`
      : sql`SELECT json_extract(value, '$.name'), json_extract(value, '$.key'), json_extract(value, '$.revision') FROM json_each(${payload})`
    await db.run(sql`DELETE FROM vitehub_connection_oauth_refs WHERE namespace = ${namespace} AND (name, key, revision) IN (${candidates}) AND key IN (SELECT key FROM vitehub_connection_oauth_refs WHERE namespace = ${namespace} AND name = ${target}) AND NOT EXISTS (SELECT 1 FROM ${leaseTable} WHERE ${scope}name = vitehub_connection_oauth_refs.name)`)
  }

  return { prepareReferences, removeStale, retain, retainMany }
}
