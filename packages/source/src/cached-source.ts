import { sourceReaderBrand } from "./core/reader-brand.ts"

import type { CacheOptions } from "ocache"

interface KeyedSourceReader {
  get(key: never): Promise<unknown>
}

type ValidCachedGet<TReader extends KeyedSourceReader> =
  (<T>() => T extends TReader["get"] ? 1 : 2) extends
  (<T>() => T extends (key: Parameters<TReader["get"]>[0]) => ReturnType<TReader["get"]> ? 1 : 2)
    ? unknown
    : never

export type SourceReaderCacheOptions<TKey, TValue> =
  & Omit<CacheOptions<TValue, [key: TKey]>, "name">
  & { name: string }

function isSerializedSuccess(value: unknown): value is [null, unknown] {
  return Array.isArray(value) && value.length === 2 && value[0] === null
}

function isFailedResult(value: unknown): value is [object, undefined] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "object" && value[0] !== null && value[1] === undefined
}

/**
 * Cache `get(key)` in the Nitro `cache` storage. A `[error, undefined]` result is returned and not cached. Other
 * reader operations pass through unchanged.
 */
export function cachedSource<const TReader extends KeyedSourceReader>(
  reader: TReader & ValidCachedGet<TReader>,
  options: SourceReaderCacheOptions<Parameters<TReader["get"]>[0], Awaited<ReturnType<TReader["get"]>>>,
): TReader {
  type Key = Parameters<TReader["get"]>[0]
  type Value = Awaited<ReturnType<TReader["get"]>>
  let cachedGet: Promise<(key: Key) => Promise<Value>> | undefined
  const failures = new WeakMap<object, Value>()

  // SAFETY: The key and value types come from this reader's get method.
  const get = reader.get as (key: Key) => Promise<Value>

  const resultReader = sourceReaderBrand in reader

  async function readCached(key: Key) {
    cachedGet ??= import("nitro/cache").then(({ defineCachedFunction }) => defineCachedFunction(
      async (value: Key): Promise<Value> => {
        const result = await get.call(reader, value)
        if (isFailedResult(result)) {
          failures.set(result[0], result)
          throw result[0]
        }
        return result
      },
      {
        swr: false,
        ...options,
      },
    )).catch((error: unknown) => {
      cachedGet = undefined
      throw error
    })
    const cached = await cachedGet
    try {
      const hit = await cached(key)
      return resultReader && isSerializedSuccess(hit) ? [undefined, hit[1]] : hit
    }
    catch (error) {
      const failure = typeof error === "object" && error !== null ? failures.get(error) : undefined
      if (failure) return failure
      throw error
    }
  }

  // SAFETY: Object.create(reader) returns an object that inherits TReader's full public contract.
  const facade = Object.create(reader) as TReader
  return new Proxy(facade, {
    get(_target, property) {
      if (property === "get") return readCached
      const value: unknown = Reflect.get(reader, property, reader)
      return typeof value === "function" ? value.bind(reader) : value
    },
    set(_target, property, value: unknown) {
      return Reflect.set(reader, property, value, reader)
    },
    ownKeys() {
      return Reflect.ownKeys(reader)
    },
    getOwnPropertyDescriptor(_target, property) {
      const descriptor = Reflect.getOwnPropertyDescriptor(reader, property)
      return descriptor ? { ...descriptor, configurable: true } : undefined
    },
  })
}
