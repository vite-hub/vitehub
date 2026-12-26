import { clearActiveCloudflareEnv, runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { createCloudflareKVStorage } from "../src/runtime/cloudflare-kv.ts"
import type { RuntimeStorage } from "../src/runtime/hosted-storage.ts"
import { createCloudflareNamespace } from "./fixtures/setup.ts"

const cfStorage = (extra: { namespaceId?: string } = {}) =>
  createCloudflareKVStorage({ binding: "KV", driver: "cloudflare", ...extra }) as RuntimeStorage

const inKV = <T>(KV: object, run: () => T) => runWithActiveCloudflareEnv({ KV }, run)

describe("Cloudflare KV binding", () => {
  it("reads the binding from the request-scoped Cloudflare env without a global env", async () => {
    expect((globalThis as { __env__?: unknown }).__env__).toBeUndefined()
    const storage = cfStorage()
    const first = createCloudflareNamespace()
    const second = createCloudflareNamespace()

    await inKV(first, () => storage.setItem("smoke", "first"))
    await inKV(second, () => storage.setItem("smoke", "second"))

    expect(first.values.get("smoke")).toBe("first")
    expect(second.values.get("smoke")).toBe("second")
    await expect(inKV(first, () => storage.listKeys({ limit: 10 }))).resolves.toEqual({ keys: ["smoke"] })
  })

  it("keeps continuation namespaces stable when request bindings are recreated", async () => {
    const storage = cfStorage({ namespaceId: "stable-id" })
    const cursors: Array<string | undefined> = []
    const createPagedNamespace = () => {
      const namespace = createCloudflareNamespace()
      namespace.list = async ({ cursor }) => {
        cursors.push(cursor)
        return { cursor: cursor ? undefined : "next", keys: [], list_complete: cursor !== undefined }
      }
      return namespace
    }
    const first = createPagedNamespace()
    const second = createPagedNamespace()

    const page = await inKV(first, () => storage.listKeys({ limit: 1 }))
    await expect(inKV(second, () => storage.listKeys({ cursor: page.cursor, limit: 1 }))).resolves.toEqual({ keys: [] })
    expect(cursors).toEqual([undefined, "next"])
  })

  it("finds the binding after the Nitro middleware installs the request's env", async () => {
    const { default: middleware } = await import("../src/runtime/cloudflare-request-env.ts")
    const storage = cfStorage()
    const namespace = createCloudflareNamespace()
    onTestFinished(clearActiveCloudflareEnv)

    await runWithActiveCloudflareEnv(undefined, async () => {
      middleware({ req: { runtime: { cloudflare: { env: { KV: namespace } } } } })
      await storage.setItem("theme", "dark")
      middleware({ req: { runtime: { name: "node" } } })
      await expect(storage.getItem("theme")).resolves.toBe("dark")
    })
    expect(namespace.values.get("theme")).toBe("dark")
  })

  it("reports a missing binding outside a Cloudflare request", async () => {
    const storage = cfStorage()

    await expect(storage.getItem("smoke")).rejects.toThrow("Invalid binding `KV`")
  })

  it("rejects a continuation resumed against a different request binding", async () => {
    const storage = cfStorage()
    const first = createCloudflareNamespace()
    first.list = async () => ({ cursor: "next", keys: [], list_complete: false })
    const second = createCloudflareNamespace()
    second.list = async () => ({ cursor: "done", keys: [], list_complete: true })

    const page = await inKV(first, () => storage.listKeys({ limit: 1 }))
    await expect(inKV(second, () => storage.listKeys({ cursor: page.cursor, limit: 1 }))).rejects.toThrow(
      "belongs to a different storage backend",
    )
  })

  it("rejects an incomplete page without a cursor", async () => {
    const storage = cfStorage()
    const namespace = createCloudflareNamespace()
    namespace.list = async () => ({ keys: [{ name: "smoke" }], list_complete: false })

    await expect(inKV(namespace, () => storage.listKeys({ limit: 10 }))).rejects.toThrow(
      "Cloudflare KV list returned an invalid page.",
    )
  })

  it("rejects an incomplete page whose cursor does not advance", async () => {
    const storage = cfStorage()
    const namespace = createCloudflareNamespace()
    namespace.list = async ({ cursor }) => ({
      cursor: cursor || "next",
      keys: [{ name: "smoke" }],
      list_complete: false,
    })

    const first = await inKV(namespace, () => storage.listKeys({ limit: 10 }))
    await expect(inKV(namespace, () => storage.listKeys({ cursor: first.cursor, limit: 10 }))).rejects.toThrow(
      "ViteHub rejected a repeated pagination cursor.",
    )
  })

  it("rejects a provider cursor echoed on a raw-cursor resume", async () => {
    const storage = cfStorage()
    const namespace = createCloudflareNamespace()
    namespace.list = async ({ cursor }) => ({
      cursor,
      keys: [{ name: "smoke" }],
      list_complete: false,
    })

    await expect(inKV(namespace, () => storage.listKeys({ cursor: "vhc:provider-cursor", limit: 1 }))).rejects.toThrow(
      "repeated pagination cursor",
    )
  })

  it("rejects a prior provider cursor after resuming on another instance", async () => {
    const firstStorage = cfStorage()
    const secondStorage = cfStorage()
    const namespace = createCloudflareNamespace()
    const suppliedCursors: Array<string | undefined> = []
    namespace.list = async ({ cursor }) => {
      suppliedCursors.push(cursor)
      return { cursor: cursor === "first" ? "second" : "first", keys: [{ name: "smoke" }], list_complete: false }
    }

    const first = await inKV(namespace, () => firstStorage.listKeys({ limit: 1 }))
    const second = await inKV(namespace, () => firstStorage.listKeys({ cursor: first.cursor, limit: 1 }))
    await expect(inKV(namespace, () => secondStorage.listKeys({ cursor: second.cursor, limit: 1 }))).rejects.toThrow(
      "repeated pagination cursor",
    )
    expect(suppliedCursors).toEqual([undefined, "first", "second"])
  })

  it("pages past 1,024 pages and still rejects a recent repeated cursor", async () => {
    const storage = cfStorage()
    const namespace = createCloudflareNamespace()
    const keys = Array.from({ length: 1_100 }, (_, index) => `key-${String(index).padStart(4, "0")}`)
    namespace.list = async ({ cursor }) => {
      const start = cursor ? Number(cursor) : 0
      return start + 1 < keys.length
        ? { cursor: String(start + 1), keys: [{ name: keys[start]! }], list_complete: false }
        : { keys: [{ name: keys[start]! }], list_complete: true }
    }
    const listed: string[] = []
    let cursor: string | undefined
    do {
      const page = await inKV(namespace, () => storage.listKeys({ cursor, limit: 1 }))
      listed.push(...page.keys)
      cursor = page.cursor
    } while (cursor)
    expect(listed).toEqual(keys)

    namespace.list = async ({ cursor }) => ({ cursor: cursor === "a" ? "b" : "a", keys: [], list_complete: false })
    const first = await inKV(namespace, () => storage.listKeys({ limit: 1 }))
    const second = await inKV(namespace, () => storage.listKeys({ cursor: first.cursor, limit: 1 }))
    cursor = second.cursor
    await expect(inKV(namespace, () => storage.listKeys({ cursor, limit: 1 }))).rejects.toThrow(
      "repeated pagination cursor",
    )
  })

  it("clears a namespace that takes more than 1,024 list pages", async () => {
    const storage = cfStorage()
    const namespace = createCloudflareNamespace()
    for (let index = 0; index < 1_100; index++) namespace.values.set(`key-${String(index).padStart(4, "0")}`, "x")
    namespace.list = async ({ cursor, prefix = "" }) => {
      const keys = [...namespace.values.keys()].filter(key => key.startsWith(prefix)).sort()
      const start = cursor ? keys.findIndex(key => key > cursor) : 0
      if (start === -1) return { keys: [], list_complete: true }
      return start + 1 < keys.length
        ? { cursor: keys[start]!, keys: [{ name: keys[start]! }], list_complete: false }
        : { keys: [{ name: keys[start]! }], list_complete: true }
    }

    await inKV(namespace, () => storage.clear())
    expect(namespace.values.size).toBe(0)
  })

  it("checks expiryItem in a single limit:1 list RPC even with thousands of prefix-colliding keys", async () => {
    const storage = cfStorage()
    const namespace = createCloudflareNamespace()
    const keys = Array.from({ length: 5_000 }, (_, index) => `user:${String(index).padStart(4, "0")}`)
    const calls: Array<{ cursor?: string, limit?: number, prefix?: string }> = []
    namespace.list = async (options) => {
      calls.push(options)
      const filtered = keys.filter(key => key.startsWith(options.prefix ?? "")).sort()
      const start = options.cursor ? Number(options.cursor) : 0
      const page = filtered.slice(start, start + (options.limit ?? 1000))
      const next = start + page.length
      return next < filtered.length
        ? { cursor: String(next), keys: page.map(name => ({ name, expiration: 1_900_000_000 })), list_complete: false }
        : { keys: page.map(name => ({ name, expiration: 1_900_000_000 })), list_complete: true }
    }

    await expect(inKV(namespace, () => storage.expiryItem!("user"))).resolves.toBeUndefined()
    expect(calls).toEqual([{ limit: 1, prefix: "user" }])
  })

  it("distinguishes expiryItem hits and misses across prefix collisions and empty intermediate pages", async () => {
    const storage = cfStorage()
    const namespace = createCloudflareNamespace()
    const entries = new Map<string, number | undefined>([
      ["a", 1_900_000_100],
      ["a:1", 1_900_000_200],
      ["aa", undefined],
    ])
    let emptyFirstPage = false
    namespace.list = async ({ cursor, limit = 1000, prefix = "" }) => {
      if (emptyFirstPage && !cursor) return { cursor: "after-empty", keys: [], list_complete: false }
      const matched = [...entries.keys()].filter(key => key.startsWith(prefix)).sort().slice(0, limit)
      return { keys: matched.map(name => ({ name, ...(entries.get(name) === undefined ? {} : { expiration: entries.get(name) }) })), list_complete: true }
    }

    await expect(inKV(namespace, () => storage.expiryItem!("a"))).resolves.toBe(1_900_000_100_000)
    await expect(inKV(namespace, () => storage.expiryItem!("a:1"))).resolves.toBe(1_900_000_200_000)
    await expect(inKV(namespace, () => storage.expiryItem!("aa"))).resolves.toBeNull()
    emptyFirstPage = true
    await expect(inKV(namespace, () => storage.expiryItem!("a"))).resolves.toBe(1_900_000_100_000)
    entries.delete("a")
    await expect(inKV(namespace, () => storage.expiryItem!("a"))).resolves.toBeUndefined()
  })

  it("runs multi-batch getItems concurrently with bounded concurrency", async () => {
    const storage = cfStorage()
    const namespace = createCloudflareNamespace()
    let inFlight = 0
    let maxInFlight = 0
    namespace.get = (async (keys: string | string[]) => {
      if (!Array.isArray(keys)) return null
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 15))
      inFlight--
      return new Map(keys.map(key => [key, JSON.stringify(key)]))
    }) as typeof namespace.get
    const keys = Array.from({ length: 600 }, (_, index) => `item:${index}`)

    const values = await inKV(namespace, () => storage.getMany(keys))

    expect(values).toEqual(keys)
    expect(maxInFlight).toBe(5)
  })

  it("streams clear() page-by-page instead of buffering every key before deleting", async () => {
    const storage = cfStorage()
    const namespace = createCloudflareNamespace()
    for (let index = 0; index < 2_500; index++) namespace.values.set(`s:${String(index).padStart(4, "0")}`, "v")
    namespace.values.set("keep:1", "v")
    let listCalls = 0
    let deleteCalls = 0
    let deletesBeforeSecondList = 0
    const rawDelete = namespace.delete
    namespace.delete = async (key) => {
      deleteCalls++
      await rawDelete(key)
    }
    namespace.list = async ({ cursor, limit = 1000, prefix = "" }) => {
      listCalls++
      if (listCalls === 2) deletesBeforeSecondList = deleteCalls
      const keys = [...namespace.values.keys()].filter(key => key.startsWith(prefix)).sort()
      const start = cursor ? keys.findIndex(key => key > cursor) : 0
      if (start === -1) return { keys: [], list_complete: true }
      const page = keys.slice(start, start + limit)
      const last = page.at(-1)
      return start + page.length < keys.length && last !== undefined
        ? { cursor: last, keys: page.map(name => ({ name })), list_complete: false }
        : { keys: page.map(name => ({ name })), list_complete: true }
    }

    await inKV(namespace, () => storage.clear("s:"))

    expect(listCalls).toBe(3)
    expect(deleteCalls).toBe(2_500)
    expect(deletesBeforeSecondList).toBe(1_000)
    expect([...namespace.values.keys()]).toEqual(["keep:1"])
  })
})

describe("Cloudflare KV cursors across isolates", () => {
  function createPagedNamespace(keys: string[]) {
    const namespace = createCloudflareNamespace()
    namespace.list = async ({ cursor, limit = 1_000 }) => {
      const start = cursor === undefined ? 0 : Number(/^cf-(\d+)$/.exec(cursor)?.[1] ?? Number.NaN)
      if (Number.isNaN(start)) throw new Error("Invalid cursor.")
      const end = start + limit
      return end < keys.length
        ? { cursor: `cf-${end}`, keys: keys.slice(start, end).map(name => ({ name })), list_complete: false }
        : { keys: keys.slice(start).map(name => ({ name })), list_complete: true }
    }
    return namespace
  }

  it("resumes a cursor in a fresh module instance", async () => {
    const binding = createPagedNamespace(["a", "b", "c"])
    const first = cfStorage()
    const page = await inKV(binding, () => first.listKeys({ limit: 1 }))
    expect(page).toMatchObject({ keys: ["a"], cursor: expect.stringMatching(/^vhc1:/) })

    vi.resetModules()
    const fresh = await import("../src/runtime/cloudflare-kv.ts")
    const second = fresh.createCloudflareKVStorage({ binding: "KV", driver: "cloudflare" }) as RuntimeStorage
    const next = await inKV(binding, () => second.listKeys({ cursor: page.cursor, limit: 1 }))
    expect(next).toMatchObject({ keys: ["b"], cursor: expect.stringMatching(/^vhc1:/) })
    await expect(inKV(binding, () => second.listKeys({ cursor: next.cursor, limit: 1 }))).resolves.toEqual({ keys: ["c"] })
  })
})
