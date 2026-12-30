import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { fsLiteCapabilities } from "../src/capabilities.ts"
import { createHostedKVStorage } from "../src/runtime/hosted-storage.ts"
import { createKVLock } from "../src/runtime/lock.ts"
import { createKVHandle } from "../src/runtime/storage.ts"

import type { RuntimeStorage } from "../src/runtime/hosted-storage.ts"

describe("keys with a query suffix", () => {
  let base: string
  let storage: RuntimeStorage
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "vitehub-kv-query-keys-"))
    storage = createHostedKVStorage({ store: { driver: "fs-lite", base } })
  })
  afterEach(async () => {
    await storage.dispose()
    await rm(base, { force: true, recursive: true })
  })

  const handle = () => createKVHandle("default", { capabilities: () => fsLiteCapabilities, storage: async () => storage })

  it("rejects a key with ? and does not write the store", async () => {
    const kv = handle()
    const results = await Promise.all([
      kv.set("a?b", 1),
      kv.get("a?b"),
      kv.has("a?b"),
      kv.delete("a?b"),
      kv.setIfAbsent("a?b", 1),
      kv.increment("a?b"),
      kv.setMany([{ key: "ok", value: 1 }, { key: "a?b", value: 2 }]),
      kv.getMany(["a?b"]),
      createKVLock("default", () => fsLiteCapabilities, async () => storage, "a?b", { ttl: "30s" }).acquire(),
    ])
    for (const [error] of results) expect(error?.code).toBe("KV_INVALID_KEY")
    expect(await readdir(base)).toEqual([])
  })

  it("rejects a list or clear prefix with ?", async () => {
    const kv = handle()
    await kv.set("a:b", 1)
    expect((await kv.list({ prefix: "a?x" }))[0]?.code).toBe("KV_INVALID_KEY")
    expect((await kv.clear({ prefix: "a?x" }))[0]?.code).toBe("KV_INVALID_KEY")
    expect((await kv.get("a:b"))[1]).toBe(1)
  })

  it("accepts an encoded key", async () => {
    const kv = handle()
    expect((await kv.set(`a:${encodeURIComponent("b?c")}`, 1))[0]).toBeUndefined()
  })
})
