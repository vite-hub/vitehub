---
title: Vite
description: Register ViteHub in a Vite app with vitehub(), set its options, generate its types, and pick a host.
navigation.order: 20
navigation.group: Build
icon: i-simple-icons-vite
---

`vitehub()` is a Vite plugin. It adds Nitro 3 to the app, finds your Definitions in `server/`, and builds the server for your host. You do not add `nitro()` yourself. If your app already has `nitro()` and `nitro.config.ts`, read [Nitro](/docs/frameworks/nitro).

## Quick start

::copy-prompt
Add ViteHub to this Vite app with `vitehub()` in `vite.config.ts`, then check that `GET /api/health` answers. Follow https://vitehub.dev/docs/frameworks/vite#quick-start
::

You need Node.js 24.15 or newer and pnpm.

### 1. Install

In a new folder, create `package.json` with `"type": "module"` and scripts as in [Installation](/docs/getting-started/installation#set-up-the-app-by-hand).

Install ViteHub, Nitro, Vite, and TypeScript. `nitro` is a peer of `vite-hub`, so ViteHub runs on your app's Nitro. It supports `3.0.261102-rc`, `^3.0.261103-rc`, `^3.0.261211-rc`, and `^3.0.261221-rc`.

```bash pm [Terminal]
pnpm add vite-hub nitro@3.0.261103-rc
pnpm add -D vite@^8 typescript@^6 @types/node@^24
```

### 2. Register the plugin

Add `vitehub()` to `vite.config.ts`. Keep your other plugins.

```ts [vite.config.ts]
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub()],
})
```

### 3. Check that it works

Create `server/api/health.get.ts`. The file path sets the route: `GET /api/health`.

```ts [server/api/health.get.ts]
import { defineEventHandler } from "nitro/h3"

export default defineEventHandler(() => ({ ok: true }))
```

Start the dev server, then send a request from a second terminal:

```bash [Terminal]
pnpm dev
curl http://localhost:3000/api/health
```

You get `{"ok":true}`. The path `/` returns `404` until you add a page.

## Options

To turn on KV, run `pnpm add @vite-hub/kv valibot`, then set `kv: true`. The route below uses Valibot to check the stored count.

```ts [vite.config.ts]
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub({ kv: true })],
})
```

When you enable a feature without its package, the build stops and prints the install command. [Feature packages](/docs/reference/packages#packages-of-each-feature) lists the package of each feature.

You can also put the options in an optional `vitehub.config.ts` in the project root. You still add `vitehub()` to `vite.config.ts`. Options in `vitehub()` win over the file. See [Config file](/docs/reference/config-file) for the merge order and `vitehub inspect config`.

## Server code and imports

Put server code in `server/`. Routes go in `server/api/` and `server/routes/`, and Definitions go in their own folders, such as `server/agents/`. Import the H3 helpers from `nitro/h3` and each feature from its `vite-hub/*` path. A Vite app has no auto-imports.

```ts [server/api/visits.get.ts]
import { defineEventHandler } from "nitro/h3"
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

Each request to `GET /api/visits` writes the new count and returns it. On your computer, KV keeps the values in `.vitehub/data/kv`. See [Import paths](/docs/reference/import-paths) for every public import.

## Types

Extend `vite-hub/tsconfig` in `tsconfig.json` and run `pnpm vitehub types prepare`; see [Include generated types](/docs/development/generated-files#include-generated-types) for the full `tsconfig.json`, `postinstall`, and `files` notes.

## Hosts

ViteHub detects the host when the build runs on Cloudflare Workers Builds, Vercel, Netlify, or Deno Deploy. Elsewhere, such as on your computer, it builds for Node. To build for one host everywhere, set `host` in `vitehub()`, such as `vitehub({ host: "cloudflare" })`.

`host` also sets the Nitro preset and the default provider of each feature. If you keep `host: "cloudflare"`, follow the [Cloudflare guide](/docs/hosts/cloudflare). To test a production build on your computer with Node, remove the host override or set `host: "node"`, then run `pnpm build` and `pnpm start`.

See [Choose a host](/docs/hosts#choose-a-host) for the detection order and each host guide. Continue with [First Server Primitive](/docs/getting-started/first-server-primitive), [First Agent](/docs/getting-started/first-agent), or [Generated files](/docs/development/generated-files).
