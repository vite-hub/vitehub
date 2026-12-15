# @vite-hub/kv

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="Vite" src="https://img.shields.io/static/v1?label=Vite&amp;message=config&amp;color=blue">
  <img alt="KV" src="https://img.shields.io/static/v1?label=KV&amp;message=stores&amp;color=blue">
</p>

`@vite-hub/kv` gives server code one small-state API for settings, flags, cache entries, and JSON-like records. The same code runs on `fs-lite`, Deno KV, Cloudflare KV, Upstash, Redis, and the app's Database.

## Install

```sh
pnpm add vite-hub @vite-hub/kv
```

Add `@upstash/redis` for the Upstash driver. The `redis` driver uses `ioredis`, which KV installs, and needs Redis 6 or later.

## Use it

```ts
// server/api/settings.put.ts
import { kv } from "@vite-hub/kv"
import * as v from "valibot"
import { defineEventHandler, readBody } from "h3"

const settings = v.object({ theme: v.string() })

export default defineEventHandler(async (event) => {
  const [writeError] = await kv.set("settings", await readBody(event), { ttl: "7d", metadata: { by: "api" } })
  if (writeError) throw writeError

  const [readError, value] = await kv.get("settings", { schema: settings })
  if (readError) throw readError
  return value
})
```

Every method returns `[error, value]`. `error.code` is typed per method, and `why`, `fix`, and `docs` explain it. A configuration error, such as an unknown store, throws.

```ts
// vite.config.ts
import { vitehub } from "vite-hub"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [vitehub({ kv: { driver: "fs-lite", base: ".vitehub/data/kv" } })],
})
```

Config types, such as `KVOptions` and `KVStoreConfig`, come from `@vite-hub/kv/config`.

## API

| Method | Result |
| --- | --- |
| `get(key, { schema? \| type? })`, `getMany(keys, options)` | The value, `null` when the key is missing. `schema` is a Standard Schema, `type` is `"text"` or `"bytes"`. |
| `set(key, value, { ttl?, expiresAt?, metadata? })`, `setMany(entries, options)` | Writes. `ttl` is a duration string such as `"1h"`. |
| `list({ prefix?, limit?, cursor?, values? })` | A page `{ items, cursor }`. Each item has `key`, and `metadata` and `expiresAt` when the driver lists them. |
| `ttl(key)` | `{ expiresAt }`, or `null` for a missing key. |
| `has(key)`, `delete(key)`, `clear({ prefix? })` | Check, delete, and delete by prefix. |
| `setIfAbsent`, `increment(key, { by?, ttl? })`, `getAndDelete`, `deleteIfEquals` | Atomic methods. |
| `lock(key, { ttl, wait? })` | `run(fn)` or `acquire()`. `ttl` and `wait` are duration strings. |
| `store(name, { mode? })` | A named store. `{ mode: "read" }` has no write methods. |

`setMany()` uses the last entry for each normalized key. A value of `undefined` deletes the key after all writes succeed. If a call fails, KV waits for active calls to finish before it returns the first error. Completed changes stay in the store.

A normalized key longer than 512 UTF-8 bytes returns `KV_KEY_TOO_LONG` on every driver. A string value with a NUL character returns `KV_INVALID_VALUE` from `set()`, `setMany()`, and `setIfAbsent()` on drivers that support the operation. In `setMany()`, the rule applies only to the last entry for each normalized key.

## Capabilities

`kv.capabilities` and `kv.store(name).capabilities` list what the driver can do: `setIfAbsent`, `increment`, `getAndDelete`, `deleteIfEquals`, `lock`, `metadata`, and `readExpiry`. A method that the driver cannot run returns `KV_OPERATION_UNSUPPORTED` with the reason in `error.data`.

`@vite-hub/kv/capabilities` exports the flags of every driver. `vitehub inspect capabilities kv` prints them with the reason for each missing one. The [capabilities table](https://vitehub.dev/docs/kv/hosts#capabilities) shows them side by side.

## Drivers

Without a `driver`, ViteHub picks one for the host: Cloudflare KV on Cloudflare, Deno KV on Deno, Upstash on Vercel or with Upstash variables, `database` on Node with a Postgres Default Database, and `fs-lite` in `.vitehub/data/kv` otherwise. `redis` is never inferred: set `driver: "redis"`.

In `vite dev`, every store is local unless it sets `remote: true`.

Read [Configure KV](https://vitehub.dev/docs/kv/configure) for every option, [Hosts](https://vitehub.dev/docs/kv/hosts) for preview deployments and the CLI, and [Limits and errors](https://vitehub.dev/docs/kv/limits-and-errors) for each code.

## Nitro storage

With KV enabled, the default store is the Nitro mount `kv`, and a named store is `kv-<name>`. `useStorage("kv").getItem("a")` reads the same value as `kv.get("a")`. `kvStorageDriver` from `@vite-hub/kv/vite` is the unstorage driver behind the mounts, for modules that take a driver path. Call `disposeKVStores()` on shutdown for stores that Nitro does not close for you.

## CLI

`vitehub kv list`, `get`, `has`, `set`, and `delete` run the app's `kv.*` operations on the dev server, or on a deployed app with `--url`. `vitehub seed` writes each file in `server/seed/kv/` to the default store.

Learn more at [vitehub.dev](https://vitehub.dev).
