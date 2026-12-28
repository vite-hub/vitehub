import "../virtual-module.d.ts"

import * as generatedConfig from "#vitehub/kv/config"

import { readEnv } from "@vite-hub/internal/env"
import { invariant } from "@vite-hub/internal/invariant"
import { isRecord } from "@vite-hub/internal/object"
import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { fsLiteCapabilities } from "../capabilities.ts"
import { normalizeKVOptions } from "../store-options.ts"
import { kvDriverCapabilities } from "../driver-capabilities.ts"
import { kvClearOptionsError, kvExpiryOf, kvIncrementOptions, kvKeyError, kvInvalidPrefixError, kvKeyLimitCodes, kvListLimitInvalid, kvListPage, kvReadValue, kvReadValues, kvResult, kvSetCodes, kvWriteOptions, type KVDriverWrite } from "../errors.ts"
import type { Result } from "@vite-hub/runtime"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import type { KVCapabilities } from "../capabilities.ts"
import type { KVDriver, KVErrorCode, KVGetOptions, KVOperation, KVStorage, KVStoreName, KVStoreOptions, KVWriteOptions, ReadonlyKVStorage, ResolvedKVModuleOptions } from "../types.ts"
import type { RuntimeStorage } from "./hosted-storage.ts"
import { resolveHostedKVStore } from "./resolve-store.ts"
import type { KVDatabasesLoader } from "./driver.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { kvStoreWithMode } from "../store-mode.ts"
import { createKVLock } from "./lock.ts"

const storagePromises = new Map<string, Promise<RuntimeStorage>>()
let prerenderConfig: string | undefined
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

interface HostedConfig {
  kv: false | ResolvedKVModuleOptions | undefined
  loadDatabases?: KVDatabasesLoader
}

function isPrerenderConfig(value: unknown): value is ResolvedKVModuleOptions | false {
  return value === false || (isRecord(value) && isRecord(value.store) && typeof value.store.driver === "string")
}

function hostedConfig(): HostedConfig {
  if (generatedConfig.kv !== undefined) {
    const loadDatabases = "loadDatabases" in generatedConfig ? generatedConfig.loadDatabases : undefined
    return { kv: generatedConfig.kv, ...(loadDatabases ? { loadDatabases } : {}) }
  }
  const env = typeof process !== "undefined" ? process.env : {}
  const prerender = readEnv(env, "VITEHUB_PRERENDER_KV")
  if (prerender) {
    const kv: unknown = JSON.parse(prerender)
    invariant(isPrerenderConfig(kv), "VITEHUB_PRERENDER_KV holds the KV stores that the ViteHub build resolved")
    return { kv }
  }
  return { kv: normalizeKVOptions(undefined, { env, hosting: inferHosting(env), prerender: readEnv(env, "VITEHUB_PRERENDER") === "1" }) || false }
}

function hostedCapabilities(name: string): KVCapabilities {
  if (getViteHubTestMode()) return fsLiteCapabilities
  return kvDriverCapabilities(resolveHostedKVStore(hostedConfig().kv, name).driver)
}

async function loadHostedStorageFactory() {
  return (await import("./hosted-storage.ts")).createHostedKVStorage
}

async function resolveStorage(name = "default") {
  const test = getViteHubTestMode()
  if (test) {
    resolveHostedKVStore(hostedConfig().kv, name)
    return await test.backend(`kv:${name}`, async () => (await loadHostedStorageFactory())({
      store: { base: await test.directory(`kv-${name}`), driver: "fs-lite" },
    }, "default"), storage => storage.dispose())
  }
  while (disposal) await disposal
  const current = generatedConfig.kv === undefined && typeof process !== "undefined" ? readEnv(process.env, "VITEHUB_PRERENDER_KV") || (readEnv(process.env, "VITEHUB_PRERENDER") === "1" ? "1" : undefined) : undefined
  if (current !== prerenderConfig) {
    prerenderConfig = current
    if (storagePromises.size) await disposeKVStores()
  }
  const existing = storagePromises.get(name)
  if (existing) return existing
  const promise = Promise.resolve().then(async () => {
    const config = hostedConfig()
    return (await loadHostedStorageFactory())(config.kv, name, config.loadDatabases)
  })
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
  const store = resolveHostedKVStore(hostedConfig().kv, name)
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
  ): Promise<Result<TResult, TCode | "KV_INVALID_KEY" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED">> {
    const error = kvKeyError(keys)
    if (error) return [error, undefined]
    return run(operation, task, codes)
  }

  async function withCapability<TResult, TCode extends KVErrorCode = never>(
    operation: KVOperation,
    capability: keyof KVCapabilities,
    key: unknown,
    task: (storage: RuntimeStorage) => Promise<TResult>,
    codes: readonly TCode[] = [],
  ): Promise<Result<TResult, TCode | "KV_INVALID_KEY" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED" | "KV_OPERATION_UNSUPPORTED">> {
    const error = kvKeyError([key])
    if (error) return [error, undefined]
    const storage = await source.storage(name)
    const capabilities = source.capabilities(name)
    if (!capabilities[capability]) return [unsupportedOperation("KV", capabilities, capability), undefined]
    return kvResult(operation, name, () => task(storage), codes)
  }

  function driverMethod<TMethod>(method: TMethod | undefined, operation: keyof KVCapabilities): TMethod {
    invariant(method, `the driver of every store whose capabilities have ${operation} implements it`)
    return method
  }

  async function write(
    operation: "set" | "setMany",
    keys: unknown,
    options: KVWriteOptions | undefined,
    task: (storage: RuntimeStorage, writeOptions: KVDriverWrite | undefined) => Promise<void>,
  ): ReturnType<KVStorage["set"]> {
    const error = kvKeyError(keys)
    if (error) return [error, undefined]
    if (options?.metadata !== undefined) {
      const capabilities = source.capabilities(name)
      if (!capabilities.metadata) return [unsupportedOperation("KV", capabilities, "metadata"), undefined]
    }
    return run(operation, (storage) => {
      const resolved = kvWriteOptions(operation, options)
      return task(storage, Object.keys(resolved).length === 0 ? undefined : resolved)
    }, kvSetCodes)
  }

  async function get(key: string, options?: KVGetOptions) {
    return keyed("get", [key], storage => kvReadValue(storage, key, options), [...kvKeyLimitCodes, "KV_INVALID_VALUE"])
  }

  async function getMany(keys: readonly string[], options?: KVGetOptions) {
    return keyed("getMany", keys, storage => kvReadValues(storage, keys, options), [...kvKeyLimitCodes, "KV_INVALID_VALUE"])
  }

  async function getAndDelete(key: string, options?: { type?: "text" }) {
    return withCapability("getAndDelete", "getAndDelete", key, async storage => driverMethod(storage.getAndDeleteItem, "getAndDelete")(key, options), kvKeyLimitCodes)
  }

  const handle: KVStorage = {
    get capabilities() {
      return source.capabilities(name)
    },
    async clear(options) {
      const error = kvClearOptionsError(options) ?? kvInvalidPrefixError(options)
      if (error) return [error, undefined]
      return run("clear", async storage => storage.clear(options?.prefix))
    },
    async delete(key) { return keyed("delete", [key], async storage => storage.removeItem(key), kvKeyLimitCodes) },
    async deleteIfEquals(key, expected) {
      return withCapability("deleteIfEquals", "deleteIfEquals", key, async storage => driverMethod(storage.deleteIfEqualsItem, "deleteIfEquals")(key, expected), [...kvKeyLimitCodes, "KV_INVALID_VALUE"])
    },
    // SAFETY: get() returns the schema output or the read type that its options select, which the overloads of KVStorage["get"] state.
    get: get as KVStorage["get"],
    // SAFETY: getAndDelete() returns the text for `type: "text"` and the stored value otherwise, as the overloads state.
    getAndDelete: getAndDelete as KVStorage["getAndDelete"],
    // SAFETY: getMany() reads each key as get() does, so its result follows the overloads of KVStorage["getMany"].
    getMany: getMany as KVStorage["getMany"],
    async has(key) { return keyed("has", [key], storage => storage.hasItem(key), kvKeyLimitCodes) },
    async increment(key, options) {
      return withCapability("increment", "increment", key, async (storage) => {
        const { by, ttl } = kvIncrementOptions(options)
        return driverMethod(storage.incrementItem, "increment")(key, ttl, by)
      }, [...kvKeyLimitCodes, "KV_INVALID_OPTION", "KV_INVALID_TTL"])
    },
    lock(key, options) { return createKVLock(name, () => source.capabilities(name), () => source.storage(name), key, options) },
    async list(options = {}) {
      const keyError = kvInvalidPrefixError(options)
      if (keyError) return [keyError, undefined]
      if (kvListLimitInvalid(options)) return [kvErrorDiagnostics.KV_INVALID_LIMIT(), undefined]
      return run("list", storage => kvListPage(storage, options), ["KV_INVALID_CURSOR"])
    },
    set: (key, value, options) => write("set", [key], options, (storage, writeOptions) => storage.setItem(key, value, writeOptions)),
    setMany: (entries, options) => write(
      "setMany",
      Array.isArray(entries) ? entries.map(entry => Reflect.get(Object(entry), "key")) : entries,
      options,
      (storage, writeOptions) => storage.setMany(entries, writeOptions),
    ),
    async setIfAbsent(key, value, options) {
      return withCapability("setIfAbsent", "setIfAbsent", key, async storage => driverMethod(storage.setIfAbsentItem, "setIfAbsent")(key, value, kvWriteOptions("setIfAbsent", options).ttl), [...kvKeyLimitCodes, "KV_INVALID_OPTION", "KV_INVALID_TTL", "KV_INVALID_VALUE"])
    },
    ttl: key => withCapability("ttl", "readExpiry", key, storage => kvExpiryOf(driverMethod(storage.expiryItem, "readExpiry"), key), kvKeyLimitCodes),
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

const hostedSource: KVHandleSource = { capabilities: hostedCapabilities, storage: resolveStorage }

export const kv: KVStorage = createKVHandle("default", hostedSource)
