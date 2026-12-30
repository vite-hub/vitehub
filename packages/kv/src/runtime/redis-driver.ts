import { invariant } from "@vite-hub/internal/invariant"
import type { Redis } from "ioredis"
import { normalizeKey } from "unstorage"

import type { ResolvedRedisKVStoreConfig } from "../types.ts"
import type { KVRuntimeDriver } from "./driver.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { chunks } from "./batch.ts"
import { createPortableRedisKeyLister, escapeRedisGlob, redisDeleteIfEqualsScript, redisExpiry, redisIncrementResult, redisIncrementScript, redisTTLSeconds } from "./redis-shared.ts"
import { requireTtlMilliseconds } from "./ttl.ts"

/** The URL of a store: `env:<NAME>` reads the variable now, so a build never holds the URL of its server. */
export function resolveRedisUrl(url: string, env: Record<string, string | undefined> = globalThis.process?.env ?? {}): string {
  if (!url.startsWith("env:")) return url
  const name = url.slice(4)
  const value = env[name]?.trim()
  if (!value) throw kvErrorDiagnostics.KV_MISSING_ENV({ driver: "redis", names: `\`${name}\`` })
  return value
}

function writeTTL(options: { ttl?: unknown } | undefined): number | undefined {
  const ttl = options?.ttl
  if (ttl === undefined || ttl === null || ttl === 0) return
  return requireTtlMilliseconds(ttl)
}

const mgetBatchSize = 1000

/**
 * KV over a Redis server through TCP, with `ioredis`. Each atomic operation is one command or one script. This module
 * loads only for a Redis store, so other stores do not load `ioredis`.
 */
export default function createRedisKVDriver(options: ResolvedRedisKVStoreConfig): KVRuntimeDriver {
  const base = normalizeKey(options.base)
  invariant(base, "resolveRedisStore() gives a Redis KV store a non-empty `base`, which keeps clear() inside the store")
  const url = resolveRedisUrl(options.url)
  let clientPromise: Promise<Redis> | undefined
  let activeClient: Redis | undefined
  let connectionError: NodeJS.ErrnoException | undefined
  const getClient = (): Promise<Redis> => {
    if (activeClient) return Promise.resolve(activeClient)
    if (!clientPromise) {
      clientPromise = import("ioredis").then(({ Redis: RedisClient }) => {
        const created = new RedisClient(url, { autoResendUnfulfilledCommands: false, lazyConnect: true, maxRetriesPerRequest: 3 })
        created.on("error", (error: NodeJS.ErrnoException) => { connectionError = error })
        created.on("ready", () => { connectionError = undefined })
        activeClient = created
        return created
      }, (error: unknown) => {
        clientPromise = undefined
        throw error
      })
    }
    return clientPromise
  }
  /** Runs a command. When ioredis gives up on the connection, the error names the server and why it did not answer. */
  const runOnce = async <T>(command: (client: Redis) => Promise<T>): Promise<T> => {
    const client = await getClient()
    try {
      return await command(client)
    }
    catch (error) {
      if (!connectionError || !(error instanceof Error) || error.name !== "MaxRetriesPerRequestError") throw error
      const { host, path, port } = client.options
      throw kvErrorDiagnostics.KV_REDIS_UNREACHABLE({ cause: connectionError, reason: connectionError.message || connectionError.code || "no answer", server: path ?? `${host}:${port}` })
    }
  }
  const run = async <T>(command: (client: Redis) => Promise<T>): Promise<T> => {
    try {
      return await runOnce(command)
    }
    catch (error) {
      if (!(error instanceof Error) || error.name !== "AbortError") throw error
      return runOnce(command)
    }
  }
  const prefixed = (key: string) => `${base}:${key}`
  const unprefixed = (key: string) => key.startsWith(`${base}:`) ? key.slice(base.length + 1) : key
  const pattern = (match: string) => `${escapeRedisGlob(base)}:${match}`

  async function scanAll(prefix: string | undefined): Promise<string[]> {
    const keys: string[] = []
    let cursor = "0"
    do {
      const [next, page] = await run(client => client.scan(cursor, "MATCH", pattern(`${escapeRedisGlob(prefix ?? "")}*`), "COUNT", 1000))
      cursor = next
      for (const key of page) keys.push(key)
    } while (cursor !== "0")
    return keys
  }

  const listKeys = createPortableRedisKeyLister("Redis KV", async (cursor, match, count) => {
    const [next, keys] = await run(client => client.scan(cursor, "MATCH", pattern(match), "COUNT", count))
    return [next, keys.map(unprefixed)]
  })

  return {
    name: "vitehub-kv-redis",
    options,
    hasItem: async key => await run(client => client.exists(prefixed(key))) > 0,
    getItem: async key => await run(client => client.get(prefixed(key))),
    async getItems(items) {
      const values: (string | null)[] = []
      for (const batch of chunks(items, mgetBatchSize)) values.push(...await run(client => client.mget(...batch.map(item => prefixed(item.key)))))
      return items.map((item, index) => ({ key: item.key, value: values[index] ?? null }))
    },
    async setItem(key, value, setOptions?: { ttl?: unknown }) {
      const ttl = writeTTL(setOptions)
      await run(client => ttl === undefined ? client.set(prefixed(key), value) : client.set(prefixed(key), value, "PX", ttl))
    },
    async setItems(items, setOptions?: { ttl?: unknown }) {
      await run(async (client) => {
        const pipeline = client.pipeline()
        for (const item of items) {
          const ttl = writeTTL({ ...setOptions, ...item.options })
          if (ttl === undefined) pipeline.set(prefixed(item.key), item.value)
          else pipeline.set(prefixed(item.key), item.value, "PX", ttl)
        }
        for (const [error] of await pipeline.exec() ?? []) {
          if (error) throw error
        }
      })
    },
    async removeItem(key) {
      await run(client => client.unlink(prefixed(key)))
    },
    async removeItems(keys) {
      for (const batch of chunks(keys, mgetBatchSize)) {
        await run(client => client.unlink(...batch.map(prefixed)))
      }
    },
    getKeys: async base => (await scanAll(base)).map(unprefixed),
    async clear(base) {
      const keys = await scanAll(base)
      if (!keys.length) return
      for (let offset = 0; offset < keys.length; offset += 1000) {
        await run(client => client.unlink(...keys.slice(offset, offset + 1000)))
      }
    },
    async setIfAbsentItem(key, value, ttl) {
      const result = await runOnce(client => ttl === undefined
        ? client.set(prefixed(key), value, "NX")
        : client.set(prefixed(key), value, "PX", requireTtlMilliseconds(ttl), "NX"))
      return result === "OK"
    },
    expiryItem: async key => redisExpiry(await run(client => client.pttl(prefixed(key)))),
    getAndDeleteItem: async key => await runOnce(client => client.getdel(prefixed(key))),
    incrementItem: async (key, ttl, by = 1) => redisIncrementResult(await runOnce(client => client.eval(redisIncrementScript, 1, prefixed(key), String(by), ttl === undefined ? "" : String(redisTTLSeconds(ttl))))),
    deleteIfEqualsItem: async (key, expected) => Number(await runOnce(client => client.eval(redisDeleteIfEqualsScript, 1, prefixed(key), expected))) === 1,
    listKeys,
    async dispose() {
      if (activeClient) {
        activeClient.disconnect()
        return
      }
      if (clientPromise) (await clientPromise.catch(() => undefined))?.disconnect()
    },
  }
}
