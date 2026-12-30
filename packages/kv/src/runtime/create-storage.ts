import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { createStorage, normalizeKey } from "unstorage"
import type { Driver, StorageValue, TransactionOptions } from "unstorage"

import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { assertKVKeyLength, assertKVTextValue, isDriverKeyLengthChecked, kvBytesAbove, kvMaxKeyBytes, markStorageSupportsRawText } from "../errors.ts"
import { kvBatchConcurrency, setItemsOneByOne } from "./batch.ts"
import { normalizeKVListPrefix } from "./list-prefix.ts"

/** The batch methods behind `kv.getMany()` and `kv.setMany()`. */
export interface KVBatchStorage {
  /** One value or `null` per key, in the order of `keys`. */
  getMany(keys: readonly string[], options?: TransactionOptions): Promise<unknown[]>
  /** Reads a driver's own list results, including keys written before the key limit. */
  getListedValues(keys: readonly string[]): Promise<unknown[]>
  /** Removes keys in batches when the underlying driver supports batch deletion. */
  removeItems?(keys: readonly string[], options?: TransactionOptions): Promise<void>
  setMany(entries: readonly { key: string, value: StorageValue | undefined }[], options?: TransactionOptions): Promise<void>
}

function isRawType(type: unknown): boolean {
  return type === "bytes" || type === "blob" || type === "stream"
}

const clearConcurrency = 100

function hasPlainPrototype(value: object): boolean {
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || Object.getPrototypeOf(prototype) === null
}

/**
 * The text that KV stores for `value`, the same text on every driver. Objects without a class, such as the
 * null-prototype objects of h3 `readBody()` and `getQuery()`, become JSON. Throws `KV_INVALID_VALUE` for another value.
 */
export function serializeKVValue(value: unknown, operation: "deleteIfEquals" | "set" | "setIfAbsent" | "setMany"): string {
  if (value === undefined) throw kvErrorDiagnostics.KV_INVALID_VALUE({ operation, problem: "missing" })
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return String(value)
  if (typeof value === "object" && (Array.isArray(value) || hasPlainPrototype(value))) {
    try {
      const serialized = JSON.stringify(value)
      if (serialized !== undefined) return serialized
    }
    catch (cause) {
      throw kvErrorDiagnostics.KV_INVALID_VALUE({ operation, problem: "unserializable", cause })
    }
  }
  else if (typeof value === "object" && "toJSON" in value && typeof value.toJSON === "function") {
    let json: unknown
    try {
      json = value.toJSON()
    }
    catch (cause) {
      throw kvErrorDiagnostics.KV_INVALID_VALUE({ operation, problem: "unserializable", cause })
    }
    return serializeKVValue(json, operation)
  }
  throw kvErrorDiagnostics.KV_INVALID_VALUE({ operation, problem: "unserializable" })
}

/** Gives `clear(prefix)` the text-prefix meaning of `list({ prefix })`, and adds the batch methods. */
export function createKVStorage(driver: Driver & {
  removeItems?: (keys: readonly string[], options?: TransactionOptions) => Promise<void>
  validateBatch?: (items: Parameters<NonNullable<Driver["setItems"]>>[0], removals: string[], options?: TransactionOptions) => void | Promise<void>
}) {
  const { getItem, getItemRaw, getItems, getMeta, hasItem, removeItem, removeItems, setItem, setItemRaw, setItems } = driver
  const rawDriver = { ...driver }
  let listedStorage: ReturnType<typeof createStorage> | undefined
  const getListedStorage = () => (listedStorage ??= createStorage({ driver: rawDriver }))
  const guardKey = <TArgs extends unknown[], TResult>(fn: (key: string, ...rest: TArgs) => TResult) => (key: string, ...rest: TArgs) => {
    assertKVKeyLength(key)
    return fn.call(driver, key, ...rest)
  }
  const guardItems = <TItem extends { key: string }, TArgs extends unknown[], TResult>(fn: (items: TItem[], ...rest: TArgs) => TResult) => (items: TItem[], ...rest: TArgs) => {
    for (const item of items) assertKVKeyLength(item.key)
    return fn.call(driver, items, ...rest)
  }
  const keyLengthChecked = isDriverKeyLengthChecked(driver)
  if (!keyLengthChecked) {
    driver.getItem = guardKey(getItem)
    if (getItemRaw) driver.getItemRaw = guardKey(getItemRaw)
    if (getItems) driver.getItems = guardItems(getItems)
    if (getMeta) driver.getMeta = guardKey(getMeta)
    driver.hasItem = guardKey(hasItem)
    if (removeItem) driver.removeItem = guardKey(removeItem)
    if (removeItems) {
      driver.removeItems = (keys, options) => {
        for (const key of keys) assertKVKeyLength(key)
        return removeItems.call(driver, keys, options)
      }
    }
    if (setItemRaw) driver.setItemRaw = guardKey(setItemRaw)
    if (setItems) driver.setItems = guardItems(setItems)
  }
  const guardedRemoveItems = driver.removeItems
  if (setItem) {
    driver.setItem = (key, text, options) => {
      if (!keyLengthChecked) assertKVKeyLength(key)
      assertKVTextValue(text, "set")
      return setItem.call(driver, key, text, options)
    }
  }
  const storage = createStorage({ driver })
  const { setItem: setStorageItem } = storage
  storage.setItem = (key: string, value: StorageValue, options?: TransactionOptions) => setStorageItem(key, value === undefined ? value : serializeKVValue(value, "set"), options)
  const writeBatch = setItems
    ? (items: Parameters<NonNullable<Driver["setItems"]>>[0], commonOptions?: TransactionOptions) => setItems.call(driver, items, commonOptions)
    : setItemsOneByOne(driver)
  storage.clear = async (base, options = {}) => {
    const prefix = normalizeKVListPrefix(base)
    if (driver.clear) return driver.clear(prefix, options)
    const keys = (await storage.getKeys("", options)).filter(key => key.startsWith(prefix))
    await mapWithLimit(keys, clearConcurrency, key => {
      const remover = kvBytesAbove(key, kvMaxKeyBytes) === undefined ? storage : getListedStorage()
      return remover.removeItem(key, options)
    })
  }
  async function readMany(reader: typeof storage, keys: readonly string[], options: TransactionOptions = {}): Promise<unknown[]> {
    if (keys.length === 0) return []
    if (!getItems || isRawType(options.type)) return mapWithLimit(keys, kvBatchConcurrency, key => reader.getItem(key, options))
    const entries = await reader.getItems(keys, options)
    if (entries.length !== keys.length) throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "The batch read returned another number of values than keys." })
    return entries.map(entry => entry.value)
  }
  const batch: KVBatchStorage = {
    async getMany(keys, options = {}) {
      if (!Array.isArray(keys)) throw kvErrorDiagnostics.KV_INVALID_BATCH({ operation: "getMany" })
      for (const key of keys) assertKVKeyLength(normalizeKey(key))
      return readMany(storage, keys, options)
    },
    getListedValues: keys => readMany(getListedStorage(), keys),
    ...(guardedRemoveItems ? {
      async removeItems(keys: readonly string[], options: TransactionOptions = {}) {
        if (keys.length === 0) return
        const normalized = keys.map(key => normalizeKey(key))
        await guardedRemoveItems.call(driver, normalized, options)
      },
    } : {}),
    async setMany(entries, options) {
      if (!Array.isArray(entries)) throw kvErrorDiagnostics.KV_INVALID_BATCH({ operation: "setMany" })
      const latest = new Map<string, StorageValue | undefined>()
      for (const { key, value } of entries) {
        const normalized = normalizeKey(key)
        assertKVKeyLength(normalized)
        latest.delete(normalized)
        latest.set(normalized, value)
      }
      const writes: { key: string, value: string }[] = []
      const removals: string[] = []
      for (const [key, value] of latest) {
        if (value === undefined) removals.push(key)
        else writes.push({ key, value: serializeKVValue(value, "setMany") })
      }
      for (const { value } of writes) assertKVTextValue(value, "setMany")
      await driver.validateBatch?.(writes, removals, options)
      if (writes.length > 0) await writeBatch(writes, options)
      if (removals.length > 0) {
        if (removeItems) await removeItems.call(driver, removals, options ?? {})
        else await mapWithLimit(removals, kvBatchConcurrency, async key => removeItem ? removeItem.call(driver, key, options ?? {}) : storage.removeItem(key, options))
      }
    },
  }
  const result = Object.assign(storage, batch)
  markStorageSupportsRawText(result)
  return result
}
