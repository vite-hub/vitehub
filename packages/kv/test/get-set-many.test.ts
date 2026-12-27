import { setImmediate } from "node:timers/promises"

import { beforeEach, describe, expect, it, vi } from "vitest"
import * as v from "valibot"

import { kvReadValue, kvReadValues } from "../src/errors.ts"
import { getItemsOneByOne, kvBatchConcurrency } from "../src/runtime/batch.ts"
import createCloudflareDriver from "../src/runtime/cloudflare-kv.ts"
import { createKVStorage } from "../src/runtime/create-storage.ts"
import createDatabaseKVDriver from "../src/runtime/database.ts"
import createDenoKVDriver from "../src/runtime/deno-kv.ts"
import createRedisKVDriver from "../src/runtime/redis-driver.ts"
import createUpstashKVDriver from "../src/runtime/upstash-driver.ts"
import { fsLiteStore } from "./fixtures/setup.ts"

const redis = vi.hoisted(() => ({
  values: new Map<string, string>(),
  calls: { exec: 0, get: 0, mget: 0, set: 0, unlink: 0 },
}))

vi.mock("ioredis", () => ({
  Redis: class {
    async get(key: string) { redis.calls.get++; return redis.values.get(key) ?? null }
    async mget(...keys: string[]) { redis.calls.mget++; return keys.map(key => redis.values.get(key) ?? null) }
    async set(key: string, value: string) { redis.calls.set++; redis.values.set(key, value); return "OK" }
    async unlink(...keys: string[]) {
      redis.calls.unlink++
      let removed = 0
      for (const key of keys) if (redis.values.delete(key)) removed++
      return removed
    }
    pipeline() {
      const commands: Array<[string, string, ...unknown[]]> = []
      const pipeline = {
        set(key: string, value: string, ...rest: unknown[]) { commands.push([key, value, ...rest]); return pipeline },
        async exec() {
          redis.calls.exec++
          for (const [key, value] of commands) redis.values.set(key, value)
          return commands.map(() => [null, "OK"])
        },
      }
      return pipeline
    }
    on() {}
    disconnect() {}
  },
}))

beforeEach(() => {
  redis.values.clear()
  redis.calls = { exec: 0, get: 0, mget: 0, set: 0, unlink: 0 }
})

describe("kv.getMany() and kv.setMany() on fs-lite", () => {
  it("returns values in key order, null for missing keys, and lets the last entry of a key win", async () => {
    const { storage } = await fsLiteStore("vitehub-kv-many-")
    await storage.setMany([
      { key: "a", value: { n: 1 } },
      { key: "b", value: "first" },
      { key: "b", value: "last" },
      { key: "n", value: 123 },
    ])
    await expect(storage.getMany(["b", "missing", "a", "b", "n"])).resolves.toEqual(["last", null, { n: 1 }, "last", 123])
    await expect(storage.getMany(["n", "a"], { type: "text" })).resolves.toEqual(["123", "{\"n\":1}"])
    const [bytes] = await storage.getMany<Uint8Array>(["b"], { type: "bytes" })
    expect(new TextDecoder().decode(bytes!)).toBe("last")
    await storage.setMany([{ key: "a", value: undefined }])
    await expect(storage.getMany(["a"])).resolves.toEqual([null])
    await expect(storage.getMany([])).resolves.toEqual([])
    await storage.setMany([])
  })
})

it("runs at most 16 single-key reads at once on a store without a batch read", async () => {
  let running = 0
  let peak = 0
  const getItemsOf = getItemsOneByOne({
    getKeys: () => [],
    hasItem: () => false,
    async getItem(key) {
      running++
      peak = Math.max(peak, running)
      await new Promise(resolve => setTimeout(resolve, 1))
      running--
      return `value:${key}`
    },
  })
  const items = Array.from({ length: 100 }, (_, index) => ({ key: `k${index}` }))
  const result = await getItemsOf(items)
  expect(result.map(item => item.value)).toEqual(items.map(item => `value:${item.key}`))
  expect(peak).toBe(kvBatchConcurrency)
})

it("limits missing-key checks when getMany() validates a schema", async () => {
  const keys = Array.from({ length: 100 }, (_, index) => String(index))
  const error = new Error("lookup failed")
  const finished: string[] = []
  const storage = {
    getMany: async () => keys.map(() => null),
    async hasItem(key: string) {
      if (key === keys[0]) throw error
      await setImmediate()
      finished.push(key)
      return false
    },
  }

  await expect(kvReadValues(storage, keys, { schema: v.string() })).rejects.toBe(error)
  expect(finished).toEqual(keys.slice(1, kvBatchConcurrency))
})

it("distinguishes stored JSON null from missing keys with zero hasItem calls on real KV storage", async () => {
  const data = new Map<string, string>()
  let hasItemCalls = 0
  const storage = createKVStorage({
    name: "mem-raw-text",
    hasItem: async (key) => { hasItemCalls++; return data.has(key) },
    getItem: async key => data.get(key) ?? null,
    getItems: async items => items.map(item => ({ key: item.key, value: data.get(item.key) ?? null })),
    setItem: async (key, value) => { data.set(key, value) },
    removeItem: async (key) => { data.delete(key) },
    getKeys: async () => [...data.keys()],
  })
  await storage.setMany([
    { key: "present", value: "ok" },
    { key: "stored-null", value: null },
  ])
  hasItemCalls = 0
  await expect(kvReadValue(storage, "missing", { schema: v.string() })).resolves.toBeNull()
  await expect(kvReadValue(storage, "stored-null", { schema: v.string() })).rejects.toMatchObject({ code: "KV_INVALID_VALUE" })
  await expect(kvReadValue(storage, "stored-null", { schema: v.nullable(v.string()) })).resolves.toBeNull()
  await expect(kvReadValues(storage, ["present", "missing", "missing-2"], { schema: v.string() })).resolves.toEqual(["ok", null, null])
  await expect(kvReadValues(storage, ["present", "stored-null", "missing"], { schema: v.nullable(v.string()) })).resolves.toEqual(["ok", null, null])
  await expect(kvReadValues(storage, ["present", "stored-null", "missing"], { schema: v.string() })).rejects.toMatchObject({ code: "KV_INVALID_VALUE" })
  expect(hasItemCalls).toBe(0)
})

describe("Redis", () => {
  it("reads with MGET, 1000 keys per call, and writes with one pipeline", async () => {
    const storage = createKVStorage(createRedisKVDriver({ base: "app", driver: "redis", url: "redis://localhost" }))
    const entries = Array.from({ length: 2500 }, (_, index) => ({ key: `k${index}`, value: index }))
    await storage.setMany(entries, { ttl: 60 })
    expect(redis.calls).toMatchObject({ exec: 1, set: 0 })
    const values = await storage.getMany(entries.map(entry => entry.key))
    expect(values).toEqual(entries.map(entry => entry.value))
    expect(redis.calls).toMatchObject({ get: 0, mget: 3 })
    await storage.setMany(entries.slice(0, 50).map(entry => ({ key: entry.key, value: undefined })))
    expect(redis.calls.unlink).toBe(1)
  })
})

describe("Upstash", () => {
  it("reads with one MGET, writes with one pipeline, and removes with one DEL", async () => {
    const data = new Map<string, string>([["app:a", "1"]])
    const mget = vi.fn(async (...keys: string[]) => keys.map(key => data.get(key) ?? null))
    const get = vi.fn()
    const set = vi.fn()
    const del = vi.fn(async (...keys: string[]) => {
      let removed = 0
      for (const key of keys) if (data.delete(key)) removed++
      return removed
    })
    const exec = vi.fn(async () => [])
    const pipeline = vi.fn(() => {
      const queued: Array<[string, string]> = []
      const pipe = {
        set: (key: string, value: string) => { queued.push([key, value]); return pipe },
        exec: async () => {
          for (const [key, value] of queued) data.set(key, value)
          return await exec()
        },
      }
      return pipe
    })
    const storage = createKVStorage(createUpstashKVDriver({
      driver: "upstash",
      base: "app",
      token: "test",
      url: "https://example.com",
      // @ts-expect-error The test injects the Upstash library, which the store config does not type.
      lib: { Redis: class { mget = mget; get = get; set = set; del = del; pipeline = pipeline } },
    }))
    await expect(storage.getMany(["a", "b"])).resolves.toEqual([1, null])
    expect(mget).toHaveBeenCalledTimes(1)
    expect(get).not.toHaveBeenCalled()

    await storage.setMany([{ key: "x", value: 10 }, { key: "y", value: 20 }, { key: "a", value: undefined }], { ttl: 60 })
    expect(pipeline).toHaveBeenCalledTimes(1)
    expect(exec).toHaveBeenCalledTimes(1)
    expect(set).not.toHaveBeenCalled()
    expect(del).toHaveBeenCalledTimes(1)
    expect(del).toHaveBeenCalledWith("app:a")
    await expect(storage.getMany(["x", "y", "a"])).resolves.toEqual([10, 20, null])
  })
})

describe("Deno KV", () => {
  it("batches getMany in groups of 10 and writes/removes via atomic commits", async () => {
    const data = new Map<string, string>()
    const calls = { atomicCommit: 0, delete: 0, get: 0, getMany: 0, set: 0 }
    const denoKv = {
      get: async ([key]: [string]) => { calls.get++; return { key: [key], value: data.get(key) ?? null, versionstamp: data.has(key) ? "1" : null } },
      getMany: async (keys: Array<[string]>) => {
        calls.getMany++
        return keys.map(([key]) => ({ key: [key], value: data.get(key) ?? null, versionstamp: data.has(key) ? "1" : null }))
      },
      set: async ([key]: [string], value: string) => { calls.set++; data.set(key, value) },
      delete: async ([key]: [string]) => { calls.delete++; data.delete(key) },
      atomic: () => {
        const ops: Array<() => void> = []
        const op = {
          check: () => op,
          set: ([key]: [string], value: string) => { ops.push(() => data.set(key, value)); return op },
          delete: ([key]: [string]) => { ops.push(() => data.delete(key)); return op },
          commit: async () => { calls.atomicCommit++; for (const run of ops) run(); return { ok: true } },
        }
        return op
      },
      list: () => (async function* () {})(),
    }
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { openKv: async () => denoKv }
    try {
      const storage = createKVStorage(createDenoKVDriver())
      const entries = Array.from({ length: 25 }, (_, index) => ({ key: `k${index}`, value: index }))
      await storage.setMany(entries)
      expect(calls).toEqual({ atomicCommit: 1, delete: 0, get: 0, getMany: 0, set: 0 })
      const keys = [...entries.map(entry => entry.key), "missing"]
      await expect(storage.getMany(keys)).resolves.toEqual([...entries.map(entry => entry.value), null])
      expect(calls).toEqual({ atomicCommit: 1, delete: 0, get: 0, getMany: 3, set: 0 })
      await storage.setMany(entries.slice(0, 10).map(entry => ({ key: entry.key, value: undefined })))
      expect(calls).toEqual({ atomicCommit: 2, delete: 0, get: 0, getMany: 3, set: 0 })
      await expect(storage.getMany(["k0", "k10"])).resolves.toEqual([null, 10])
      await storage.setMany(entries.slice(0, 20).map(entry => ({ key: entry.key, value: "x".repeat(50 * 1024) })))
      expect(calls.atomicCommit).toBeGreaterThan(3)
    }
    finally {
      delete (globalThis as typeof globalThis & { Deno?: unknown }).Deno
    }
  })
})

describe("database", () => {
  it("reads 200 keys per query and writes 200 entries per statement", async () => {
    const rows = new Map<string, string>()
    const statements: string[] = []
    const isBulkRead = (sql: string) => sql.startsWith("select ") && sql.includes("\"key\" in (")
    const query = vi.fn(async (sql: string, params: (string | number | null)[]): Promise<Record<string, unknown>[]> => {
      statements.push(sql.trim().split(/\s+/)[0]!)
      if (sql.startsWith("select metadata from")) return []
      if (sql.startsWith("insert")) {
        for (let index = 0; index < params.length; index += 4) rows.set(String(params[index + 1]), String(params[index + 2]))
        return []
      }
      if (isBulkRead(sql)) {
        return params.slice(1).flatMap(key => rows.has(String(key)) ? [{ key, value: rows.get(String(key)) }] : [])
      }
      return []
    })
    const storage = createKVStorage(createDatabaseKVDriver({ driver: "database", database: "default", namespace: "test" }, async () => ({ dialect: "sqlite", query })))
    const entries = Array.from({ length: 450 }, (_, index) => ({ key: `k${index}`, value: `v${index}` }))
    await storage.setMany(entries)
    expect(statements.filter(statement => statement === "insert")).toHaveLength(3)
    const keys = [...entries.map(entry => entry.key), "missing"]
    await expect(storage.getMany(keys)).resolves.toEqual([...entries.map(entry => entry.value), null])
    expect(query.mock.calls.filter(([sql]) => isBulkRead(sql))).toHaveLength(3)
  })

  it("exposes removeItems on storage when the driver supports it and batches deletes", async () => {
    const rows = new Map<string, string>()
    const isBulkDelete = (sql: string) => sql.startsWith("delete from") && sql.includes("\"key\" in (")
    const query = vi.fn(async (sql: string, params: (string | number | null)[]): Promise<Record<string, unknown>[]> => {
      if (sql.startsWith("select metadata from")) return []
      if (sql.startsWith("insert")) {
        for (let index = 0; index < params.length; index += 4) rows.set(String(params[index + 1]), String(params[index + 2]))
        return []
      }
      if (isBulkDelete(sql)) {
        for (const key of params.slice(1)) rows.delete(String(key))
        return []
      }
      return []
    })
    const storage = createKVStorage(createDatabaseKVDriver({ driver: "database", database: "default", namespace: "test" }, async () => ({ dialect: "sqlite", query })))
    expect(typeof storage.removeItems).toBe("function")

    const entries = Array.from({ length: 450 }, (_, index) => ({ key: `ns:k${index}`, value: `v${index}` }))
    await storage.setMany(entries)
    expect(rows.size).toBe(450)

    await storage.removeItems!([])
    expect(query.mock.calls.filter(([sql]) => isBulkDelete(sql))).toHaveLength(0)

    await expect(storage.removeItems!(["a", "k".repeat(513)])).rejects.toMatchObject({ code: "KV_KEY_TOO_LONG" })
    expect(query.mock.calls.filter(([sql]) => isBulkDelete(sql))).toHaveLength(0)

    await storage.removeItems!(entries.map(entry => entry.key.replace(":", "/")))
    expect(query.mock.calls.filter(([sql]) => isBulkDelete(sql))).toHaveLength(3)
    expect(rows.size).toBe(0)
  })

  it("omits removeItems when the underlying driver does not implement it", () => {
    const storage = createKVStorage({
      name: "no-remove-items",
      hasItem: async () => false,
      getItem: async () => null,
      setItem: async () => {},
      removeItem: async () => {},
      getKeys: async () => [],
    })
    expect(storage.removeItems).toBeUndefined()
    expect("removeItems" in storage).toBe(false)
  })
})

describe("Cloudflare KV", () => {
  function createBinding() {
    const values = new Map<string, string>()
    const calls = { bulkGet: 0, get: 0, put: 0 }
    const binding = {
      async get(key: string | string[]) {
        if (Array.isArray(key)) {
          calls.bulkGet++
          if (key.length > 100) throw new Error("Too many keys")
          return new Map(key.map(name => [name, values.get(name) ?? null]))
        }
        calls.get++
        return values.get(key) ?? null
      },
      async put(key: string, value: string) { calls.put++; values.set(key, value) },
      async delete(key: string) { values.delete(key) },
      async list() { return { keys: [], list_complete: true } },
    }
    return { binding, calls, values }
  }

  it("does not overwrite a retry or delete keys after a failed write", async () => {
    const { binding, values } = createBinding()
    values.set("keep", "original")
    const error = new Error("write failed")
    binding.put = async (key, value) => {
      if (key === "bad") throw error
      if (value === "stale") await setImmediate()
      values.set(key, value)
    }
    const storage = createKVStorage(createCloudflareDriver({ binding }))
    const entries = [
      { key: "bad", value: "invalid" },
      { key: "profile/name", value: "stale" },
      { key: "keep", value: undefined },
    ]
    await expect(storage.setMany(entries)).rejects.toBe(error)
    expect(values.get("keep")).toBe("original")
    await storage.setMany([{ key: "profile:name", value: "retry" }, { key: "keep", value: undefined }])
    await setImmediate()
    expect(values.get("profile:name")).toBe("retry")
    expect(values.has("keep")).toBe(false)
  })

  it("splits oversized responses and retries a single oversized bulk result as text", async () => {
    const { binding, calls, values } = createBinding()
    values.set("large", "a")
    values.set("small", "b")
    const get = binding.get
    binding.get = async (keys) => {
      if (Array.isArray(keys) && keys.includes("large")) throw new Error("KV GET failed: 413 Payload Too Large")
      return get(keys)
    }
    const storage = createKVStorage(createCloudflareDriver({ binding }))
    await expect(storage.getMany(["large", "small", "missing", "large"], { type: "text" })).resolves.toEqual(["a", "b", null, "a"])
    expect(calls).toMatchObject({ bulkGet: 1, get: 1 })
  })

  it("reads 100 keys per bulk get", async () => {
    const { binding, calls, values } = createBinding()
    for (let index = 0; index < 250; index++) values.set(`k${index}`, String(index))
    const storage = createKVStorage(createCloudflareDriver({ binding }))
    const keys = Array.from({ length: 251 }, (_, index) => `k${index}`)
    await expect(storage.getMany(keys)).resolves.toEqual([...keys.slice(0, 250).map((_, index) => index), null])
    expect(calls).toMatchObject({ bulkGet: 3, get: 0 })
  })

  it("checks every key and entry before it calls the binding", async () => {
    const { binding, calls } = createBinding()
    const storage = createKVStorage(createCloudflareDriver({ binding }))
    await expect(storage.getMany(["a", "k".repeat(513)])).rejects.toMatchObject({ code: "KV_KEY_TOO_LONG" })
    await expect(storage.setMany([{ key: "a", value: "1" }, { key: "b", value: "x".repeat(25 * 1024 * 1024 + 1) }])).rejects.toMatchObject({ code: "KV_VALUE_TOO_LARGE" })
    expect(calls).toEqual({ bulkGet: 0, get: 0, put: 0 })
    await storage.setMany([{ key: "a", value: "1" }, { key: "b", value: "2" }])
    expect(calls.put).toBe(2)
  })
})
