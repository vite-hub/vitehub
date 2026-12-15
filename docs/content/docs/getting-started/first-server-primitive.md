---
title: First Server Primitive
navigation.title: First Server Primitive
description: Add local KV to your app, save a setting, and return the stored value from a route.
layout: tutorial
codePanel: true
navigation.order: 3
icon: i-lucide-server-cog
---

Save a theme setting in local KV and read it back from one route. Server Primitives are direct server APIs that work with no Agent. On Node, KV writes local files, so you need no provider account or credentials.

## Before you start

Finish [Installation](/docs/getting-started/installation), check `GET /api/health`, and continue in that app with Node.js 24.15 or newer and pnpm.

::run-tutorial{to="/learn/first-server-primitive"}
::

::tutorial-step{title="Enable local KV"}
## Enable local KV

Install the KV package.

```bash [commands/install-kv]
pnpm add @vite-hub/kv
```

Add `kv: true` and keep your other options. On `node`, KV stores values in `.vitehub/data/kv`.

:::tabs{sync="framework"}
::::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    kv: true,
  },
})
```
::::

::::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [
    vitehub({
      kv: true,
    }),
  ],
})
```
::::
:::

::

::tutorial-step{title="Write and read one value"}
## Write and read one value

Create `server/api/settings.post.ts` for `POST /api/settings`. It saves the JSON body under `settings`, reads it back, and returns it.

```ts [server/api/settings.post.ts]
import { defineEventHandler, readBody } from "vite-hub/server"
import { kv } from "vite-hub/kv"

export default defineEventHandler(async (event) => {
  const settings = await readBody<{ theme: string }>(event)

  const [writeError] = await kv.set("settings", settings)
  if (writeError) throw writeError

  const [readError, storedSettings] = await kv.get("settings")
  if (readError) throw readError
  return { settings: storedSettings }
})
```

- KV methods return `[error, value]`. Check `error` before reading the value. `kv.set()` returns no data, so only check `writeError`.
- Explicit `vite-hub/server` imports work without Nuxt auto-imports.

::

::tutorial-step{title="Check the stored setting"}
## Check the stored setting

Restart the dev server to load `kv: true`.

```bash [commands/dev]
pnpm dev
```

In another terminal, send a setting. Replace `http://localhost:3000` with the URL your dev server prints.

```bash [commands/request]
curl -X POST http://localhost:3000/api/settings \
  -H 'content-type: application/json' \
  -d '{"theme":"system"}'
```

Expected response.

```json [output/response.json]
{"settings":{"theme":"system"}}
```

Returning `kv.get()` proves both write and read worked. Send `"theme":"dark"` to replace the stored value.

If the request fails, check these items.

- **`404` response** means `server/api/settings.post.ts` was not loaded or the request was not `POST`. Check the filename and restart `pnpm dev`.
- **Missing package error** means `@vite-hub/kv` is not installed. Run `pnpm add @vite-hub/kv` and restart.
- **If `settings` has the JSON text as a key instead of `theme`**, repeat the request with `-H 'content-type: application/json'`. Without that header, `curl -d` sends the body as form data.

To verify the Vite production build, stop `pnpm dev`, build and start the server, and repeat the request.

```bash [commands/build]
pnpm build
pnpm start
```

In Nuxt, run `pnpm build` and `node .output/server/index.mjs` instead.

::

## Continue with storage

Values survive restarts while `.vitehub/data/kv` exists on disk. Do not commit `.vitehub`. Deployed servers need persistent storage or a hosted KV provider, and changing drivers does not migrate existing data.

- Continue with [First Agent](/docs/getting-started/first-agent) in this same app, or read [How ViteHub works](/docs/getting-started/how-vitehub-works) to see how KV and Agents fit together.
- Read [KV configuration](/docs/kv/configure) for hosted or named stores, and [KV server API](/docs/kv/server-api) for methods and errors.
- For other data or features, try [Database](/docs/database/get-started), [Blob](/docs/blob/get-started), or [Server Primitives](/docs/getting-started/server-primitives).
