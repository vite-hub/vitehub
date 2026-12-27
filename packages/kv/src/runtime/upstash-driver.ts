import { invariant } from "@vite-hub/internal/invariant"
import { normalizeKey } from "unstorage"

import type { ResolvedUpstashKVStoreConfig } from "../types.ts"
import type { KVRuntimeDriver } from "./driver.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { chunks } from "./batch.ts"
import { createPortableRedisKeyLister, escapeRedisGlob, redisDeleteIfEqualsScript, redisExpiry, redisIncrementResult, redisIncrementScript, redisTTLSeconds } from "./redis-shared.ts"

interface UpstashPipeline {
  exec: () => Promise<unknown[]>
  set: (key: string, value: string, options?: { ex?: number; nx?: true }) => UpstashPipeline
}

interface UpstashClient {
  del: (...keys: string[]) => Promise<number>
  eval: (script: string, keys: string[], args: string[]) => Promise<number>
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- This models the caller-typed Upstash read command used by the unstorage adapter.
  getdel: <T = unknown>(key: string) => Promise<T | null>
  mget: (...keys: string[]) => Promise<(string | null)[]>
  pipeline?: () => UpstashPipeline
  pttl: (key: string) => Promise<number>
  scan: (cursor: string, options: { count: number; match: string }) => Promise<[number | string, string[]]>
  set: (key: string, value: string, options?: { ex?: number; nx?: true }) => Promise<"OK" | null>
}

const keyBatchSize = 1000

export default function createUpstashKVDriver(options: ResolvedUpstashKVStoreConfig): KVRuntimeDriver {
  const base = normalizeKey(options.base)
  invariant(base, "resolveUpstashStore() gives an Upstash KV store a non-empty `base`, which keeps clear() inside the store")
  type BaseUpstashDriver = KVRuntimeDriver & { getInstance: () => Promise<UpstashClient> }
  let driverPromise: Promise<BaseUpstashDriver> | undefined
  const getDriver = (): Promise<BaseUpstashDriver> => {
    if (!driverPromise) {
      driverPromise = import("unstorage/drivers/upstash").then(({ default: createDriver }) => {
        // SAFETY: The unstorage Upstash driver exposes getInstance and this adapter installs listKeys before returning.
        return createDriver({ lib: () => import("@upstash/redis"), ...options, base, automaticDeserialization: false }) as BaseUpstashDriver
      }).catch((error: unknown) => {
        driverPromise = undefined
        throw error
      })
    }
    return driverPromise
  }
  const client = async () => await (await getDriver()).getInstance()
  const prefixed = (key: string) => `${base}:${key}`
  const unprefixed = (key: string) => key.startsWith(`${base}:`) ? key.slice(base.length + 1) : key

  const listKeys = createPortableRedisKeyLister("Upstash KV", async (cursor, match, count) => {
    const [next, keys] = await (await client()).scan(cursor, { count, match: `${escapeRedisGlob(base)}:${match}` })
    return [String(next), keys.map(unprefixed)]
  })

  return {
    name: "upstash",
    options: { ...options, base, automaticDeserialization: false },
    async dispose() {
      const driver = await driverPromise?.catch(() => undefined)
      await driver?.dispose?.()
    },
    hasItem: async (key, opts) => await (await getDriver()).hasItem(key, opts),
    getItem: async (key, opts) => await (await getDriver()).getItem(key, opts),
    getKeys: async (prefix, opts) => await (await getDriver()).getKeys(prefix, opts),
    removeItem: async (key, opts) => await (await getDriver()).removeItem?.(key, opts),
    removeItems: async (keys) => {
      const target = await client()
      for (const batch of chunks(keys, keyBatchSize)) await target.del(...batch.map(prefixed))
    },
    setItem: async (key, value, setOptions?: { ttl?: unknown }) => {
      const ttl = setOptions?.ttl
      if (ttl !== undefined && ttl !== null && ttl !== 0 && typeof ttl !== "number") throw kvErrorDiagnostics.KV_INVALID_TTL()
      await (await client()).set(prefixed(key), value, typeof ttl === "number" && ttl !== 0 ? { ex: redisTTLSeconds(ttl) } : undefined)
    },
    setItems: async (items, setOptions?: { ttl?: unknown }) => {
      const prepared = items.map((item) => {
        const itemTtl = item.options && "ttl" in item.options ? item.options.ttl : undefined
        const ttl = itemTtl ?? setOptions?.ttl
        if (ttl !== undefined && ttl !== null && ttl !== 0 && typeof ttl !== "number") throw kvErrorDiagnostics.KV_INVALID_TTL()
        const opts = typeof ttl === "number" && ttl !== 0 ? { ex: redisTTLSeconds(ttl) } : undefined
        return { key: prefixed(item.key), value: item.value, opts }
      })
      const target = await client()
      if (typeof target.pipeline === "function") {
        for (const batch of chunks(prepared, keyBatchSize)) {
          const pipe = target.pipeline()
          for (const item of batch) pipe.set(item.key, item.value, item.opts)
          await pipe.exec()
        }
        return
      }
      for (const item of prepared) await target.set(item.key, item.value, item.opts)
    },
    getItems: async (items) => {
      const values: (string | null)[] = []
      for (const batch of chunks(items, keyBatchSize)) values.push(...await (await client()).mget(...batch.map(item => prefixed(item.key))))
      return items.map((item, index) => ({ key: item.key, value: values[index] ?? null }))
    },
    clear: async (prefix) => {
      const keys: string[] = []
      let cursor = "0"
      do {
        const [next, page] = await (await client()).scan(cursor, { count: keyBatchSize, match: `${escapeRedisGlob(prefixed(prefix ?? ""))}*` })
        cursor = String(next)
        keys.push(...page)
      } while (cursor !== "0")
      for (const batch of chunks(keys, keyBatchSize)) await (await client()).del(...batch)
    },
    expiryItem: async key => redisExpiry(await (await client()).pttl(prefixed(key))),
    getAndDeleteItem: async key => (await client()).getdel(prefixed(key)),
    incrementItem: async (key, ttl, by = 1) => redisIncrementResult(await (await client()).eval(redisIncrementScript, [prefixed(key)], [String(by), ttl === undefined ? "" : String(redisTTLSeconds(ttl))])),
    deleteIfEqualsItem: async (key, expected) => Number(await (await client()).eval(redisDeleteIfEqualsScript, [prefixed(key)], [expected])) === 1,
    setIfAbsentItem: async (key, value, ttl) => {
      const setOptions = ttl === undefined ? { nx: true as const } : { ex: redisTTLSeconds(ttl), nx: true as const }
      return await (await client()).set(prefixed(key), value, setOptions) === "OK"
    },
    listKeys,
  }
}
