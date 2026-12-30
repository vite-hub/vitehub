/** Finds and removes what a database store holds for its owner outside a single Connection. Only `forgetAll()` uses it. */
import * as drizzle from "drizzle-orm"
import * as v from "valibot"

import { isForgotten } from "./forgotten.ts"

import type { EnvSecretStore } from "@vite-hub/env/bridge"
import type { EnvSqlRunner } from "@vite-hub/env/database"
import type { SQL, SQLWrapper } from "drizzle-orm"

const sql = drizzle.sql
const storedNameSchema = v.object({ filled: v.number(), name: v.string() })

export function ownerRemoval({ activityScope, db, leaseTable, namespace, prepare, scope, secrets, tables }: {
  activityScope: SQL
  db: EnvSqlRunner
  leaseTable: SQLWrapper
  namespace: string
  prepare: () => Promise<void>
  scope: SQL
  secrets: EnvSecretStore
  tables: readonly SQLWrapper[]
}): { clear: () => Promise<void>, names: () => Promise<Array<{ emptied: boolean, name: string }>> } {
  return {
    async clear() {
      await prepare()
      await db.run(sql`DELETE FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key LIKE 'connections-%'`)
      await db.run(sql`DELETE FROM vitehub_env_grants WHERE namespace = ${namespace}`)
      await db.run(sql`DELETE FROM vitehub_env_activity WHERE ${activityScope}`)
    },
    async names() {
      await prepare()
      const filled = sql.join(tables.map(table => sql`SELECT name, 1 AS filled FROM ${table} WHERE ${scope}1 = 1`), sql` UNION `)
      const rows = await db.all(sql`SELECT name, MAX(filled) AS filled FROM (
        ${filled}
        UNION SELECT name, 1 FROM vitehub_connection_oauth_refs WHERE namespace = ${namespace}
        UNION SELECT name, 0 FROM ${leaseTable} WHERE ${scope}1 = 1
        UNION SELECT substr(key, 12), 0 FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key LIKE 'connection/%'
      ) AS stored GROUP BY name ORDER BY name`)
      return await Promise.all(rows.map(async (row) => {
        const { filled, name } = v.parse(storedNameSchema, row)
        return { emptied: !filled && isForgotten(await secrets.read(`connection/${name}`).catch(() => undefined)), name }
      }))
    },
  }
}
