import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import memoryDriver from "unstorage/drivers/memory"

import type { KVStorage } from "../src/types.ts"

const deletes: string[] = []
const puts: Array<{ key: string, options: unknown }> = []

vi.mock("unstorage/drivers/cloudflare-kv-binding", () => ({
  default: vi.fn(() => {
    const driver = memoryDriver()
    return {
      ...driver,
      async removeItem(key: string) {
        deletes.push(key)
        await driver.removeItem!(key, {})
      },
      async setItem(key: string, value: string, options: unknown) {
        puts.push({ key, options })
        await driver.setItem!(key, value, {})
      },
    }
  }),
}))

vi.mock("unstorage/drivers/fs-lite", () => ({ default: vi.fn(() => memoryDriver()) }))

const mib = 1024 * 1024

function hook<T>(value: unknown): T {
  return (Reflect.has(Object(value), "handler") ? Reflect.get(Object(value), "handler") : value) as T
}

describe("Cloudflare KV limits", () => {
  beforeEach(() => {
    vi.resetModules()
    puts.length = 0
    deletes.length = 0
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.VITEHUB_HOST
  })

  async function cloudflareKV() {
    process.env.VITEHUB_HOST = "cloudflare"
    return (await import("../src/runtime/storage.ts")).kv
  }

  async function cloudflareBuildRuntimeKV(): Promise<KVStorage> {
    const { hubKV } = await import("../src/vite.ts")
    const directory = await mkdtemp(join(process.env.TMPDIR || tmpdir(), "vitehub-kv-cloudflare-runtime-"))
    try {
      const plugin = hubKV(undefined, { hosting: "cloudflare-module" })
      await hook<(config: object, env: { command: string }) => unknown>(plugin.config)({ nitro: {}, root: directory }, { command: "build" })
      await hook<(config: object) => unknown>(plugin.configResolved)({ build: { outDir: "dist" }, command: "build", nitro: {}, root: directory })
      const load = hook<(id: string, options: { ssr: boolean }) => Promise<string>>(plugin.load)
      const file = join(directory, "runtime.mjs")
      await writeFile(file, await load("\0#vitehub/kv/runtime", { ssr: true }))
      return (await import(/* @vite-ignore */ file)).kv as KVStorage
    }
    finally {
      await rm(directory, { force: true, recursive: true })
    }
  }

  it("returns KV_KEY_TOO_LONG for a key above 512 UTF-8 bytes, before the provider call", async () => {
    const kv = await cloudflareKV()

    const [setError] = await kv.set("k".repeat(513), "value")
    expect(setError).toMatchObject({
      code: "KV_KEY_TOO_LONG",
      docs: "https://vitehub.dev/docs/kv/diagnostics/kv_key_too_long",
      why: "The key is 513 bytes in UTF-8. KV accepts keys of at most 512 bytes.",
    })
    expect(puts).toEqual([])

    const [multibyteError] = await kv.set("é".repeat(257), "value")
    expect(multibyteError?.code).toBe("KV_KEY_TOO_LONG")

    for (const [error] of [await kv.get("k".repeat(513)), await kv.has("k".repeat(513)), await kv.delete("k".repeat(513))]) {
      expect(error?.code).toBe("KV_KEY_TOO_LONG")
    }

    const [error] = await kv.set("k".repeat(512), "value")
    expect(error).toBeUndefined()
    expect(puts).toHaveLength(1)
  })

  it.each(["cloudflare", "local"])("preflights mixed writes and deletions on %s stores", async (host) => {
    process.env.VITEHUB_HOST = host
    const { createKVStorage } = await import("../src/runtime/create-storage.ts")
    const { default: createDriver } = await import("../src/runtime/cloudflare-kv.ts")
    const { default: createLocalDriver } = await import("../src/runtime/cloudflare-kv-local.ts")
    const driver = host === "cloudflare" ? createDriver({ binding: "KV" }) : createLocalDriver({ driver: "cloudflare", binding: "KV", localBase: "/tmp/kv-batch-preflight" })
    const storage = createKVStorage(driver)
    await storage.setItem("keep", "original")
    puts.length = 0
    for (const entries of [
      [{ key: "keep", value: undefined }, { key: "k".repeat(513), value: "bad" }],
      [{ key: "write", value: "good" }, { key: "k".repeat(513), value: undefined }],
      [{ key: "k".repeat(513), value: undefined }],
    ]) {
      await expect(storage.setMany(entries)).rejects.toMatchObject({ code: "KV_KEY_TOO_LONG" })
      expect(puts).toEqual([])
      expect(deletes).toEqual([])
      expect(await storage.getItem("keep")).toBe("original")
      expect(await storage.getItem("write")).toBeNull()
    }
    await storage.dispose()
  })

  it("returns the limit codes from getMany() and setMany() before any provider call", async () => {
    const kv = await cloudflareKV()

    const [getError] = await kv.getMany(["a", "k".repeat(513)])
    expect(getError?.code).toBe("KV_KEY_TOO_LONG")
    const [setError] = await kv.setMany([{ key: "a", value: "1" }, { key: "b", value: "1" }], { expirationTtl: 30 } as never)
    expect(setError?.code).toBe("KV_INVALID_OPTION")
    const [keyError] = await kv.setMany([{ key: "a", value: "1" }, { key: "k".repeat(513), value: "1" }])
    expect(keyError?.code).toBe("KV_KEY_TOO_LONG")
    expect(puts).toEqual([])

    await expect(kv.getMany("a" as unknown as string[])).rejects.toMatchObject({ code: "KV_INVALID_BATCH" })
    await expect(kv.setMany({ key: "a", value: 1 } as unknown as [])).rejects.toMatchObject({ code: "KV_INVALID_BATCH" })

    const [error] = await kv.setMany([{ key: "a", value: "1" }, { key: "b", value: "2" }])
    expect(error).toBeUndefined()
    expect(puts.map(put => put.key).sort()).toEqual(["a", "b"])
  })

  it("returns KV_VALUE_TOO_LARGE for a value above 25 MiB", async () => {
    const kv = await cloudflareKV()

    const [error] = await kv.set("large", "v".repeat(25 * mib + 1))
    expect(error).toMatchObject({ code: "KV_VALUE_TOO_LARGE", why: "The value is 26214401 bytes. Cloudflare KV accepts values of at most 26214400 bytes (25 MiB)." })
    expect(puts).toEqual([])

    const [multibyteError] = await kv.set("large", "é".repeat(12.5 * mib + 1))
    expect(multibyteError?.code).toBe("KV_VALUE_TOO_LARGE")

    const [fits] = await kv.set("large", "v".repeat(25 * mib))
    expect(fits).toBeUndefined()
  })

  it("raises a ttl below 60 seconds to 60 before the provider call", async () => {
    const kv = await cloudflareKV()

    expect((await kv.set("short", "value", { ttl: "30s" }))[0]).toBeUndefined()
    expect((await kv.set("long", "value", { ttl: "300s" }))[0]).toBeUndefined()
    expect(puts).toEqual([{ key: "short", options: { ttl: 60 } }, { key: "long", options: { ttl: 300 } }])
  })

  it.each([{ expirationTtl: 60 }, { expiration: 1_800_000_000 }, { metadata: "x" }])("returns KV_INVALID_OPTION for the Cloudflare option %o", async (options) => {
    const kv = await cloudflareKV()

    const [error] = await kv.set("key", "value", options as never)
    expect(error).toMatchObject({ code: "KV_INVALID_OPTION", docs: "https://vitehub.dev/docs/kv/diagnostics/kv_invalid_option" })
    expect(puts).toEqual([])
  })

  it("passes a duration ttl to the provider in seconds from the generated Cloudflare runtime", async () => {
    const kv = await cloudflareBuildRuntimeKV()

    expect((await kv.set("day", "value", { ttl: "24h" }))[0]).toBeUndefined()
    expect((await kv.setMany([{ key: "many", value: "value" }], { ttl: "5m" }))[0]).toBeUndefined()
    expect((await kv.set("plain", "value"))[0]).toBeUndefined()
    expect(puts).toEqual([
      { key: "day", options: { ttl: 86_400 } },
      { key: "many", options: { ttl: 300 } },
      { key: "plain", options: {} },
    ])

    expect((await kv.set("key", "value", { expirationTtl: 60 } as never))[0]?.code).toBe("KV_INVALID_OPTION")
    expect((await kv.set("key", "value", { ttl: "soon" } as unknown as never))[0]?.code).toBe("KV_INVALID_TTL")
    expect(puts).toHaveLength(3)
  })

  it("validates only the serialized winning batch values in the generated Cloudflare runtime", async () => {
    const kv = await cloudflareBuildRuntimeKV()
    const invalid = "a\u0000b"
    const value = new class {
      calls = 0
      toJSON() { return this.calls++ === 0 ? "first" : invalid }
    }()

    expect((await kv.setMany<string | typeof value>([{ key: "batch/key", value: invalid }, { key: "batch:key", value }]))[0]).toBeUndefined()
    expect(value.calls).toBe(1)
    expect((await kv.setMany([{ key: "valid", value: "ok" }, { key: "bad", value: invalid }]))[0]).toMatchObject({
      code: "KV_INVALID_VALUE",
      why: expect.stringContaining("kv.setMany()"),
    })
    expect((await kv.setIfAbsent("bad", invalid))[0]?.code).toBe("KV_OPERATION_UNSUPPORTED")
    expect(puts).toHaveLength(1)
  })

  it.each(["set", "setMany"] as const)("throws KV_STORE_NOT_FOUND before validating TTL in generated %s", async (operation) => {
    const kv = await cloudflareBuildRuntimeKV()
    const store = kv.store("missing")

    const write = operation === "set"
      ? store.set("key", "value", { ttl: "0s" })
      : store.setMany([{ key: "key", value: "value" }], { ttl: "0s" })
    await expect(write).rejects.toMatchObject({ code: "KV_STORE_NOT_FOUND" })
    expect(puts).toEqual([])
  })

  it("enforces the 512-byte key limit on local stores without enforcing Cloudflare value or TTL limits", async () => {
    process.env.VITEHUB_HOST = "local"
    const { kv } = await import("../src/runtime/storage.ts")

    const [tooLong] = await kv.set("k".repeat(513), "value", { ttl: "1s" })
    expect(tooLong?.code).toBe("KV_KEY_TOO_LONG")

    const [fits] = await kv.set("k".repeat(512), "value", { ttl: "1s" })
    expect(fits).toBeUndefined()
  })
})
