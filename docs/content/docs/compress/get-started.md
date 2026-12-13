---
title: Turn on response compression
description: Install Compress, set one option, and check that a route answers with a compressed body and a 304 reply.
layout: tutorial
codePanel: true
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Compress makes server responses smaller. The browser sends `Accept-Encoding`, and ViteHub picks zstd, brotli, or gzip for text, JSON, and other compressible types.

In this tutorial, you turn on Compress, build the app, and check the headers of one route.

> [!NOTE] Before you start
> Start with the app from [Installation](/docs/getting-started/installation) and run commands from the app root. Compress needs Nitro 3. Use Nuxt 5, or Nuxt 4.7 or newer with Nitro 3. You need no account and no API key.

::tutorial-step{title="Enable Compress"}
## Enable Compress

:::copy-prompt
Install `@vite-hub/compress` and set `compress: true` in the ViteHub options of this app, and keep its other plugins and options. Follow https://vitehub.dev/docs/compress/get-started#enable-compress
:::

Install the package in the app:

```bash pm [commands/install-compress]
pnpm add @vite-hub/compress
```

Add `compress: true` to your ViteHub options. Keep your other plugins and options.

:::tabs{sync="framework"}
::::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { compress: true },
})
```
::::

::::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ compress: true })],
})
```
::::
:::

::

::tutorial-step{title="Add a route"}
## Add a route

Add a route that returns more than 1,024 bytes. Smaller bodies stay as they are, because the default `threshold` is 1,024.

```ts [server/api/report.get.ts]
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(() => {
  return Array.from({ length: 200 }, (_, id) => ({ id, name: `Item ${id}` }))
})
```

::

::tutorial-step{title="Check the headers"}
## Check the headers

In dev, `mode: "auto"` leaves compression off. Build the app and start the output on Node, then send a request that accepts brotli.

```bash
curl -sD - -o /dev/null -H "Accept-Encoding: br" http://localhost:3000/api/report
```

The reply has `Content-Encoding: br`, `Vary: Accept-Encoding`, and a weak `ETag`. Send that ETag back to get a 304 reply with no body.

```bash
curl -sD - -o /dev/null -H "Accept-Encoding: br" -H 'If-None-Match: W/"<the ETag>"' http://localhost:3000/api/report
```

> [!TIP]
> To see a coding in dev, set `mode: "always"`. In dev, every reply has a `Server-Timing: vitehub-compress` header, and its `desc` value names the decision, such as `identity:dev` when the body stays as it is.

::

## Next

- [Configure Compress](/docs/compress/configure)
- [Read the server API](/docs/compress/server-api)
