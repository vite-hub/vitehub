import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished } from "vitest"

import createFsLiteKVDriver from "../../src/runtime/fs-lite.ts"
import { createHostedKVStorage, type RuntimeStorage } from "../../src/runtime/hosted-storage.ts"

export async function tempDir(prefix = "vitehub-kv-", base = tmpdir()): Promise<string> {
  const directory = await mkdtemp(join(base, prefix))
  onTestFinished(() => rm(directory, { force: true, recursive: true }))
  return directory
}

export function createTestStore(...args: Parameters<typeof createHostedKVStorage>): RuntimeStorage {
  const storage = createHostedKVStorage(...args)
  onTestFinished(() => storage.dispose())
  return storage
}

export function openFsLite(base: string): RuntimeStorage {
  return createTestStore({ store: { base, driver: "fs-lite" } })
}

export async function fsLiteStore(prefix = "vitehub-kv-"): Promise<{ base: string, storage: RuntimeStorage }> {
  const base = await tempDir(prefix)
  return { base, storage: openFsLite(base) }
}

export async function openFsLiteDriver(base: string) {
  const driver = await createFsLiteKVDriver({ base, driver: "fs-lite" })
  onTestFinished(() => driver.dispose?.())
  return driver
}

export async function fsLiteDriver(prefix = "vitehub-kv-") {
  const base = await tempDir(prefix)
  return { base, driver: await openFsLiteDriver(base) }
}

export interface MemoryCloudflareListResult {
  cursor?: string
  keys: Array<{ name: string }>
  list_complete: boolean
}

export interface MemoryCloudflareNamespace {
  delete: (key: string) => Promise<void>
  get: (key: string) => Promise<string | null>
  list: (options: { cursor?: string, limit?: number, prefix?: string }) => Promise<MemoryCloudflareListResult>
  put: (key: string, value: string, options?: { expirationTtl?: number }) => Promise<void>
  puts: Array<{ key: string, options?: { expirationTtl?: number } }>
  values: Map<string, string>
}

export function createCloudflareNamespace(): MemoryCloudflareNamespace {
  const values = new Map<string, string>()
  const puts: Array<{ key: string, options?: { expirationTtl?: number } }> = []
  return {
    puts,
    values,
    delete: async (key) => { values.delete(key) },
    get: async (key) => values.get(key) ?? null,
    put: async (key, value, options) => {
      puts.push({ key, options })
      values.set(key, value)
    },
    list: async ({ prefix = "" } = {}) => ({
      keys: [...values.keys()].filter(key => key.startsWith(prefix)).map(name => ({ name })),
      list_complete: true,
    }),
  }
}

export function pluginHook<T>(value: unknown): T {
  return (Reflect.has(Object(value), "handler") ? Reflect.get(Object(value), "handler") : value) as T
}

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
