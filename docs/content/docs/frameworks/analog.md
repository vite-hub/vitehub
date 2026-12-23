---
title: Analog
description: Add ViteHub to an Analog app, read KV in a page, run it in development, and deploy it to Cloudflare.
navigation.order: 14
navigation.group: Build
icon: i-simple-icons-angular
---

Analog is a set of Vite plugins for Angular, so `vitehub()` goes in the same `plugins` array. ViteHub adds Nitro 3 and builds the server for your host. Replace the `nitro()` plugin of the Analog template with `vitehub()`.

## Quick start

::copy-prompt
Add ViteHub to this Analog app with `vitehub({ kv: true })` in `vite.config.ts` in place of `nitro()`, add `server/api/visits.get.ts`, read the count in an `index.server.ts` load function that the home page shows, and check that `GET /api/visits` answers. Follow https://vitehub.dev/docs/frameworks/analog#quick-start
::

You need Node.js 24.15 or newer, pnpm, and an Analog app that runs with `pnpm dev`. To start one, run `pnpm create analog` and follow the [Analog guide](https://analogjs.org/docs). The steps below ran with Analog 3.2, Angular 22, and Vite 8.

### 1. Install

`nitro` is a peer of `vite-hub`. ViteHub supports `3.0.261102-rc`, `^3.0.261103-rc`, and `^3.0.261211-rc`. Analog's generated server entry imports `ofetch`, so the app needs it as a dependency.

```bash pm [Terminal]
pnpm add vite-hub @vite-hub/kv valibot ofetch nitro@3.0.261211-rc
```

### 2. Register the plugin

Add `vitehub()` in place of `nitro()`. Keep your other plugins and options.

```ts [vite.config.ts] fragment
import analog from "@analogjs/platform"
import angular from "@analogjs/vite-plugin-angular"
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [analog(), angular(), vitehub({ kv: true })],
})
```

### 3. Add a server file

Server files live in `server/` at the project root, next to `src/`. The file path sets the route: `GET /api/visits`. An Angular app has no auto-imports, so import each helper from `vite-hub/*`.

Routes you already have in `src/server/routes`, such as the template's `/api/v1/hello`, keep answering next to `server/`, in `pnpm dev` and in the Cloudflare build under `pnpm wrangler dev`.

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

A page component also ships to the browser, so read KV in a `load` function in a `.server.ts` file next to the page. Analog runs it on the server and hands the result to the page.

```ts [src/app/pages/index.server.ts] fragment
import { number } from "valibot"
import { kv } from "vite-hub/kv"

const visitCount = number()

export const load = async () => {
  const [error, visits] = await kv.get("visits", { schema: visitCount })
  if (error) throw error
  return { visits: visits ?? 0 }
}
```

```ts [src/app/pages/index.page.ts] fragment
import { AsyncPipe } from "@angular/common"
import { Component } from "@angular/core"
import { injectLoad } from "@analogjs/router"

import { load } from "./index.server"

@Component({
  selector: "app-home",
  imports: [AsyncPipe],
  template: `<p>Visits: {{ (data$ | async)?.visits }}</p>`,
})
export default class Home {
  data$ = injectLoad<typeof load>()
}
```

## Develop

Start the dev server and call the route from a second terminal:

```bash [Terminal]
pnpm dev
curl http://localhost:3000/api/visits
```

You get `{"visits":1}`. Open `http://localhost:3000` to see the count on the page. The Analog template's README says port 5173, but with ViteHub the dev server starts on 3000. KV keeps the values in `.vitehub/data/kv`.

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

The build writes the Worker and `.output/server/wrangler.json` with the `KV` binding next to `.output/public`, and `wrangler deploy` follows the redirect in `.wrangler/deploy/config.json`. Without `KV_NAMESPACE_ID`, Wrangler creates a new namespace on deploy, and your count does not land in the one you made. To try the build in a local Worker first, run `pnpm wrangler dev`.

## Limits

- Workers KV can show an older value for up to 60 seconds in another location, so the count on the page can trail `/api/visits`.
- Check who may join a Realtime room in the `identify()` or `authorize` option of its Definition.

See [Config file](/docs/reference/config-file) for `vitehub.config.ts`, [Generated files](/docs/development/generated-files) for types, and [Hosts](/docs/hosts) for the other hosts.
