---
title: KV limits and errors
description: Handle KV errors by code, and fix KV configuration, runtime, provider, and tool errors before production.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Handle KV errors

Each KV operation returns `[error, value]`. An error has these fields:

- `code`: the failure name.
- `why`: what went wrong.
- `fix`: what to do.
- `docs`: a link to the code in [KV diagnostics](/docs/kv/diagnostics).
- `cause`: the provider error.

```ts [server/api/settings.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { kv } from 'vite-hub/kv'

export default defineEventHandler(async () => {
  const [error, settings] = await kv.get('settings')
  if (error) {
    console.error(error.code, error.why, error.cause)
    throw error
  }
  return { settings }
})
```

`error.code` is typed per method. For example, `kv.list()` can return `KV_INVALID_CURSOR`, `KV_INVALID_LIMIT`, or `KV_OPERATION_FAILED`, and `kv.get()` `KV_KEY_TOO_LONG` or `KV_OPERATION_FAILED`.

::warning
`JSON.stringify(error)` keeps only `name`, `code`, `why`, `fix`, and `docs`. It drops `cause` and `stack`, because provider errors can contain credentials or private data. Log `cause` only on the server.
::

Configuration errors throw instead, such as an unknown store name or a missing `REDIS_URL` or Upstash variable. A retry cannot help: change the code or the deployment.

| Code | Returned by | Thrown |
| --- | --- | --- |
| `KV_INVALID_CURSOR` | `list()` | |
| `KV_INVALID_LIMIT` | `list()` | |
| `KV_INVALID_TTL` | `increment()`, `lock()`, `set()`, `setMany()`, `setIfAbsent()` | |
| `KV_INVALID_WAIT` | `lock()` | |
| `KV_KEY_TOO_LONG` | `delete()`, `get()`, `getMany()`, `has()`, `set()`, `setMany()` | |
| `KV_VALUE_TOO_LARGE` | `set()`, `setMany()` | |
| `KV_OPERATION_FAILED` | Every method | |
| `KV_OPERATION_UNSUPPORTED` | `deleteIfEquals()`, `getAndDelete()`, `increment()`, `lock()`, `setIfAbsent()` | |
| `KV_INVALID_STORE_MODE` | | When calling `kv.store()` |
| `KV_DATABASE_UNAVAILABLE`, `KV_DENO_KV_UNAVAILABLE`, `KV_DISABLED`, `KV_INVALID_BATCH`, `KV_MISSING_ENV`, `KV_STORE_NOT_FOUND` | | When an operation starts |
| `KV_INVALID_CONFIG`, `KV_INVALID_DRIVER`, `KV_INVALID_REMOTE`, `KV_MISSING_DEFAULT_STORE`, `KV_REMOTE_CONFLICT` | | When Vite reads the config |

See [KV diagnostics](/docs/kv/diagnostics) for the complete list of codes, including validation errors for `clear()`, `set()`, `setIfAbsent()`, `deleteIfEquals()`, and store options.

## Limits

A store with the `cloudflare` driver checks the [Workers KV limits](https://developers.cloudflare.com/kv/platform/limits/) before it calls the binding, and returns a named code instead of `KV_OPERATION_FAILED`. The same check runs in production and in `vite dev` with the Cloudflare host, so a key that Cloudflare rejects fails during development with the same code. When the dev runtime has no binding, the local `fs-lite` store of the Cloudflare host checks the same limits.

| Limit | Cloudflare KV | Code |
| --- | --- | --- |
| Key size, in UTF-8 bytes | 512 bytes | `KV_KEY_TOO_LONG` |
| Value size, after ViteHub serializes the value | 25 MiB | `KV_VALUE_TOO_LARGE` |

Cloudflare KV needs an expiration of at least 60 seconds. ViteHub raises a `ttl` below 60 seconds to 60, also in the local store of `vite dev`, so a short `ttl` does not fail.

Each Cloudflare KV binding `list()` request returns at most 1,000 keys. With `limit`, `kv.list()` caps the binding request at 1,000 keys and returns a `cursor` only when more keys remain. Without `limit`, ViteHub reads the remaining pages and returns every matching key with no cursor.

`fs-lite`, `deno-kv`, and `upstash` do not check these limits. Upstash [limits requests](https://upstash.com/docs/redis/troubleshooting/max_request_size_exceeded) to 10 MB on its Free and Pay as you go plans, and other plans differ. ViteHub does not know your plan, so a larger request fails with `KV_OPERATION_FAILED`.

## See expiry failures in logs

A `database` store deletes expired rows in the background, at most once a minute. A failed delete does not fail the write that started it. With the evlog Nitro module, added through `vitehub({ observability })` or by hand, KV logs each failure as its own evlog event:

```json
{ "level": "warn", "action": "kv", "message": "KV could not delete expired rows", "kv": { "op": "expiry-sweep", "driver": "database", "namespace": "sessions", "code": "SQLITE_BUSY" } }
```

`code` is the `code` of the error, else its class name. When the KV Nitro plugin cannot read the KV configuration at startup, it logs `kv: { op: "read-config" }`. A streak of failed deletes logs once, and a delete that works ends the streak. The event never holds the error's message. Without evlog, or with evlog's `enabled: false`, KV prints the failure to the server console.

## Runtime errors

### KV_INVALID_CURSOR

The `cursor` of `kv.list()` expired, is in use, belongs to another store, or is not valid. `fs-lite` and Upstash keep some cursors in process memory, so a restart or `disposeKVStores()` expires them. Cloudflare KV and Deno KV cursors carry the provider cursor, so another isolate or a restarted process can continue the listing. List again without `cursor`.

### KV_INVALID_LIMIT

`kv.list()` needs `limit` as a positive integer.

### KV_INVALID_TTL

The `ttl` of `kv.increment(key, { ttl })`, `kv.set()`, `kv.setMany()`, `kv.setIfAbsent()`, and `kv.lock()` must be a positive duration string, such as `'1h'` or `'90s'`. A number returns this error. Upstash rounds up to whole seconds.

### KV_INVALID_WAIT

`kv.lock()`'s `wait` needs a duration string, such as `'5s'`. Omit it to return `{ acquired: false }` at once when another runner holds the lock.

### KV_KEY_TOO_LONG

The key is longer than 512 UTF-8 bytes, the Cloudflare KV limit. ViteHub measures the normalized key, so `a/b` counts as `a:b`. A non-ASCII character takes two to four bytes. Use a shorter key, or a hash of a long identifier.

### KV_OPERATION_FAILED

The provider failed. `error.why` names the operation and the store. `error.cause` has the provider error. A retry can help when the provider is back.

### KV_OPERATION_UNSUPPORTED

The driver of the store cannot run the method. `error.data` has the `driver`, the `operation`, and the `reason`. Read `kv.capabilities` (or `kv.store(name).capabilities`) before you call the method:

| Capability | Cloudflare | Database | Deno KV | fs-lite | Redis | Upstash |
| --- | --- | --- | --- | --- | --- | --- |
| `setIfAbsent` | No. Cloudflare KV has no conditional write. | Yes | Yes | Yes. One host. | Yes | Yes |
| `increment` | No. Cloudflare KV has no atomic counter. | Yes | No. Deno KV cannot change a value and keep its expiry. | Yes. One host. | Yes | Yes |
| `getAndDelete` | No. Cloudflare KV has no atomic read and delete. | Yes | Yes | Yes. One host. | Yes | Yes |
| `deleteIfEquals` | No. Cloudflare KV has no conditional delete. | Yes | Yes | Yes. One host. | Yes | Yes |
| `lock` | No. A lock needs `setIfAbsent` and `deleteIfEquals`. | Yes | Yes | Yes. One host. | Yes | Yes |
| `metadata` | Yes | Yes | No. Deno KV keeps one value per key. | Yes | No. Redis keeps one string per key. | No. Upstash keeps one string per key. |
| `readExpiry` | Yes | Yes | No. Deno KV does not return the expiry of an entry. | Yes | Yes | Yes |

Cloudflare KV is eventually consistent. `vitehub inspect capabilities kv` prints the flags and reasons of every driver. For request budgets, use the [Rate Limit primitive](/docs/rate-limit).

On Cloudflare Workers, follow the [D1 binding guide](/docs/guides/cloudflare-d1) to install Database, enable it with `database: true`, and configure a binding for `server/databases/default.ts`. In your [KV store configuration](/docs/kv/configure#configuration-options), keep `stores.default` on `cloudflare` and add `stores.claims` with `{ driver: 'database' }`. Use that store for single-use tokens and locks:

```ts [server/api/digest.post.ts] fragment
import { kv } from 'vite-hub/kv'

const [error, claimed] = await kv.store('claims').setIfAbsent(`digest:${batch}`, runId, { ttl: '1d' })
```

### KV_VALUE_TOO_LARGE

The serialized value is larger than 25 MiB, the Cloudflare KV limit. Store large files in [Blob](/docs/blob) and keep the pathname in KV.

## Configuration errors

### KV_DATABASE_UNAVAILABLE

A `database` store cannot reach its Database. Add a [Database Definition](/docs/database/configure) for the name in `database` (default `"default"` uses `server/databases/default.ts`). The driver needs Postgres (postgres.js, node-postgres, or PGlite), libSQL, or a native D1 binding or session. It does not support D1 over HTTP, including with `remote: true` in development. Use a supported client or select another KV driver.

### KV_DENO_KV_UNAVAILABLE

The `deno-kv` driver needs `Deno.openKv()`. Run on Deno with KV enabled, or pick another driver.

### KV_DISABLED

The runtime has no KV config. Set `kv` in `vitehub()` to `true` or to a KV config.

### KV_INVALID_CONFIG

In `vitehub()`, set `kv: true` for the default store, `kv: { driver: 'redis' }` to choose a driver, or `kv: false` to turn KV off. When you configure named stores, `stores` must be an object.

### KV_INVALID_DRIVER

`kv.driver` is not `cloudflare`, `database`, `deno-kv`, `fs-lite`, `redis`, or `upstash`. The former `cloudflare-kv-binding` is now `cloudflare`. Rename it by hand.

### KV_INVALID_REMOTE

`remote` of a store is not `true` or `false`. Set `remote: true` to use the real store in `vite dev`, or remove it to keep the store local.

### KV_INVALID_BATCH

`kv.getMany()` got something other than an array of keys, or `kv.setMany()` something other than an array of `{ key, value }` entries. KV throws, because the code must change. Pass an array, for example `kv.getMany(['a', 'b'])`.

### KV_INVALID_STORE_MODE

`kv.store(name, { mode })` got a mode other than `'read'` or `'write'`, so KV throws instead of returning a writable handle. Pass `{ mode: 'read' }` for a [read-only handle](/docs/kv/server-api#read-only-handles), or omit `mode`.

### KV_MISSING_DEFAULT_STORE

A config with `kv.stores` must have a `default` store.

### KV_MISSING_ENV

The `upstash` driver needs `KV_REST_API_URL` and `KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, at runtime.

The `redis` driver needs the variable of its `url`, `REDIS_URL` by default, in the server environment when the store starts.

### KV_REMOTE_CONFLICT

In `vite dev`, `remote` conflicts with the driver of the store. `remote: true` cannot apply to `fs-lite` or `deno-kv`, which are local, or to an inferred store that has no hosted store to use. `remote: false` cannot apply to `upstash`, which is always remote. Remove `remote`, or select another driver. Builds ignore boolean `remote` flags. See [Development stays local](/docs/kv/configure#development-stays-local).

### KV_STORE_NOT_FOUND

`kv.store(name)` uses a name that is not in `kv.stores`.

## Provider and tool errors

A KV operation does not return these errors.

### KV_INVALID_COUNTER

The Database driver cannot increment the stored value because it is not a canonical integer below `Number.MAX_SAFE_INTEGER`. The value stays unchanged. This diagnostic is the `cause` of `KV_OPERATION_FAILED`. Delete the key or replace it with a valid integer, then retry.

### KV_PROVIDER_INVALID_RESPONSE

The provider returned a page or value that ViteHub cannot use. It is the `cause` of `KV_OPERATION_FAILED`. Retry. If it fails again, open an issue with the driver name.

### KV_PROVISION_FAILED

`vitehub provision run` got a Cloudflare response that it cannot use. Run it again with `--dry-run` and check the Cloudflare token permissions.

### KV_CLI_USAGE

`vitehub kv` got an option or value that it cannot use. Run `vitehub kv --help`.
