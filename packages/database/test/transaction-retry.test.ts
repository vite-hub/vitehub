import { describe, expect, it } from "vitest"
import { sql } from "drizzle-orm"
import postgres from "postgres"

import { trackPostgresTransactionScopes } from "../src/runtime/postgres-transaction.ts"

function serializationFailure() {
  return new Error("failed", { cause: Object.assign(new Error("could not serialize access"), { code: "40001" }) })
}

function fakeDatabase() {
  const database = {
    runs: 0,
    async transaction<T>(callback: (tx: object) => Promise<T>) {
      database.runs++
      return callback({ _: { session: { client: {} } }, transaction: rawTransaction })
    },
  }
  const rawTransaction = database.transaction
  trackPostgresTransactionScopes(database)
  return database
}

describe("transaction retry", () => {
  it("runs the transaction again when the cause has code 40001", async () => {
    const database = fakeDatabase()
    let calls = 0
    const result = await database.transaction(async () => {
      if (++calls === 1) throw serializationFailure()
      return "done"
    })
    expect(result).toBe("done")
    expect(calls).toBe(2)
  })

  it("does not retry other errors", async () => {
    const database = fakeDatabase()
    let calls = 0
    await expect(database.transaction(async () => {
      calls++
      throw Object.assign(new Error("duplicate"), { code: "23505" })
    })).rejects.toThrow("duplicate")
    expect(calls).toBe(1)
  })

  it("gives up after 3 retries", async () => {
    const database = fakeDatabase()
    let calls = 0
    await expect(database.transaction(async () => {
      calls++
      throw serializationFailure()
    })).rejects.toThrow("failed")
    expect(calls).toBe(4)
  })

  it("does not retry a nested transaction", async () => {
    const database = fakeDatabase()
    let inner = 0
    await expect(database.transaction(async (tx) => {
      await (tx as typeof database).transaction(async () => {
        inner++
        throw serializationFailure()
      })
    })).rejects.toThrow("failed")
    expect(inner).toBe(4)
    expect(database.runs).toBe(8)
  })
})

const url = process.env.VITEHUB_TEST_POSTGRES_URL

describe.skipIf(!url)("transaction retry on Postgres", () => {
  it("lets two concurrent REPEATABLE READ inserts of one new key both resolve", async () => {
    const { drizzle } = await import("drizzle-orm/postgres-js")
    const client = postgres(url!, { max: 4, onnotice: () => {} })
    try {
      await client.unsafe("drop table if exists retry_counters")
      await client.unsafe("create table retry_counters (scope text primary key)")
      const db = drizzle({ client })
      trackPostgresTransactionScopes(db)
      let open!: () => void
      const gate = new Promise<void>((resolve) => { open = resolve })
      let arrived = 0
      const insert = () => db.transaction(async (tx) => {
        await tx.execute(sql`select 1`)
        if (arrived++ < 2) {
          if (arrived === 2) open()
          await gate
        }
        await tx.execute(sql`insert into retry_counters (scope) values (${"a"}) on conflict do nothing`)
      }, { isolationLevel: "repeatable read" })
      await Promise.all([insert(), insert()])
      expect(await client.unsafe("select count(*)::int as n from retry_counters")).toEqual([{ n: 1 }])
    }
    finally {
      await client.unsafe("drop table if exists retry_counters")
      await client.end()
    }
  }, 30_000)
})
