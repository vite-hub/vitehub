---
title: Sandbox
layout: landing
navigation.title: Overview
description: Run a small package in an isolated cloud machine on Vercel or Cloudflare, and use its result in your app.
navigation.order: 1
icon: i-lucide-terminal-square
---

::product-hero{headline="Run code packages in isolated machines from routes." tagline="Put a package in `server/sandbox-tasks` and call `runSandboxTask()`." hosts="Vercel, Cloudflare"}
  :landing-demo{name="sandbox"}
::

::code-tree{feature="sandboxTask"}
```ts [server/sandbox-tasks/pixels/index.ts]
type ImageSize = { width: number, height: number }

// This runs in its own isolated machine.
// It is a normal function, with no special imports.
export default async function count(
  { width, height }: ImageSize,
) {
  return { pixels: width * height }
}
```

```json [server/sandbox-tasks/pixels/package.json]
{
  "name": "pixels",
  "private": true,
  "type": "module",
  "exports": "./index.ts",
  "vitehub": {
    "sandboxTask": { "timeout": 30000 }
  }
}
```

```ts [server/api/pixels.post.ts]
import { defineEventHandler, readBody } from 'h3'
import { toResponse } from 'vite-hub/runtime'
import { runSandboxTask } from 'vite-hub/sandbox/task'

type ImageSize = { width: number, height: number }

// Run the pixels package and return its result
export default defineEventHandler(async (event) => {
  const input = await readBody<ImageSize>(event)
  const [error, pixels] = await runSandboxTask('pixels', input)

  // A failed or timed-out run answers with an error status
  if (error)
    return toResponse(error)
  return pixels
})
```

:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
// The Vercel host uses Vercel Sandbox.
// Use host 'cloudflare' for Cloudflare Sandbox.

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'vercel',
    // Each run starts a Vercel Sandbox
    sandboxTask: true,
  },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'
import { vitehub } from 'vite-hub'

// The Vercel host uses Vercel Sandbox.
// Use host 'cloudflare' for Cloudflare Sandbox.
export default defineConfig({
  plugins: [
    vitehub({
      host: 'vercel',
      // Each run starts a Vercel Sandbox
      sandboxTask: true,
    }),
    nitro(),
  ],
})
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'vercel',
      // Each run starts a Vercel Sandbox
      sandboxTask: true,
    }),
  ],
})
```
:::
::

## Pick it when

Pick Sandbox for isolated packages with npm dependencies. Pick Shell for bounded commands on Workspace files.

::product-features
  :::product-feature-item{title="One folder per package" icon="i-lucide-folder" to="/docs/sandbox/configure#package-projects"}
  Add `package.json` and `index.ts` under `server/sandbox-tasks`. Dependencies install inside the Sandbox.
  :::

  :::product-feature-item{title="Call with typed results" icon="i-lucide-code-2" to="/docs/sandbox/server-api#run-a-sandbox-task"}
  `runSandboxTask()` infers input and output types and returns `[error, data]`. Pass `error` to `toResponse()`.
  :::

  :::product-feature-item{title="Set timeouts and network rules" icon="i-lucide-timer" to="/docs/sandbox/hosts#network-policy"}
  Timeouts return 504; Vercel and Cloudflare default to 5 minutes. Set `networkPolicy` to restrict hosts (Docker: rootful native Linux only).
  :::

  :::product-feature-item{title="Vercel, Cloudflare, or Docker" icon="i-lucide-cloud-cog" to="/docs/sandbox/hosts#drivers"}
  Vercel and Cloudflare are live-tested. Node and dev run containers on your Docker. Netlify needs `driver: 'vercel'` and credentials. No Deno.
  :::
::

## Next

- [Run your first Sandbox task](/docs/sandbox/get-started)
- [Compare Sandbox hosts](/docs/sandbox/hosts)
- [Read Sandbox limits and errors](/docs/sandbox/limits-and-errors)

::agent-only{skill="sandbox-task" title="Sandbox Tasks"}
Use a Sandbox Task to run a named project inside an isolated Cloudflare or Vercel Sandbox. A Sandbox Task run is an execution boundary, not a general-purpose local shell.

Keep images, mounts, network access, timeouts, and resource bounds explicit. Pass only the files and secrets the run needs.

Prove successful execution, cancellation, timeout, and cleanup on the selected provider. Verify result-size limits only when the provider documents them. Inspect generated bindings and provider output.
::
