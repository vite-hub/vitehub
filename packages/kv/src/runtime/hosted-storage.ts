import { destr } from "destr"
import { normalizeKey } from "unstorage"

import type { KVPageOptions, KVDriverPage, ResolvedKVModuleOptions } from "../types.ts"
import { assertKVKeyLength, assertKVTextValue } from "../errors.ts"
import { createLazyKVRuntimeDriver, type KVDatabasesLoader } from "./driver.ts"
import { normalizeKVListPrefix } from "./list-prefix.ts"
import { createKVStorage, serializeKVValue } from "./create-storage.ts"
import { kvRemoteNotice, resolveHostedKVStore } from "./resolve-store.ts"

export { kvRemoteNotice, resolveHostedKVStore } from "./resolve-store.ts"

export interface RuntimeStorage {
  dispose(): Promise<void>
  clear(base?: string, options?: unknown): Promise<void>
  deleteIfEqualsItem?<T = unknown>(key: string, expected: T): Promise<boolean>
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- This mirrors unstorage's caller-typed read contract.
  getItem<T = unknown>(key: string, options?: unknown): Promise<T | null>
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- This mirrors the KV caller-typed read contract.
  getAndDeleteItem?<T = unknown>(key: string, options?: { type?: "text" }): Promise<T | null>
  expiryItem?(key: string): Promise<number | null | undefined>
  getKeys(base?: string, options?: unknown): Promise<string[]>
  getListedValues(keys: readonly string[]): Promise<unknown[]>
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- This mirrors the KV caller-typed read contract.
  getMany<T = unknown>(keys: readonly string[], options?: unknown): Promise<(T | null)[]>
  incrementItem?(key: string, ttl: number | undefined, by?: number): Promise<number>
  listKeys(options: KVPageOptions): Promise<KVDriverPage>
  hasItem(key: string, options?: unknown): Promise<boolean>
  removeItem(key: string, options?: unknown): Promise<void>
  setItem<T = unknown>(key: string, value: T, options?: unknown): Promise<void>
  setMany(entries: readonly { key: string, value: unknown }[], options?: unknown): Promise<void>
  setIfAbsentItem?<T = unknown>(key: string, value: T, ttl?: number): Promise<boolean>
}

function deserializeValue(value: unknown) {
  if (typeof value !== "string") return value
  return destr(value)
}

/** Creates storage with the build-selected driver; connection credentials are resolved at runtime. */
export function createHostedKVStorage(config: false | ResolvedKVModuleOptions | undefined, name = "default", loadDatabases?: KVDatabasesLoader): RuntimeStorage {
  const store = resolveHostedKVStore(config, name)
  const notice = kvRemoteNotice(name, store)
  if (notice) console.warn(notice)
  const driver = createLazyKVRuntimeDriver({ store, stores: { default: store, [name]: store } }, loadDatabases)
  const base = createKVStorage(driver)
  const { expiryItem, getAndDeleteItem, incrementItem, setIfAbsentItem, deleteIfEqualsItem } = driver
  return {
    ...base,
    // SAFETY: The KV runtime decodes each stored value into the caller's type, as it does for getItem().
    getMany: base.getMany as RuntimeStorage["getMany"],
    listKeys: options => driver.listKeys({ ...options, prefix: normalizeKVListPrefix(options.prefix) }),
    // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- This implements RuntimeStorage's caller-typed atomic read contract.
    getAndDeleteItem: getAndDeleteItem && (async <T = unknown>(key: string, options?: { type?: "text" }): Promise<T | null> => {
      const normalized = normalizeKey(key)
      assertKVKeyLength(normalized)
      const value = await getAndDeleteItem(normalized)
      // SAFETY: kv.getAndDelete() types a `type: "text"` read as string; otherwise destr mirrors the caller-typed storage.getItem read.
      return (options?.type === "text" ? value : deserializeValue(value)) as T | null
    }),
    expiryItem: expiryItem && (async (key) => {
      const normalized = normalizeKey(key)
      assertKVKeyLength(normalized)
      return expiryItem(normalized)
    }),
    incrementItem: incrementItem && (async (key, ttl, by) => {
      const normalized = normalizeKey(key)
      assertKVKeyLength(normalized)
      return incrementItem(normalized, ttl, by)
    }),
    setIfAbsentItem: setIfAbsentItem && (async (key, value, ttl) => {
      const normalized = normalizeKey(key)
      assertKVKeyLength(normalized)
      const text = serializeKVValue(value, "setIfAbsent")
      assertKVTextValue(text, "setIfAbsent")
      return setIfAbsentItem(normalized, text, ttl)
    }),
    deleteIfEqualsItem: deleteIfEqualsItem && (async (key, expected) => {
      const normalized = normalizeKey(key)
      assertKVKeyLength(normalized)
      return deleteIfEqualsItem(normalized, serializeKVValue(expected, "deleteIfEquals"))
    }),
  }
}
