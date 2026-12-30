import { setImmediate } from "node:timers/promises"

import { createStorage, prefixStorage } from "unstorage"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { collectOperationContributions, operationCliPath, operationsOf } from "@vite-hub/internal/operations"

import type { CacheStorage } from "../src/cache/entries.ts"

const now = Date.now()
const entries = {
  "nitrofunctions.Cm3ZWo:getStars:a1.json": { expires: now + 60_000, integrity: "x", mtime: now, value: { stars: 42 } },
  "nitrofunctions.Cm3ZWo:getStars:b2.json": { expires: now - 1_000, integrity: "x", mtime: now - 61_000, value: { stars: 41 } },
  "nitrohandlers.Rk2Tn0:posts:posts.S8IZ.json": { integrity: "y", mtime: now, value: { body: "[]", headers: {}, status: 200 } },
}

function cacheMount(): CacheStorage {
  const items = new Map<string, unknown>(Object.entries(entries).map(([key, value]) => [key, JSON.parse(JSON.stringify(value))]))
  return {
    getItem: async key => items.get(key) ?? null,
    getKeys: async (base = "") => [...items.keys()].filter(key => !base || key.startsWith(`${base.replace(/:$/, "")}:`)),
    hasItem: async key => items.has(key),
    removeItem: async (key) => { items.delete(key) },
  }
}

const mount = vi.hoisted(() => ({ storage: undefined as CacheStorage | undefined, base: [] as string[] }))
vi.mock("nitro/storage", () => ({
  useStorage: (base: string) => {
    mount.base.push(base)
    return mount.storage
  },
}))

import { cacheOperations } from "../src/cache/operations.ts"
import { viteHubCachePlugin } from "../src/cache/vite.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { handleConsoleRpcRequest } from "./support/console-rpc.ts"
import { operationRpcResponseResult } from "./support/operation-rpc.ts"

async function call(operation: string, input: Record<string, unknown>) {
  const response = await handleConsoleRpcRequest(new Request(`http://localhost/_vitehub/rpc/${operation}`, {
    body: JSON.stringify(input),
    headers: { "content-type": "application/json", [consoleRpcHeader]: "1" },
    method: "POST",
  }), { remoteAddress: "127.0.0.1" })
  return { body: await operationRpcResponseResult(response), status: response.status }
}

beforeEach(() => {
  mount.storage = cacheMount()
  mount.base = []
  installConsoleSections("/project", ["cache", "kv"], ["cache", "kv"])
  installConsoleOperations([{ operations: cacheOperations, plugin: "vite-hub" }])
})

afterEach(() => {
  installConsoleAccess({ mode: "open" })
  installConsoleOperations([])
  installConsoleSections("/project", [])
})

describe("cache operations", () => {
  it("passes only capped relative keys to the KV driver behind a prefixed cache", async () => {
    const root = createStorage()
    const keys = Array.from({ length: 1_001 }, (_, index) => `group:${String(index).padStart(4, "0")}`)
    const driver = {
      name: "vitehub-kv",
      getKeys: () => keys,
      hasItem: () => true,
      getItem: () => null,
      removeItem: vi.fn(),
      removeItems: vi.fn(async () => {}),
    }
    root.mount("cache", driver)
    mount.storage = prefixStorage(root, "cache")
    const result = await call("cache.delete", { prefix: "group:" })
    expect(result.body).toMatchObject({ value: { deleted: 1_000, more: true } })
    expect(driver.removeItems).toHaveBeenCalledExactlyOnceWith(keys.slice(0, 1_000))
    expect(driver.removeItem).not.toHaveBeenCalled()
  })

  it("are the `vitehub cache` commands of the cache plugin", async () => {
    const contributed = await collectOperationContributions([viteHubCachePlugin()])
    const operations = operationsOf(await contributed[0]!.load!())
    expect(operations.map(operation => `${operationCliPath(operation).namespace} ${operationCliPath(operation).command}`)).toEqual(["cache list", "cache get", "cache delete"])
    expect(operations.map(operation => [operation.name, operation.kind, operation.section])).toEqual([
      ["cache.list", "read", "cache"],
      ["cache.get", "read", "cache"],
      ["cache.delete", "destructive", "cache"],
    ])
  })

  it("lists entries of Nitro's cache mount with group, name, size, and expiry, one page at a time", async () => {
    const first = await call("cache.list", { limit: 2 })
    expect(first.status).toBe(200)
    expect(mount.base).toContain("cache")
    expect(first.body).toMatchObject({
      ok: true,
      value: {
        cursor: "nitrofunctions.Cm3ZWo:getStars:b2.json",
        entries: [
          { expired: false, expires: new Date(now + 60_000).toISOString(), group: "functions", key: "nitrofunctions.Cm3ZWo:getStars:a1.json", mtime: new Date(now).toISOString(), name: "getStars", size: expect.any(Number) },
          { expired: true, group: "functions", key: "nitrofunctions.Cm3ZWo:getStars:b2.json", name: "getStars" },
        ],
        limit: 2,
        prefix: "",
      },
    })
    const next = await call("cache.list", { cursor: "nitrofunctions.Cm3ZWo:getStars:b2.json", limit: 2 })
    expect(next.body).toMatchObject({ ok: true, value: { entries: [{ group: "handlers", key: "nitrohandlers.Rk2Tn0:posts:posts.S8IZ.json", name: "posts" }] } })
    expect((next.body as { value: { cursor?: string } }).value.cursor).toBeUndefined()

    const handlers = await call("cache.list", { prefix: "nitrohandlers" })
    expect((handlers.body as { value: { entries: unknown[] } }).value.entries).toHaveLength(1)
    expect((await call("cache.list", { limit: 101 })).status).toBe(400)
  })

  it("preserves a prefix's trailing segment boundary when listing and deleting", async () => {
    const items = new Map<string, unknown>([
      ["group:getStars:a.json", { value: 1 }],
      ["group:getStarsOther:b.json", { value: 2 }],
    ])
    mount.storage = {
      getItem: async key => items.get(key),
      getKeys: async (base = "") => [...items.keys()].filter(key => key.startsWith(base)),
      hasItem: async key => items.has(key),
      removeItem: async (key) => { items.delete(key) },
    }
    for (const prefix of ["group:getStars:", "group/getStars/", "group\\getStars\\"]) {
      const result = (await call("cache.list", { prefix })).body as { value: { entries: unknown[] } }
      expect(result).toMatchObject({
        ok: true,
        value: { entries: [{ key: "group:getStars:a.json" }], prefix: "group:getStars:" },
      })
      expect(result.value.entries).toHaveLength(1)
    }
    expect((await call("cache.delete", { prefix: "group:getStars:" })).body).toMatchObject({ ok: true, value: { deleted: 1 } })
    expect([...items.keys()]).toEqual(["group:getStarsOther:b.json"])
    for (const prefix of [":", "/", "\\", "://:"]) {
      expect((await call("cache.delete", { prefix })).body).toMatchObject({ code: "CACHE_INVALID_INPUT", ok: false })
    }
  })

  it("reads one entry and its value", async () => {
    expect((await call("cache.get", { key: "nitrofunctions.Cm3ZWo:getStars:a1.json" })).body).toMatchObject({
      ok: true,
      value: { entry: { group: "functions", name: "getStars" }, found: true, value: "{\"stars\":42}" },
    })
    expect((await call("cache.get", { key: "missing.json" })).body).toMatchObject({ ok: true, value: { found: false, key: "missing.json" } })
  })

  it("invalidates one entry or every entry under a prefix, and never the whole cache", async () => {
    const storage = mount.storage!
    expect((await call("cache.delete", { key: "nitrohandlers.Rk2Tn0:posts:posts.S8IZ.json" })).body).toMatchObject({ ok: true, value: { deleted: 1 } })
    expect(await storage.hasItem("nitrohandlers.Rk2Tn0:posts:posts.S8IZ.json")).toBe(false)

    expect((await call("cache.delete", { prefix: "nitrofunctions.Cm3ZWo:getStars" })).body).toMatchObject({ ok: true, value: { deleted: 2, prefix: "nitrofunctions.Cm3ZWo:getStars" } })
    expect(await storage.getKeys()).toEqual([])

    expect((await call("cache.delete", {})).body).toMatchObject({ code: "CACHE_INVALID_INPUT", ok: false, status: 400 })
    expect((await call("cache.delete", { prefix: ":" })).body).toMatchObject({ code: "CACHE_INVALID_INPUT", ok: false })
  })

  it("lists entries at most 16 at a time", async () => {
    const items = Array.from({ length: 50 }, (_, index) => [`group:page:${String(index).padStart(2, "0")}.json`, { value: index }] as const)
    const map = new Map<string, unknown>(items)
    let running = 0
    let peak = 0
    mount.storage = {
      ...cacheMount(),
      getKeys: async () => [...map.keys()],
      getItem: async (key) => {
        peak = Math.max(peak, ++running)
        await setImmediate()
        running--
        return map.get(key)
      },
    }
    const response = (await call("cache.list", { limit: 50 })).body as { ok: boolean, value: { entries: unknown[] } }
    expect(response.ok).toBe(true)
    expect(response.value.entries).toHaveLength(50)
    expect(peak).toBe(16)
  })

  it("removes the entries under a prefix 16 at a time", async () => {
    const items = new Set(Array.from({ length: 100 }, (_, index) => `group:page:${index}.json`))
    let running = 0
    let peak = 0
    mount.storage = {
      ...cacheMount(),
      getKeys: async () => [...items],
      removeItem: async (key) => {
        peak = Math.max(peak, ++running)
        await setImmediate()
        running--
        items.delete(key)
      },
    }
    expect((await call("cache.delete", { prefix: "group:page" })).body).toMatchObject({ ok: true, value: { deleted: 100 } })
    expect(items.size).toBe(0)
    expect(peak).toBe(16)
  })

  it("reports a driver that cannot list keys", async () => {
    mount.storage = { ...cacheMount(), getKeys: () => Promise.reject(new Error("getKeys is not supported")) }
    expect((await call("cache.list", {})).body).toMatchObject({ code: "CACHE_STORAGE_FAILED", ok: false, status: 502 })
  })

  it("follows the section grants of console.authorize", async () => {
    installConsoleAccess({ authorize: () => ({ sections: ["kv"] }), mode: "open" })
    expect((await call("cache.list", {})).status).toBe(403)

    installConsoleAccess({ authorize: () => ({ sections: ["cache:read"] }), mode: "open" })
    expect((await call("cache.list", {})).status).toBe(200)
    expect((await call("cache.get", { key: "nitrohandlers.Rk2Tn0:posts:posts.S8IZ.json" })).status).toBe(200)
    expect((await call("cache.delete", { key: "nitrohandlers.Rk2Tn0:posts:posts.S8IZ.json" })).status).toBe(403)
    expect(await mount.storage!.hasItem("nitrohandlers.Rk2Tn0:posts:posts.S8IZ.json")).toBe(true)
  })

  it("batches cache.list with getItems while preserving sorted key order and handling errors", async () => {
    const items = new Map<string, unknown>([
      ["group:fn:a.json", { mtime: now, value: 1 }],
      ["group:fn:b.json", { mtime: now, value: 2 }],
      ["group:fn:c.json", { mtime: now, value: 3 }],
    ])
    const getItem = vi.fn(async (key: string) => items.get(key) ?? null)
    const getItems = vi.fn(async (keys: string[]) =>
      [...keys].reverse().filter(key => key !== "group:fn:b.json").map(key => ({ key: key.replaceAll(":", "/"), value: items.get(key) ?? null })),
    )
    mount.storage = {
      getItem,
      getItems,
      getKeys: async () => [...items.keys()],
      hasItem: async key => items.has(key),
      removeItem: async (key) => { items.delete(key) },
    }
    const listed = await call("cache.list", { limit: 3, prefix: "group:fn:" })
    expect(listed.status).toBe(200)
    expect(getItems).toHaveBeenCalledTimes(1)
    expect(getItems).toHaveBeenCalledWith(["group:fn:a.json", "group:fn:b.json", "group:fn:c.json"])
    expect(getItem).not.toHaveBeenCalled()
    expect(listed.body).toMatchObject({
      ok: true,
      value: {
        entries: [
          { key: "group:fn:a.json" },
          { key: "group:fn:b.json", size: 4 },
          { key: "group:fn:c.json" },
        ],
      },
    })

    getItems.mockClear()
    const empty = await call("cache.list", { prefix: "missing:" })
    expect(empty.body).toMatchObject({ ok: true, value: { entries: [] } })
    expect(getItems).not.toHaveBeenCalled()

    mount.storage = { ...mount.storage, getItems: () => Promise.reject(new Error("batch read failed")) }
    expect((await call("cache.list", { prefix: "group:fn:" })).body).toMatchObject({ code: "CACHE_STORAGE_FAILED", ok: false, status: 502 })
  })

  it("batches cache.delete with removeItems when supported and wraps failures", async () => {
    const items = new Set(Array.from({ length: 50 }, (_, index) => `group:page:${String(index).padStart(2, "0")}.json`))
    const removeItem = vi.fn(async (key: string) => { items.delete(key) })
    const removeItems = vi.fn(async (keys: readonly string[]) => {
      for (const key of keys) items.delete(key)
    })
    mount.storage = {
      ...cacheMount(),
      getKeys: async () => [...items],
      removeItem,
      removeItems,
    }
    expect((await call("cache.delete", { prefix: "missing:" })).body).toMatchObject({ ok: true, value: { deleted: 0 } })
    expect(removeItems).not.toHaveBeenCalled()

    expect((await call("cache.delete", { prefix: "group:page:" })).body).toMatchObject({ ok: true, value: { deleted: 50 } })
    expect(removeItems).toHaveBeenCalledTimes(1)
    expect(removeItems.mock.calls[0]?.[0]).toHaveLength(50)
    expect(removeItem).not.toHaveBeenCalled()
    expect(items.size).toBe(0)

    items.add("group:page:00.json")
    mount.storage = { ...mount.storage, removeItems: () => Promise.reject(new Error("batch delete failed")) }
    expect((await call("cache.delete", { prefix: "group:page:" })).body).toMatchObject({ code: "CACHE_STORAGE_FAILED", ok: false, status: 502 })
  })
})
