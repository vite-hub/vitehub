---
title: KV server API
description: Read, write, and delete KV keys from server code, and close stores when the app shuts down.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `kv` from `vite-hub/kv` | Read and write the default store or a named store. |
| `disposeKVStores` from `vite-hub/kv` | Close all cached stores in a shutdown hook. |
| `getKVStoreDriver` from `vite-hub/kv` | Name the configured driver that a store uses in this server process. Driver selection occurs at build time; Rate Limit reads it at boot without opening a store connection. App tests return `fs-lite`. |
| `hubKV` from `@vite-hub/kv/vite` | The plugin that `vitehub({ kv })` adds, for `vitehub()` and library authors. |
| `kvStorageDriver` from `@vite-hub/kv/vite` | The unstorage driver over a KV store, for a module that takes a driver name. |
| `resolveKVViteConfig` from `@vite-hub/kv/vite` | Resolve the KV config by hand. |

`vite-hub/kv` also exports all driver, store, module, and storage types.

## Use it at runtime

Import `kv` in server code to save and read values.

```ts [server/api/settings.put.ts]
import { defineEventHandler, readBody } from 'vite-hub/server'
import { kv } from 'vite-hub/kv'

export default defineEventHandler(async (event) => {
  const [error] = await kv.set('settings', await readBody(event))
  if (error) throw error
  return { ok: true }
})
```

```ts [server/api/settings.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { kv } from 'vite-hub/kv'

export default defineEventHandler(async () => {
  const [error, settings] = await kv.get('settings')
  if (error) throw error
  return { settings }
})
```

When your config has more than one store, select one by name.

```ts [server/tenant-preferences.ts]
import { kv } from 'vite-hub/kv'

const preferences = kv.store('tenant-preferences')

export async function savePreferences(tenantId: string, value: unknown) {
  const [error] = await preferences.set(tenantId, value)
  if (error) throw error
}
```

### Read and write many keys

`kv.setMany(entries)` writes an array of `{ key, value }` entries. `kv.getMany(keys)` returns one value per key in the order you requested. Missing keys return `null`. Pass a schema to check the stored values and infer their type.

```ts [server/profiles.ts]
import * as v from 'valibot'
import { kv } from 'vite-hub/kv'

const profile = v.object({ name: v.string() })

export async function updateProfiles() {
  const [writeError] = await kv.setMany([
    { key: 'profile:ada', value: { name: 'Ada' } },
    { key: 'profile:grace', value: undefined },
    { key: 'profile:linus', value: { name: 'Linus' } },
  ], { ttl: '1h' })
  if (writeError) throw writeError

  const keys = ['profile:ada', 'profile:grace', 'profile:linus']
  const [readError, profiles] = await kv.getMany(keys, { schema: profile })
  if (readError) throw readError
  return profiles // [{ name: 'Ada' }, null, { name: 'Linus' }]
}
```

The options match `get()` and `set()` and apply to every key. In `setMany()`, the last entry for each normalized key wins. For example, `profile/ada` and `profile:ada` name the same key. KV deletes keys with an `undefined` value only after all writes succeed.

If a call fails, KV skips the remaining work and waits for active calls to finish. It returns the first error. Completed changes stay in the store. Use a Database transaction when all changes must succeed together.

The table covers text and JSON values. Byte reads in `getMany()` and deletes in `setMany()` use one call per key, up to 16 at a time.

| Driver | `getMany()` | `setMany()` |
| --- | --- | --- |
| `redis` | `MGET`, 1000 keys per command. | One pipeline. |
| `database` | Up to 200 keys per `SELECT`, or 99 on D1. | Up to 200 entries per `INSERT ... ON CONFLICT`. D1 writes 25 per statement, or 20 with a TTL. |
| `upstash` | `MGET`, 1000 keys per command. | One request per entry, 16 at a time. |
| `cloudflare` | One bulk `get()` per 100 keys. | One `put()` per entry, 16 at a time. It checks every entry against the [Workers KV limits](/docs/kv/limits-and-errors#limits) before it writes any. |
| `deno-kv`, `fs-lite` | One read per key, 16 at a time. | One write per key, 16 at a time. |

### Read-only handles

Pass `{ mode: 'read' }` to `kv.store()` for code that only reads. The handle has `get()`, `getMany()`, `has()`, and `list()`. Write methods (`set()`, `setMany()`, `setIfAbsent()`, `delete()`, `deleteIfEquals()`, `clear()`, `increment()`, `getAndDelete()`, `lock()`) are type errors and absent at runtime. The default store is `kv.store('default', { mode: 'read' })`.

```ts [server/api/flags.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { kv } from 'vite-hub/kv'

const flags = kv.store('default', { mode: 'read' })

export default defineEventHandler(async () => {
  const [error, value] = await flags.get('flags')
  if (error) throw error
  // flags.set() is a type error.
  return value
})
```

`mode` defaults to `'write'`. Another value throws [`KV_INVALID_STORE_MODE`](/docs/kv/limits-and-errors#kv_invalid_store_mode).

::warning
The mode limits this API, not the host. The Cloudflare KV binding, the Upstash token, and `fs-lite` files keep full access, and code can still import the full `kv`. It is not a security boundary. Use it to show intent and keep writes out of read-only code.
::

The `redis`, `database`, `upstash`, and `fs-lite` drivers provide atomic single-use reads and counters. The `fs-lite` driver supports these operations on one host only:

```ts [server/verification.ts] fragment
const [consumeError, token] = await kv.getAndDelete('verification:token')
if (consumeError) throw consumeError

const [incrementError, attempts] = await kv.increment('rate-limit:user', { ttl: '1m' })
if (incrementError) throw incrementError
```

Use `setIfAbsent()` for single-use tokens, such as upload tickets, invite codes, and nonces. It writes only when the key is empty, in one atomic step. It returns `true` to the one call that wrote:

```ts [server/api/uploads/[ticket].put.ts] fragment
const [claimError, claimed] = await kv.setIfAbsent(`uploads:${ticket}`, 1, { ttl: '10m' })
if (claimError) throw claimError
if (!claimed) throw new HTTPError({ status: 409, message: 'Ticket already used' })
```

`setIfAbsent()` needs a value: `undefined` returns `KV_INVALID_VALUE`, because it cannot mean "remove" as in `set()`. Do not use `kv.get()` then `kv.set()`: two requests can both see a missing key and both write.

| Driver | `setIfAbsent()` |
| --- | --- |
| `redis` | Atomic. One `SET NX` command, with `PX` when you pass `ttl`. |
| `database` | Atomic. One `INSERT ... ON CONFLICT` statement that also replaces an expired key. Works with Postgres, libSQL, and native D1 bindings or sessions, not D1 over HTTP. Expiry uses the clock of the Database. |
| `upstash` | Atomic. One `SET NX` command, with `EX` when you pass `ttl`. |
| `deno-kv` | Atomic. One commit that checks the key is missing. Deno KV deletes expired keys some time after the TTL, so a key can stay longer than `ttl`. |
| `fs-lite` | Atomic on one disk, also across processes. It writes a temporary file and links it into place, so other calls see the whole value or none. A key with `ttl` expires on time, and a later call can claim it. |
| `cloudflare` | Returns `KV_OPERATION_UNSUPPORTED`. Workers KV is eventually consistent, so two requests can both see a missing key. [Add a claims store on a D1 binding](/docs/kv/limits-and-errors#kv_operation_unsupported). |

`increment()` sets the TTL only when creating the counter. Redis and Upstash round it up to whole seconds. A non-integer value or `Number.MAX_SAFE_INTEGER` returns `KV_OPERATION_FAILED` without modifying the key. Deno KV and Cloudflare KV return `KV_OPERATION_UNSUPPORTED` for `increment()`, and Cloudflare KV also returns it for `getAndDelete()`. `fs-lite` runs both under a single-host file lock so local counters match Redis behavior.

`deleteIfEquals(key, expected)` deletes the key only when it holds `expected`, in one atomic step, and returns `true` when this call deleted it. Use it to free a token that only its owner may free. For a lock, use [`kv.lock()`](#locks), which does this for you:

```ts [server/jobs/report.ts] fragment
const owner = crypto.randomUUID()
const [claimError, claimed] = await kv.setIfAbsent('jobs:report', owner, { ttl: '1m' })
if (claimError) throw claimError
if (claimed) {
  // ... run the job ...
  const [releaseError] = await kv.deleteIfEquals('jobs:report', owner)
  if (releaseError) throw releaseError
}
```

KV compares the stored text with `expected` serialized as `set()` writes it, so objects with different key order do not match. `redis`, `database`, `upstash`, `deno-kv`, and `fs-lite` support it; Cloudflare KV returns `KV_OPERATION_UNSUPPORTED`. Check `kv.capabilities.deleteIfEquals` before calling it. For provider-managed request budgets, use [Rate Limit](/docs/rate-limit).

## Locks

`kv.lock(key, { ttl })` gives a lock that one runner holds at a time, across all server processes that share the store. Use it for a cron job or a sync that must not run twice at once. `run()` takes the lock, calls your function, and releases the lock, also when the function throws:

```ts [server/tasks/daily-report.ts] fragment
const [error, result] = await kv.lock('cron:daily-report', { ttl: '1m' }).run(async () => {
  return await sendDailyReport()
})
if (error) throw error
if (!result.acquired) return // Another runner holds the lock.
console.log(result.value)
```

- `ttl` is required (for example `'1m'`). The lock expires after `ttl` so a crashed runner never holds it forever. Pick a duration longer than the work.
- `wait` is an optional duration, such as `'5s'`. Without it, `run()` returns `{ acquired: false }` immediately when another runner holds the lock. With it, `run()` polls with backoff until the lock frees or `wait` ends.
- Errors thrown by your function propagate after lock release. A failed release returns `KV_OPERATION_FAILED` after your function finishes, and the lock expires after `ttl`.

Each lock writes a random owner token with `setIfAbsent()` and frees it with `deleteIfEquals()`, so an expired holder cannot release another runner's lock.

KV does not renew locks. If work runs longer than `ttl`, another runner can acquire the lock while the first still runs.

When you must hold the lock across code that does not fit in one function, use `acquire()`. Call `release()` in `finally`:

```ts [server/sync.ts] fragment
const [error, lock] = await kv.lock('sync:github', { ttl: '30s', wait: '5s' }).acquire()
if (error) throw error
if (!lock.acquired) return
try {
  await syncGitHub()
}
finally {
  // `true`: deleted. `false`: the lock had expired, so another runner can hold it now.
  const [releaseError, released] = await lock.release()
  if (releaseError || !released) console.warn('sync:github lock expired before the release')
}
```

| Driver | `lock()` |
| --- | --- |
| `redis`, `upstash` | Atomic. `SET NX` with a TTL, and a script that deletes the key only when it holds the owner token. Upstash rounds `ttl` up to whole seconds. |
| `database` | Atomic. One `INSERT ... ON CONFLICT` statement, and one `DELETE` that checks the owner token. Expiry uses the clock of the Database. |
| `fs-lite` | Atomic on one host. A file lock in the store folder guards the claim and the release, so the processes of one host share the lock. Two hosts that mount the same folder do not. Use it in development, app tests, and a single-server deployment. |
| `deno-kv` | Atomic. One commit that checks the key is missing, and one commit that deletes the key only when it holds the owner token. Deno KV deletes expired keys some time after the TTL, so the lock of a crashed holder can stay longer than `ttl`. |
| `cloudflare` | Returns `KV_OPERATION_UNSUPPORTED`, and does not call your function. Cloudflare KV has no conditional write. |

`kv.capabilities.lock` tells you if the store supports `lock()`. For work that runs longer than you can predict, use a lease, which its holder can renew. See [Locks and leases](/docs/guides/run-one-at-a-time).

## Runtime helper

`kv` implements `KVStorage`.

| Method | Description |
| --- | --- |
| `kv.get(key, { schema? \| type? })` | Reads a value or returns `null`. Pass `schema` to check it, or `type` to read text or bytes, see [Typed reads](#typed-reads). |
| `kv.getMany(keys, { schema? \| type? })` | Reads many keys in one call. Returns one value or `null` per key, in the order of `keys`. See [Read and write many keys](#read-and-write-many-keys). |
| `kv.getAndDelete(key, { type? })` | Atomically returns and deletes a value on `redis`, `database`, Upstash, and `fs-lite` (one host). `{ type: 'text' }` returns the stored text. |
| `kv.set<T>(key, value, { ttl?, expiresAt?, metadata? })` | Writes a value. With `ttl`, a duration such as `'1h'`, or `expiresAt`, a `Date`, every driver expires the value then. With `metadata`, the key keeps JSON data that `list()` returns, when `capabilities.metadata` is true. Without `ttl`, the value stays until you delete or replace it. Other options return `KV_INVALID_OPTION`. |
| `kv.setMany<T>(entries, { ttl?, expiresAt?, metadata? })` | Writes an array of `{ key, value }` entries, with the options of `kv.set()`. Not atomic. |
| `kv.setIfAbsent<T>(key, value, { ttl?, expiresAt? })` | Writes only when the key is empty, in one step. Returns `true` when this call wrote. Not on Cloudflare KV. |
| `kv.has(key)` | Checks whether a key exists. |
| `kv.increment(key, { by?, ttl? })` | Atomically adds `by` (default `1`) to a counter and returns the new count. `ttl` applies when the call creates the counter. On `redis`, `database`, Upstash, and `fs-lite` (one host). |
| `kv.delete(key)` | Deletes one key. |
| `kv.deleteIfEquals<T>(key, expected)` | Atomically deletes the key when it holds `expected`. Returns `true` when this call deleted it. On `redis`, `database`, Upstash, and `fs-lite` (one host). |
| `kv.ttl(key)` | Returns `{ expiresAt }`, with `null` when the key does not expire, or `null` when the key is missing. Needs `capabilities.readExpiry`. |
| `kv.list({ prefix?, limit?, cursor?, values? })` | Returns a page `{ items, cursor }`. Each item is `{ key, value?, metadata?, expiresAt? }`. It lists the keys that start with `prefix`, as text: `'user'` matches `users:alice`, and `'users:'` matches only the keys below `users`. Without `limit`, it returns every key and a `null` cursor. `values: true` reads the value of each key into `item.value`. With `limit`, it reads one page; pass the returned `cursor` to read the next page. On Cloudflare KV, each binding request returns at most 1,000 keys, so a bounded `limit` above 1,000 returns at most 1,000 keys per page; pass the returned `cursor` when present to read the rest. |
| `kv.clear({ prefix? })` | Deletes the keys that start with `prefix`, with the same text match as `list()`. `kv.clear({ prefix: 'users:' })` deletes `users:alice` and keeps `users-old:alice`. Without `prefix`, it deletes every key of the store. The `database` driver uses one statement. Redis and Upstash delete up to 1000 keys per command. Cloudflare KV deletes one key per call. |
| `kv.store(name, options?)` | Selects a named KV Store. `{ mode: 'read' }` returns a [read-only handle](#read-only-handles). |

Every async method returns `[error, value]`, so you need no `try/catch`. `error.code` is typed per method, and `why`, `fix`, and `docs` explain it. Provider failures are `KV_OPERATION_FAILED`, with the provider error in `cause`. Configuration errors, such as an unknown store, throw. Read [Limits and errors](/docs/kv/limits-and-errors) for each code.

Keys are strings such as `users:alice` or `users/alice`. Both `/` and `:` separate segments. A key needs at least one segment, no `.` or `..` segment, and no NUL character, so `''`, `':'`, `'a/../b'`, and `'a\u0000b'` return `KV_INVALID_KEY` before any provider call. A key above 512 UTF-8 bytes returns `KV_KEY_TOO_LONG` on every driver ([Limits](/docs/kv/limits-and-errors#limits)).

A string value with a NUL character, such as `'a\u0000b'`, returns `KV_INVALID_VALUE` from `set()`, `setMany()`, and `setIfAbsent()` on drivers that support the operation. In `setMany()`, this rule applies only to the last entry for each normalized key. Postgres cannot store the character and SQLite cuts the string. A NUL character inside JSON data is valid because JSON writes it as `\u0000`.

## Typed reads

`kv.get()` parses a stored string as JSON, so the string `'123'` reads back as the number `123`, and `'true'` as `true`. Without options, the value is `unknown`. Pass `schema`, any Standard Schema such as Valibot or Zod, to check it and get the typed output:

```ts [server/settings.ts] fragment
import * as v from 'valibot'

const settings = v.object({ theme: v.string() })
const [error, value] = await kv.get('settings', { schema: settings })
// value is { theme: string } | null
```

A stored value that does not match returns `KV_INVALID_VALUE`, with the schema issues in `error.cause`. A missing key is `null` and the schema does not run.

Pass `type` to read the stored form:

| `type` | Returns |
| --- | --- |
| `'text'` | The stored text as a `string`. Objects and arrays come back as JSON text. |
| `'bytes'` | A `Uint8Array`. |

`kv.getMany()` takes the same options. `kv.getAndDelete()` accepts `{ type: 'text' }`. The Upstash client parses JSON first, so on Upstash `'text'` returns the JSON text of the value.

## Use KV from useStorage and Nuxt modules

ViteHub mounts each KV store in Nitro storage. The default store is the mount `kv`, and a named store is `kv-<name>`, for example `kv-sessions`. Store names escape `%`, `:`, `/`, `\\`, and `?` as percent-encoded characters; an empty name uses `%` (for example, `a/b` mounts at `kv-a%2Fb`). The mount and `kv` read and write the same keys, and `ttl` works as in `kv.set()`.

```ts [server/api/visits.get.ts] fragment
import { useStorage } from 'nitro/storage'

export default async () => {
  const storage = useStorage('kv')
  const visits = (await storage.getItem<number>('visits')) ?? 0
  await storage.setItem('visits', visits + 1, { ttl: 3600 })
  return { visits }
}
```

`clear()` on a mount clears only its store. A mount with the same name in `nitro.kv` (or `nitro.storage` in Nuxt) wins.

Nuxt modules that store data in a Nitro mount can use KV this way. For example, set nuxt-og-image's `runtimeCacheStorage` to `'kv'`. For a module that takes an unstorage driver name, such as nuxt-security's `rateLimiter.driver`, pass `kvStorageDriver`:

```ts [nuxt.config.ts] fragment
import { kvStorageDriver } from '@vite-hub/kv/vite'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt', 'nuxt-og-image', 'nuxt-security'],
  vitehub: { kv: true },
  ogImage: { runtimeCacheStorage: 'kv' },
  security: {
    rateLimiter: { driver: { name: kvStorageDriver, options: { base: 'rate-limit' } } },
  },
})
```

The driver options are `store`, a store name (default: the default store), and `base`, a key prefix.

## Application teardown

After the app stops taking new work, call `disposeKVStores()` in your shutdown hook. It closes cached stores, including Redis connections, open filesystem iterators, and Upstash overflow pages. When a store can use Redis, ViteHub registers it on Nitro's `close` hook for you, so the process can exit after a stop signal.

- Calls at the same time share one cleanup promise.
- Cleanup failures reject with an `AggregateError`.
- Later operations create new stores, so restart in-process listings without an old cursor.

In Nitro, register the hook in a server plugin:

```ts [server/plugins/kv-cleanup.ts] fragment
import { definePlugin } from 'nitro'
import { disposeKVStores } from 'vite-hub/kv'

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('close', disposeKVStores)
})
```
