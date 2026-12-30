import { randomUUID } from "node:crypto"
import { setImmediate } from "node:timers/promises"

import { Redis as UpstashRedis } from "@upstash/redis"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { kvBatchConcurrency } from "../src/runtime/batch.ts"
import { createCloudflareKVStorage } from "../src/runtime/cloudflare-kv.ts"
import { createKVStorage } from "../src/runtime/create-storage.ts"
import type { RuntimeStorage } from "../src/runtime/hosted-storage.ts"
import createDenoKVDriver from "../src/runtime/deno-kv.ts"
import createRedisKVDriver from "../src/runtime/redis-driver.ts"
import createUpstashKVDriver from "../src/runtime/upstash-driver.ts"
import { testLibsql } from "./fixtures/driver-stores.ts"
import { createCloudflareNamespace, createTestStore, fsLiteStore } from "./fixtures/setup.ts"

const redis = vi.hoisted(() => ({ values: new Map<string, string>(), commands: [] as string[] }))

vi.mock("ioredis", () => ({
  Redis: class {
    get = async (key: string) => redis.values.get(key) ?? null
    set = async (key: string, value: string) => { redis.values.set(key, value); return "OK" }
    unlink = async (...keys: string[]) => {
      redis.commands.push("unlink")
      for (const key of keys) redis.values.delete(key)
      return keys.length
    }
    scan = async (cursor: string, _match: string, pattern: string, _count: string, count: number): Promise<[string, string[]]> => {
      redis.commands.push("scan")
      const keys = [...redis.values.keys()].filter(key => key.startsWith(pattern.slice(0, -1)))
      const next = Number(cursor) + count
      return [next < keys.length ? String(next) : "0", keys.slice(Number(cursor), next)]
    }
    on() {}
    disconnect() {}
  },
}))

afterEach(() => {
  vi.unstubAllGlobals()
  redis.values.clear()
  redis.commands.length = 0
})

const cleared = Array.from({ length: 1200 }, (_, index) => `a:${index}`).concat("a:nested:key")
const kept = ["a", "ab", "ab:key", "abc:key", "b:a:key"]

interface Target {
  storage: RuntimeStorage
  deletes: () => number
}

function stubUpstashRest(commands: string[]) {
  const values = new Map<string, string>()
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: RequestInit) => {
    const [command, ...args] = JSON.parse(String(init.body)) as string[]
    const name = command!.toLowerCase()
    commands.push(name)
    if (name === "set") {
      values.set(args[0]!, args[1]!)
      return Response.json({ result: "OK" })
    }
    if (name === "unlink" || name === "del") {
      for (const key of args) values.delete(key)
      return Response.json({ result: args.length })
    }
    if (name === "get") return Response.json({ result: values.get(args[0]!) ?? null })
    if (name === "scan") {
      const cursor = Number(args[0])
      const match = args[args.indexOf("match") + 1]!
      const countIndex = args.indexOf("count")
      const count = countIndex === -1 ? 10 : Number(args[countIndex + 1])
      const keys = [...values.keys()].filter(key => match === "*" || key.startsWith(match.slice(0, -1)))
      const next = cursor + count
      return Response.json({ result: [next < keys.length ? String(next) : "0", keys.slice(cursor, next)] })
    }
    throw new Error(`Unexpected Upstash command: ${name}`)
  }))
}

const targets: Record<string, () => Promise<Target>> = {
  async redis() {
    const storage = createKVStorage(createRedisKVDriver({ driver: "redis", base: "store", url: "redis://localhost" })) as unknown as RuntimeStorage
    onTestFinished(() => storage.dispose())
    return { storage, deletes: () => redis.commands.filter(command => command === "unlink").length }
  },
  async upstash() {
    const commands: string[] = []
    stubUpstashRest(commands)
    const driver = createUpstashKVDriver({ driver: "upstash", base: "vitehub:kv:default", token: "test", url: "https://example.com", enableAutoPipelining: false, lib: { Redis: UpstashRedis } } as Parameters<typeof createUpstashKVDriver>[0])
    const storage = createKVStorage(driver) as unknown as RuntimeStorage
    onTestFinished(() => storage.dispose())
    return { storage, deletes: () => commands.filter(command => command === "unlink" || command === "del").length }
  },
  async database() {
    const client = testLibsql(":memory:")
    let deletes = 0
    const execute = client.execute.bind(client)
    const counted = Object.assign(Object.create(client) as object, {
      execute: (statement: { sql: string }) => {
        if (/^\s*delete from/i.test(statement.sql) && !statement.sql.includes("expires_at <=")) deletes++
        return execute(statement)
      },
    })
    const storage = createTestStore({ store: { driver: "database", database: "default", namespace: `clear-${randomUUID()}` } }, "default", async () => ({ default: { db: { $client: counted } } }))
    return { storage, deletes: () => deletes }
  },
  async "fs-lite"() {
    const { storage } = await fsLiteStore("vitehub-kv-clear-fs-")
    return { storage, deletes: () => 0 }
  },
  async cloudflare() {
    const binding = createCloudflareNamespace()
    let deletes = 0
    const remove = binding.delete
    binding.delete = async (key) => { deletes++; await remove(key) }
    binding.list = async ({ prefix = "", cursor }) => {
      const keys = [...binding.values.keys()].filter(key => key.startsWith(prefix)).sort()
      const start = cursor ? keys.findIndex(key => key > cursor) : 0
      if (start === -1) return { keys: [], list_complete: true }
      const page = keys.slice(start, start + 1000)
      const last = page.at(-1)
      return start + page.length < keys.length && last !== undefined
        ? { keys: page.map(name => ({ name })), list_complete: false, cursor: last }
        : { keys: page.map(name => ({ name })), list_complete: true }
    }
    const storage = createCloudflareKVStorage({ binding }) as RuntimeStorage
    onTestFinished(() => storage.dispose())
    return { storage, deletes: () => deletes }
  },
}

const deleteBudget: Record<string, number> = {
  "redis": 2,
  "upstash": 2,
  "database": 1,
  "fs-lite": 0,
  "cloudflare": cleared.length,
}

describe.each(Object.keys(targets))("%s clear(prefix)", (name) => {
  it("deletes keys under the base in batches and keeps sibling prefixes", { timeout: 60_000 }, async () => {
    const { storage, deletes } = await targets[name]!()
    for (const key of [...cleared, ...kept]) await storage.setItem(key, "value")
    const before = deletes()

    await storage.clear("a:")

    expect(deletes() - before).toBeLessThanOrEqual(deleteBudget[name]!)
    expect((await storage.getKeys()).sort()).toEqual([...kept].sort())
  })
})

describe("stores that delete one key per call", () => {
  function trackedDeletes(values: Set<string>) {
    const calls = { running: 0, peak: 0 }
    return {
      calls,
      async remove(key: string) {
        calls.peak = Math.max(calls.peak, ++calls.running)
        await setImmediate()
        calls.running--
        values.delete(key)
      },
    }
  }

  it("clears Cloudflare KV with several deletes at once", async () => {
    const values = new Set([...cleared, ...kept])
    const { calls, remove } = trackedDeletes(values)
    const storage = createCloudflareKVStorage({ binding: {
      delete: remove,
      get: async () => null,
      put: async () => {},
      list: async ({ prefix = "" }: { prefix?: string }) => ({ keys: [...values].filter(key => key.startsWith(prefix)).map(name => ({ name })), list_complete: true }),
    } }) as RuntimeStorage

    await storage.clear("a:")

    expect([...values].sort()).toEqual([...kept].sort())
    expect(calls.peak).toBe(kvBatchConcurrency)
  })

  it("clears Deno KV with several deletes at once", async () => {
    const values = new Set([...cleared, ...kept].sort())
    const { calls, remove } = trackedDeletes(values)
    vi.stubGlobal("Deno", { openKv: async () => ({
      delete: ([key]: [string]) => remove(key),
      list: ({ start }: { start?: [string] }) => Object.assign((async function* () {
        for (const key of values) if (!start || key >= start[0]) yield { key: [key], value: "x", versionstamp: "1" }
      })(), { cursor: "" }),
    }) })

    await createDenoKVDriver().clear!("a:", {})

    expect([...values].sort()).toEqual([...kept].sort())
    expect(calls.peak).toBe(kvBatchConcurrency)
  })
})
