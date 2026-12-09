import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { PGlite } from "@electric-sql/pglite"
import { createMemoryLeaseStore, createSqlLeaseStore } from "@vite-hub/runtime"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/pglite"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { createDatabaseDaemonStore } from "../src/database.ts"
import { defineDaemon } from "../src/index.ts"
import { createFileDaemonStore, startDaemonHost } from "../src/runtime.ts"

import type { DaemonDatabase } from "../src/database.ts"
import type { DaemonState } from "../src/index.ts"
import type { DaemonHost, DaemonStore } from "../src/runtime.ts"

const timing = { leaseTtlMs: 2_000, leaseIntervalMs: 200, heartbeatMs: 10_000, backoffMs: 40, maxBackoffMs: 160, healthyMs: 10_000 }
const pglite = new PGlite()
const db = drizzle({ client: pglite })
const open = new WeakSet<object>()
const hosts: DaemonHost[] = []

function joinTransaction(database: DaemonDatabase, tx: unknown): void {
  if (database !== db || typeof tx !== "object" || tx === null || !open.has(tx)) throw Object.assign(new Error("not a transaction of the Database"), { code: "DATABASE_AFTER_COMMIT_NO_TRANSACTION" })
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

async function transaction<T>(callback: (tx: Transaction) => Promise<T>): Promise<T> {
  return await db.transaction(async (tx) => {
    open.add(tx)
    try {
      return await callback(tx)
    }
    finally {
      open.delete(tx)
    }
  })
}

async function stateOf(store: DaemonStore, leases = createSqlLeaseStore({ dialect: "postgresql", query: async (text, params) => (await pglite.query<Record<string, unknown>>(text, params ? [...params] : [])).rows })): Promise<DaemonState<{ cursor: number }>> {
  let state: DaemonState<{ cursor: number }> | undefined
  hosts.push(startDaemonHost({
    name: "reader",
    store,
    leases,
    owner: "a",
    timing,
    onError: () => {},
    definition: defineDaemon<{ cursor: number }>({
      async run(context) {
        state = context.state
        await new Promise(resolve => context.signal.addEventListener("abort", resolve, { once: true }))
      },
    }),
  }))
  await vi.waitFor(() => expect(state).toBeDefined())
  return state!
}

beforeAll(async () => {
  await pglite.exec("create table items (id integer primary key)")
})

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.stop()))
})

afterAll(async () => {
  await pglite.close()
})

describe("state.set() in a Database transaction", () => {
  it("commits the state with the rows of the transaction", async () => {
    const state = await stateOf(createDatabaseDaemonStore(() => db, { joinTransaction }))
    await transaction(async (tx) => {
      await tx.execute(sql`insert into items (id) values (1)`)
      await state.set({ cursor: 1 }, { transaction: tx })
    })
    expect(await state.get()).toEqual({ cursor: 1 })
    expect((await pglite.query("select id from items")).rows).toEqual([{ id: 1 }])
  })

  it("rolls the state back with the transaction", async () => {
    const state = await stateOf(createDatabaseDaemonStore(() => db, { joinTransaction }))
    await state.set({ cursor: 1 })
    await expect(transaction(async (tx) => {
      await tx.execute(sql`insert into items (id) values (2)`)
      await state.set({ cursor: 2 }, { transaction: tx })
      throw new Error("rollback")
    })).rejects.toThrow("rollback")
    expect(await state.get()).toEqual({ cursor: 1 })
    expect((await pglite.query("select id from items where id = 2")).rows).toEqual([])
  })

  it("rejects a value that is not an open transaction of the Database", async () => {
    const state = await stateOf(createDatabaseDaemonStore(() => db, { joinTransaction }))
    await expect(state.set({ cursor: 3 }, { transaction: db })).rejects.toMatchObject({ code: "DATABASE_AFTER_COMMIT_NO_TRANSACTION" })
  })

  it("throws when the state is not in the app Database", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-daemon-"))
    try {
      const state = await stateOf(createFileDaemonStore(directory), createMemoryLeaseStore())
      await expect(transaction(async tx => await state.set({ cursor: 4 }, { transaction: tx }))).rejects.toMatchObject({ code: "DAEMON_STATE_TRANSACTION_UNSUPPORTED" })
      expect(await state.get()).toBeUndefined()
    }
    finally {
      await rm(directory, { force: true, recursive: true })
    }
  })
})
