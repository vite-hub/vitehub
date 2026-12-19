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

## User reference

- [KV configuration](https://vitehub.dev/docs/kv/configure) for `fs-lite`, `cloudflare`, `deno-kv`, `redis`, `database`, `upstash`, `remote: true`, `server/seed/kv/`, and `cache: { driver: "kv" }`.
- [KV server API](https://vitehub.dev/docs/kv/server-api) for `kv.get()`, `getMany()`, `set()`, `setMany()`, `list()`, `ttl()`, `has()`, `delete()`, `clear()`, atomic methods (`setIfAbsent`, `increment`, `getAndDelete`, `deleteIfEquals`), `lock()`, read-only handles, Nitro `useStorage("kv")`, `kvStorageDriver`, and `disposeKVStores()`.
- [KV hosts](https://vitehub.dev/docs/kv/hosts#capabilities) for the driver capabilities table, `vitehub kv` CLI commands, and preview deployments.
- [KV limits and errors](https://vitehub.dev/docs/kv/limits-and-errors) for key/value limits (512 UTF-8 bytes, NUL characters) and `KV_*` error codes.

## Contributor exports

- `@vite-hub/kv/config` exports config types such as `KVOptions` and `KVStoreConfig`.
- `@vite-hub/kv/capabilities` exports the capability flags of every driver (`vitehub inspect capabilities kv` prints them with reasons).

Learn more at [vitehub.dev](https://vitehub.dev).
