import type { Duration, Result } from "@vite-hub/runtime"
import type { Page, PageOptions } from "@vite-hub/runtime/grammar"

import type { KVCapabilities } from "./capabilities.ts"

export type KVDriver = "cloudflare" | "database" | "deno-kv" | "fs-lite" | "redis" | "upstash"

export interface CloudflareKVStoreConfig {
  driver: "cloudflare"
  binding?: string
  /**
   * In `vite dev`, use the real namespace: ViteHub writes `remote: true` on the Wrangler binding and does not fall back
   * to the local `fs-lite` store. Writes change real data. Builds ignore it.
   */
  remote?: boolean
  /** Cloudflare KV namespace id. When omitted, the build reads the id recorded by `vitehub provision run`. */
  namespaceId?: string
  /** Cloudflare KV namespace title that `vitehub provision run` finds or creates when `namespaceId` is not set. */
  namespaceName?: string
}

export interface UpstashKVStoreConfig {
  driver: "upstash"
  /** An Upstash store is always remote, in `vite dev` too. */
  remote?: true
  token?: string
  url?: string
  /**
   * Prefix of every key in Upstash. Default `vitehub:kv:<store>`, as for a Redis store, so `kv.clear()` and `kv.list()`
   * stay inside the store. An empty value uses the default.
   */
  base?: string
}

export interface RedisKVStoreConfig {
  driver: "redis"
  /**
   * The Redis URL, such as `redis://user:password@host:6379`. Default `env:REDIS_URL`: the server reads `REDIS_URL`
   * when the store starts, not at build time. `env:<NAME>` reads another variable. A literal URL goes into the build
   * output, so keep passwords in a variable.
   */
  url?: string
  /**
   * Prefix of every key in Redis. Default `vitehub:kv:<store>`, which keeps keys that are not ViteHub's apart.
   * The generated store segment escapes `%`, `:`, `/`, `\`, and `?`; an empty store name uses `%`.
   * Two ViteHub apps on one Redis database share this default, so give each app its own database or `base`.
   * An empty value uses the default.
   */
  base?: string
  /** A Redis store uses the server that `url` points to, in `vite dev` too. */
  remote?: never
}

export interface DatabaseKVStoreConfig {
  driver: "database"
  /**
   * The Database that keeps the keys, in the table `vitehub_kv`. Default `"default"`. The store creates the table when
   * it is missing. Supports Postgres, libSQL, and native D1 bindings or sessions, not D1 over HTTP.
   */
  database?: string
  /** A Database store uses the Database of the app, in `vite dev` too. */
  remote?: never
}

export interface DenoKVStoreConfig {
  driver: "deno-kv"
  path?: string
  /** A Deno KV store is local. */
  remote?: false
}

export interface FsLiteKVStoreConfig {
  driver: "fs-lite"
  base?: string
  /** An `fs-lite` store is local. */
  remote?: false
}

/** A store without `driver`. ViteHub infers the driver from the host and the env. */
export interface InferredKVStoreConfig {
  driver?: undefined
  /**
   * In `vite dev`, the inferred store is local unless this is `true`: Upstash env and the Vercel host do not select
   * Upstash, and the Cloudflare host uses the local `fs-lite` store when the dev runtime has no KV binding. With
   * `true`, `vite dev` uses the real store, so writes change real data. Builds ignore it.
   */
  remote?: boolean
}

export type KVStoreConfig =
  | CloudflareKVStoreConfig
  | DatabaseKVStoreConfig
  | DenoKVStoreConfig
  | FsLiteKVStoreConfig
  | RedisKVStoreConfig
  | UpstashKVStoreConfig

export interface ResolvedCloudflareKVStoreConfig extends CloudflareKVStoreConfig {
  binding: string
  /** Only in `vite dev`: the `fs-lite` directory that the store uses when the runtime has no binding. */
  localBase?: string
  /** Only in `vite dev`. */
  remote?: true
}

export interface ResolvedUpstashKVStoreConfig extends UpstashKVStoreConfig {
  base: string
  token: string
  url: string
}

export interface ResolvedDenoKVStoreConfig extends DenoKVStoreConfig {
  path?: string
}

export interface ResolvedFsLiteKVStoreConfig extends FsLiteKVStoreConfig {
  base: string
  /** {@link ResolvedDatabaseKVStoreConfig.inferred} */
  inferred?: true
}

export interface ResolvedRedisKVStoreConfig extends RedisKVStoreConfig {
  base: string
  url: string
}

export interface ResolvedDatabaseKVStoreConfig extends DatabaseKVStoreConfig {
  database: string
  /** The value of the `namespace` column for the keys of this store: the store name. */
  namespace: string
  /**
   * The build inferred this store on Node. The server keeps this driver regardless of `REDIS_URL`.
   */
  inferred?: true
}

export type ResolvedKVStoreConfig =
  | ResolvedCloudflareKVStoreConfig
  | ResolvedDatabaseKVStoreConfig
  | ResolvedDenoKVStoreConfig
  | ResolvedFsLiteKVStoreConfig
  | ResolvedRedisKVStoreConfig
  | ResolvedUpstashKVStoreConfig

export type KVStoreName = "default" | (string & {})

export interface KVStoresConfig {
  stores: Record<string, KVStoreConfig>
}

export type KVOptions = KVStoreConfig | InferredKVStoreConfig | KVStoresConfig | false

export interface ResolvedKVModuleOptions {
  store: ResolvedKVStoreConfig
  stores?: Record<string, ResolvedKVStoreConfig>
}

export type KVGetAndDeleteErrorCode = "KV_INVALID_KEY" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED" | "KV_OPERATION_UNSUPPORTED"

export type KVGetErrorCode = "KV_INVALID_KEY" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED"

export type KVOperation = "clear" | "delete" | "deleteIfEquals" | "get" | "getAndDelete" | "getMany" | "has" | "increment" | "list" | "lock" | "set" | "setIfAbsent" | "setMany" | "ttl"

/** Codes that KV operations return in the `[error, data]` tuple. Config errors throw instead. */
export type KVErrorCode =
  | "KV_INVALID_CURSOR"
  | "KV_INVALID_CLEAR_OPTIONS"
  | "KV_INVALID_KEY"
  | "KV_INVALID_LIMIT"
  | "KV_INVALID_OPTION"
  | "KV_INVALID_TTL"
  | "KV_INVALID_VALUE"
  | "KV_INVALID_WAIT"
  | "KV_KEY_TOO_LONG"
  | "KV_OPERATION_FAILED"
  | "KV_OPERATION_UNSUPPORTED"
  | "KV_VALUE_TOO_LARGE"

export interface KVListOptions extends PageOptions {
  /** Only keys that start with this text, so `"user"` matches `users:1`. `"users:"` matches the keys below `users`. */
  prefix?: string
  /** Read the value of each key into `item.value`. Default `false`. */
  values?: boolean
}

/** One page that a driver reads: `limit` is set. */
export interface KVPageOptions {
  cursor?: string
  limit: number
  prefix?: string
  /** Include the raw serialized value of each listed key when the driver can read it in the same query. */
  values?: boolean
}

export interface KVClearOptions {
  /** Only keys that start with this text, as in `list()`. Without it, `clear()` deletes every key of the store. */
  prefix?: string
}

/** A Standard Schema, such as a Valibot or Zod schema. `kv.get()` returns its output. */
export interface KVSchema<TOutput = unknown> {
  readonly "~standard": {
    readonly validate: (value: unknown) => KVSchemaResult<TOutput> | Promise<KVSchemaResult<TOutput>>
  }
}

/** What a {@link KVSchema} returns for one value. */
export type KVSchemaResult<TOutput> = { readonly value: TOutput, readonly issues?: undefined } | { readonly issues: readonly unknown[] }

/** The output of a {@link KVSchema}. */
export type KVSchemaOutput<TSchema extends KVSchema> = TSchema extends KVSchema<infer TOutput> ? TOutput : never

/** How `kv.get()` reads a value without a schema: the stored JSON or text, the stored text, or the stored bytes. */
export type KVReadType = "bytes" | "text"

/** The value that `kv.get()` returns for each {@link KVReadType}. */
export interface KVReadTypeMap {
  bytes: Uint8Array
  text: string
}

/** Options of `kv.get()` and `kv.getMany()`. Pass `schema` to check the value, or `type` to read it as text or bytes. */
export type KVGetOptions = { schema: KVSchema, type?: undefined } | { schema?: undefined, type?: KVReadType }

/** Options of `kv.setIfAbsent()`. Other fields return `KV_INVALID_OPTION`. */
export interface KVSetOptions {
  /**
   * How long until the key expires, as a duration such as `"1h"` or `"7 days"`. Every driver expires the key. Cloudflare
   * KV rounds up to whole seconds and keeps the key at least 60 seconds. Pass `ttl` or `expiresAt`, not both.
   */
  ttl?: Duration
  /** When the key expires, as a `Date` in the future. */
  expiresAt?: Date
}

/** JSON data that a key keeps next to its value. Read it with `kv.list()`. Cloudflare KV allows 1024 bytes. */
export type KVMetadata = Record<string, unknown>

/** Options of `kv.set()` and `kv.setMany()`. */
export interface KVWriteOptions extends KVSetOptions {
  /**
   * JSON data that the key keeps next to its value. `kv.list()` returns it. Read `capabilities.metadata` first: a driver
   * without it returns `KV_OPERATION_UNSUPPORTED`. A write without `metadata` removes the metadata of the key.
   */
  metadata?: KVMetadata
}

/** Options of `kv.increment()`. Other fields return `KV_INVALID_OPTION`. */
export interface KVIncrementOptions {
  /** The step, a safe integer. Default `1`. A negative value decreases the counter. */
  by?: number
  /** How long until a new counter expires, such as `"1m"`. */
  ttl?: Duration
}

/** Options of `kv.lock()`. */
export interface KVLockOptions {
  /**
   * How long until the lock expires, so a crashed holder never keeps it, as a duration such as `"30s"`. Pick a value longer than the work. KV does not renew a lock: when the work runs longer than `ttl`, another
   * runner can take the lock.
   */
  ttl: Duration
  /** How long to wait for a held lock, polling with backoff, as a duration such as `"5s"`. Default: no wait, so a held lock returns `{ acquired: false }` at once. */
  wait?: Duration
}

/** Codes that `kv.lock().run()` and `kv.lock().acquire()` return. */
export type KVLockErrorCode = "KV_INVALID_KEY" | "KV_INVALID_TTL" | "KV_INVALID_WAIT" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED" | "KV_OPERATION_UNSUPPORTED"

/** The data of `kv.lock().run()`: the callback's value, or `acquired: false` when another runner held the lock. */
export type KVLockRunResult<T> = { acquired: true, value: T } | { acquired: false }

/** The data of `kv.lock().acquire()`. */
export type KVLockAcquisition =
  | {
    acquired: true
    /**
     * Deletes the lock only when this runner still holds it. Returns `true` when it deleted the lock and `false` when
     * the lock had expired, so another runner can hold it now.
     */
    release(): Promise<Result<boolean, "KV_OPERATION_FAILED">>
  }
  | { acquired: false }

/** A lock on one key. Create it with `kv.lock(key, options)`. */
export interface KVLock {
  /**
   * Takes the lock, runs `fn`, and releases the lock, also when `fn` throws. An error from `fn` is thrown again after
   * the release. Returns `{ acquired: false }` without calling `fn` when another runner holds the lock after `wait`.
   * A release that fails returns `KV_OPERATION_FAILED` after `fn` ran; the lock then expires after `ttl`. When `fn`
   * threw, its error is thrown and the failed release is logged as a warning.
   */
  run<T>(fn: () => T): Promise<Result<KVLockRunResult<Awaited<T>>, KVLockErrorCode>>
  /** Takes the lock and returns a `release()` function. Prefer `run()`, which always releases. */
  acquire(): Promise<Result<KVLockAcquisition, KVLockErrorCode>>
}

/** One entry of `kv.setMany()`. */
export interface KVEntry<T = unknown> {
  key: string
  value: T
}

/** One key of `kv.list()`. */
export interface KVListItem {
  key: string
  /** The value of the key, with `list({ values: true })`. */
  value?: unknown
  /** The metadata of the key, when the driver lists it and the key has some. */
  metadata?: KVMetadata
  /** When the key expires, when the driver lists it and the key expires. Read one key with `kv.ttl()`. */
  expiresAt?: Date
}

/** One page of `kv.list()`. `cursor` is `null` after the last page. */
export type KVListPage = Page<KVListItem>

/** What a driver reads for one listed key. */
export interface KVItemDetails {
  /** Milliseconds since the Unix epoch. */
  expiresAt?: number
  metadata?: KVMetadata
}

/** One page that a driver reads. `cursor` is absent after the last page. */
export interface KVDriverPage {
  keys: string[]
  cursor?: string
  details?: Map<string, KVItemDetails>
  values?: Map<string, string>
}

/** The expiry of one key: `null` when the key does not expire. */
export interface KVExpiry {
  expiresAt: Date | null
}

/**
 * Each method returns `[error, data]`. `error.code` is one of the codes in the method type.
 * Config errors, for example an unknown store name, throw.
 */
export interface KVStorage {
  /** What the driver of this store can do. A method that needs a `false` flag returns `KV_OPERATION_UNSUPPORTED`. */
  readonly capabilities: KVCapabilities
  clear(options?: KVClearOptions): Promise<Result<void, "KV_INVALID_CLEAR_OPTIONS" | "KV_INVALID_KEY" | "KV_OPERATION_FAILED">>
  delete(key: string): Promise<Result<void, "KV_INVALID_KEY" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED">>
  /**
   * Deletes the key only when its value equals `expected`, in one atomic step. Returns `true` when this call deleted it.
   * KV compares the stored text with `expected` serialized as `set()` stores it, so `{ a: 1, b: 2 }` and
   * `{ b: 2, a: 1 }` are different values. Use it to free a token that only its owner may free.
   * Read `capabilities.deleteIfEquals` first: a driver without it returns `KV_OPERATION_UNSUPPORTED`.
   */
  deleteIfEquals<T = unknown>(key: string, expected: T): Promise<Result<boolean, "KV_INVALID_KEY" | "KV_INVALID_VALUE" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED" | "KV_OPERATION_UNSUPPORTED">>
  /**
   * Reads a value. Without options, it returns the stored JSON or text as `unknown`. Pass `{ schema }` to check it and
   * get the schema output, `{ type: "text" }` to read the stored text, or `{ type: "bytes" }` to read the bytes. A stored
   * value that does not match `schema` returns `KV_INVALID_VALUE`, with the issues in `error.cause`.
   */
  get<TSchema extends KVSchema>(key: string, options: { schema: TSchema }): Promise<Result<KVSchemaOutput<TSchema> | null, KVGetErrorCode | "KV_INVALID_VALUE">>
  get<TType extends KVReadType>(key: string, options: { type: TType }): Promise<Result<KVReadTypeMap[TType] | null, KVGetErrorCode>>
  get(key: string): Promise<Result<unknown, KVGetErrorCode>>
  /** Reads many keys as `get()` does, in the order of `keys`, with `null` for a missing key. */
  getMany<TSchema extends KVSchema>(keys: readonly string[], options: { schema: TSchema }): Promise<Result<Array<KVSchemaOutput<TSchema> | null>, KVGetErrorCode | "KV_INVALID_VALUE">>
  getMany<TType extends KVReadType>(keys: readonly string[], options: { type: TType }): Promise<Result<Array<KVReadTypeMap[TType] | null>, KVGetErrorCode>>
  getMany(keys: readonly string[]): Promise<Result<unknown[], KVGetErrorCode>>
  /** Reads a key and deletes it in one atomic step. `{ type: "text" }` reads the stored text. */
  getAndDelete(key: string, options: { type: "text" }): Promise<Result<string | null, KVGetAndDeleteErrorCode>>
  getAndDelete(key: string): Promise<Result<unknown, KVGetAndDeleteErrorCode>>
  has(key: string): Promise<Result<boolean, "KV_INVALID_KEY" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED">>
  /**
   * Atomically adds `by` to a counter and returns the new count. A missing key counts from `0`. `by` is `1` by default
   * and can be negative. `ttl`, a duration such as `"1m"`, applies only when the counter is created; without it, the
   * counter does not expire.
   * Read `capabilities.increment` first: a driver without it returns `KV_OPERATION_UNSUPPORTED`.
   */
  increment(key: string, options?: KVIncrementOptions): Promise<Result<number, "KV_INVALID_KEY" | "KV_INVALID_OPTION" | "KV_INVALID_TTL" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED" | "KV_OPERATION_UNSUPPORTED">>
  /** Lists the keys of the store, with `limit` keys per page. Pass the `cursor` of a page to read the next one. */
  list(options?: KVListOptions): Promise<Result<KVListPage, "KV_INVALID_CURSOR" | "KV_INVALID_KEY" | "KV_INVALID_LIMIT" | "KV_OPERATION_FAILED">>
  /**
   * When a key expires. Returns `null` when the key does not exist and `{ expiresAt: null }` when it does not expire.
   * Read `capabilities.readExpiry` first: a driver without it returns `KV_OPERATION_UNSUPPORTED`.
   */
  ttl(key: string): Promise<Result<KVExpiry | null, "KV_INVALID_KEY" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED" | "KV_OPERATION_UNSUPPORTED">>
  /**
   * A lock on `key` that one runner holds at a time, across server processes that share the store. It writes a random
   * owner token with `setIfAbsent()` and a TTL, and frees it with `deleteIfEquals()`, so a runner never deletes a lock
   * that another runner took after it expired. Nothing renews a lock.
   * Read `capabilities.lock` first: a driver without it returns `KV_OPERATION_UNSUPPORTED`.
   */
  lock(key: string, options: KVLockOptions): KVLock
  /**
   * Writes a value. `{ ttl }` expires it after a duration such as `"1h"`, and `{ expiresAt }` at a `Date`; without
   * either, the value stays until you delete or replace it. `{ metadata }` keeps JSON data next to the value.
   * Every driver returns `KV_KEY_TOO_LONG` for a key above 512 UTF-8 bytes. Cloudflare KV stores also return
   * `KV_VALUE_TOO_LARGE` before a write that Cloudflare rejects.
   * A string value with a NUL character returns `KV_INVALID_VALUE` on every driver, before any provider call.
   */
  set<T = unknown>(key: string, value: T, options?: KVWriteOptions): Promise<Result<void, "KV_INVALID_KEY" | "KV_INVALID_OPTION" | "KV_INVALID_TTL" | "KV_INVALID_VALUE" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED" | "KV_OPERATION_UNSUPPORTED" | "KV_VALUE_TOO_LARGE">>
  /**
   * Writes many keys in one call. `options` works as in `set()` and applies to every entry. When a key is in `entries`
   * more than once, the last entry wins. A `value` of `undefined` deletes the key after all writes succeed.
   * On failure, KV waits for active calls before returning the error. Completed changes stay in the store.
   * Redis sends one pipeline. The `database` driver writes in batches. Other stores write up to 16 keys at a time.
   * Cloudflare KV checks every entry against the Workers KV limits before the first write.
   */
  setMany<T = unknown>(entries: readonly KVEntry<T>[], options?: KVWriteOptions): Promise<Result<void, "KV_INVALID_KEY" | "KV_INVALID_OPTION" | "KV_INVALID_TTL" | "KV_INVALID_VALUE" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED" | "KV_OPERATION_UNSUPPORTED" | "KV_VALUE_TOO_LARGE">>
  /**
   * Writes the value only when the key has no value, in one atomic step.
   * Returns `true` when this call wrote the value and `false` when the key already had one.
   * Read `capabilities.setIfAbsent` first: a driver without it, such as Cloudflare KV, returns `KV_OPERATION_UNSUPPORTED`.
   */
  setIfAbsent<T = unknown>(key: string, value: T, options?: KVSetOptions): Promise<Result<boolean, "KV_INVALID_KEY" | "KV_INVALID_OPTION" | "KV_INVALID_TTL" | "KV_INVALID_VALUE" | "KV_KEY_TOO_LONG" | "KV_OPERATION_FAILED" | "KV_OPERATION_UNSUPPORTED">>
  /** Selects a named KV store. `{ mode: "read" }` returns a handle without write methods. */
  store(name: KVStoreName, options?: { mode?: "write" }): KVStorage
  store(name: KVStoreName, options: { mode: "read" }): ReadonlyKVStorage
  store(name: KVStoreName, options?: KVStoreOptions): KVStorage | ReadonlyKVStorage
}

/** Options of `kv.store()`. */
export interface KVStoreOptions {
  /** `"read"` returns a handle without write methods. Defaults to `"write"`. */
  mode?: "read" | "write"
}

/**
 * KV handle from `kv.store(name, { mode: "read" })`, with only `get()`, `getMany()`, `has()`, `list()`, and `ttl()`.
 * It limits this API, not the host: the KV binding or provider token keeps full access, so it is not a security
 * boundary against code that reads the binding directly.
 */
export interface ReadonlyKVStorage {
  readonly capabilities: KVCapabilities
  get: KVStorage["get"]
  getMany: KVStorage["getMany"]
  has: KVStorage["has"]
  list: KVStorage["list"]
  ttl: KVStorage["ttl"]
}
