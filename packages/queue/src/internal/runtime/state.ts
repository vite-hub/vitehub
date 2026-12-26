import { AsyncLocalStorage } from "node:async_hooks"

import { isPlainObject } from "@vite-hub/internal/object"
import { getActiveCloudflareEnv, getCloudflareEnv, runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import type { CloudflareQueueIdempotency, QueueClient, QueueOutboxStore, QueueDefinition, QueueDefinitionRegistry, QueueJobStore } from "../../types.ts"
import type { QueueRuntimeOptions, QueueRuntimeDriverOptions } from "./types.ts"
import { queueErrorDiagnostics } from "../../error-diagnostics.ts"

export type QueueRuntimeClientFactory = (options: QueueRuntimeDriverOptions) => QueueClient | Promise<QueueClient>

let runtimeConfig: false | QueueRuntimeOptions | undefined
let runtimeClientFactory: QueueRuntimeClientFactory | undefined
let registryOverride: QueueDefinitionRegistry | undefined
let jobStore: (() => Promise<QueueJobStore> | QueueJobStore) | undefined
let jobWorkers: boolean | undefined
let cloudflareIdempotency: CloudflareQueueIdempotency | undefined
let outbox: (() => QueueOutboxStore | Promise<QueueOutboxStore>) | undefined

const queueEventStorage = new AsyncLocalStorage<unknown>()
let queueEventDefaults: unknown
const queueClientCache = new Map<string, Promise<QueueClient>>()
let cloudflareClientCache = new WeakMap<object, Map<string, Promise<QueueClient>>>()

export function missingQueueDefinitionError(queue: string): Error {
  return queueErrorDiagnostics.QUEUE_DEFINITION_NOT_FOUND({ queue })
}

export function setQueueRuntimeConfig(config: false | QueueRuntimeOptions | undefined, createClient?: QueueRuntimeClientFactory): void {
  runtimeConfig = config
  runtimeClientFactory = createClient
  if (typeof config === "undefined") queueEventDefaults = undefined
  queueClientCache.clear()
  cloudflareClientCache = new WeakMap()
}

/**
 * The stored jobs of a provider that does not keep them in this package's process state. The generated server sets it
 * for the postgres provider, so the Queue operations read jobs without importing the Postgres driver.
 */
export function setQueueRuntimeJobStore(store: (() => Promise<QueueJobStore> | QueueJobStore) | undefined, workers?: boolean): void {
  jobStore = store
  jobWorkers = store ? workers : undefined
}

/** Whether this process runs the jobs of the store that `setQueueRuntimeJobStore()` set. `QUEUE_WORKERS=false` turns it off. */
export function getQueueRuntimeJobWorkers(): boolean | undefined {
  return jobWorkers
}

export async function getQueueRuntimeJobStore(): Promise<QueueJobStore | undefined> {
  return await jobStore?.()
}

/** The generated server sets it on Cloudflare when the app has a Default Database. It stores `idempotencyKey` values. */
export function setQueueRuntimeIdempotency(idempotency: CloudflareQueueIdempotency | undefined): void {
  cloudflareIdempotency = idempotency
  cloudflareClientCache = new WeakMap()
}

export function getQueueRuntimeIdempotency(): CloudflareQueueIdempotency | undefined {
  return cloudflareIdempotency
}

/**
 * The generated server sets it when the app has a Default Database. `send({ transaction })` keeps the jobs of drivers
 * that cannot join the transaction in this outbox until the commit.
 */
export function setQueueRuntimeOutbox(store: (() => QueueOutboxStore | Promise<QueueOutboxStore>) | undefined): void {
  outbox = store
}

export function hasQueueRuntimeOutbox(): boolean {
  return outbox !== undefined
}

export function getQueueRuntimeOutbox(): QueueOutboxStore | Promise<QueueOutboxStore> | undefined {
  return outbox?.()
}

export function getQueueRuntimeConfig(): false | QueueRuntimeOptions | undefined {
  return runtimeConfig
}

export function getQueueRuntimeClientFactory(): QueueRuntimeClientFactory | undefined {
  return runtimeClientFactory
}

export function runWithQueueRuntimeEvent<T>(event: unknown, callback: () => T): T {
  return queueEventStorage.run(event, callback)
}

export function runWithQueueRequestEvent<T>(event: unknown, next: () => T): T {
  const explicitEnv = isPlainObject(event) && Object.hasOwn(event, "env")
  const env = explicitEnv ? event.env : getCloudflareEnv(event, { fallback: false })
  const scopedEnv = isPlainObject(env) ? env : undefined
  if (!explicitEnv && scopedEnv === undefined && getActiveCloudflareEnv() === undefined) {
    return runWithQueueRuntimeEvent(event, next)
  }
  return runWithActiveCloudflareEnv(scopedEnv, () => runWithQueueRuntimeEvent(event, next))
}

export function getQueueRuntimeEvent(): unknown {
  return queueEventStorage.getStore() ?? queueEventDefaults
}

export function setQueueRuntimeEventDefaults(event: unknown): void {
  queueEventDefaults = event
}

export function getQueueRuntimeRegistry(): QueueDefinitionRegistry | undefined {
  return registryOverride
}

export function setQueueRuntimeRegistry(registry: QueueDefinitionRegistry | undefined): void {
  registryOverride = registry
  queueClientCache.clear()
  cloudflareClientCache = new WeakMap()
}

/** The names of the Queue Definitions that this runtime loads, sorted. */
export function listQueueDefinitionNames(): string[] {
  return registryOverride ? Object.keys(registryOverride).sort() : []
}

export function getOrCreateQueueClient(name: string, createClient: () => Promise<QueueClient>): Promise<QueueClient> {
  const existing = queueClientCache.get(name)
  if (existing) return existing

  const pending = createClient().catch((error) => {
    if (queueClientCache.get(name) === pending) queueClientCache.delete(name)
    throw error
  })
  queueClientCache.set(name, pending)
  return pending
}

export function getOrCreateCloudflareQueueClient(binding: object, name: string, createClient: () => Promise<QueueClient>): Promise<QueueClient> {
  let byName = cloudflareClientCache.get(binding)
  const existing = byName?.get(name)
  if (existing) return existing

  if (!byName) {
    byName = new Map()
    cloudflareClientCache.set(binding, byName)
  }
  const cacheMap = byName
  const pending = createClient().catch((error) => {
    if (cacheMap.get(name) === pending) cacheMap.delete(name)
    throw error
  })
  cacheMap.set(name, pending)
  return pending
}

function isQueueDefinition(value: unknown): value is QueueDefinition {
  return isPlainObject(value)
    && Object.hasOwn(value, "run")
    && typeof value.run === "function"
}

export async function loadQueueDefinition(name: string): Promise<QueueDefinition | undefined> {
  const registry = registryOverride
  if (!registry || !Object.hasOwn(registry, name)) return undefined
  const entry = registry[name]
  if (!entry) {
    return undefined
  }

  const loaded = await entry()
  if (isQueueDefinition(loaded)) {
    return loaded
  }

  if (isPlainObject(loaded) && Object.hasOwn(loaded, "default") && isQueueDefinition(loaded.default)) {
    return loaded.default
  }

  return undefined
}
