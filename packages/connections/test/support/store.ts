import { createRequire } from "node:module"

import { createClient } from "@libsql/client"
import { drizzle as drizzleD1 } from "drizzle-orm/d1"
import { drizzle } from "drizzle-orm/libsql"
import { PgDialect } from "drizzle-orm/pg-core"
import { SQLiteDialect } from "drizzle-orm/sqlite-core"
import { Miniflare } from "miniflare"
import { onTestFinished } from "vitest"

import { createDatabaseConnectionStore } from "../../src/store.ts"

import type { EnvActivity } from "@vite-hub/env/bridge"
import type { EnvDatabase } from "@vite-hub/env/database"
import type { ConnectionActivityRetention, ConnectionApproval } from "../../src/types.ts"

export const TEST_KEY = new Uint8Array(32).fill(9)

export function openSqliteStore(options: {
  activityRetention?: ConnectionActivityRetention | false
  encryptionKeys?: Uint8Array[]
  intMode?: "bigint" | "number" | "string"
} = {}) {
  const client = createClient({
    ...(options.intMode ? { intMode: options.intMode } : {}),
    url: ":memory:",
  })
  onTestFinished(() => client.close())
  const db = drizzle({ client })
  const store = createDatabaseConnectionStore({
    ...(options.activityRetention !== undefined ? { activityRetention: options.activityRetention } : {}),
    db,
    encryptionKeys: options.encryptionKeys ?? [TEST_KEY],
  })
  return { client, db, store }
}

interface Database {
  close(): Promise<void>
  query(sql: string, params: unknown[]): Promise<unknown>
}

const requireFromDatabase = createRequire(new URL("../../../database/package.json", import.meta.url))
const { PGlite } = requireFromDatabase("@electric-sql/pglite") as { PGlite: new () => Database }

export function openPostgresStore() {
  const pg = new PGlite()
  onTestFinished(() => pg.close())
  const dialect = new PgDialect()
  return createDatabaseConnectionStore({
    db: { execute(query) {
      const built = dialect.sqlToQuery(query)
      return pg.query(built.sql, built.params)
    } },
    encryptionKeys: [TEST_KEY],
  })
}

export function createD1Worker(): Miniflare {
  return new Miniflare({
    compatibilityDate: "2026-07-14",
    d1Databases: ["DB"],
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
  })
}

export async function openD1Store(options: {
  activityRetention?: ConnectionActivityRetention | false
  encryptionKeys?: Uint8Array[]
} = {}) {
  const worker = createD1Worker()
  onTestFinished(() => worker.dispose())
  const d1 = await worker.getD1Database("DB")
  const db = drizzleD1(d1)
  const store = createDatabaseConnectionStore({
    ...(options.activityRetention !== undefined ? { activityRetention: options.activityRetention } : {}),
    db,
    encryptionKeys: options.encryptionKeys ?? [TEST_KEY],
  })
  return { d1, db, store, worker }
}

let activityCounter = 0

export function activityEvent(overrides: Partial<EnvActivity> & { ageMs?: number } = {}): EnvActivity {
  activityCounter += 1
  const { ageMs, ...rest } = overrides
  return {
    action: "use",
    actor: { id: "agent", kind: "agent" },
    id: `event-${activityCounter}`,
    key: "connection/mail",
    operation: "GET /messages",
    operationId: `operation-${activityCounter}`,
    outcome: "succeeded",
    timestamp: new Date(Date.now() - (ageMs ?? 0)).toISOString(),
    ...rest,
  }
}

export function pendingApproval(overrides: Partial<ConnectionApproval> = {}): ConnectionApproval {
  return {
    action: "mail.messages.modify",
    actor: "agent:test",
    createdAt: new Date("2026-09-30T00:00:00.000Z"),
    id: "approval-1",
    input: {},
    name: "mail",
    status: "pending",
    ...overrides,
  }
}

export function recordSqlitePrunes(db: EnvDatabase) {
  const dialect = new SQLiteDialect()
  const prunes: Array<{ params: unknown[], sql: string }> = []
  const recording: EnvDatabase = {
    all: query => db.all(query),
    run(query) {
      const built = dialect.sqlToQuery(query)
      if (built.sql.startsWith("DELETE FROM vitehub_env_activity")) prunes.push(built)
      return db.run(query)
    },
  }
  return { prunes, recording }
}
