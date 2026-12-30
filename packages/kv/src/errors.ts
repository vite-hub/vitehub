import { destr } from "destr"
import { isRuntimeDiagnostic, toResultError } from "@vite-hub/runtime"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { isPlainRecord } from "@vite-hub/internal/object"
import { normalizeKey } from "unstorage"

import type { Result, ResultError } from "@vite-hub/runtime"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import type { OperationUnsupportedData } from "@vite-hub/runtime/capabilities"

import type { KVCapabilities } from "./capabilities.ts"
import { kvDriverCapabilities } from "./driver-capabilities.ts"

import type { RuntimeStorage } from "./runtime/hosted-storage.ts"
import type { KVDriver, KVDriverPage, KVErrorCode, KVExpiry, KVGetOptions, KVIncrementOptions, KVListItem, KVListOptions, KVListPage, KVOperation, KVPageOptions, KVSchema, KVWriteOptions } from "./types.ts"
import { kvConfigErrorCodes, kvErrorDiagnostics } from "./error-diagnostics.ts"
import { kvBatchConcurrency } from "./runtime/batch.ts"
import { requireTtlSeconds } from "./runtime/ttl.ts"

export function kvClearOptionsError(options: unknown): ResultError<"KV_INVALID_CLEAR_OPTIONS"> | undefined {
  if (options === undefined) return
  if (typeof options !== "object" || options === null || Array.isArray(options)
    || Object.keys(options).some(key => key !== "prefix")
    || ("prefix" in options && options.prefix !== undefined && typeof options.prefix !== "string")) {
    return kvErrorDiagnostics.KV_INVALID_CLEAR_OPTIONS()
  }
}

/**
 * Returns the first invalid-key or key-length error in the batch.
 * A value that is not a list of keys passes, so the store reports its own batch error.
 */
export function kvKeyError(keys: unknown): ResultError<"KV_INVALID_KEY" | "KV_KEY_TOO_LONG"> | undefined {
  if (!Array.isArray(keys)) return
  for (const key of keys) {
    if (typeof key !== "string") continue
    if (key.includes("\u0000") || key.includes("?")) return kvErrorDiagnostics.KV_INVALID_KEY({ key })
    const normalized = normalizeKey(key)
    if (!normalized || /\p{Surrogate}/u.test(normalized) || (normalized.includes(".") && normalized.split(":").some(segment => segment === "." || segment === ".."))) return kvErrorDiagnostics.KV_INVALID_KEY({ key })
    const bytes = kvBytesAbove(normalized, kvMaxKeyBytes)
    if (bytes !== undefined) return kvErrorDiagnostics.KV_KEY_TOO_LONG({ bytes, limit: kvMaxKeyBytes })
  }
}

/** `KV_INVALID_KEY` for a list or clear prefix with a `?`, which unstorage would cut off. */
export function kvInvalidPrefixError(options: unknown): ResultError<"KV_INVALID_KEY"> | undefined {
  const prefix = typeof options === "object" && options !== null ? Reflect.get(options, "prefix") : undefined
  if (typeof prefix === "string" && prefix.includes("?")) return kvErrorDiagnostics.KV_INVALID_KEY({ key: prefix })
}

/** Maximum UTF-8 byte length of a normalized KV key on every driver. */
export const kvMaxKeyBytes = 512

const keyEncoder = /*#__PURE__*/ new TextEncoder()

/** UTF-8 byte length when `value` exceeds `limit` bytes, or `undefined` when it fits. */
export function kvBytesAbove(value: string, limit: number): number | undefined {
  if (value.length * 3 <= limit) return
  const bytes = keyEncoder.encode(value).byteLength
  return bytes > limit ? bytes : undefined
}

const keyLengthCheckedDrivers = new WeakSet<object>()

export function markDriverKeyLengthChecked(driver: object): void {
  keyLengthCheckedDrivers.add(driver)
}

export function isDriverKeyLengthChecked(driver: object): boolean {
  return keyLengthCheckedDrivers.has(driver)
}

const rawTextStorages = new WeakSet<object>()

export function markStorageSupportsRawText(storage: object): void {
  rawTextStorages.add(storage)
}

/** Throws `KV_KEY_TOO_LONG` when a normalized key exceeds 512 UTF-8 bytes. */
export function assertKVKeyLength(key: string): void {
  const bytes = kvBytesAbove(key, kvMaxKeyBytes)
  if (bytes !== undefined) throw kvErrorDiagnostics.KV_KEY_TOO_LONG({ bytes, limit: kvMaxKeyBytes })
}

/** Throws `KV_INVALID_VALUE` for a literal NUL in serialized write text, not an escaped NUL in JSON. */
export function assertKVTextValue(value: unknown, operation: "set" | "setIfAbsent" | "setMany"): void {
  if (typeof value === "string" && value.includes("\u0000")) throw kvErrorDiagnostics.KV_INVALID_VALUE({ operation, problem: "nul" })
}

function hasCode<TCode extends KVErrorCode>(error: { code: string }, codes: readonly TCode[]): error is { code: TCode } {
  return codes.some(code => code === error.code)
}

/**
 * Runs one KV operation and returns `[error, data]`.
 * A KV error with one of `codes` is returned with Runtime's public serializer. A config error is thrown.
 * Any other failure becomes `KV_OPERATION_FAILED` with the failure in `cause`.
 */
export async function kvResult<TData, TCode extends KVErrorCode = never>(
  operation: KVOperation,
  store: string,
  run: () => Promise<TData>,
  codes: readonly TCode[] = [],
): Promise<Result<TData, TCode | "KV_OPERATION_FAILED">> {
  try {
    return [undefined, await run()]
  }
  catch (cause) {
    if (kvErrorDiagnostics.is(cause) && kvConfigErrorCodes.has(cause.code)) throw cause
    if (isRuntimeDiagnostic(cause) && hasCode(cause, codes)) return [toResultError(cause), undefined]
    return [kvErrorDiagnostics.KV_OPERATION_FAILED({ cause, operation, store }), undefined]
  }
}

export { kvStoreWithMode } from "./store-mode.ts"

export function kvStoreNotFoundError(store: string): ResultError<"KV_STORE_NOT_FOUND"> {
  return kvErrorDiagnostics.KV_STORE_NOT_FOUND({ store })
}

/** The `KV_OPERATION_UNSUPPORTED` error of `operation` on a store of `driver`, with the reason from its capabilities. */
export function kvUnsupportedOperationError(driver: KVDriver, operation: keyof KVCapabilities): ResultError<"KV_OPERATION_UNSUPPORTED", OperationUnsupportedData> {
  return unsupportedOperation("KV", kvDriverCapabilities(driver), operation)
}

export { kvDriverCapabilities } from "./driver-capabilities.ts"

export function kvInvalidLimitError(): ResultError<"KV_INVALID_LIMIT"> {
  return kvErrorDiagnostics.KV_INVALID_LIMIT()
}

/** True when `list()` got a `limit` that is not a positive integer. Without a `limit`, `list()` reads every key. */
export function kvListLimitInvalid(options: KVListOptions): boolean {
  return options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit <= 0)
}

const listAllPageSize = 1000

/** One page with `limit`. Without it, every key from `cursor` on, in one page without a cursor. */
export async function listKVKeys(listKeys: (options: KVPageOptions) => Promise<KVDriverPage>, options: KVListOptions): Promise<KVDriverPage> {
  const includeValues = options.values ? { values: true } : {}
  if (options.limit !== undefined) return listKeys({ cursor: options.cursor, limit: options.limit, prefix: options.prefix, ...includeValues })
  const keys: string[] = []
  const details: NonNullable<KVDriverPage["details"]> = new Map()
  const values: NonNullable<KVDriverPage["values"]> = new Map()
  let hasValues = Boolean(options.values)
  let cursor = options.cursor
  do {
    const page = await listKeys({ cursor, limit: listAllPageSize, prefix: options.prefix, ...includeValues })
    keys.push(...page.keys)
    for (const [key, detail] of page.details ?? []) details.set(key, detail)
    if (hasValues && page.values !== undefined) {
      for (const [key, value] of page.values) values.set(key, value)
    }
    else {
      hasValues = false
    }
    cursor = page.cursor
  } while (cursor)
  return {
    keys,
    ...(details.size === 0 ? {} : { details }),
    ...(hasValues ? { values } : {}),
  }
}

/** One page of `list()`: the keys of the driver page as items, with the values when `options.values` is set. */
export async function kvListPage(storage: Pick<RuntimeStorage, "getListedValues" | "listKeys">, options: KVListOptions): Promise<KVListPage> {
  const page = await listKVKeys(driverPage => storage.listKeys(driverPage), options)
  const items: KVListItem[] = page.keys.map((key) => {
    const detail = page.details?.get(key)
    return {
      key,
      ...detail?.metadata === undefined ? {} : { metadata: detail.metadata },
      ...detail?.expiresAt === undefined ? {} : { expiresAt: new Date(detail.expiresAt) },
    }
  })
  if (options.values) {
    if (page.values !== undefined) {
      for (const item of items) {
        const raw = page.values.get(item.key)
        if (raw !== undefined) item.value = destr(raw)
      }
    }
    else {
      const values = await storage.getListedValues(page.keys)
      for (const [index, item] of items.entries()) {
        const value = values[index]
        if (value !== undefined) item.value = value
      }
    }
  }
  return { items, cursor: page.cursor ?? null }
}

/** The value after the check of `schema`, or the value itself without a schema. Throws `KV_INVALID_VALUE` for a value that fails. */
export async function kvCheckedValue(value: unknown, schema: KVSchema | undefined, operation: "get" | "getMany", stored = false): Promise<unknown> {
  if (schema === undefined || value === undefined || (value === null && !stored)) return value
  const result = await schema["~standard"].validate(value)
  if (result.issues) throw kvErrorDiagnostics.KV_INVALID_VALUE({ operation, problem: "schema", cause: result.issues })
  return result.value
}

/** `get()` of one key with the `type` or `schema` of `options`. */
export async function kvReadValue(storage: Pick<RuntimeStorage, "getItem" | "hasItem">, key: string, options: KVGetOptions | undefined): Promise<unknown> {
  const schema = options?.schema
  if (schema !== undefined && options?.type === undefined && rawTextStorages.has(storage)) {
    const raw = await storage.getItem(key, { type: "text" })
    if (raw === null) return null
    const value = typeof raw === "string" ? destr(raw) : raw
    return kvCheckedValue(value, schema, "get", true)
  }
  const value = await storage.getItem(key, options?.type === undefined ? undefined : { type: options.type })
  if (value === null && schema && await storage.hasItem(key)) return kvCheckedValue(value, schema, "get", true)
  return kvCheckedValue(value, schema, "get")
}

/** `getMany()` of keys with the `type` or `schema` of `options`. */
export async function kvReadValues(
  storage: { getMany(keys: readonly string[], options?: { type?: KVGetOptions["type"] }): Promise<unknown[]>, hasItem(key: string): Promise<boolean> },
  keys: readonly string[],
  options: KVGetOptions | undefined,
): Promise<unknown[]> {
  const schema = options?.schema
  if (schema !== undefined && options?.type === undefined && rawTextStorages.has(storage)) {
    const rawValues = await storage.getMany(keys, { type: "text" })
    return mapWithLimit(rawValues, kvBatchConcurrency, async (raw) => {
      if (raw === null) return null
      const value = typeof raw === "string" ? destr(raw) : raw
      return kvCheckedValue(value, schema, "getMany", true)
    })
  }
  const values = await storage.getMany(keys, options?.type === undefined ? undefined : { type: options.type })
  if (schema === undefined) return values
  return mapWithLimit(values, kvBatchConcurrency, async (value, index) => {
    const stored = value === null && await storage.hasItem(keys[index]!)
    return kvCheckedValue(value, schema, "getMany", stored)
  })
}

/** The expiry of a key for `ttl()`: `null` when the key is missing, `{ expiresAt: null }` when it does not expire. */
export async function kvExpiryOf(expiryItem: NonNullable<RuntimeStorage["expiryItem"]>, key: string): Promise<KVExpiry | null> {
  const expiresAt = await expiryItem(key)
  return expiresAt === undefined ? null : { expiresAt: expiresAt === null ? null : new Date(expiresAt) }
}

/** Codes that a Cloudflare KV store returns for a key above the host limit. */
export const kvKeyLimitCodes: readonly ["KV_KEY_TOO_LONG"] = ["KV_KEY_TOO_LONG"]

/** Codes that a Cloudflare KV store returns for a write above the host limits. */
export const kvWriteLimitCodes: readonly ["KV_KEY_TOO_LONG", "KV_VALUE_TOO_LARGE"] = ["KV_KEY_TOO_LONG", "KV_VALUE_TOO_LARGE"]

/** The codes that `set()` and `setMany()` return: the write limits and an invalid option or `ttl`. */
export const kvSetCodes: readonly ["KV_KEY_TOO_LONG", "KV_VALUE_TOO_LARGE", "KV_INVALID_OPTION", "KV_INVALID_TTL", "KV_INVALID_VALUE"] = [...kvWriteLimitCodes, "KV_INVALID_OPTION", "KV_INVALID_TTL", "KV_INVALID_VALUE"]

/** What a driver writes: the `ttl` in seconds and the `metadata`. */
export interface KVDriverWrite {
  ttl?: number
  metadata?: NonNullable<KVWriteOptions["metadata"]>
}

/**
 * The write of `set()`, `setMany()`, and `setIfAbsent()`, with `ttl` or `expiresAt` as seconds. Throws `KV_INVALID_OPTION`
 * for another option, for both `ttl` and `expiresAt`, and for `metadata` that is not a plain object. Throws
 * `KV_INVALID_TTL` for a `ttl` of 0 and for an `expiresAt` that is not a future `Date`.
 */
export function kvWriteOptions(operation: "set" | "setIfAbsent" | "setMany", options: KVWriteOptions | undefined, now: number = Date.now()): KVDriverWrite {
  if (options === undefined) return {}
  const allowed = operation === "setIfAbsent" ? ["expiresAt", "ttl"] : ["expiresAt", "metadata", "ttl"]
  for (const option of Object.keys(options)) {
    if (!allowed.includes(option)) throw kvErrorDiagnostics.KV_INVALID_OPTION({ operation, option })
  }
  const { expiresAt, metadata, ttl } = options
  if (ttl !== undefined && expiresAt !== undefined) throw kvErrorDiagnostics.KV_INVALID_OPTION({ operation, option: "expiresAt" })
  if (metadata !== undefined && !isPlainRecord(metadata)) throw kvErrorDiagnostics.KV_INVALID_OPTION({ operation, option: "metadata" })
  const write: KVDriverWrite = {}
  if (metadata !== undefined) write.metadata = metadata
  if (ttl !== undefined) write.ttl = requireTtlSeconds(ttl)
  if (expiresAt !== undefined) {
    const at = expiresAt instanceof Date ? expiresAt.getTime() : Number.NaN
    if (!(at > now)) throw kvErrorDiagnostics.KV_INVALID_TTL()
    write.ttl = requireTtlSeconds(`${at - now}ms`)
  }
  return write
}

/**
 * The options of `increment()` with `by` checked and `ttl` in seconds. Throws `KV_INVALID_OPTION` for any option other
 * than `by` and `ttl`, and for a `by` that is not a safe integer. A number in place of the options is the old `ttl`
 * argument and throws `KV_INVALID_OPTION`.
 */
export function kvIncrementOptions(options: KVIncrementOptions | undefined): { by: number, ttl?: number } {
  if (options === undefined) return { by: 1 }
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw kvErrorDiagnostics.KV_INVALID_OPTION({ operation: "increment", option: typeof options })
  }
  for (const option of Object.keys(options)) {
    if (option !== "by" && option !== "ttl") throw kvErrorDiagnostics.KV_INVALID_OPTION({ operation: "increment", option })
  }
  const { by = 1, ttl } = options
  if (!Number.isSafeInteger(by)) throw kvErrorDiagnostics.KV_INVALID_OPTION({ operation: "increment", option: "by" })
  return ttl === undefined ? { by } : { by, ttl: requireTtlSeconds(ttl) }
}
