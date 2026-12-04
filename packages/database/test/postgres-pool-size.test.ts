import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

import { sql } from "drizzle-orm"
import { integer, pgTable } from "drizzle-orm/pg-core"
import postgres from "postgres"
import { afterEach, describe, expect, it } from "vitest"

import { defineDatabase } from "../src/definition.ts"
import { createNodePostgresDatabase } from "../src/runtime/node-postgres.ts"
import { createPostgresDatabase } from "../src/runtime/postgres.ts"

const adminUrl = process.env.VITEHUB_TEST_POSTGRES_URL
const cleanups: Array<() => Promise<unknown>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const notes = pgTable("notes", { id: integer("id").primaryKey() })

async function createDatabase() {
  const admin = postgres(adminUrl!, { max: 1, onnotice: () => {} })
  const name = `vitehub_pool_${randomUUID().replaceAll("-", "").slice(0, 12)}`
  await admin.unsafe(`create database ${name}`)
  cleanups.push(async () => {
    await admin.unsafe(`drop database if exists ${name} with (force)`)
    await admin.end()
  })
  const url = new URL(adminUrl!)
  url.pathname = `/${name}`
  return { name, url: url.href }
}

async function peakConnections(names: string[], running: Promise<unknown>) {
  const admin = postgres(adminUrl!, { max: 1, onnotice: () => {} })
  const peak: Record<string, number> = Object.fromEntries(names.map(name => [name, 0]))
  let done = false
  void running.finally(() => (done = true))
  try {
    while (!done) {
      const rows = await admin<Array<{ datname: string, count: number }>>`
        select datname, count(*)::int as count
        from pg_stat_activity
        where datname = any(${names}) and backend_type = 'client backend'
        group by datname
      `
      for (const row of rows) peak[row.datname] = Math.max(peak[row.datname]!, row.count)
      await sleep(50)
    }
    return peak
  }
  finally {
    await admin.end()
  }
}

describe.skipIf(!adminUrl)("connection.max on a Postgres server", () => {
  it.each([
    { name: "postgres.js", create: createPostgresDatabase, options: {} },
    { name: "node-postgres", create: createNodePostgresDatabase, options: { driver: "node-postgres" as const } },
  ])("opens at most `max` connections to the primary and to each replica with $name", { timeout: 60_000 }, async ({ create, options }) => {
    const primary = await createDatabase()
    const replica = await createDatabase()
    const db = create(defineDatabase({
      connection: { max: 3, replicas: [replica.url], url: primary.url },
      dialect: "postgresql",
      ...options,
      schema: { notes },
    }), { binding: "HYPERDRIVE" })
    cleanups.push(async () => {
      const primaryClient = db.$client as { end: () => Promise<void> }
      const replicaClient = Reflect.get(db.$replica, "$client") as typeof primaryClient
      await primaryClient.end()
      await replicaClient.end()
    })

    const queries = Promise.all(Array.from({ length: 12 }, () => [db.execute(sql`select pg_sleep(0.5)`), db.$replica.execute(sql`select pg_sleep(0.5)`)]).flat())
    const peak = await peakConnections([primary.name, replica.name], queries)
    await queries

    expect(peak).toEqual({ [primary.name]: 3, [replica.name]: 3 })
  })
})
