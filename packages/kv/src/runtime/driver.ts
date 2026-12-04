import type { Driver, TransactionOptions } from "unstorage"

import type { KVAtomicOperation, KVDriver, KVDriverAtomicOperations, KVPageOptions, KVListPage, ResolvedKVModuleOptions, ResolvedKVStoreConfig } from "../types.ts"
import type { KVDatabases } from "./database.ts"
import { resolveRuntimeKVOptions } from "./upstash.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { getItemsOneByOne, setItemsOneByOne } from "./batch.ts"

export type KVRuntimeDriver = Driver & Record<string, unknown> & {
  validateBatch?: (items: Parameters<NonNullable<Driver["setItems"]>>[0], removals: string[], options?: TransactionOptions) => void | Promise<void>
  /** Deletes the key when it holds the serialized `expected` value. Resolves `true` when this call deleted it. */
  deleteIfEqualsItem?: (key: string, expected: string) => Promise<boolean>
  getAndDeleteItem?: (key: string) => Promise<string | null>
  incrementItem?: (key: string, ttl: number) => Promise<number>
  listKeys: (options: KVPageOptions) => Promise<KVListPage>
  /** Writes the serialized value only when the key is missing. Resolves `true` when this call wrote it. */
  setIfAbsentItem?: (key: string, value: string, ttl?: number) => Promise<boolean>
}

const atomicDriverMethods = {
  deleteIfEquals: "deleteIfEqualsItem",
  getAndDelete: "getAndDeleteItem",
  increment: "incrementItem",
  setIfAbsent: "setIfAbsentItem",
} as const satisfies Record<KVAtomicOperation, keyof KVRuntimeDriver>

const driverAtomicOperations: { [Driver in KVDriver]: Record<KVDriverAtomicOperations[Driver], true> } = {
  "cloudflare": {},
  "database": { deleteIfEquals: true, getAndDelete: true, increment: true, setIfAbsent: true },
  "deno-kv": { setIfAbsent: true },
  "fs-lite": { deleteIfEquals: true, getAndDelete: true, increment: true, setIfAbsent: true },
  "redis": { deleteIfEquals: true, getAndDelete: true, increment: true, setIfAbsent: true },
  "upstash": { deleteIfEquals: true, getAndDelete: true, increment: true, setIfAbsent: true },
}

const otherOptionalDriverMethods: Partial<Record<KVDriver, readonly string[]>> = {
  "cloudflare": ["validateBatch"],
  "fs-lite": ["getItemRaw", "getMeta", "setItemRaw"],
}

const lazyOptionalDriverMethods = Object.fromEntries(Object.entries(driverAtomicOperations).map(([driver, operations]) => [
  driver,
  new Set<PropertyKey>([
    // SAFETY: The keys of each entry are atomic operations, as the type of `driverAtomicOperations` says.
    ...Object.keys(operations).map(operation => atomicDriverMethods[operation as KVAtomicOperation]),
    ...otherOptionalDriverMethods[driver as KVDriver] ?? [],
  ]),
])) as Record<KVDriver, Set<PropertyKey>>

/** Loads the databases of the app for the `database` driver. The generated KV config provides it when a store needs it. */
export type KVDatabasesLoader = () => Promise<KVDatabases>

async function createDatabaseDriver(store: Extract<ResolvedKVStoreConfig, { driver: "database" }>, loadDatabases: KVDatabasesLoader | undefined): Promise<KVRuntimeDriver> {
  const { default: factory, kvSqlClientFromDatabase } = await import("./database.ts")
  return factory(store, async () => {
    const entry = loadDatabases ? (await loadDatabases())[store.database] : undefined
    if (!entry) throw kvErrorDiagnostics.KV_DATABASE_UNAVAILABLE({ database: store.database, problem: "missing" })
    return kvSqlClientFromDatabase(entry.db, store.database)
  })
}

async function createRuntimeDriver(store: ResolvedKVStoreConfig, loadDatabases: KVDatabasesLoader | undefined): Promise<KVRuntimeDriver> {
  switch (store.driver) {
    case "cloudflare": {
      const { localBase } = store
      if (localBase) {
        const { default: factory } = await import("./cloudflare-kv-local.ts")
        return factory({ ...store, localBase })
      }
      const { default: factory } = await import("./cloudflare-kv.ts")
      // SAFETY: The discriminated configuration is resolved and the adapter installs every KVRuntimeDriver member.
      return factory(store as unknown as Record<string, unknown>) as KVRuntimeDriver
    }
    case "database": return createDatabaseDriver(store, loadDatabases)
    case "deno-kv": {
      const { default: factory } = await import("./deno-kv.ts")
      return factory(store)
    }
    case "fs-lite": {
      const { default: factory } = await import("./fs-lite.ts")
      return factory(store)
    }
    case "redis": {
      const { default: factory } = await import("@vite-hub/kv/runtime/redis-driver")
      return factory(store)
    }
    case "upstash": {
      const { default: factory } = await import("@vite-hub/kv/runtime/upstash-driver")
      return factory(store)
    }
  }
}

export function createLazyKVRuntimeDriver(config: ResolvedKVModuleOptions, loadDatabases?: KVDatabasesLoader): KVRuntimeDriver {
  let driverPromise: Promise<KVRuntimeDriver> | undefined
  let disposed = false

  function resolve(): Promise<KVRuntimeDriver> {
    if (disposed) return Promise.reject(new Error("KV storage has been disposed."))
    if (driverPromise) return driverPromise
    const pending = (async () => {
      const runtime = resolveRuntimeKVOptions(config)
      if (!runtime) throw kvErrorDiagnostics.KV_DISABLED()
      return createRuntimeDriver(runtime.store, loadDatabases)
    })()
    driverPromise = pending
    void pending.catch(() => {
      if (driverPromise === pending) driverPromise = undefined
    })
    return pending
  }

  const optionalMethods = lazyOptionalDriverMethods[config.store.driver]
  const driver: KVRuntimeDriver = {
    name: `lazy:${config.store.driver}`,
    options: config.store,
    clear: async (base, options) => (await resolve()).clear?.(base, options),
    getItem: async (key, options) => (await resolve()).getItem(key, options),
    getItems: async (items, options) => {
      const resolved = await resolve()
      return (resolved.getItems ?? getItemsOneByOne(resolved))(items, options)
    },
    getKeys: async (base, options) => (await resolve()).getKeys(base, options),
    hasItem: async (key, options) => (await resolve()).hasItem(key, options),
    listKeys: async options => (await resolve()).listKeys(options),
    removeItem: async (key, options) => (await resolve()).removeItem?.(key, options),
    setItem: async (key, value, options) => (await resolve()).setItem?.(key, value, options),
    setItems: async (items, options) => {
      const resolved = await resolve()
      return (resolved.setItems ?? setItemsOneByOne(resolved))(items, options)
    },
    dispose: async () => {
      disposed = true
      if (driverPromise) await (await driverPromise).dispose?.()
    },
    getItemRaw: optionalMethods.has("getItemRaw") ? async (key, options) => (await resolve()).getItemRaw?.(key, options) : undefined,
    getMeta: optionalMethods.has("getMeta") ? async (key, options) => (await resolve()).getMeta?.(key, options) ?? null : undefined,
    setItemRaw: optionalMethods.has("setItemRaw") ? async (key, value, options) => (await resolve()).setItemRaw?.(key, value, options) : undefined,
    validateBatch: optionalMethods.has("validateBatch") ? async (items, removals, options) => (await resolve()).validateBatch!(items, removals, options) : undefined,
    deleteIfEqualsItem: optionalMethods.has("deleteIfEqualsItem") ? async (key, expected) => (await resolve()).deleteIfEqualsItem!(key, expected) : undefined,
    getAndDeleteItem: optionalMethods.has("getAndDeleteItem") ? async key => (await resolve()).getAndDeleteItem!(key) : undefined,
    incrementItem: optionalMethods.has("incrementItem") ? async (key, ttl) => (await resolve()).incrementItem!(key, ttl) : undefined,
    setIfAbsentItem: optionalMethods.has("setIfAbsentItem") ? async (key, value, ttl) => (await resolve()).setIfAbsentItem!(key, value, ttl) : undefined,
  }
  return driver
}
