import { destr } from "destr"
import { normalizeKey } from "unstorage"

import type { KVPageOptions, KVDriverPage, ResolvedKVModuleOptions, ResolvedKVStoreConfig } from "../types.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { assertKVKeyLength, assertKVTextValue } from "../errors.ts"
import { createLazyKVRuntimeDriver, type KVDatabasesLoader } from "./driver.ts"
import { normalizeKVListPrefix } from "./list-prefix.ts"
import { createKVStorage } from "./create-storage.ts"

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

function assertHostedConfig(config: false | ResolvedKVModuleOptions | undefined): ResolvedKVModuleOptions {
  if (!config) throw kvErrorDiagnostics.KV_DISABLED()
  return config
}

function deserializeValue(value: unknown) {
  if (typeof value !== "string") return value
  return destr(value)
}

function isPrimitive(value: unknown) {
  return value === null || (typeof value !== "object" && typeof value !== "function")
}

function serializeValue(value: unknown, operation: "deleteIfEquals" | "setIfAbsent" = "setIfAbsent"): string {
  if (value === undefined) throw kvErrorDiagnostics.KV_INVALID_VALUE({ operation, problem: "missing" })
  if (isPrimitive(value)) return String(value)
  if (Array.isArray(value)) return serializeJSONValue(value, operation)
  if (value && typeof value === "object") {
    const prototype: unknown = Object.getPrototypeOf(value)
    if (prototype === null || prototype === Object.prototype) return serializeJSONValue(value, operation)
    const toJSON: unknown = "toJSON" in value ? value.toJSON : undefined
    if (typeof toJSON === "function") return serializeValue(toJSON.call(value), operation)
  }
  throw kvErrorDiagnostics.KV_INVALID_VALUE({ operation, problem: "unserializable" })
}

function serializeJSONValue(value: unknown, operation: "deleteIfEquals" | "setIfAbsent"): string {
  try {
    const serialized = JSON.stringify(value)
    if (serialized !== undefined) return serialized
  } catch {
    throw kvErrorDiagnostics.KV_INVALID_VALUE({ operation, problem: "unserializable" })
  }
  throw kvErrorDiagnostics.KV_INVALID_VALUE({ operation, problem: "unserializable" })
}

/** The line that `vite dev` prints when a store uses real data. Only `vite dev` resolves a store with `remote: true`. */
export function kvRemoteNotice(name: string, store: ResolvedKVStoreConfig): string | undefined {
  if (store.driver === "upstash" && store.remote) {
    return `[vitehub] KV store "${name}" is remote: \`vite dev\` uses the real Upstash database. Writes change real data.`
  }
  if (store.driver === "cloudflare" && store.remote) {
    const namespace = store.namespaceId ? ` ${store.namespaceId}` : ""
    return `[vitehub] KV store "${name}" is remote: \`vite dev\` uses the real Cloudflare KV namespace${namespace} through the \`${store.binding}\` binding. Writes change real data.`
  }
}

export function resolveHostedKVStore(config: false | ResolvedKVModuleOptions | undefined, name = "default"): ResolvedKVStoreConfig {
  const resolved = assertHostedConfig(config)
  const stores = resolved.stores || { default: resolved.store }
  const store = Object.hasOwn(stores, name) ? stores[name] : undefined
  if (!store) throw kvErrorDiagnostics.KV_STORE_NOT_FOUND({ store: name })
  return store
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
      const text = serializeValue(value)
      assertKVTextValue(text, "setIfAbsent")
      return setIfAbsentItem(normalized, text, ttl)
    }),
    deleteIfEqualsItem: deleteIfEqualsItem && (async (key, expected) => {
      const normalized = normalizeKey(key)
      assertKVKeyLength(normalized)
      return deleteIfEqualsItem(normalized, serializeValue(expected, "deleteIfEquals"))
    }),
  }
}
