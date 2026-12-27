import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { invariant } from "@vite-hub/internal/invariant"
import type { StorageValue } from "unstorage"
import type { KVPageOptions, ResolvedDenoKVStoreConfig } from "../types.ts"
import type { KVRuntimeDriver } from "./driver.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { chunks, kvBatchConcurrency } from "./batch.ts"
import { createCursorHistory, recordCursor } from "./cursor-history.ts"
import { ttlMilliseconds } from "./ttl.ts"

type DenoKVKey = [unknown, ...unknown[]]
type ViteHubDenoKVKey = [string]

interface DenoKVEntry<T = unknown> {
  key: DenoKVKey
  value: T | null
  versionstamp: string | null
}

interface DenoKVAtomicOperation {
  check: (...checks: Array<{ key: DenoKVKey; versionstamp: string | null }>) => DenoKVAtomicOperation
  commit: () => Promise<{ ok: boolean }>
  delete: (key: DenoKVKey) => DenoKVAtomicOperation
  set: (key: DenoKVKey, value: unknown, options?: { expireIn: number }) => DenoKVAtomicOperation
}

interface DenoKV {
  atomic?: () => DenoKVAtomicOperation
  close?: () => void
  delete: (key: DenoKVKey) => Promise<void>
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- This models Deno KV's caller-typed get contract.
  get: <T = unknown>(key: DenoKVKey) => Promise<DenoKVEntry<T>>
  getMany?: (keys: readonly DenoKVKey[]) => Promise<DenoKVEntry<StorageValue>[]>
  list: (selector: DenoKVSelector, options?: { cursor?: string; limit?: number }) => AsyncIterable<DenoKVEntry<unknown>> & { cursor?: string }
  set: <T = unknown>(key: DenoKVKey, value: T, options?: { expireIn: number }) => Promise<unknown>
}

const denoGetManyBatchSize = 10
const denoAtomicBatchSize = 100

type DenoKVSelector = { prefix: [] } | { prefix: [], start: ViteHubDenoKVKey }

const MAX_DENO_KEY_BYTES = 2_048

interface DenoRuntime {
  openKv?: (path?: string) => Promise<DenoKV>
}

function getDenoRuntime(): DenoRuntime | undefined {
  // SAFETY: The optional global is checked for openKv before invocation.
  return (globalThis as typeof globalThis & { Deno?: DenoRuntime }).Deno
}

function toDenoKey(key: string): ViteHubDenoKVKey {
  return [key]
}

function fromDenoKey(key: DenoKVKey): string | undefined {
  return key.length === 1 && typeof key[0] === "string" ? key[0] : undefined
}

function canMatchStoredKey(prefix: string): boolean {
  const nulBytes = prefix.split("\0").length - 1
  return 2 + new TextEncoder().encode(prefix).length + nulBytes <= MAX_DENO_KEY_BYTES
}

function sortsAfterPrefix(key: DenoKVKey, prefix: string): boolean {
  const [part] = key
  if (typeof part !== "string") return !(part instanceof Uint8Array)
  if (part.startsWith(prefix)) return false
  const prefixCodePoints = prefix[Symbol.iterator]()
  for (const character of part) {
    const prefixCharacter = prefixCodePoints.next().value
    if (prefixCharacter === undefined || character !== prefixCharacter) return (character.codePointAt(0) ?? 0) > (prefixCharacter?.codePointAt(0) ?? -1)
  }
  return false
}

function toDenoExpireIn(ttl: unknown): { expireIn: number } | undefined {
  const expireIn = ttlMilliseconds(ttl)
  return expireIn === undefined ? undefined : { expireIn }
}

export default function createDenoKVDriver(options: ResolvedDenoKVStoreConfig = { driver: "deno-kv" }): KVRuntimeDriver {
  let kvPromise: Promise<DenoKV> | undefined
  let disposed = false
  let disposal: Promise<void> | undefined
  const cursorNamespace = `deno-kv:${options.path ?? "default"}`
  const cursorHistories = createCursorHistory(cursorNamespace)

  function open(): Promise<DenoKV> {
    if (disposed) return Promise.reject(new Error("KV storage has been disposed."))
    if (kvPromise) return kvPromise
    const pending = (async () => {
      const openKv = getDenoRuntime()?.openKv
      if (!openKv) {
        throw kvErrorDiagnostics.KV_DENO_KV_UNAVAILABLE()
      }
      return openKv(options.path)
    })()
    kvPromise = pending
    void pending.catch(() => {
      if (kvPromise === pending) kvPromise = undefined
    })
    return pending
  }

  async function matchingKeys(base = "") {
    const kv = await open()
    const keys: DenoKVKey[] = []

    if (!canMatchStoredKey(base)) return keys

    for await (const entry of kv.list(base ? { prefix: [], start: [base] } : { prefix: [] })) {
      if (sortsAfterPrefix(entry.key, base)) break
      const key = fromDenoKey(entry.key)
      if (key?.startsWith(base)) keys.push(entry.key)
    }

    return keys
  }

  return {
    name: "deno-kv",
    options,
    async clear(base = "") {
      const kv = await open()
      await mapWithLimit(await matchingKeys(base), kvBatchConcurrency, key => kv.delete(key))
    },
    dispose() {
      return disposal ??= (async () => {
        disposed = true
        cursorHistories.clear()
        try {
          if (kvPromise) {
            const kv = await kvPromise
            kv.close?.()
            kvPromise = undefined
          }
        }
        finally {
          cursorHistories.clear()
        }
      })()
    },
    async getItem(key) {
      const entry = await (await open()).get(toDenoKey(key))
      return entry.versionstamp === null ? null : entry.value
    },
    async getItems(items) {
      const kv = await open()
      const getMany = kv.getMany
      if (typeof getMany !== "function") {
        return mapWithLimit(items, kvBatchConcurrency, async (item) => {
          const entry = await kv.get<StorageValue>(toDenoKey(item.key))
          return { key: item.key, value: entry.versionstamp === null ? null : entry.value }
        })
      }
      const batches = await mapWithLimit(chunks(items, denoGetManyBatchSize), kvBatchConcurrency, async (batch) => {
        const entries = await getMany.call(kv, batch.map(item => toDenoKey(item.key)))
        return batch.map((item, index) => {
          const entry = entries[index]
          return { key: item.key, value: !entry || entry.versionstamp === null ? null : entry.value }
        })
      })
      return batches.flat()
    },
    async getKeys(base = "") {
      return (await matchingKeys(base)).flatMap(key => fromDenoKey(key) ?? []).sort()
    },
    async listKeys({ cursor, limit, prefix = "" }: KVPageOptions) {
      invariant(!disposed, "a KV store is open while the app runs, because Nitro disposes it only when it closes")
      const continuation = cursor ? cursorHistories.take(cursor) : { providerCursor: undefined, history: new Set<string>(), namespace: cursorNamespace }
      try {
        const cursors = continuation.history
        const keys: string[] = []
        if (!canMatchStoredKey(prefix)) {
          cursorHistories.complete(cursor)
          return { keys }
        }
        const selector: DenoKVSelector = prefix && !continuation.providerCursor ? { prefix: [], start: [prefix] } : { prefix: [] }
        const iterator = (await open()).list(selector, { cursor: continuation.providerCursor, limit })
        let pastPrefix = false
        for await (const entry of iterator) {
          if (sortsAfterPrefix(entry.key, prefix)) {
            pastPrefix = true
            break
          }
          const key = fromDenoKey(entry.key)
          if (key?.startsWith(prefix)) keys.push(key)
        }
        if (pastPrefix || !iterator.cursor) {
          cursorHistories.complete(cursor)
          return { keys }
        }
        invariant(!disposed, "a KV store is open while the app runs, because Nitro disposes it only when it closes")
        if (cursors.has(iterator.cursor)) {
          throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "Deno KV list returned a repeated pagination cursor." })
        }
        if (!recordCursor(cursors, iterator.cursor)) {
          throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "Deno KV returned a pagination cursor longer than 8 KiB." })
        }
        const nextCursor = cursorHistories.store(iterator.cursor, cursors)
        cursorHistories.complete(cursor)
        return { keys, cursor: nextCursor }
      } catch (error) {
        if (cursor && !disposed) cursorHistories.restore(cursor, continuation)
        throw error
      }
    },
    async hasItem(key) {
      return (await (await open()).get(toDenoKey(key))).versionstamp !== null
    },
    async removeItem(key) {
      await (await open()).delete(toDenoKey(key))
    },
    async removeItems(keys) {
      const kv = await open()
      if (typeof kv.atomic !== "function") {
        await mapWithLimit(keys, kvBatchConcurrency, key => kv.delete(toDenoKey(key)))
        return
      }
      for (const batch of chunks(keys, denoAtomicBatchSize)) {
        const op = kv.atomic()
        for (const key of batch) op.delete(toDenoKey(key))
        const result = await op.commit()
        if (!result.ok) throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "Deno KV atomic delete batch failed." })
      }
    },
    async deleteIfEqualsItem(key, expected) {
      const kv = await open()
      const denoKey = toDenoKey(key)
      while (true) {
        const entry = await kv.get(denoKey)
        if (entry.versionstamp === null || entry.value !== expected) return false
        if ((await kv.atomic!().check(entry).delete(denoKey).commit()).ok) return true
      }
    },
    async getAndDeleteItem(key) {
      const kv = await open()
      const denoKey = toDenoKey(key)
      while (true) {
        const entry = await kv.get<string>(denoKey)
        if (entry.versionstamp === null) return null
        if ((await kv.atomic!().check(entry).delete(denoKey).commit()).ok) return entry.value
      }
    },
    async setIfAbsentItem(key, value, ttl) {
      const denoKey = toDenoKey(key)
      const result = await (await open()).atomic!()
        .check({ key: denoKey, versionstamp: null })
        .set(denoKey, value, toDenoExpireIn(ttl))
        .commit()
      return result.ok
    },
    async setItem(key, value, writeOptions) {
      await (await open()).set(toDenoKey(key), value, toDenoExpireIn(writeOptions?.ttl))
    },
    async setItems(items, commonOptions) {
      const kv = await open()
      if (typeof kv.atomic !== "function") {
        await mapWithLimit(items, kvBatchConcurrency, async (item) => {
          const itemTtl = item.options && "ttl" in item.options ? item.options.ttl : undefined
          await kv.set(toDenoKey(item.key), item.value, toDenoExpireIn(itemTtl ?? commonOptions?.ttl))
        })
        return
      }
      const batches: (typeof items[number])[][] = []
      let bytes = 0
      for (const item of items) {
        const size = MAX_DENO_KEY_BYTES + 128 + 2 * String(item.value).length
        const batch = batches.at(-1)
        if (!batch || batch.length >= denoAtomicBatchSize || bytes + size > 800 * 1024) {
          batches.push([item])
          bytes = size
        }
        else {
          batch.push(item)
          bytes += size
        }
      }
      for (const batch of batches) {
        const op = kv.atomic()
        for (const item of batch) {
          const itemTtl = item.options && "ttl" in item.options ? item.options.ttl : undefined
          op.set(toDenoKey(item.key), item.value, toDenoExpireIn(itemTtl ?? commonOptions?.ttl))
        }
        const result = await op.commit()
        if (!result.ok) throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "Deno KV atomic write batch failed." })
      }
    },
  }
}
