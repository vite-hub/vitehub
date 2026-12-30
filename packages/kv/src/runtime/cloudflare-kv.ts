import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { invariant } from "@vite-hub/internal/invariant"
import { isRecord } from "@vite-hub/internal/object"
import { getActiveCloudflareBinding } from "@vite-hub/internal/runtime/cloudflare-env"
import { normalizeKey } from "unstorage"
import createDriver from "unstorage/drivers/cloudflare-kv-binding"
import { createKVStorage } from "./create-storage.ts"
import { normalizeKVListPrefix } from "./list-prefix.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { createCursorHistory, recordCursor } from "./cursor-history.ts"
import { assertCloudflareKVKey, assertCloudflareKVWrite, cloudflareKVSetOptions, installCloudflareKVLimits, validateCloudflareKVBatch } from "./cloudflare-kv-limits.ts"
import { chunks, kvBatchConcurrency } from "./batch.ts"

import type { KVDriverPage, KVItemDetails, KVPageOptions } from "../types.ts"
import type { KVRuntimeDriver } from "./driver.ts"

interface CloudflareKVNamespace {
  get: (keys: string | string[], type: "text") => Promise<unknown>
  list: (options: { cursor?: string; limit: number; prefix?: string }) => Promise<unknown>
}

interface CloudflareKVListKey {
  name: string
  expiration?: number
  metadata?: unknown
}

interface CloudflareKVListPage {
  cursor?: string
  keys: CloudflareKVListKey[]
  list_complete: boolean
}

function isCloudflareKVListPage(value: unknown): value is CloudflareKVListPage {
  if (!isRecord(value)) return false
  if (typeof value.list_complete !== "boolean" || !Array.isArray(value.keys)) return false
  if (!value.keys.every((key) => {
    if (!isRecord(key)) return false
    return typeof key.name === "string" && (key.expiration === undefined || typeof key.expiration === "number")
  })) return false
  return value.list_complete || (typeof value.cursor === "string" && value.cursor.length > 0)
}

const cloudflareKVBulkGetKeys = 100
const cloudflareKVBulkGetConcurrency = 5
const cloudflareKVMaximumListLimit = 1000

function cloudflareKVDetails(keys: readonly CloudflareKVListKey[]): Map<string, KVItemDetails> {
  const details = new Map<string, KVItemDetails>()
  for (const key of keys) {
    const detail: KVItemDetails = {}
    if (key.expiration !== undefined) detail.expiresAt = key.expiration * 1000
    if (isRecord(key.metadata)) detail.metadata = key.metadata
    if (detail.expiresAt !== undefined || detail.metadata !== undefined) details.set(key.name, detail)
  }
  return details
}

const cloudflareBindingIdentities = new WeakMap<object, number>()
let nextCloudflareBindingIdentity = 0

function cloudflareBindingNamespace(bindingName: unknown, namespaceId: unknown, binding?: unknown): string {
  if (typeof namespaceId === "string" && namespaceId.length > 0) return `cloudflare-kv:id:${namespaceId}`
  if (binding && typeof binding === "object") {
    let identity = cloudflareBindingIdentities.get(binding)
    if (identity === undefined) {
      identity = ++nextCloudflareBindingIdentity
      cloudflareBindingIdentities.set(binding, identity)
    }
    return `cloudflare-kv:object:${identity}`
  }
  return typeof bindingName === "string" ? `cloudflare-kv:binding:${bindingName}` : "cloudflare-kv:default"
}

function createCloudflareDriver(options: Record<string, unknown>): KVRuntimeDriver {
  const bindingName = options.binding
  const namespaceId = options.namespaceId
  const driverOptions = typeof bindingName === "string"
    ? { ...options, get binding() { return getActiveCloudflareBinding<CloudflareKVNamespace>(bindingName) ?? bindingName } }
    : options
  // SAFETY: The unstorage Cloudflare driver supplies getInstance and removeItem; this adapter installs listKeys.
  const driver = createDriver(driverOptions) as KVRuntimeDriver & {
    getInstance: () => CloudflareKVNamespace | Promise<CloudflareKVNamespace>
    removeItem: NonNullable<KVRuntimeDriver["removeItem"]>
  }
  const rawSetItem = driver.setItem
  installCloudflareKVLimits(driver)
  driver.validateBatch = validateCloudflareKVBatch
  driver.getItems = async (items) => {
    for (const item of items) assertCloudflareKVKey(item.key)
    const uniqueKeys = [...new Set(items.map(item => item.key))]
    if (uniqueKeys.length === 0) return []
    const instance = await driver.getInstance()
    const values = new Map<string, string | null>()
    async function readBatch(batch: string[]): Promise<void> {
      let page: unknown
      try {
        page = await instance.get(batch, "text")
      }
      catch (error) {
        const oversized = (isRecord(error) && (error.status === 413 || error.statusCode === 413))
          // provider-message-match: The Cloudflare KV binding can report HTTP 413 only in the error message.
          || (error instanceof Error && /\b413\b/.test(error.message))
        if (!oversized) throw error
        if (batch.length === 1) {
          const key = batch[0]!
          const value = await instance.get(key, "text")
          values.set(key, typeof value === "string" ? value : null)
          return
        }
        const middle = Math.floor(batch.length / 2)
        await readBatch(batch.slice(0, middle))
        await readBatch(batch.slice(middle))
        return
      }
      if (!(page instanceof Map)) throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "Cloudflare KV bulk get did not return a Map." })
      for (const key of batch) {
        const value: unknown = page.get(key)
        values.set(key, typeof value === "string" ? value : null)
      }
    }
    await mapWithLimit(chunks(uniqueKeys, cloudflareKVBulkGetKeys), cloudflareKVBulkGetConcurrency, readBatch)
    return items.map(item => ({ key: item.key, value: values.get(item.key) ?? null }))
  }
  driver.setItems = async (items, commonOptions) => {
    for (const item of items) assertCloudflareKVWrite(item.key, item.value)
    if (!rawSetItem) return
    const resolvedCommon = commonOptions ? cloudflareKVSetOptions(commonOptions) : undefined
    await mapWithLimit(items, kvBatchConcurrency, async item => rawSetItem.call(driver, item.key, item.value, item.options ? cloudflareKVSetOptions({ ...commonOptions, ...item.options }) : (resolvedCommon ?? {})))
  }
  const cursorNamespace = cloudflareBindingNamespace(bindingName, namespaceId)
  const cursorHistories = createCursorHistory(cursorNamespace)
  let disposed = false
  const dispose = driver.dispose
  driver.dispose = async () => {
    disposed = true
    cursorHistories.clear()
    try {
      await dispose?.call(driver)
    }
    finally {
      cursorHistories.clear()
    }
  }
  driver.listKeys = async ({ cursor, limit, prefix = "" }: KVPageOptions): Promise<KVDriverPage> => {
    invariant(!disposed, "a KV store is open while the app runs, because Nitro disposes it only when it closes")
    const listOptions: { cursor?: string; limit: number; prefix?: string } = { limit: Math.min(limit, cloudflareKVMaximumListLimit) }
    if (cursor) listOptions.cursor = cursor
    if (prefix) listOptions.prefix = prefix
    const activeBinding = typeof bindingName === "string" ? getActiveCloudflareBinding<CloudflareKVNamespace>(bindingName) : undefined
    const requestNamespace = cloudflareBindingNamespace(bindingName, namespaceId, activeBinding)
    const continuation = cursor ? cursorHistories.take(cursor, requestNamespace) : { providerCursor: undefined, history: new Set<string>(), namespace: requestNamespace }
    try {
      if (continuation.providerCursor) listOptions.cursor = continuation.providerCursor
      const cursors = continuation.history
      const page = await (await driver.getInstance()).list(listOptions)
      if (!isCloudflareKVListPage(page)) {
        throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "Cloudflare KV list returned an invalid page." })
      }
      const details = cloudflareKVDetails(page.keys)
      const result: KVDriverPage = details.size === 0 ? { keys: page.keys.map(key => key.name) } : { keys: page.keys.map(key => key.name), details }
      if (!page.list_complete) {
        invariant(!disposed, "a KV store is open while the app runs, because Nitro disposes it only when it closes")
        if (cursors.has(page.cursor!)) {
          throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "ViteHub rejected a repeated pagination cursor." })
        }
        if (!recordCursor(cursors, page.cursor!)) {
          throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "ViteHub rejected a pagination cursor longer than 8 KiB." })
        }
        result.cursor = cursorHistories.store(page.cursor!, cursors, requestNamespace)
      }
      cursorHistories.complete(cursor)
      return result
    } catch (error) {
      if (cursor && !disposed) cursorHistories.restore(cursor, continuation)
      throw error
    }
  }
  driver.expiryItem = async (key) => {
    assertCloudflareKVKey(key)
    const instance = await driver.getInstance()
    let cursor: string | undefined
    let seen: Set<string> | undefined
    do {
      const page = await instance.list({ ...cursor ? { cursor } : {}, limit: 1, prefix: key })
      if (!isCloudflareKVListPage(page)) throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "Cloudflare KV list returned an invalid page." })
      const first = page.keys[0]
      if (first) return first.name === key ? (first.expiration === undefined ? null : first.expiration * 1000) : undefined
      if (page.list_complete) return undefined
      seen ??= new Set()
      if (seen.has(page.cursor!)) throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "ViteHub rejected a repeated pagination cursor." })
      seen.add(page.cursor!)
      cursor = page.cursor
    } while (cursor)
  }
  driver.clear = async (prefix = "") => {
    let cursor: string | undefined
    do {
      const page = await driver.listKeys({ cursor, limit: cloudflareKVMaximumListLimit, prefix })
      if (page.keys.length > 0) await mapWithLimit(page.keys, kvBatchConcurrency, async key => driver.removeItem(key, {}))
      cursor = page.cursor
    } while (cursor)
  }
  return driver
}

export function createCloudflareKVStorage(options: Record<string, unknown>): unknown {
  const driver = createCloudflareDriver(options)
  // SAFETY: createKVStorage returns an extensible storage object; listKeys is installed before it escapes.
  const storage = createKVStorage(driver) as unknown as Record<string, unknown>
  storage.expiryItem = (key: string) => driver.expiryItem?.(normalizeKey(key))
  storage.listKeys = (listOptions: KVPageOptions) => driver.listKeys({ ...listOptions, prefix: normalizeKVListPrefix(listOptions.prefix) })
  return storage
}

export default createCloudflareDriver
