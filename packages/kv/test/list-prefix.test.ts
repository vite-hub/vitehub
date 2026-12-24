import { describe, expect, it, onTestFinished } from "vitest"

import { createCloudflareKVStorage } from "../src/runtime/cloudflare-kv.ts"
import type { RuntimeStorage } from "../src/runtime/hosted-storage.ts"
import { createCloudflareNamespace, fsLiteStore } from "./fixtures/setup.ts"

const factories = {
  async hosted() {
    return (await fsLiteStore("vitehub-kv-prefix-")).storage
  },
  async cloudflare() {
    const storage = createCloudflareKVStorage({ binding: createCloudflareNamespace() }) as RuntimeStorage
    onTestFinished(() => storage.dispose())
    return storage
  },
}

describe.each(Object.entries(factories))("%s KV list prefixes", (_name, createStorage) => {
  it.each(["users/al", "users\\al", "users::al", "/users/al"])("normalizes prefix %j like stored keys", async (prefix) => {
    const storage = await createStorage()
    await storage.setItem("users/alice", "alice")
    await storage.setItem("users/bob", "bob")

    await expect(storage.listKeys({ prefix, limit: 100 })).resolves.toEqual({ keys: ["users:alice"] })
  })

  it.each(["users/", "users\\", "users:"])("preserves the trailing boundary in prefix %j", async (prefix) => {
    const storage = await createStorage()
    await storage.setItem("users/alice", "alice")
    await storage.setItem("users-other/alice", "other")

    await expect(storage.listKeys({ prefix, limit: 100 })).resolves.toEqual({ keys: ["users:alice"] })
  })
})
