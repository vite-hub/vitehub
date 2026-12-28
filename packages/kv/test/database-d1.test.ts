import { randomUUID } from "node:crypto"

import { Miniflare } from "miniflare"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { kvListPage } from "../src/errors.ts"
import { createKVStorage } from "../src/runtime/create-storage.ts"
import createDatabaseKVDriver, { kvSqlClientFromDatabase } from "../src/runtime/database.ts"
import { kv } from "../src/runtime/storage.ts"

import type { KVDatabasesLoader } from "../src/runtime/driver.ts"
import type { ResolvedKVModuleOptions } from "../src/types.ts"

vi.setConfig({ hookTimeout: 60_000, testTimeout: 30_000 })

const fixture: { kv: false | ResolvedKVModuleOptions, loadDatabases?: KVDatabasesLoader } = { kv: false }
vi.mock("#vitehub/kv/config", () => ({
  get kv() { return fixture.kv },
  get loadDatabases() { return fixture.loadDatabases },
}))

let worker: Miniflare

beforeAll(async () => {
  worker = new Miniflare({
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
    modules: true,
    script: "export default { fetch: () => new Response('') }",
  })
  const binding = await worker.getD1Database("DB")
  fixture.loadDatabases = async () => ({ default: { db: { $client: binding } } })
})

beforeEach(() => {
  fixture.kv = { store: { driver: "database", database: "default", namespace: `test-${randomUUID()}` } }
})

afterAll(async () => {
  await worker.dispose()
})

describe("database driver on a D1 binding", () => {
  it("gives setIfAbsent() to one of many concurrent calls", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => kv.setIfAbsent("digest:batch-1", `run-${index}`)))
    expect(results.map(([error]) => error)).toEqual(Array.from({ length: 20 }, () => undefined))
    expect(results.filter(([, claimed]) => claimed)).toHaveLength(1)
    expect(await kv.get("digest:batch-1")).toEqual([undefined, `run-${results.findIndex(([, claimed]) => claimed)}`])
  })

  it("runs increment, getAndDelete, deleteIfEquals, and lock", async () => {
    const counts = await Promise.all([kv.increment("hits", { ttl: "1m" }), kv.increment("hits", { ttl: "1m" })])
    expect(counts.map(([, count]) => count).sort()).toEqual([1, 2])
    await kv.set("ticket", "t-1")
    expect(await kv.getAndDelete("ticket")).toEqual([undefined, "t-1"])
    expect((await kv.getAndDelete("ticket"))[1]).toBeNull()
    await kv.set("owner", "a")
    expect(await kv.deleteIfEquals("owner", "b")).toEqual([undefined, false])
    expect(await kv.deleteIfEquals("owner", "a")).toEqual([undefined, true])
    expect(await kv.lock("jobs:report", { ttl: "60s" }).run(() => "done")).toEqual([undefined, { acquired: true, value: "done" }])
  })

  it("skips unrelated keys and earlier pages when scanning a folder", async () => {
    const binding = await worker.getD1Database("DB")
    const namespace = randomUUID()
    const reads: number[] = []
    const driver = createDatabaseKVDriver({ driver: "database", database: "default", namespace }, async () => ({
      dialect: "sqlite",
      async query(sql, params) {
        const { meta, results } = await binding.prepare(sql).bind(...params).all()
        reads.push(meta.rows_read)
        return results
      },
    }))
    const prefix = "photos:📷*[%]_:"
    const keys = Array.from({ length: 100 }, (_, i) => prefix + String(i).padStart(2, "0"))
    const neighbors = ["photos:📷*[%]_;", ...keys.map(key => "a:" + key)]
    await driver.getKeys("", {})
    await binding.prepare("insert into vitehub_kv (namespace, key, value) select ?, value, 'x' from json_each(?)")
      .bind(namespace, JSON.stringify([...keys, ...neighbors])).run()

    const first = await driver.listKeys({ prefix, limit: 98 })
    expect(first.keys).toEqual(keys.slice(0, 98))
    expect(reads.at(-1)).toBeLessThan(110)
    expect(await driver.listKeys({ prefix, cursor: first.cursor, limit: 2 })).toEqual({ keys: keys.slice(98) })
    expect(reads.at(-1)).toBeLessThan(10)
    expect(await driver.getKeys(prefix, {})).toEqual(keys)
    expect(reads.at(-1)).toBeLessThan(110)
    await driver.clear?.(prefix, {})
    expect(reads.at(-1)).toBeLessThan(110)
    expect(await driver.getKeys("", {})).toEqual(neighbors.sort())
  })

  it("reads and writes more keys than D1 binds in one statement", async () => {
    const entries = Array.from({ length: 250 }, (_, index) => ({ key: `k${index}`, value: index }))
    expect((await kv.setMany(entries.slice(0, 120), { ttl: "60s" }))[0]).toBeUndefined()
    expect((await kv.setMany(entries.slice(120)))[0]).toBeUndefined()
    expect(await kv.getMany(entries.map(entry => entry.key))).toEqual([undefined, entries.map(entry => entry.value)])
  })

  it("batches D1 ready/writes/reads/removals, folds list({ values: true }) into one query, and indexes expiry sweeps", async () => {
    const binding = await worker.getD1Database("DB")
    const namespace = `batch-${randomUUID()}`
    let singleCalls = 0
    let batchCalls = 0
    const wrapped = {
      prepare(sql: string) {
        const statement = binding.prepare(sql)
        const wrap = (stmt: typeof statement): typeof statement => ({
          ...stmt,
          bind: (...params: unknown[]) => wrap(stmt.bind(...params)),
          all: async () => { singleCalls++; return await stmt.all() },
          __raw: stmt,
        } as unknown as typeof statement)
        return wrap(statement)
      },
      batch: async (statements: Array<{ __raw?: unknown }>) => {
        batchCalls++
        return await binding.batch(statements.map(statement => (statement.__raw ?? statement) as never))
      },
    }
    const driver = createDatabaseKVDriver(
      { driver: "database", database: "default", namespace },
      async () => kvSqlClientFromDatabase({ $client: wrapped }, "default"),
    )
    const storage = createKVStorage(driver)

    await storage.getItem("warmup")
    expect(batchCalls).toBe(1)
    expect(singleCalls).toBe(1)

    singleCalls = 0
    batchCalls = 0
    const entries = [
      ...Array.from({ length: 120 }, (_, index) => ({ key: `v:${String(index).padStart(3, "0")}`, value: { index } })),
      { key: "v:null", value: null },
    ]
    await storage.setMany(entries)
    expect(batchCalls).toBe(1)

    singleCalls = 0
    batchCalls = 0
    const listed = await kvListPage(
      { listKeys: options => driver.listKeys(options), getListedValues: keys => storage.getListedValues(keys) },
      { limit: 200, prefix: "v:", values: true },
    )
    expect(singleCalls + batchCalls).toBe(1)
    expect(listed.items).toHaveLength(entries.length)
    expect(listed.items.find(item => item.key === "v:null")?.value).toBeNull()
    expect(listed.items[0]?.value).toEqual({ index: 0 })

    singleCalls = 0
    batchCalls = 0
    await storage.setMany(entries.slice(0, 40).map(entry => ({ key: entry.key, value: undefined })))
    expect(singleCalls + batchCalls).toBe(1)
    await expect(storage.getMany(["v:000", "v:040"])).resolves.toEqual([null, { index: 40 }])

    const plan = await binding.prepare("EXPLAIN QUERY PLAN SELECT namespace, \"key\" FROM vitehub_kv WHERE namespace = ? AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 1000").bind(namespace, Date.now()).all()
    expect(plan.results.map(row => String(row.detail)).join(" ")).toContain("vitehub_kv_namespace_expires_at")
  })
})
