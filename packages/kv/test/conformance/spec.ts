import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"
import { kvDriverCapabilities } from "../../src/driver-capabilities.ts"
import { createKVHandle } from "../../src/runtime/storage.ts"

import type { KVCapabilities } from "../../src/capabilities.ts"
import type { RuntimeStorage } from "../../src/runtime/hosted-storage.ts"
import type { KVDriver, KVStorage } from "../../src/types.ts"

export interface KVConformanceHost {
  driver: KVDriver
  capabilities: KVCapabilities
  open: (name: "one" | "two") => Promise<RuntimeStorage>
  expiry?: number
  skip?: string
  teardown?: () => Promise<void>
}

const TEST_TIMEOUT = 30_000

export function defineKVConformance(host: KVConformanceHost): void {
  describe.skipIf(host.skip)(`kv conformance: ${host.driver}${host.skip ? ` (${host.skip})` : ""}`, { timeout: TEST_TIMEOUT }, () => {
    const storages = new Map<string, RuntimeStorage>()
    const source = {
      capabilities: () => kvDriverCapabilities(host.driver),
      async storage(name: string) {
        const storage = storages.get(name)
        if (!storage) throw new Error(`The conformance host has no store ${name}.`)
        return storage
      },
    }
    const kv: KVStorage = createKVHandle("one", source)
    const { capabilities } = host

    beforeAll(async () => {
      storages.set("one", await host.open("one"))
      storages.set("two", await host.open("two"))
    }, TEST_TIMEOUT)
    afterAll(async () => {
      for (const storage of storages.values()) await storage.dispose()
      await host.teardown?.()
    }, TEST_TIMEOUT)
    beforeEach(async () => {
      for (const name of storages.keys()) await kv.store(name).clear()
    })

    it("reports the capabilities of the driver", () => {
      expect(kv.capabilities).toBe(capabilities)
      expect(kv.store("two", { mode: "read" }).capabilities).toBe(capabilities)
    })

    defineCapabilityConformance({
      capabilities,
      operations: {
        deleteIfEquals: () => kv.deleteIfEquals("flag:delete-if-equals", "a"),
        getAndDelete: () => kv.getAndDelete("flag:get-and-delete"),
        increment: () => kv.increment("flag:increment", { ttl: "1m" }),
        lock: () => kv.lock("flag:lock", { ttl: "1m" }).run(() => "done"),
        metadata: () => kv.set("flag:metadata", "a", { metadata: { n: 1 } }),
        readExpiry: () => kv.ttl("flag:read-expiry"),
        setIfAbsent: () => kv.setIfAbsent("flag:set-if-absent", "a"),
      },
      primitive: "KV",
    })

    it("writes, reads, checks, and deletes text, JSON, and numbers", async () => {
      const values = { "round:json": { count: 2, tags: ["a", "b"] }, "round:number": 42, "round:text": "hello" }
      for (const [key, value] of Object.entries(values)) expect(await kv.set(key, value)).toEqual([undefined, undefined])
      for (const [key, value] of Object.entries(values)) {
        expect(await kv.get(key)).toEqual([undefined, value])
        expect(await kv.has(key)).toEqual([undefined, true])
      }
      expect(await kv.delete("round:text")).toEqual([undefined, undefined])
      expect(await kv.get("round:text")).toEqual([undefined, null])
      expect(await kv.has("round:text")).toEqual([undefined, false])
    })

    it("reads many keys in order, with null for a missing key", async () => {
      expect(await kv.setMany<unknown>([{ key: "many:a", value: "one" }, { key: "many:b", value: { b: true } }])).toEqual([undefined, undefined])
      expect(await kv.getMany(["many:b", "many:missing", "many:a"])).toEqual([undefined, [{ b: true }, null, "one"]])
    })

    it("lists a prefix page by page until the cursor ends, with no key twice, also when a page is empty", async () => {
      const keys = Array.from({ length: 7 }, (_, index) => `page:${index}`)
      await kv.setMany(keys.map(key => ({ key, value: key })))
      await kv.set("other:0", "x")
      const seen: string[] = []
      let cursor: string | undefined
      for (let page = 0; page < 10_000; page++) {
        const [error, result] = await kv.list({ cursor, limit: 3, prefix: "page:" })
        expect(error).toBeUndefined()
        expect(result?.items.length).toBeLessThanOrEqual(3)
        seen.push(...result?.items.map(item => item.key) ?? [])
        cursor = result?.cursor ?? undefined
        if (!cursor) break
      }
      expect(cursor).toBeUndefined()
      expect(seen.sort()).toEqual(keys)
    })

    it("clears only the keys of a prefix", async () => {
      await kv.setMany([{ key: "clear:a", value: 1 }, { key: "keep:a", value: 2 }])
      expect(await kv.clear({ prefix: "clear:" })).toEqual([undefined, undefined])
      expect(await kv.getMany(["clear:a", "keep:a"])).toEqual([undefined, [null, 2]])
    })

    it("keeps the keys of two stores apart", async () => {
      await kv.set("shared", "one")
      expect(await kv.store("two").get("shared")).toEqual([undefined, null])
      await kv.store("two").set("shared", "two")
      expect(await kv.get("shared")).toEqual([undefined, "one"])
    })

    it("returns KV_INVALID_KEY for an empty key", async () => {
      const [error] = await kv.get("")
      expect(error?.code).toBe("KV_INVALID_KEY")
    })

    it("returns KV_KEY_TOO_LONG for a key above 512 UTF-8 bytes", async () => {
      const key = "k".repeat(513)
      const [setError] = await kv.set(key, "value")
      expect(setError?.code).toBe("KV_KEY_TOO_LONG")
      const [getError] = await kv.get(key)
      expect(getError?.code).toBe("KV_KEY_TOO_LONG")
    })

    it.runIf(host.expiry !== undefined)("expires a key after its ttl", async () => {
      const ttl = host.expiry ?? 1
      await kv.set("ttl:short", "a", { ttl: `${ttl}s` })
      await kv.set("ttl:long", "b", { ttl: "1h" })
      expect(await kv.get("ttl:short")).toEqual([undefined, "a"])
      await new Promise(resolve => setTimeout(resolve, ttl * 1000 + 1500))
      expect(await kv.get("ttl:short")).toEqual([undefined, null])
      expect(await kv.get("ttl:long")).toEqual([undefined, "b"])
    })

    it("lists a page of items and follows the cursor to null", async () => {
      await kv.setMany(Array.from({ length: 5 }, (_, index) => ({ key: `items:${index}`, value: index })))
      const [error, first] = await kv.list({ limit: 2, prefix: "items:" })
      expect(error).toBeUndefined()
      expect(first?.items).toHaveLength(2)
      expect(first?.items.every(item => item.value === undefined)).toBe(true)
      const [, all] = await kv.list({ prefix: "items:" })
      expect(all?.items.map(item => item.key).sort()).toEqual(["items:0", "items:1", "items:2", "items:3", "items:4"])
      expect(all?.cursor).toBeNull()
    })

    it("lists the values with list({ values })", async () => {
      await kv.setMany([{ key: "vals:a", value: "one" }, { key: "vals:b", value: "two" }])
      const [error, page] = await kv.list({ prefix: "vals:", values: true })
      expect(error).toBeUndefined()
      expect(Object.fromEntries(page?.items.map(item => [item.key, item.value]) ?? [])).toEqual({ "vals:a": "one", "vals:b": "two" })
    })

    it.runIf(capabilities.metadata)("keeps metadata next to a value and drops it on a write without metadata", async () => {
      expect(await kv.set("meta:a", "x", { metadata: { owner: "ada", n: 1 } })).toEqual([undefined, undefined])
      expect(await kv.get("meta:a")).toEqual([undefined, "x"])
      const [, page] = await kv.list({ prefix: "meta:" })
      expect(page?.items).toMatchObject([{ key: "meta:a", metadata: { owner: "ada", n: 1 } }])
      await kv.set("meta:a", "y")
      const [, after] = await kv.list({ prefix: "meta:" })
      expect(after?.items[0]?.metadata).toBeUndefined()
    })

    it.runIf(!capabilities.metadata)("returns KV_OPERATION_UNSUPPORTED for metadata", async () => {
      const [error] = await kv.set("meta:a", "x", { metadata: { owner: "ada" } })
      expect(error?.code).toBe("KV_OPERATION_UNSUPPORTED")
    })

    it.runIf(capabilities.readExpiry)("reads when a key expires with ttl()", async () => {
      await kv.set("exp:soon", "a", { ttl: "1h" })
      await kv.set("exp:never", "b")
      const [error, soon] = await kv.ttl("exp:soon")
      expect(error).toBeUndefined()
      const remaining = (soon?.expiresAt?.getTime() ?? 0) - Date.now()
      expect(remaining).toBeGreaterThan(3_500_000)
      expect(remaining).toBeLessThanOrEqual(3_600_000 + 1000)
      expect(await kv.ttl("exp:never")).toEqual([undefined, { expiresAt: null }])
      expect(await kv.ttl("exp:missing")).toEqual([undefined, null])
    })

    it.runIf(!capabilities.readExpiry)("returns KV_OPERATION_UNSUPPORTED for ttl()", async () => {
      expect((await kv.ttl("exp:soon"))[0]?.code).toBe("KV_OPERATION_UNSUPPORTED")
    })

    it.runIf(capabilities.readExpiry)("sets an expiry with expiresAt", async () => {
      const at = new Date(Date.now() + 2 * 3_600_000)
      await kv.set("exp:at", "a", { expiresAt: at })
      const [, expiry] = await kv.ttl("exp:at")
      expect(Math.abs((expiry?.expiresAt?.getTime() ?? 0) - at.getTime())).toBeLessThan(2000)
    })

    it("refuses a number ttl", async () => {
      const [error] = await kv.set("ttl:number", "a", { ttl: 60 as never })
      expect(error?.code).toBe("KV_INVALID_TTL")
    })

    it("checks a value with a schema", async () => {
      await kv.set("schema:a", { theme: "dark" })
      const theme = { "~standard": { validate: (value: unknown) => typeof value === "object" && value !== null && "theme" in value && typeof value.theme === "string" ? { value: { theme: value.theme } } : { issues: [{ message: "no theme" }] } } }
      expect(await kv.get("schema:a", { schema: theme })).toEqual([undefined, { theme: "dark" }])
      expect(await kv.get("schema:missing", { schema: theme })).toEqual([undefined, null])
      await kv.set("schema:b", 5)
      const [error] = await kv.get("schema:b", { schema: theme })
      expect(error?.code).toBe("KV_INVALID_VALUE")
      expect((await kv.getMany(["schema:a", "schema:b"], { schema: theme }))[0]?.code).toBe("KV_INVALID_VALUE")
    })

    it("tells a stored null from a missing key", async () => {
      const text = { "~standard": { validate: (value: unknown) => typeof value === "string" ? { value } : { issues: [{ message: "no text" }] } } }
      await kv.set("null:a", null)
      expect((await kv.get("null:a", { schema: text }))[0]?.code).toBe("KV_INVALID_VALUE")
      expect(await kv.get("null:missing", { schema: text })).toEqual([undefined, null])
      const [, page] = await kv.list({ prefix: "null:", values: true })
      expect(page?.items).toEqual([{ key: "null:a", value: null }])
    })

    it.runIf(capabilities.setIfAbsent)("gives setIfAbsent() to one of many racing calls", async () => {
      const results = await Promise.all(Array.from({ length: 10 }, (_, index) => kv.setIfAbsent("race:claim", `runner-${index}`)))
      expect(results.map(([error]) => error)).toEqual(results.map(() => undefined))
      const winner = results.findIndex(([, claimed]) => claimed)
      expect(results.filter(([, claimed]) => claimed)).toHaveLength(1)
      expect(await kv.get("race:claim")).toEqual([undefined, `runner-${winner}`])
    })

    it.runIf(capabilities.increment)("counts 50 concurrent increments", async () => {
      const results = await Promise.all(Array.from({ length: 50 }, () => kv.increment("count:hits", { ttl: "1m" })))
      expect(results.map(([error]) => error)).toEqual(results.map(() => undefined))
      expect(results.map(([, count]) => count).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(Array.from({ length: 50 }, (_, index) => index + 1))
    })

    it.runIf(capabilities.increment)("adds the step in by, also a negative one, and keeps a counter without ttl", async () => {
      expect(await kv.increment("count:by")).toEqual([undefined, 1])
      expect(await kv.increment("count:by", { by: 5 })).toEqual([undefined, 6])
      expect(await kv.increment("count:by", { by: -2 })).toEqual([undefined, 4])
      expect(await kv.increment("count:by", { by: -10 })).toEqual([undefined, -6])
      expect(await kv.get("count:by")).toEqual([undefined, -6])
      const [stepError] = await kv.increment("count:by", { by: 1.5 })
      expect(stepError?.code).toBe("KV_INVALID_OPTION")
      const [optionError] = await kv.increment("count:by", { ttl: "1m", extra: true } as never)
      expect(optionError?.code).toBe("KV_INVALID_OPTION")
    })

    it.runIf(capabilities.increment)("refuses the number that the old increment took", async () => {
      const [error] = await kv.increment("count:old", 60 as never)
      expect(error?.code).toBe("KV_INVALID_OPTION")
    })

    it.runIf(capabilities.lock)("waits for a held lock and returns acquired false after the wait", async () => {
      const [, held] = await kv.lock("lock:wait", { ttl: "1m" }).acquire()
      expect(held?.acquired).toBe(true)
      const started = Date.now()
      expect(await kv.lock("lock:wait", { ttl: "1m", wait: "300ms" }).run(() => "late")).toEqual([undefined, { acquired: false }])
      expect(Date.now() - started).toBeGreaterThanOrEqual(250)
      const pending = kv.lock("lock:wait", { ttl: "1m", wait: "5s" }).run(() => "after release")
      setTimeout(() => { if (held?.acquired) void held.release() }, 150)
      expect(await pending).toEqual([undefined, { acquired: true, value: "after release" }])
      const [error] = await kv.lock("lock:wait", { ttl: "1m", wait: 5 as never }).run(() => "x")
      expect(error?.code).toBe("KV_INVALID_WAIT")
    })

    it.runIf(capabilities.getAndDelete)("reads and deletes a key once", async () => {
      await kv.set("once:token", { id: 1 })
      expect(await kv.getAndDelete("once:token")).toEqual([undefined, { id: 1 }])
      expect(await kv.getAndDelete("once:token")).toEqual([undefined, null])
    })

    it.runIf(capabilities.deleteIfEquals)("deletes a key only when its value is equal", async () => {
      await kv.set("owner:job", "runner-a")
      expect(await kv.deleteIfEquals("owner:job", "runner-b")).toEqual([undefined, false])
      expect(await kv.deleteIfEquals("owner:job", "runner-a")).toEqual([undefined, true])
      expect(await kv.has("owner:job")).toEqual([undefined, false])
    })

    it.runIf(capabilities.lock)("lets one runner hold a lock at a time", async () => {
      const [error, held] = await kv.lock("lock:report", { ttl: "1m" }).acquire()
      expect(error).toBeUndefined()
      expect(held?.acquired).toBe(true)
      expect(await kv.lock("lock:report", { ttl: "1m" }).run(() => "second")).toEqual([undefined, { acquired: false }])
      if (held?.acquired) expect(await held.release()).toEqual([undefined, true])
      expect(await kv.lock("lock:report", { ttl: "1m" }).run(() => "third")).toEqual([undefined, { acquired: true, value: "third" }])
    })
  })
}
