import { setImmediate } from "node:timers/promises"

import { describe, expect, it, onTestFinished, vi } from "vitest"
import memoryDriver from "unstorage/drivers/memory"

import { createCloudflareKVStorage } from "../src/runtime/cloudflare-kv.ts"
import { createKVStorage } from "../src/runtime/create-storage.ts"
import type { RuntimeStorage } from "../src/runtime/hosted-storage.ts"
import { createCloudflareNamespace, fsLiteStore } from "./fixtures/setup.ts"

const factories = {
  async filesystem() {
    return (await fsLiteStore("vitehub-kv-clear-")).storage
  },
  async cloudflare() {
    const storage = createCloudflareKVStorage({ binding: createCloudflareNamespace() }) as RuntimeStorage
    onTestFinished(() => storage.dispose())
    return storage
  },
}

describe.each(Object.entries(factories))("%s KV clear", (_name, createStorage) => {
  it.each(["users:", "users/", "users\\", "users::"])("clears only keys below the prefix %j, which ends with a separator", async (base) => {
    const storage = await createStorage()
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
  })

  it.each(["users", "/users"])("clears every key that starts with the text %j", async (base) => {
    const storage = await createStorage()
    await storage.setItem("users/alice", "alice")
    await storage.setItem("users-other/alice", "other")
    await storage.setItem("settings", "keep")

    await storage.clear(base)

    await expect(storage.getItem("users/alice")).resolves.toBeNull()
    await expect(storage.getItem("users-other/alice")).resolves.toBeNull()
    await expect(storage.getItem("settings")).resolves.toBe("keep")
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
