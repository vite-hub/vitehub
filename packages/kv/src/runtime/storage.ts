import "../virtual-module.d.ts"

import { readEnv } from "@vite-hub/internal/env"
import { invariant } from "@vite-hub/internal/invariant"
import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { fsLiteCapabilities } from "../capabilities.ts"
import { normalizeKVOptions } from "../store-options.ts"
import { kvDriverCapabilities } from "../driver-capabilities.ts"
import { kvClearOptionsError, kvExpiryOf, kvIncrementOptions, kvInvalidKeyError, kvKeyLimitCodes, kvListLimitInvalid, kvListPage, kvReadValue, kvReadValues, kvResult, kvSetCodes, kvWriteOptions, listKVKeys } from "../errors.ts"
import type { Result } from "@vite-hub/runtime"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import type { KVCapabilities } from "../capabilities.ts"
import type { KVDriver, KVErrorCode, KVGetOptions, KVOperation, KVStorage, KVStoreName, KVStoreOptions, KVWriteOptions, ReadonlyKVStorage, ResolvedKVModuleOptions } from "../types.ts"
import { createHostedKVStorage, resolveHostedKVStore, type RuntimeStorage } from "./hosted-storage.ts"
import type { KVDatabasesLoader } from "./driver.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { kvStoreWithMode } from "../store-mode.ts"
import { createKVLock } from "./lock.ts"

const storagePromises = new Map<string, Promise<RuntimeStorage>>()
let lastHostedConfig: HostedConfig | undefined
let disposal: Promise<void> | undefined

/** Releases every cached store. Call from the application's shutdown hook after stopping new work. */
export function disposeKVStores(): Promise<void> {
  if (disposal) return disposal
  const stores = [...storagePromises.values()]
  storagePromises.clear()
  const pending = Promise.allSettled(stores.map(async (promise) => {
    const storage = await promise.catch(() => undefined)
    await storage?.dispose()
  })).then((results) => {
    const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : [])
    if (failures.length) throw new AggregateError(failures, "Failed to dispose KV stores.")
  }).finally(() => { disposal = undefined })
  disposal = pending
  return pending
}

function inferHosting(env: Record<string, string | undefined>) {
  if (getActiveCloudflareEnv()) {
    return "cloudflare"
  }

  const explicit = readEnv(env, "VITEHUB_HOST")
  if (explicit) {
    return explicit
  }

  // SAFETY: This assertion only reads the optional Deno.openKv marker.
  if (typeof (globalThis as { Deno?: { openKv?: unknown } }).Deno?.openKv === "function") {
    return "deno"
  }

  return readEnv(env, "KV_REST_API_URL") ? "vercel" : undefined
}

function shouldFallbackHostedConfigImport(error: unknown) {
  // SAFETY: Node import errors expose an optional string code; unknown errors safely yield undefined.
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === "MODULE_NOT_FOUND"
    || code === "ERR_MODULE_NOT_FOUND"
    || code === "ERR_PACKAGE_IMPORT_NOT_DEFINED"
    || code === "ERR_UNSUPPORTED_ESM_URL_SCHEME"
}

interface HostedConfig {
  kv: false | ResolvedKVModuleOptions | undefined
  loadDatabases?: KVDatabasesLoader
}

function envHostedConfig(): HostedConfig {
  const env = typeof process !== "undefined" ? process.env : {}
  return { kv: normalizeKVOptions(undefined, { env, hosting: inferHosting(env) }) || false }
}

async function importHostedConfig(): Promise<HostedConfig> {
  try {
    // SAFETY: ViteHub generates this private module from validated KV configuration.
    const module = await import("#vitehub/kv/config") as HostedConfig
    const loadDatabases = "loadDatabases" in module ? module.loadDatabases : undefined
    return { kv: module.kv, ...(loadDatabases ? { loadDatabases } : {}) }
  }
  catch (error) {
    if (!shouldFallbackHostedConfigImport(error)) {
      throw error
    }
    return envHostedConfig()
  }
}

async function resolveHostedConfig(): Promise<HostedConfig> {
  lastHostedConfig = await importHostedConfig()
  return lastHostedConfig
}

function hostedCapabilities(name: string): KVCapabilities {
  if (getViteHubTestMode()) return fsLiteCapabilities
  return kvDriverCapabilities(resolveHostedKVStore((lastHostedConfig ?? envHostedConfig()).kv, name).driver)
}

async function resolveStorage(name = "default") {
  const test = getViteHubTestMode()
  if (test) {
    resolveHostedKVStore((await resolveHostedConfig()).kv, name)
    return await test.backend(`kv:${name}`, async () => createHostedKVStorage({
      store: { base: await test.directory(`kv-${name}`), driver: "fs-lite" },
    }, "default"), storage => storage.dispose())
  }
  if (disposal) await disposal
  const existing = storagePromises.get(name)
  if (existing) return existing
  const promise = resolveHostedConfig().then(config => createHostedKVStorage(config.kv, name, config.loadDatabases))
  storagePromises.set(name, promise)
  void promise.catch(() => {
    if (storagePromises.get(name) === promise) storagePromises.delete(name)
  })
  return promise
}

/**
 * The configured driver that a store uses in this server process. App tests return `fs-lite`.
 * An unknown store throws. Reading the driver does not open a connection to the store.
 */
export async function getKVStoreDriver(name: KVStoreName = "default"): Promise<KVDriver> {
  const config = await resolveHostedConfig()
  const store = resolveHostedKVStore(config.kv, name)
  if (getViteHubTestMode()) return "fs-lite"
  return store.driver
}

/** Where a KV handle reads the capabilities and the storage of a store. */
export interface KVHandleSource {
  capabilities: (name: string) => KVCapabilities
  storage: (name: string) => Promise<RuntimeStorage>
}

/** The KV handle of the store `name`: every method returns `[error, data]` and `capabilities` is the flags of its driver. */
export function createKVHandle(name: string, source: KVHandleSource): KVStorage {
  async function run<TResult, TCode extends KVErrorCode = never>(
    operation: KVOperation,
    task: (storage: RuntimeStorage) => Promise<TResult>,
    codes: readonly TCode[] = [],
  ): Promise<Result<TResult, TCode | "KV_OPERATION_FAILED">> {
    const storage = await source.storage(name)
    return kvResult(operation, name, () => task(storage), codes)
  }

  async function keyed<TResult, TCode extends KVErrorCode = never>(
    operation: KVOperation,
    keys: unknown,
    task: (storage: RuntimeStorage) => Promise<TResult>,
    codes: readonly TCode[] = [],
  ): Promise<Result<TResult, TCode | "KV_INVALID_KEY" | "KV_OPERATION_FAILED">> {
    const error = kvInvalidKeyError(keys)
    if (error) return [error, undefined]
    return run(operation, task, codes)
  }

  async function atomic<TResult, TCode extends KVErrorCode = never>(
    operation: Extract<KVOperation, keyof KVCapabilities>,
    key: unknown,
    task: (storage: RuntimeStorage) => Promise<TResult>,
    codes: readonly TCode[] = [],
  ): Promise<Result<TResult, TCode | "KV_INVALID_KEY" | "KV_OPERATION_FAILED" | "KV_OPERATION_UNSUPPORTED">> {
    const error = kvInvalidKeyError([key])
    if (error) return [error, undefined]
    const storage = await source.storage(name)
    const capabilities = source.capabilities(name)
    if (!capabilities[operation]) return [unsupportedOperation("KV", capabilities, operation), undefined]
    return kvResult(operation, name, () => task(storage), codes)
  }

  function driverMethod<TMethod>(method: TMethod | undefined, operation: keyof KVCapabilities): TMethod {
    invariant(method, `the driver of every store whose capabilities have ${operation} implements it`)
    return method
  }

  async function metadataUnsupported(options: KVWriteOptions | undefined) {
    if (options?.metadata === undefined) return
    await source.storage(name).catch(() => undefined)
    const capabilities = source.capabilities(name)
    if (!capabilities.metadata) return unsupportedOperation("KV", capabilities, "metadata")
  }

  async function get(key: string, options?: KVGetOptions) {
    return keyed("get", [key], storage => kvReadValue(storage, key, options), [...kvKeyLimitCodes, "KV_INVALID_VALUE"])
  }

  async function getMany(keys: readonly string[], options?: KVGetOptions) {
    return keyed("getMany", keys, storage => kvReadValues(storage, keys, options), [...kvKeyLimitCodes, "KV_INVALID_VALUE"])
  }

  async function getAndDelete(key: string, options?: { type?: "text" }) {
    return atomic("getAndDelete", key, async storage => driverMethod(storage.getAndDeleteItem, "getAndDelete")(key, options))
  }

  const handle: KVStorage = {
    get capabilities() {
      return source.capabilities(name)
    },
    async clear(options) {
      const error = kvClearOptionsError(options)
      if (error) return [error, undefined]
      return run("clear", async storage => storage.clear(options?.prefix))
    },
    async delete(key) { return keyed("delete", [key], async storage => storage.removeItem(key), kvKeyLimitCodes) },
    async deleteIfEquals(key, expected) {
      return atomic("deleteIfEquals", key, async storage => driverMethod(storage.deleteIfEqualsItem, "deleteIfEquals")(key, expected), ["KV_INVALID_VALUE"])
    },
    // SAFETY: get() returns the schema output or the read type that its options select, which the overloads of KVStorage["get"] state.
    get: get as KVStorage["get"],
    // SAFETY: getAndDelete() returns the text for `type: "text"` and the stored value otherwise, as the overloads state.
    getAndDelete: getAndDelete as KVStorage["getAndDelete"],
    // SAFETY: getMany() reads each key as get() does, so its result follows the overloads of KVStorage["getMany"].
    getMany: getMany as KVStorage["getMany"],
    async has(key) { return keyed("has", [key], storage => storage.hasItem(key), kvKeyLimitCodes) },
    async increment(key, options) {
      return atomic("increment", key, async (storage) => {
        const { by, ttl } = kvIncrementOptions(options)
        return driverMethod(storage.incrementItem, "increment")(key, ttl, by)
      }, ["KV_INVALID_OPTION", "KV_INVALID_TTL"])
    },
    lock(key, options) { return createKVLock(name, () => source.capabilities(name), () => source.storage(name), key, options) },
    async list(options = {}) {
      if (kvListLimitInvalid(options)) return [kvErrorDiagnostics.KV_INVALID_LIMIT(), undefined]
      return run("list", storage => kvListPage(storage, options), ["KV_INVALID_CURSOR"])
    },
    async set(key, value, options) {
      const unsupported = await metadataUnsupported(options)
      if (unsupported) return [unsupported, undefined]
      return keyed("set", [key], async (storage) => {
        const write = kvWriteOptions("set", options)
        return storage.setItem(key, value, Object.keys(write).length === 0 ? undefined : write)
      }, kvSetCodes)
    },
    async setMany(entries, options) {
      const unsupported = await metadataUnsupported(options)
      if (unsupported) return [unsupported, undefined]
      return keyed("setMany", Array.isArray(entries) ? entries.map(entry => Reflect.get(Object(entry), "key")) : entries, async (storage) => {
        const write = kvWriteOptions("setMany", options)
        return storage.setMany(entries, Object.keys(write).length === 0 ? undefined : write)
      }, kvSetCodes)
    },
    async setIfAbsent(key, value, options) {
      return atomic("setIfAbsent", key, async storage => driverMethod(storage.setIfAbsentItem, "setIfAbsent")(key, value, kvWriteOptions("setIfAbsent", options).ttl), ["KV_INVALID_OPTION", "KV_INVALID_TTL", "KV_INVALID_VALUE"])
    },
    async ttl(key) {
      const error = kvInvalidKeyError([key])
      if (error) return [error, undefined]
      const storage = await source.storage(name)
      const capabilities = source.capabilities(name)
      if (!capabilities.readExpiry) return [unsupportedOperation("KV", capabilities, "readExpiry"), undefined]
      return kvResult("ttl", name, () => kvExpiryOf(driverMethod(storage.expiryItem, "readExpiry"), key), kvKeyLimitCodes)
    },
    store: selectStore,
  }

  function selectStore(storeName: KVStoreName, options?: { mode?: "write" }): KVStorage
  function selectStore(storeName: KVStoreName, options: { mode: "read" }): ReadonlyKVStorage
  function selectStore(storeName: KVStoreName, options?: KVStoreOptions): KVStorage | ReadonlyKVStorage
  function selectStore(storeName: KVStoreName, options?: KVStoreOptions): KVStorage | ReadonlyKVStorage {
    return kvStoreWithMode(createKVHandle(storeName, source), options)
  }

  return handle
}

void resolveHostedConfig().catch(() => undefined)

const hostedSource: KVHandleSource = { capabilities: hostedCapabilities, storage: resolveStorage }

export const kv: KVStorage = createKVHandle("default", hostedSource)
