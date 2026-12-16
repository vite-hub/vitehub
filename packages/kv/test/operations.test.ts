import { rm } from "node:fs/promises"

import { afterAll, describe, expect, it, vi } from "vitest"

import { createOperationRegistry, toOperationFailure } from "@vite-hub/internal/operations"
import { toResponse } from "@vite-hub/runtime"

import { operationRpcStatus } from "../../internal/test-utils/operation-rpc.ts"
import { kvErrorDiagnostics } from "../src/error-diagnostics.ts"
import { kv } from "../src/index.ts"
import { kvOperations } from "../src/operations.ts"
import { listKVDevStores, runKVOperation } from "../src/runtime/operations.ts"

import type { KVDevStore } from "../src/runtime/operations.ts"

const roots = vi.hoisted(() => {
  const base = `${process.env.TMPDIR || "/tmp"}/vitehub-kv-dev-${process.pid}-${Date.now()}`
  return { archive: `${base}/archive`, base, cache: `${base}/cache`, default: `${base}/default` }
})

vi.mock("#vitehub/kv/config", () => ({
  hosting: undefined,
  kv: {
    store: { base: roots.default, driver: "fs-lite" },
    stores: {
      cache: { base: roots.cache, driver: "fs-lite" },
      default: { base: roots.default, driver: "fs-lite" },
      archive: { base: roots.archive, driver: "fs-lite" },
    },
  },
}))

vi.mock("@vite-hub/kv", async () => await import("../src/index.ts"))

afterAll(async () => {
  await rm(roots.base, { force: true, recursive: true })
})

const registry = createOperationRegistry([{ operations: kvOperations }])
const access = { mode: "local", sections: "all" } as const

async function handle(body: Record<string, unknown>, stores?: readonly KVDevStore[]): Promise<{ json(): Promise<Record<string, unknown>>, status: number }> {
  const { operation, ...input } = body
  if (stores) {
    try {
      const value = await runKVOperation(operation as "get", input, stores)
      return { json: async () => value as Record<string, unknown>, status: 200 }
    }
    catch (error) {
      const failure = toOperationFailure(error)
      return { json: async () => ({ error: { code: failure.code, fix: failure.fix, message: failure.message } }), status: failure.status }
    }
  }
  const result = await registry.call(`kv.${String(operation)}`, input, { app: { access, user: null }, caller: "cli" })
  return result.ok
    ? { json: async () => result.output as Record<string, unknown>, status: 200 }
    : { json: async () => ({ error: { code: result.failure.code, message: result.failure.why } }), status: operationRpcStatus(result) }
}

async function run(body: Record<string, unknown>): Promise<{ body: Record<string, unknown>, status: number }> {
  const response = await handle(body)
  return { body: await response.json(), status: response.status }
}

describe("kv operations", () => {
  it("returns a bad request for invalid keys in app routes and operation RPC", async () => {
    const key = "users/../alice"
    const [error] = await kv.get(key)
    expect(toResponse(error).status).toBe(400)
    expect(await run({ key, operation: "get" })).toMatchObject({
      body: { error: { code: "KV_INVALID_KEY", message: expect.stringContaining(key) } },
      status: 400,
    })
  })

  it("returns KV_INVALID_KEY for a key with a NUL character before the store sees it", async () => {
    const [error] = await kv.set("x\u0000y", "v")
    expect(error?.code).toBe("KV_INVALID_KEY")
    expect(await kv.has("x")).toEqual([undefined, false])
  })

  it("returns KV_INVALID_VALUE for a string value with a NUL character and keeps the old value", async () => {
    expect(await kv.set("document", "original")).toEqual([undefined, undefined])
    expect((await kv.set("document", "a\u0000b"))[0]?.code).toBe("KV_INVALID_VALUE")
    expect((await kv.setMany([{ key: "document", value: "a\u0000b" }]))[0]?.code).toBe("KV_INVALID_VALUE")
    expect((await kv.setIfAbsent("fresh", "a\u0000b"))[0]?.code).toBe("KV_INVALID_VALUE")
    expect(await kv.get("document")).toEqual([undefined, "original"])
    expect(await kv.has("fresh")).toEqual([undefined, false])
    expect(await kv.set("object", { text: "a\u0000b" })).toEqual([undefined, undefined])
    expect(await kv.get("object")).toEqual([undefined, { text: "a\u0000b" }])
  })

  it("rejects a NUL after a question mark without changing the existing entry", async () => {
    expect(await kv.set("document", "original")).toEqual([undefined, undefined])
    const [error] = await kv.set("document?part\u0000tail", "replacement")
    expect(error?.code).toBe("KV_INVALID_KEY")
    expect(await kv.get("document")).toEqual([undefined, "original"])
  })

  it.each(["get", "has", "set", "delete"] as const)("passes empty keys through the %s runtime operation", async operation => {
    const get = vi.spyOn(kv, "get").mockResolvedValue([undefined, "empty key"])
    const has = vi.spyOn(kv, "has").mockResolvedValue([undefined, true])
    const set = vi.spyOn(kv, "set").mockResolvedValue([undefined, undefined])
    const del = vi.spyOn(kv, "delete").mockResolvedValue([undefined, undefined])
    try {
      expect(await run({ key: "", operation, ...(operation === "set" ? { value: "empty key" } : {}) })).toMatchObject({ status: 200, body: { key: "" } })
      const storageCall = { get, has, set, delete: del }[operation]
      expect(storageCall.mock.calls[0]?.[0]).toBe("")
      expect((await run({ operation, ...(operation === "set" ? { value: "empty key" } : {}) })).status).toBe(400)
    }
    finally { get.mockRestore(); has.mockRestore(); set.mockRestore(); del.mockRestore() }
  })

  it("returns large binary values through the inspection response without changing bytes", async () => {
    const source = Uint8Array.from({ length: 65_553 }, (_, index) => index % 256)
    const value = source.subarray(7, 65_544)
    const get = vi.spyOn(kv, "get").mockResolvedValue([undefined, value])
    try {
      expect(await run({ key: "binary", operation: "get" })).toEqual({
        status: 200,
        body: { found: true, key: "binary", store: "default", type: "bytes", encoding: "base64", value: Buffer.from(value).toString("base64") },
      })
    }
    finally { get.mockRestore() }
  })

  it.each([undefined, new Map([["role", "admin"]]), Number.NaN, Number.POSITIVE_INFINITY, { nested: undefined }, [undefined], new Date("2026-01-01"), Object.assign(["entry"], { extra: "lost" }), Object.assign(["entry"], { [Symbol("extra")]: "lost" }), Object.defineProperty({}, "hidden", { value: "lost" })])("rejects native values that JSON would change: %j", async value => {
    const get = vi.spyOn(kv, "get").mockResolvedValue([undefined, value])
    try {
      expect(await run({ key: "native", operation: "get" })).toMatchObject({ status: 422, body: { error: { code: "KV_VALUE_UNSUPPORTED" } } })
    }
    finally { get.mockRestore() }
  })

  it("represents native bigint values and rejects cyclic values with a protocol error", async () => {
    const get = vi.spyOn(kv, "get")
    try {
      get.mockResolvedValue([undefined, 9007199254740993n])
      expect((await run({ key: "native", operation: "get" })).body).toMatchObject({ found: true, type: "bigint", value: "9007199254740993" })
      expect((await run({ key: "native", operation: "get", preview: true })).body).toMatchObject({ editable: false, type: "bigint", value: "9007199254740993" })
      get.mockResolvedValue([undefined, { nested: [42n] }])
      expect((await run({ key: "native", operation: "get" })).body).toMatchObject({ value: { nested: ["42"] } })
      const cyclic: { self?: unknown } = {}
      cyclic.self = cyclic
      get.mockResolvedValue([undefined, cyclic])
      expect(await run({ key: "native", operation: "get" })).toMatchObject({ status: 422, body: { error: { code: "KV_VALUE_UNSUPPORTED" } } })
    }
    finally { get.mockRestore() }
  })

  it("reports the effective Cloudflare TTL when fractional seconds are rounded", async () => {
    const set = vi.spyOn(kv, "set").mockResolvedValue([undefined, undefined])
    try {
      const response = await handle({ key: "fractional", operation: "set", ttl: 60.5, value: "x" }, [{ driver: "cloudflare", name: "default" }])
      expect(set).toHaveBeenCalledWith("fractional", "x", { ttl: "61s" })
      expect(await response.json()).toMatchObject({ ttl: 61, notice: expect.stringContaining("61 seconds") })
    }
    finally { set.mockRestore() }
  })

  it("lists stores in the Console order", () => {
    expect(listKVDevStores()).toEqual([
      { driver: "fs-lite", name: "default" },
      { driver: "fs-lite", name: "archive" },
      { driver: "fs-lite", name: "cache" },
    ])
  })

  it("writes, reads, lists, and deletes keys in the real storage", async () => {
    expect(await run({ key: "settings", operation: "set", value: { theme: "dark" } })).toEqual({
      body: { created: true, key: "settings", store: "default", type: "object" },
      status: 200,
    })
    expect((await run({ key: "settings", operation: "set", ttl: 30, value: "light" })).body).toEqual({
      created: false,
      key: "settings",
      store: "default",
      ttl: 30,
      type: "string",
    })
    expect((await run({ key: "settings", operation: "get" })).body).toEqual({ expiresAt: expect.any(String), found: true, key: "settings", store: "default", type: "string", value: "light" })
    expect((await run({ key: "settings", operation: "has" })).body).toEqual({ exists: true, key: "settings", store: "default" })

    await run({ key: "users:1", operation: "set", value: "Ada" })
    await run({ key: "users:2", operation: "set", value: "Grace" })
    const first = await run({ limit: 1, operation: "list", prefix: "users" })
    expect(first.body).toMatchObject({ limit: 1, prefix: "users", store: "default", stores: ["default", "archive", "cache"] })
    const keys = [...first.body.keys as string[]]
    let cursor = first.body.cursor
    for (let page = 0; cursor && page < 10; page += 1) {
      const next = await run({ cursor, limit: 1, operation: "list", prefix: "users" })
      keys.push(...next.body.keys as string[])
      cursor = next.body.cursor
    }
    expect(cursor).toBeUndefined()
    expect(keys.sort()).toEqual(["users:1", "users:2"])

    expect((await run({ key: "settings", operation: "delete" })).body).toEqual({ deleted: true, key: "settings", store: "default" })
    expect((await run({ key: "settings", operation: "delete" })).body).toEqual({ deleted: false, key: "settings", store: "default" })
    expect((await run({ key: "settings", operation: "get" })).body).toEqual({ found: false, key: "settings", store: "default" })
    expect((await run({ key: "settings", operation: "has" })).body).toEqual({ exists: false, key: "settings", store: "default" })
  })

  it("deletes an existing value despite a stale missing-key probe", async () => {
    expect((await run({ key: "stale-delete", operation: "set", value: "remove me" })).status).toBe(200)
    const has = vi.spyOn(kv, "has").mockResolvedValue([undefined, false])
    try {
      expect((await run({ key: "stale-delete", operation: "delete" })).body).toEqual({ deleted: false, key: "stale-delete", store: "default" })
      expect((await run({ key: "stale-delete", operation: "get" })).body).toMatchObject({ found: false })
    }
    finally { has.mockRestore() }
  })

  it("accepts fractional TTLs and rejects empty stores without mutating default storage", async () => {
    expect((await run({ key: "fractional", operation: "set", ttl: 1.5, value: "x" })).status).toBe(200)
    expect((await run({ key: "empty-store", operation: "set", store: "", value: "x" })).status).toBe(400)
    expect((await run({ key: "empty-store", operation: "has" })).body).toMatchObject({ exists: false })
  })

  it.each([0.001, 0.5])("rejects sub-second Upstash TTL without writing: %s", async ttl => {
    const set = vi.spyOn(kv, "set").mockResolvedValue([undefined, undefined])
    try {
      const response = await handle({ key: "short", operation: "set", ttl, value: "x" }, [{ driver: "upstash", name: "default" }])
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: { message: "Upstash TTL must be at least 1 second." } })
      expect(set).not.toHaveBeenCalled()
    }
    finally { set.mockRestore() }
  })

  it("rounds fractional Upstash TTL before storage and reports the effective seconds", async () => {
    const set = vi.spyOn(kv, "set").mockResolvedValue([undefined, undefined])
    try {
      const response = await handle({ key: "rounded", operation: "set", ttl: 1.5, value: "x" }, [{ driver: "upstash", name: "default" }])
      expect(set).toHaveBeenCalledWith("rounded", "x", { ttl: "2s" })
      expect(await response.json()).toMatchObject({ ttl: 2, notice: expect.stringContaining("2 seconds") })
    }
    finally { set.mockRestore() }
  })

  it("refuses to write or delete the keys that ViteHub owns, and still reads them", async () => {
    await kv.set("vitehub:state", "x")
    for (const key of ["vitehub:state", "VITEHUB:state", "vitehub/state", ":vitehub::state"]) {
      await expect(run({ key, operation: "set", value: "y" })).resolves.toMatchObject({ body: { error: { code: "KV_RESERVED_KEY" } }, status: 403 })
      await expect(run({ key, operation: "delete" })).resolves.toMatchObject({ body: { error: { code: "KV_RESERVED_KEY" } }, status: 403 })
    }
    await expect(run({ key: "vitehub:state", operation: "get" })).resolves.toMatchObject({ body: { found: true, value: "x" }, status: 200 })
    await expect(run({ key: "vitehubby", operation: "set", value: "ok" })).resolves.toMatchObject({ status: 200 })
    expect((await kv.get("vitehub:state"))[1]).toBe("x")
  })

  it("reports when a key expires, or null when it does not", async () => {
    await run({ key: "ephemeral", operation: "set", value: "x" })
    expect((await run({ key: "ephemeral", operation: "get" })).body).toMatchObject({ expiresAt: null, found: true })
    await run({ key: "timed", operation: "set", ttl: 3600, value: "x" })
    const body = (await run({ key: "timed", operation: "get" })).body
    expect(Date.parse(String(body.expiresAt)) - Date.now()).toBeGreaterThan(3_500_000)
    expect((await run({ key: "absent", operation: "get" })).body).not.toHaveProperty("expiresAt")
  })

  it("clamps Cloudflare TTL before calling storage", async () => {
    const set = vi.spyOn(kv, "set").mockResolvedValue([undefined, undefined])
    try {
      const response = await handle({ key: "clamped", operation: "set", ttl: 1.5, value: "x" }, [{ driver: "cloudflare", name: "default" }])
      expect(response.status).toBe(200)
      expect(set).toHaveBeenCalledWith("clamped", "x", { ttl: "60s" })
      expect(await response.json()).toMatchObject({ ttl: 60, notice: expect.stringContaining("60 seconds") })
    }
    finally {
      set.mockRestore()
    }
  })

  it("keeps named stores apart", async () => {
    await run({ key: "report", operation: "set", store: "archive", value: "q2" })
    expect((await run({ key: "report", operation: "get", store: "archive" })).body).toMatchObject({ found: true, value: "q2" })
    expect((await run({ key: "report", operation: "has" })).body).toMatchObject({ exists: false, store: "default" })
    expect((await run({ operation: "list", store: "archive" })).body).toMatchObject({ keys: ["report"], store: "archive" })
  })

  it("rejects unknown stores, bad bodies, and expired cursors", async () => {
    expect(await run({ key: "a", operation: "get", store: "missing" })).toEqual({
      body: { error: { code: "KV_STORE_NOT_FOUND", message: "KV store \"missing\" was not found. Stores: default, archive, cache." } },
      status: 404,
    })
    expect((await run({ operation: "clear" })).body).toMatchObject({ error: { code: "WHOCALLS_UNKNOWN_OPERATION" } })
    expect(await run({ operation: "get" })).toMatchObject({ body: { error: { code: "WHOCALLS_INVALID_INPUT" } }, status: 400 })
    expect((await run({ key: "a", operation: "set" })).status).toBe(400)
    expect((await run({ key: "a", operation: "set", ttl: 0, value: "x" })).status).toBe(400)
    expect((await run({ limit: 5_000, operation: "list" })).status).toBe(400)
    expect((await run({ cursor: "not-a-cursor", limit: 1, operation: "list" })).body).toMatchObject({ error: { code: "KV_INVALID_CURSOR" } })
  })

  it("reports disabled KV", async () => {
    const response = await handle({ key: "a", operation: "get" }, [])
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: "KV_DISABLED", fix: kvErrorDiagnostics.KV_DISABLED().fix } })
  })

  it("answers only to a call whose access includes the kv section", async () => {
    const call = (sections: "all" | readonly string[]) => registry.call("kv.set", { key: "guarded", value: "x" }, { app: { access: { mode: "app", sections }, user: null }, caller: "http" })
    expect(await call(["blob"])).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    expect(await run({ key: "guarded", operation: "has" })).toMatchObject({ body: { exists: false } })
    expect(await call(["kv"])).toMatchObject({ ok: true, output: { created: true, key: "guarded" } })
    expect(await call("all")).toMatchObject({ ok: true, output: { created: false } })
  })

  it("marks the write and the delete, and lists every command once", () => {
    expect(kvOperations.map(operation => [operation.name, operation.kind])).toEqual([
      ["kv.list", "read"], ["kv.get", "read"], ["kv.has", "read"], ["kv.set", "write"], ["kv.delete", "destructive"],
    ])
  })
})
