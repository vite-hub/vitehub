import { createClient } from "@libsql/client"
import { randomUUID } from "node:crypto"
import postgres from "postgres"
import { onTestFinished } from "vitest"

import { createHostedKVStorage, type RuntimeStorage } from "../../src/runtime/hosted-storage.ts"

import type { ResolvedKVStoreConfig } from "../../src/types.ts"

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

export function createTestStore(...args: Parameters<typeof createHostedKVStorage>): RuntimeStorage {
  const storage = createHostedKVStorage(...args)
  onTestFinished(() => storage.dispose())
  return storage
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
