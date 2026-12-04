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

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'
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
    nitro(),
  ],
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
| `kv: { driver: 'redis', url?: string, base?: string }` | Uses a Redis 6 or later server over TCP. Default `url`: `env:REDIS_URL`, which the server reads when the store starts. `env:<NAME>` reads another variable. A literal URL goes into the build output. `base` prefixes the keys. Default `base`: `vitehub:kv:<store>`, so keys that are not ViteHub's stay apart, and `kv.clear()` deletes only this store. Two ViteHub apps on one Redis database share the default, so give each app its own database or `base`. |
| `kv: { driver: 'database', database?: string }` | Keeps the keys in the table `vitehub_kv` of a Database. Default `database`: `default`. The store creates the table when it is missing. Works with Postgres (postgres.js, node-postgres, or PGlite), libSQL, and native D1 bindings or sessions, not D1 over HTTP. On Cloudflare, [use a D1 binding for atomic operations](/docs/kv/limits-and-errors#kv_unsupported_operation). |
| `kv: { driver: 'upstash', url?: string, token?: string, base?: string }` | Uses Upstash REST KV. Values can come from `KV_REST_API_URL` and `KV_REST_API_TOKEN`, or from `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` when the first pair is unset. `base` prefixes the keys, as for `redis`. Default `base`: `vitehub:kv:<store>`, so `kv.clear()` deletes only this store. Upstash takes whole seconds, so KV rounds a TTL up. |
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

Several Node processes share KV keys only through a shared store. Without a `driver`, a Node build picks the store in this order:

1. `database` when the app has a Default Database on Postgres. The build reads the Database integration's resolved configuration, without running the Database.
2. `fs-lite` in `.vitehub/data/kv`, which only one host can read.

The driver is selected at build time. To use Redis, set `kv: { driver: 'redis' }` and supply the same `REDIS_URL` on every process. A missing URL fails instead of falling back to another store. Setting `REDIS_URL` for another service does not move KV keys or change its driver. When a Node or Vercel build without a `driver` has `REDIS_URL`, or a `KV_URL` that starts with `rediss://`, the build reports the hint [`KV_REDIS_URL_UNUSED`](/docs/kv/diagnostics/kv_redis_url_unused) in its output and in `.vitehub/hints.json`, with the fix: `kv: { driver: 'redis' }`, or `kv: { driver: 'redis', url: 'env:KV_URL' }` for `KV_URL`. Apps that move from NuxtHub need this line if they kept KV in Redis.

`vitehub inspect definitions --kind kv` and `vitehub kv list` report the selected driver. `vitehub({ dataDir })` selects `fs-lite` in that directory. `vite dev` keeps the inferred store on `fs-lite`.

The Nitro cache follows KV with `cache: { driver: 'kv' }`, so cached responses are shared too. See [Nitro cache in KV](#nitro-cache-in-kv).

`fs-lite` writes each key as one file in `base`. The file name starts with `key-`, followed by the key with `%` and `:` escaped as in a URL, and a final `.` escaped as `%2E` when the key ends in `..`, so `signups` and `signups:reset-at` are the files `key-signups` and `key-signups%3Areset-at`. This prefix keeps application keys separate from migration metadata and temporary files. Most file systems limit a file name to 255 bytes, so an escaped key longer than 251 bytes fails with `KV_OPERATION_FAILED`. Earlier versions wrote `a:b` as the file `a/b`. The store moves those files to their new names when it opens the folder and preserves literal `%` characters in old key names. It keeps a hidden layout record and metadata folder in `base`. A key written with `ttl` also has its expiry time in the metadata folder. After that time, reads, `has()`, and listings treat the key as missing and delete its file. Keys without an expiry file, such as keys from earlier versions, do not expire. The file lock that guards the migration, `setIfAbsent()`, `increment()`, `getAndDelete()`, `deleteIfEquals()`, and `lock()` stays in that folder, so only `base` needs write access. That lock holds for the processes of one host only. Copies and backups must preserve hidden files and hard links; follow the procedure below before opening a copied store.

### Move an fs-lite store

Stop all processes that use the store before you move it. The hidden layout record and its workspace marker must remain hard links to the same file. This identity separates migration state from application keys. An ordinary `cp -R` breaks it and can make existing keys inaccessible.

On Linux with GNU Coreutils, copy the whole folder with `cp -a`. The destination must be a new path. Verify the hard links before you open the copy:

```sh
copy=/path/to/kv-copy
cp -a -- /path/to/kv "$copy" || exit 1
for record in "$copy"/.unstorage-tmp-vitehub-layout-v1*; do
  workspace=$(cat "$record") || exit 1
  test "$record" -ef "$copy/$workspace/.unstorage-tmp-vitehub-record" || exit 1
done
```

The loop also checks records with a numeric suffix. If any command fails, keep the original store and create a new copy with a tool that preserves hard links. Do not open the failed copy. On other systems, use a backup tool that preserves hidden files and hard links, and verify that the copied record and marker have the same file identity before opening the store.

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

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'

export default defineConfig({
  plugins: [vitehub({ kv: { remote: true } }), nitro()],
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

An explicit `driver` is honored in development as before: an `upstash` store uses Upstash and prints the notice. Only inference and the Cloudflare fallback depend on `remote`. Builds ignore `remote`, so the build output does not change. `remote: true` with `fs-lite` or `deno-kv`, `remote: false` with `upstash`, and `remote: true` in development without a hosted store fail with [`KV_REMOTE_CONFLICT`](/docs/kv/limits-and-errors#kv_remote_conflict).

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

The key is the path without its extension, so `server/seed/kv/settings/theme.json` is the key `settings/theme`. A `.json` file is a JSON value. Any other file, such as `welcome.txt`, is a string. Files that start with `.` are skipped. The command writes each value again on every run, so it replaces a value that the app changed.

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

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'cloudflare', kv: true, cache: { driver: 'kv' } }), nitro()],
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
