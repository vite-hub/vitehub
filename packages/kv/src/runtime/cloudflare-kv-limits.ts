import type { Driver, TransactionOptions } from "unstorage"

import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { assertKVKeyLength, kvBytesAbove, kvMaxKeyBytes, markDriverKeyLengthChecked } from "../errors.ts"

export const cloudflareKVLimits = {
  keyBytes: kvMaxKeyBytes,
  minExpirationTtl: 60,
  valueBytes: 25 * 1024 * 1024,
} as const

export function assertCloudflareKVKey(key: string): void {
  assertKVKeyLength(key)
}

/** Checks a `put()` before the binding gets it. `value` is the string that unstorage serialized. */
export function assertCloudflareKVWrite(key: string, value: unknown): void {
  assertKVKeyLength(key)
  const valueBytes = typeof value === "string" ? kvBytesAbove(value, cloudflareKVLimits.valueBytes) : undefined
  if (valueBytes !== undefined) throw kvErrorDiagnostics.KV_VALUE_TOO_LARGE({ bytes: valueBytes, limit: cloudflareKVLimits.valueBytes })
}

export function cloudflareTTLSeconds(ttl: number): number {
  return Math.max(cloudflareKVLimits.minExpirationTtl, Math.ceil(ttl))
}

export function cloudflareKVSetOptions(options: TransactionOptions): TransactionOptions {
  const ttl: unknown = options?.ttl
  return typeof ttl === "number" ? { ...options, ttl: cloudflareTTLSeconds(ttl) } : options
}

/** Rejects what a Cloudflare KV binding rejects before the driver call, so every store returns the same named code. */
export function installCloudflareKVLimits(driver: Driver): void {
  const { getItem, hasItem, removeItem, setItem } = driver
  driver.getItem = (key, options) => { assertCloudflareKVKey(key); return getItem.call(driver, key, options) }
  driver.hasItem = (key, options) => { assertCloudflareKVKey(key); return hasItem.call(driver, key, options) }
  if (removeItem) driver.removeItem = (key, options) => { assertCloudflareKVKey(key); return removeItem.call(driver, key, options) }
  if (setItem) driver.setItem = (key, value, options) => { assertCloudflareKVWrite(key, value); return setItem.call(driver, key, value, cloudflareKVSetOptions(options)) }
  markDriverKeyLengthChecked(driver)
}

/** Preflight serialized writes and deletion keys before either branch starts. */
export function validateCloudflareKVBatch(items: Parameters<NonNullable<Driver["setItems"]>>[0], removals: string[]): void {
  for (const key of removals) assertCloudflareKVKey(key)
  for (const item of items) assertCloudflareKVWrite(item.key, item.value)
}
