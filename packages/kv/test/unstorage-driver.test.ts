import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { createStorage, prefixStorage } from "unstorage"
import { describe, expect, it, vi } from "vitest"

import { kv } from "../src/index.ts"
import createKVStorageDriver from "../src/runtime/unstorage-driver.ts"
import { createCloudflareNamespace } from "./fixtures/setup.ts"

vi.mock("#vitehub/kv/config", () => ({
  hosting: "cloudflare",
  kv: {
    store: { binding: "KV", driver: "cloudflare" },
    stores: {
      default: { binding: "KV", driver: "cloudflare" },
      sessions: { binding: "SESSIONS", driver: "cloudflare" },
    },
  },
}))

vi.mock("@vite-hub/kv", async () => await import("../src/index.ts"))

function mountCache(base = "nitro-cache") {
  const storage = createStorage()
  storage.mount("cache", createKVStorageDriver({ base }))
  return storage
}

describe("KV unstorage driver", () => {
  it("batches prefixed cache keys in the named store", async () => {
    const sessions = createCloudflareNamespace()
    const root = createStorage()
    const driver = createKVStorageDriver({ base: "tenant", store: "sessions" })
    root.mount("cache", driver)
    const cache = prefixStorage(root, "cache")
    const get = vi.fn(async (key: string | string[]) => Array.isArray(key)
      ? new Map(key.map(name => [name, sessions.values.get(name) ?? null]))
      : sessions.get(key))
    await runWithActiveCloudflareEnv({ SESSIONS: { ...sessions, get } }, async () => {
      const store = kv.store("sessions")
      const lookup = vi.spyOn(kv, "store").mockReturnValue(store)
      const writes = vi.spyOn(store, "setMany")
      try {
        await cache.setItem("a", { value: 1 })
        await cache.setItem("b", { value: 2 })
        expect(await cache.getItems(["a", "b"])).toEqual([{ key: "a", value: { value: 1 } }, { key: "b", value: { value: 2 } }])
        expect(get).toHaveBeenCalledExactlyOnceWith(["tenant:a", "tenant:b"], "text")
        await driver.removeItems(["a", "b"])
        expect(writes).toHaveBeenCalledTimes(1)
        expect([...sessions.values.keys()]).toEqual([])
        expect(lookup).toHaveBeenCalledWith("sessions")
      }
      finally {
        writes.mockRestore()
        lookup.mockRestore()
      }
    })
  })

  it("notifies watchers of successful removals even when another key fails", async () => {
    const namespace = createCloudflareNamespace()
    const root = createStorage()
    const driver = createKVStorageDriver()
    root.mount("cache", driver)
    const cache = prefixStorage(root, "cache")
    const events = vi.fn()
    const unwatch = await cache.watch(events)
    await runWithActiveCloudflareEnv({ KV: namespace }, async () => {
      await cache.setItem("a", "value")
      namespace.delete = async (key) => {
        if (key === "b") throw new Error("delete failed")
        namespace.values.delete(key)
      }
      await expect(driver.removeItems(["a", "b"])).rejects.toBeDefined()
      await vi.waitFor(() => expect(events.mock.calls).toEqual([["update", "a"], ["remove", "a"]]))
    })
    await unwatch()
  })

  it("maps the `kv` mount 1:1 to the default store, with TTL", async () => {
    const namespace = createCloudflareNamespace()
    const storage = createStorage()
    storage.mount("kv", createKVStorageDriver())

    await runWithActiveCloudflareEnv({ KV: namespace }, async () => {
      await kv.set("settings", { theme: "dark" })
      expect(await storage.getItem("kv:settings")).toEqual({ theme: "dark" })
      await storage.setItem("kv:og:image.png", "cached", { ttl: 120 })
      expect(namespace.puts.at(-1)).toMatchObject({ key: "og:image.png", options: { expirationTtl: 120 } })
      expect(await kv.get("og:image.png")).toEqual([undefined, "cached"])
      expect((await storage.getKeys("kv")).sort()).toEqual(["kv:og:image.png", "kv:settings"])
      await storage.removeItem("kv:settings")
      expect(await kv.has("settings")).toEqual([undefined, false])
      await storage.clear("kv")
      expect([...namespace.values.keys()]).toEqual([])
    })
  })

  it("uses a named store, and clear() stays inside it", async () => {
    const namespace = createCloudflareNamespace()
    const sessions = createCloudflareNamespace()
    const storage = createStorage()
    storage.mount("kv", createKVStorageDriver())
    storage.mount("kv-sessions", createKVStorageDriver({ store: "sessions" }))

    await runWithActiveCloudflareEnv({ KV: namespace, SESSIONS: sessions }, async () => {
      await storage.setItem("kv:settings", "keep")
      await storage.setItem("kv-sessions:token", "abc")
      expect([...sessions.values.keys()]).toEqual(["token"])
      expect(await kv.store("sessions").get("token")).toEqual([undefined, "abc"])
      expect(await storage.getKeys("kv")).toEqual(["kv:settings"])
      await storage.clear("kv-sessions")
      expect([...sessions.values.keys()]).toEqual([])
      expect([...namespace.values.keys()]).toEqual(["settings"])
    })
  })

  it("stores cache entries in the app's KV store under their own prefix", async () => {
    const namespace = createCloudflareNamespace()
    const storage = mountCache()

    await runWithActiveCloudflareEnv({ KV: namespace }, async () => {
      expect(await kv.set("settings", { theme: "dark" })).toEqual([undefined, undefined])
      await storage.setItem("cache:nitro:functions:stars:repo.json", { value: 42 }, { ttl: 5 })

      expect(namespace.puts.at(-1)).toMatchObject({ key: "nitro-cache:nitro:functions:stars:repo.json", options: { expirationTtl: 60 } })
      expect(await storage.getItem("cache:nitro:functions:stars:repo.json")).toEqual({ value: 42 })
      expect(await storage.hasItem("cache:nitro:functions:stars:repo.json")).toBe(true)
      expect(await storage.getKeys("cache")).toEqual(["cache:nitro:functions:stars:repo.json"])

      await storage.clear("cache")
      expect([...namespace.values.keys()]).toEqual(["settings"])
    })
  })

  it("decodes a cached value once, so cached JSON strings stay strings", async () => {
    const namespace = createCloudflareNamespace()
    const storage = mountCache()

    await runWithActiveCloudflareEnv({ KV: namespace }, async () => {
      await storage.setItem("cache:version", "\"123\"")
      await storage.setItem("cache:count", "123")
      expect(await storage.getItem("cache:version")).toBe("123")
      expect(await storage.getItem("cache:count")).toBe(123)
    })
  })

  it("returns raw entries as the bytes that were stored", async () => {
    const namespace = createCloudflareNamespace()
    const storage = mountCache()
    const bytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0xFF, 0x00, 0xC3])

    await runWithActiveCloudflareEnv({ KV: namespace }, async () => {
      await storage.setItemRaw("cache:og.png", bytes)
      expect(new Uint8Array(await storage.getItemRaw("cache:og.png") as Uint8Array)).toEqual(bytes)
      expect(await storage.getItemRaw("cache:missing.png")).toBeNull()
    })
  })

  it("uses a custom prefix", async () => {
    const namespace = createCloudflareNamespace()
    const storage = mountCache("pages")

    await runWithActiveCloudflareEnv({ KV: namespace }, async () => {
      await storage.setItem("cache:nitro:handlers:home.json", { body: "hi" })
      await storage.removeItem("cache:nitro:handlers:other.json")
    })

    expect(namespace.puts.map(put => put.key)).toEqual(["pages:nitro:handlers:home.json"])
  })

  it("throws the KV error so Nitro reports it", async () => {
    const storage = mountCache()

    await expect(storage.getItem("cache:nitro:functions:x.json")).rejects.toThrow()
  })
})
