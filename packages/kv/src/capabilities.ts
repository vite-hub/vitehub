import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

/**
 * What the driver of one KV store can do. Read it from `kv.capabilities` or `kv.store(name).capabilities` before you
 * call an atomic method. A call that needs a `false` flag returns `KV_OPERATION_UNSUPPORTED` with the reason.
 * `get`, `set`, `has`, `delete`, `list`, `clear`, `getMany`, and `setMany` work on every driver.
 *
 * - `setIfAbsent`, `increment`, `getAndDelete`, and `deleteIfEquals`: the method with that name, in one atomic step.
 * - `lock`: `kv.lock()`, which needs `setIfAbsent` and `deleteIfEquals`.
 * - `metadata`: `set(key, value, { metadata })`, and `list()` returns the metadata of each key.
 * - `readExpiry`: `kv.ttl(key)` returns when a key expires.
 */
export type KVCapabilities = Readonly<{
  deleteIfEquals: boolean
  getAndDelete: boolean
  increment: boolean
  lock: boolean
  metadata: boolean
  readExpiry: boolean
  setIfAbsent: boolean
}>

const atomicStore = "Add a store with `driver: \"database\"` (D1 on Cloudflare), `redis`, or `upstash` to `kv.stores`, and call `kv.store(name)` for these keys."

export const cloudflareCapabilities: KVCapabilities = defineDriverCapabilities("cloudflare", {
  deleteIfEquals: false,
  getAndDelete: false,
  increment: false,
  lock: false,
  metadata: true,
  readExpiry: true,
  setIfAbsent: false,
}, {
  deleteIfEquals: `Cloudflare KV has no conditional delete, so it cannot compare the value and delete the key in one step. ${atomicStore}`,
  getAndDelete: `Cloudflare KV has no atomic read and delete, so two requests can read the same value. ${atomicStore}`,
  increment: `Cloudflare KV has no atomic counter, so two requests can write the same count. ${atomicStore}`,
  lock: `A lock needs \`setIfAbsent()\` and \`deleteIfEquals()\`, and Cloudflare KV has neither. ${atomicStore}`,
  setIfAbsent: `Cloudflare KV is eventually consistent and has no conditional write, so two requests can both see a missing key. ${atomicStore}`,
})

export const databaseCapabilities: KVCapabilities = defineDriverCapabilities("database", {
  deleteIfEquals: true,
  getAndDelete: true,
  increment: true,
  lock: true,
  metadata: true,
  readExpiry: true,
  setIfAbsent: true,
})

export const denoKVCapabilities: KVCapabilities = defineDriverCapabilities("deno-kv", {
  deleteIfEquals: true,
  getAndDelete: true,
  increment: false,
  lock: true,
  metadata: false,
  readExpiry: false,
  setIfAbsent: true,
}, {
  increment: "Deno KV cannot change a value and keep its expiry, so a counter would lose its `ttl` at the second increment. Use a `database`, `redis`, or `upstash` store for counters.",
  metadata: "Deno KV keeps one value per key and no metadata. Use a `database` store, or a Cloudflare KV store, when keys need metadata.",
  readExpiry: "Deno KV does not return the expiry of an entry. Use a `database`, `redis`, or `upstash` store when you must read it.",
})

/** `fs-lite` runs the atomic methods with a file lock, so they are atomic only on one host. */
export const fsLiteCapabilities: KVCapabilities = defineDriverCapabilities("fs-lite", {
  deleteIfEquals: true,
  getAndDelete: true,
  increment: true,
  lock: true,
  metadata: true,
  readExpiry: true,
  setIfAbsent: true,
})

export const redisCapabilities: KVCapabilities = defineDriverCapabilities("redis", {
  deleteIfEquals: true,
  getAndDelete: true,
  increment: true,
  lock: true,
  metadata: false,
  readExpiry: true,
  setIfAbsent: true,
}, {
  metadata: "Redis keeps one string per key and no metadata, and a second key for the metadata could not be written in the same step. Use a `database` store, or a Cloudflare KV store, when keys need metadata.",
})

export const upstashCapabilities: KVCapabilities = defineDriverCapabilities("upstash", {
  deleteIfEquals: true,
  getAndDelete: true,
  increment: true,
  lock: true,
  metadata: false,
  readExpiry: true,
  setIfAbsent: true,
}, {
  metadata: "Upstash keeps one string per key and no metadata, and a second key for the metadata could not be written in the same step. Use a `database` store, or a Cloudflare KV store, when keys need metadata.",
})
