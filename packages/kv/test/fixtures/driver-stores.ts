import { randomUUID } from "node:crypto"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import postgres from "postgres"
import { onTestFinished } from "vitest"

import { kvTable } from "../../src/runtime/database.ts"
import { createTestStore } from "./setup.ts"

import type { RuntimeStorage } from "../../src/runtime/hosted-storage.ts"
import type { ResolvedKVStoreConfig } from "../../src/types.ts"

export { createTestStore }

export function testPostgres(url: string) {
  const sql = postgres(url, { max: 2, onnotice: () => {} })
  onTestFinished(() => sql.end())
  return sql
}

export function testLibsql(url: string) {
  const client = createClient({ url })
  onTestFinished(() => client.close())
  return client
}

export function databaseStores<Client extends object>(
  count: number,
  client: () => Client,
  database: (client: Client) => object = client => ({ $client: client }),
): RuntimeStorage[] {
  const store: ResolvedKVStoreConfig = { driver: "database", database: "default", namespace: `test-${randomUUID()}` }
  return Array.from({ length: count }, () => {
    const db = database(client())
    return createTestStore({ store }, "default", async () => ({ default: { db } }))
  })
}

export function libsqlTarget(
  root: () => string,
  database?: (client: ReturnType<typeof testLibsql>, url: string) => object,
) {
  return {
    name: "database on libSQL",
    stores(count: number) {
      const url = `file:${join(root(), `${randomUUID()}.db`)}`
      return databaseStores(count, () => testLibsql(url), database ? client => database(client, url) : undefined)
    },
  }
}

export function fsLiteTarget(root: () => string) {
  return {
    name: "fs-lite",
    stores(count: number) {
      const store: ResolvedKVStoreConfig = { driver: "fs-lite", base: join(root(), randomUUID()) }
      return Array.from({ length: count }, () => createTestStore({ store }))
    },
  }
}

export function postgresTarget(url: string, options?: { timeout: number }) {
  return {
    name: "database on Postgres",
    ...options ? { options } : {},
    stores: (count: number) => databaseStores(count, () => testPostgres(url)),
  }
}

export function redisTarget(url: string, options?: { timeout: number }) {
  return {
    name: "redis",
    ...options ? { options } : {},
    stores(count: number) {
      const store: ResolvedKVStoreConfig = { driver: "redis", base: `test-${randomUUID()}`, url }
      return Array.from({ length: count }, () => createTestStore({ store }))
    },
  }
}

export function rawDatabaseTargets(root: () => string, postgresUrl?: string, options?: { timeout: number }) {
  const store = (): Extract<ResolvedKVStoreConfig, { driver: "database" }> => ({
    driver: "database",
    database: "default",
    namespace: `sweep-${randomUUID()}`,
  })
  return [
    {
      name: "libSQL",
      create() {
        const client = testLibsql(`file:${join(root(), `${randomUUID()}.db`)}`)
        const config = store()
        const storage = createTestStore({ store: config }, "default", async () => ({ default: { db: { $client: client } } }))
        const rows = async () => Number((await client.execute({ sql: `select count(*) as count from ${kvTable} where namespace = ?`, args: [config.namespace] })).rows[0]!.count)
        return { rows, storage }
      },
    },
    ...postgresUrl
      ? [{
          name: "Postgres",
          ...options ? { options } : {},
          create() {
            const sql = testPostgres(postgresUrl)
            const config = store()
            const storage = createTestStore({ store: config }, "default", async () => ({ default: { db: { $client: sql } } }))
            const rows = async () => Number((await sql.unsafe(`select count(*) as count from ${kvTable} where namespace = $1`, [config.namespace]))[0]!.count)
            return { rows, storage }
          },
        }]
      : [],
  ]
}
