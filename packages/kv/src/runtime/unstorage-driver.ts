import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { kv } from "@vite-hub/kv"
import { normalizeKey } from "unstorage"
import type { Driver, TransactionOptions, WatchCallback, WatchEvent } from "unstorage"

import { kvBatchConcurrency } from "./batch.ts"

import type { Result } from "@vite-hub/runtime"

export interface KVStorageDriverOptions {
  /** The named KV store. Default: the default store. */
  store?: string
  /** Key prefix inside the store, so the mount's keys stay apart from the app's other keys. Default: no prefix. */
  base?: string
}

async function unwrap<T>(pending: Promise<Result<T, string>>): Promise<T> {
  const [error, value] = await pending
  if (error) throw error
  return value
}

/**
 * Unstorage driver over one KV store, for Nitro storage mounts such as `kv` and `cache`.
 * It resolves the store on each call, so a Cloudflare store uses the binding of the current request.
 */
export default function createKVStorageDriver(options: KVStorageDriverOptions = {}): Driver<KVStorageDriverOptions> & { removeItems(keys: readonly string[]): Promise<void> } {
  const base = normalizeKey(options.base)
  const prefix = base ? `${base}:` : ""
  const key = (name: string | undefined) => prefix + normalizeKey(name)
  const below = (name: string | undefined) => {
    const value = key(name)
    return value && !value.endsWith(":") ? `${value}:` : value
  }
  const listeners = new Set<WatchCallback>()
  function notify(event: WatchEvent, name: string) {
    for (const listener of listeners) listener(event, name)
  }
  const store = () => options.store === undefined ? kv : kv.store(options.store)
  async function removeItem(name: string) {
    await unwrap(store().delete(key(name)))
    notify("remove", name)
  }
  return {
    name: "vitehub-kv",
    options,
    watch(callback) {
      listeners.add(callback)
      return () => { listeners.delete(callback) }
    },
    hasItem: name => unwrap(store().has(key(name))),
    getItem: name => unwrap(store().get(key(name), { type: "text" })),
    async getItems(items) {
      const values = await unwrap(store().getMany(items.map(item => key(item.key)), { type: "text" }))
      return items.map((item, index) => ({ key: item.key, value: values[index] ?? null }))
    },
    getItemRaw: name => unwrap(store().get(key(name), { type: "bytes" })),
    async setItem(name, value, opts: TransactionOptions) {
      await unwrap(store().set(key(name), value, typeof opts?.ttl === "number" && opts.ttl > 0 ? { ttl: `${opts.ttl}s` } : undefined))
      notify("update", name)
    },
    removeItem,
    async removeItems(names) {
      if (listeners.size) {
        await mapWithLimit(names, kvBatchConcurrency, removeItem)
        return
      }
      await unwrap(store().setMany(names.map(name => ({ key: key(name), value: undefined }))))
    },
    async getKeys(keyBase) {
      return (await unwrap(store().list({ prefix: below(keyBase) }))).items.map(item => item.key.slice(prefix.length))
    },
    clear: keyBase => unwrap(store().clear({ prefix: below(keyBase) })),
  }
}
