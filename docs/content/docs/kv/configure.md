---
title: KV configuration
description: Configure the default KV store, add named stores, and pick the driver each host uses in production.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Configuration options

Configure one default store, or add named stores with `kv.stores`. The driver is the backend that holds the values.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    kv: {
      stores: {
        default: { driver: 'fs-lite' },
        rateLimit: { driver: 'upstash' },
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      kv: {
        stores: {
          default: { driver: 'fs-lite' },
          rateLimit: { driver: 'upstash' },
        },
      },
    }),
  ],
})
```
:::
::

| Shape | Description |
| --- | --- |
| `kv: false` | Turns KV off. |
| `kv: { driver: 'fs-lite', base?: string }` | Saves values as local files. Default `base`: `.vitehub/data/kv` for the default store and `.vitehub/data/kv-stores/<store>` for a named store, so stores never share keys. |
| `kv: { driver: 'cloudflare', binding?: string, namespaceId?: string, namespaceName?: string }` | Uses Cloudflare KV. Default `binding`: `KV`. `namespaceId` can come from `KV_NAMESPACE_ID`. |
| `kv: { driver: 'deno-kv', path?: string }` | Uses native Deno KV through `Deno.openKv()`. |
| `kv: { driver: 'redis', url?: string, base?: string }` | Uses Redis 6 or later over TCP. Default `url`: `env:REDIS_URL`, read when the store starts. `env:<NAME>` reads another variable; a literal URL enters the build output. `base` prefixes keys (default `vitehub:kv:<store>`) so non-ViteHub keys stay separate and `kv.clear()` deletes only this store. Two apps on one Redis database share the default prefix, so give each app its own database or `base`. |
| `kv: { driver: 'database', database?: string }` | Stores keys in the `vitehub_kv` table of a Database (default: `default`), creating the table if missing. On UTF-8 Postgres databases with the libc locale `C` or `POSIX` and the default key collation, prefix lists use the standard KV primary key. Other UTF-8 Postgres databases use the extra index `vitehub_kv_key_bytes`. If the app role cannot create it, prefix lists still work but can be slower. Non-UTF-8 databases use substring matching for prefix lists and clears. Supports Postgres (postgres.js, node-postgres, or PGlite), libSQL, and native D1 bindings or sessions, not D1 over HTTP. On Cloudflare, [use a D1 binding for atomic operations](/docs/kv/limits-and-errors#kv_operation_unsupported). |
| `kv: { driver: 'upstash', url?: string, token?: string, base?: string }` | Uses Upstash REST KV. Reads `KV_REST_API_URL` and `KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` when the first pair is unset. `base` defaults to `vitehub:kv:<store>`, so `kv.clear()` deletes only this store. Upstash requires whole seconds, so KV rounds TTLs up. |
| `kv: { remote?: boolean }` | Infers the driver from the host and the env. `remote: true` lets `vite dev` use the inferred hosted store. See [Development stays local](#development-stays-local). |
| `kv: { stores: Record<string, KVStoreConfig> }` | Defines named KV Stores. `stores.default` is required. |

`cloudflare` and `upstash` stores also accept `remote`. Builds ignore it.

A store takes only the keys in its row. Another key fails with `KV_UNKNOWN_STORE_OPTION`, also when a variable or another file builds the config, where TypeScript does not check it. For example, `kv: { binding: 'KV' }` without `driver` fails, because the inferred store would ignore `binding`. Set `driver: 'cloudflare'` to use it.

## Providers

| Provider | Driver | Default resolution in a build |
| --- | --- | --- |
| Redis | `redis` | Selected with `driver: 'redis'`; the server reads the URL at runtime. |
| Database | `database` | Used on Node when the app has a Postgres Default Database. |
| Local filesystem | `fs-lite` | Used on Node when neither applies. |
| Cloudflare KV | `cloudflare` | Used on Cloudflare hosting. |
| Deno KV | `deno-kv` | Used on Deno hosting. |
| Upstash | `upstash` | Used when Upstash env vars are present during the build or when Vercel hosting is detected. |

### Node picks a shared store

Several Node processes share KV keys only through a shared store. Without a `driver`, a Node build picks `database` when the app has a Postgres Default Database (reading the Database integration's resolved configuration without running it), else `fs-lite` in `.vitehub/data/kv` (one host only).

ViteHub selects the driver at build time. To use Redis, set `kv: { driver: 'redis' }` and provide the same `REDIS_URL` on every process. A missing URL fails instead of falling back to another store. Setting `REDIS_URL` for another service does not move KV keys or change the driver. When a Node or Vercel build has no `driver` and sees `REDIS_URL` or a `rediss://` `KV_URL`, the build prints [`KV_REDIS_URL_UNUSED`](/docs/kv/diagnostics/kv_redis_url_unused) and writes it to `.vitehub/hints.json` with the fix: `kv: { driver: 'redis' }`, or `kv: { driver: 'redis', url: 'env:KV_URL' }`. Apps migrating from NuxtHub need this line if they kept KV in Redis.

`vitehub inspect definitions --kind kv` and `vitehub kv list` report the selected driver. `vitehub({ dataDir })` selects `fs-lite` in that directory. `vite dev` keeps the inferred store on `fs-lite`.

The Nitro cache follows KV with `cache: { driver: 'kv' }`, sharing cached responses too. See [Nitro cache in KV](#nitro-cache-in-kv).

`fs-lite` writes each key as one file in `base`, prefixed with `key-`. It URL-escapes `%` and `:`, and escapes a trailing `.` as `%2E` when the key ends in `..` (`signups:reset-at` becomes `key-signups%3Areset-at`). If the file name exceeds 255 UTF-8 bytes, `fs-lite` uses `hash-` followed by the key's SHA-256 hex digest and records the original key in a hidden layout folder. This lets `fs-lite` support the 512-byte KV key limit.

The hidden folder inside `base` also holds expiry times for keys written with `ttl`. Reads, `has()`, and `list()` treat expired keys as missing and delete their files. The file lock for atomic operations and `lock()` stays in the same folder and covers one host only. Only `base` needs write access. Copies and backups must include hidden files.

## Development stays local

In `vite dev` (and `nuxt dev`), a KV store is local unless it sets `remote: true`. Upstash env vars in `.env` and the Vercel host do not select Upstash in development. The inferred store is `fs-lite` in `.vitehub/data/kv`.

On the Cloudflare host, a store uses the KV binding of the dev runtime when there is one, for example on the workerd runner (`nitro.devServer.runner: 'miniflare'`). That binding is a local emulation. Nitro's default Node runner has no binding, so the store uses `fs-lite` in `.vitehub/data/kv-cloudflare/<binding>`. It applies the [Workers KV limits](/docs/kv/limits-and-errors#limits), raises a `ttl` below 60 seconds to 60, and does not support `setIfAbsent()`, like Cloudflare KV.

Set `remote: true` to use the real store in development:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    kv: { remote: true },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vitehub({ kv: { remote: true } })],
})
```
:::
::

::warning
Writes from `vite dev` then change real data. The development server prints `KV store "default" is remote` on the first operation, and `vitehub inspect definitions --kind kv` shows `Development: Remote`.
::

With `remote: true`, development infers the driver as a build does: Upstash env, or the Vercel or Cloudflare host. On Cloudflare, ViteHub writes `remote: true` on the generated Wrangler KV binding, so the dev runtime connects the binding to the real namespace. This needs a runner that provides bindings. Use `remote: true` on the store instead of `experimental_remote` in your own `kv_namespaces`.

Upstash credentials in development can come from Vite's `.env` files for the current mode and `envDir`. Existing process environment values take precedence. These credentials stay in the development server runtime.

Development honors an explicit `driver`: an `upstash` store connects to Upstash and prints the notice. Only driver inference and the Cloudflare fallback check `remote`. Builds ignore `remote`. `remote: true` with `fs-lite` or `deno-kv`, `remote: false` with `upstash`, and `remote: true` in development without a hosted store fail with [`KV_REMOTE_CONFLICT`](/docs/kv/limits-and-errors#kv_remote_conflict).

## Seed values

A seed file holds a starting value, such as the default tasks of a demo. Put one JSON file for each key in `server/seed/kv/`:

```json [server/seed/kv/habits.json]
[
  { "title": "Water the plants", "done": false },
  { "title": "Call the supplier", "done": true }
]
```

Start `vite dev`, then write the files to the default store:

```bash [Terminal]
pnpm vitehub seed kv
```

```txt [Output]
Created key habits in store default (object).
```

The key is the path without its extension, so `server/seed/kv/settings/theme.json` writes `settings/theme`. `.json` files store JSON values; other files, such as `welcome.txt`, store strings. `vitehub seed` skips dotfiles and overwrites existing keys on every run.

Without `--remote`, `vitehub seed` writes the stores of the running dev server. With `--remote`, it writes the deployed app at `--url`, or at `vitehub({ publicUrl })`, like `vitehub kv set --url`. Only the default store has seed files. `pnpm vitehub seed` also runs the [Database](/docs/database/manage-data#seed-data) and [Blob](/docs/blob/configure#seed-files) seeds.

## Nitro cache in KV

::copy-prompt
Keep the Nitro cache of this app in KV with `cache: { driver: 'kv' }`, and turn on KV if it is off. Follow https://vitehub.dev/docs/kv/configure#nitro-cache-in-kv
::

Nitro keeps entries from `defineCachedFunction()`, `defineCachedEventHandler()`, and route rule caches in its `cache` storage. By default, that is memory in each server instance. Set `cache: { driver: 'kv' }` to keep them in the default KV store:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'cloudflare', kv: true, cache: { driver: 'kv' } },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vitehub({ host: 'cloudflare', kv: true, cache: { driver: 'kv' } })],
})
```
:::
::

- Cache keys start with `nitro-cache:`, apart from your keys. `base` changes the prefix. Development uses the dev store.
- Nitro sends each entry's `maxAge` as the TTL. Cloudflare KV keeps entries at least 60 seconds. Redis, the `database` driver, Upstash, Deno KV, and `fs-lite` expire them on time. Nitro checks the age on each read, so it never serves an expired entry as fresh.
- The build fails when `kv` is not enabled.
- A `cache` mount in `nitro.kv` (`nitro.storage` in Nuxt) wins over this option.
- [Cache tags and `staleIfError`](/docs/guides/cache-server-results) work with this driver too.
- The Console Cache section and `vitehub cache` list, read, and invalidate the entries. See [Read and invalidate the cache](/docs/cli/primitives#read-and-invalidate-the-cache).
