import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setImmediate } from "node:timers/promises"

import { describe, expect, it, vi } from "vitest"
import memoryDriver from "unstorage/drivers/memory"

import { createCloudflareKVStorage } from "../src/runtime/cloudflare-kv.ts"
import { createHostedKVStorage } from "../src/runtime/hosted-storage.ts"
import type { RuntimeStorage } from "../src/runtime/hosted-storage.ts"
import { createKVStorage } from "../src/runtime/create-storage.ts"

const factories = {
  async filesystem() {
    const base = await mkdtemp(join(tmpdir(), "vitehub-kv-clear-"))
    return {
      storage: createHostedKVStorage({ store: { driver: "fs-lite", base } }),
      cleanup: () => rm(base, { recursive: true, force: true }),
    }
  },
  async cloudflare() {
    const values = new Map<string, string>()
    const binding = {
      delete: async (key: string) => { values.delete(key) },
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => { values.set(key, value) },
      list: async ({ prefix = "" }: { prefix?: string }) => ({
        keys: [...values.keys()].filter(key => key.startsWith(prefix)).map(name => ({ name })),
        list_complete: true,
      }),
    }
    const storage = createCloudflareKVStorage({ binding }) as RuntimeStorage
    return { storage, cleanup: async () => {} }
  },
}

describe.each(Object.entries(factories))("%s KV clear", (_name, createStorage) => {
  it.each(["users:", "users/", "users\\", "users::"])("clears only keys below the prefix %j, which ends with a separator", async (base) => {
    const { storage, cleanup } = await createStorage()
    try {
      await storage.setItem("users/alice", "alice")
      await storage.setItem("users/nested/bob", "bob")
      await storage.setItem("users-other/alice", "other")
      await storage.setItem("settings", "keep")

      await storage.clear(base)

      await expect(storage.getItem("users/alice")).resolves.toBeNull()
      await expect(storage.getItem("users/nested/bob")).resolves.toBeNull()
      await expect(storage.getItem("users-other/alice")).resolves.toBe("other")
      await expect(storage.getItem("settings")).resolves.toBe("keep")

      await storage.clear()
      await expect(storage.getKeys()).resolves.toEqual([])
    }
    finally {
      await storage.dispose()
      await cleanup()
    }
  })

  it.each(["users", "/users"])("clears every key that starts with the text %j", async (base) => {
    const { storage, cleanup } = await createStorage()
    try {
      await storage.setItem("users/alice", "alice")
      await storage.setItem("users-other/alice", "other")
      await storage.setItem("settings", "keep")

      await storage.clear(base)

      await expect(storage.getItem("users/alice")).resolves.toBeNull()
      await expect(storage.getItem("users-other/alice")).resolves.toBeNull()
      await expect(storage.getItem("settings")).resolves.toBe("keep")
    }
    finally {
      await storage.dispose()
      await cleanup()
    }
  })
})

it("propagates a driver clear failure", async () => {
  const error = new Error("deletion failed")
  const driver = memoryDriver()
  const storage = createKVStorage(driver)
  await storage.setItem("users/alice", "alice")
  driver.clear = () => { throw error }

  await expect(storage.clear("users")).rejects.toBe(error)
  await expect(storage.getItem("users/alice")).resolves.toBe("alice")
})

describe("a driver without clear()", () => {
  function createDriver() {
    const driver = memoryDriver()
    delete driver.clear
    return driver
  }

  it("removes only keys that start with the prefix", async () => {
    const storage = createKVStorage(createDriver())
    for (let index = 0; index < 250; index++) await storage.setItem(`users:${index}`, "value")
    await storage.setItem("users-other:alice", "other")
    await storage.setItem("settings", "keep")

    await storage.clear("users:")
    expect((await storage.getKeys()).sort()).toEqual(["settings", "users-other:alice"])
    await storage.clear("users")
    await expect(storage.getKeys()).resolves.toEqual(["settings"])
  })

  it("propagates a prefix enumeration failure without deleting keys", async () => {
    const error = new Error("listing failed")
    const driver = createDriver()
    driver.getKeys = () => { throw error }
    const removeItem = vi.spyOn(driver, "removeItem")
    const storage = createKVStorage(driver)

    await expect(storage.clear("users")).rejects.toBe(error)
    expect(removeItem).not.toHaveBeenCalled()
  })

  it("waits for pending deletes before reporting a failed clear", async () => {
    const driver = createDriver()
    const error = new Error("delete failed")
    const removed: string[] = []
    driver.getKeys = () => ["users:a", "users:b"]
    driver.removeItem = async (key) => {
      if (key === "users:a") throw error
      await setImmediate()
      removed.push(key)
    }
    const storage = createKVStorage(driver)

    await expect(storage.clear("users")).rejects.toBe(error)
    expect(removed).toEqual(["users:b"])
  })

  it("propagates a prefix deletion failure", async () => {
    const error = new Error("deletion failed")
    const driver = createDriver()
    const storage = createKVStorage(driver)
    await storage.setItem("users/alice", "alice")
    driver.removeItem = () => { throw error }

    await expect(storage.clear("users")).rejects.toBe(error)
    await expect(storage.getItem("users/alice")).resolves.toBe("alice")
  })
})
