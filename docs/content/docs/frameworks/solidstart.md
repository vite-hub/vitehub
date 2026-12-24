---
title: SolidStart
description: Add ViteHub to a SolidStart app, read KV in a route, run it in development, and deploy it to Cloudflare.
navigation.order: 12
navigation.group: Build
icon: i-simple-icons-solid
---

SolidStart 2 is a Vite plugin, so `vitehub()` goes in the same `plugins` array. ViteHub adds Nitro 3 and builds the server for your host. Do not add `nitro()` yourself.

## Quick start

::copy-prompt
Add ViteHub to this SolidStart app with `vitehub({ kv: true })` in `vite.config.ts`, add `server/api/visits.get.ts`, read the count in a server query that the home route shows, and check that `GET /api/visits` answers. Follow https://vitehub.dev/docs/frameworks/solidstart#quick-start
::

You need Node.js 24.15 or newer, pnpm, and a SolidStart 2 app that runs with `pnpm dev`. To start one, follow the [SolidStart guide](https://docs.solidjs.com/solid-start). The steps below ran with `@solidjs/start` 2.0 and Vite 8.

### 1. Install

`nitro` is a peer of `vite-hub`. ViteHub supports `3.0.261102-rc`, `^3.0.261103-rc`, and `^3.0.261211-rc`.

```bash pm [Terminal]
pnpm add vite-hub @vite-hub/kv valibot nitro@3.0.261211-rc
```

### 2. Register the plugin

Add `vitehub()` after `solidStart()`. Keep your other plugins.

```ts [vite.config.ts] fragment
import { solidStart } from "@solidjs/start/config"
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [solidStart(), vitehub({ kv: true })],
})
```

### 3. Add a server file

Server files live in `server/` at the project root, next to `src/`. The file path sets the route: `GET /api/visits`. A SolidStart app has no auto-imports, so import each helper from `vite-hub/*`.

```ts [server/api/visits.get.ts]
import { defineEventHandler } from "vite-hub/server"
import { number } from "valibot"
import { kv } from "vite-hub/kv"

const visitCount = number()

export default defineEventHandler(async () => {
  const [readError, visits] = await kv.get("visits", { schema: visitCount })
  if (readError) throw readError
  const next = (visits ?? 0) + 1
  const [writeError] = await kv.set("visits", next)
  if (writeError) throw writeError
  return { visits: next }
})
```

### 4. Read it in a page

A route file also ships to the browser, so read KV in a `query` that starts with `"use server"`. The home route shows the count.

```tsx [src/routes/index.tsx] fragment
import { createAsync, query } from "@solidjs/router"
import { number } from "valibot"
import { kv } from "vite-hub/kv"

const visitCount = number()

const readVisits = query(async () => {
  "use server"
  const [error, visits] = await kv.get("visits", { schema: visitCount })
  if (error) throw error
  return visits ?? 0
}, "visits")

export default function Home() {
  const visits = createAsync(() => readVisits())
  return <p>Visits: {visits()}</p>
}
```

## Develop

Start the dev server and call the route from a second terminal:

```bash [Terminal]
pnpm dev
curl http://localhost:3000/api/visits
```

You get `{"visits":1}`. Open `http://localhost:3000` to see the count on the page. KV keeps the values in `.vitehub/data/kv`.

## Deploy to Cloudflare

Install Wrangler and create the KV namespace once. Copy the `id` that the command prints. [Install Wrangler](/docs/hosts/cloudflare#install-wrangler) has the pnpm 11 setting.

```bash [Terminal]
pnpm add -D wrangler
pnpm wrangler kv namespace create visits
```

Build for Cloudflare with that id, then deploy:

```bash [Terminal]
KV_NAMESPACE_ID=<id> VITEHUB_HOST=cloudflare pnpm build
pnpm wrangler deploy
```

The build writes `.output/server/wrangler.json` with the `KV` binding, and `wrangler deploy` follows the redirect in `.wrangler/deploy/config.json`. Without `KV_NAMESPACE_ID`, Wrangler creates a new namespace on deploy, and your count does not land in the one you made. To try the build in a local Worker first, run `pnpm wrangler dev`.

## Limits

- The first requests to a new Worker can answer `error code: 1042` for a few seconds.
- Workers KV can show an older value for up to 60 seconds in another location, so the count on the page can trail `/api/visits`.
- Check who may join a Realtime room in the `identify()` or `authorize` option of its Definition.

See [Config file](/docs/reference/config-file) for `vitehub.config.ts`, [Generated files](/docs/development/generated-files) for types, and [Hosts](/docs/hosts) for the other hosts.
