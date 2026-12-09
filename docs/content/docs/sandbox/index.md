---
title: Sandbox
layout: landing
navigation.title: Overview
description: Run commands, read files, and open ports in a Sandbox with one API on Vercel, Cloudflare, Docker, or your own host. Or run a package as a Task.
navigation.order: 1
icon: i-lucide-terminal-square
---

::product-hero{headline="Run code packages in Sandboxes from routes." tagline="Put a package in `server/sandbox-tasks` and call `useSandboxTask(name).run()`." hosts="Vercel, Cloudflare"}
  :landing-demo{name="sandbox"}
::

A Sandbox is a machine that is not your server process. You open one with `useSandbox()`, run commands and read files in it, and close it. The same calls run on Vercel, Cloudflare, a Docker container, `trusted-host`, and Crabbox. `capabilities` tells what each driver can do, and a call that it cannot run returns `SANDBOX_OPERATION_UNSUPPORTED`.

```ts [server/api/node-version.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useSandbox } from 'vite-hub/sandbox'

export default defineEventHandler(async () => {
  const sandbox = useSandbox()
  try {
    const [error, result] = await sandbox.exec('node', ['--version'], { timeout: '30s' })
    if (error) throw error
    return { version: result.stdout.trim() }
  }
  finally {
    await sandbox.close()
  }
})
```

On the `vercel` and `cloudflare` hosts, `useSandbox()` uses the Sandbox of the host. Anywhere else, set `vitehub({ sandbox: { driver } })`, as [Configure](/docs/sandbox/configure) shows.

For a fixed package with a typed result, use a [Task](/docs/sandbox/tasks). The code below is a Task.

::code-tree{feature="sandbox"}
```ts [server/sandbox-tasks/pixels/index.ts]
type ImageSize = { width: number, height: number }

// This runs in the Sandbox, not in your server.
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
    "sandboxTask": { "timeout": "30s" }
  }
}
```

```ts [server/api/pixels.post.ts]
import { defineEventHandler, readBody } from 'vite-hub/server'
import { toResponse } from 'vite-hub/runtime'
import { useSandboxTask } from 'vite-hub/sandbox/task'

type ImageSize = { width: number, height: number }

// Run the pixels package and return its result
export default defineEventHandler(async (event) => {
  const input = await readBody<ImageSize>(event)
  const [error, pixels] = await useSandboxTask('pixels').run(input)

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
    sandbox: { tasks: true },
  },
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
      sandbox: { tasks: true },
    }),
  ],
})
```
:::
::

## Pick it when

Pick Sandbox for commands with npm dependencies or for a long process. For code that you do not trust, pick Vercel, Cloudflare, or `container`. `trusted-host` and Crabbox have no isolation and run trusted code only. Pick [Shell](/docs/shell) for bounded commands on Workspace files.

::product-features
  :::product-feature-item{title="Commands and processes" icon="i-lucide-terminal" to="/docs/sandbox/commands"}
  `exec()` runs a command and returns `[error, result]`. `spawn()` streams a long process, with stdin and kill.
  :::

  :::product-feature-item{title="Files in text, bytes, or streams" icon="i-lucide-files" to="/docs/sandbox/files"}
  `readFile()` and `writeFile()` take a string, bytes, or a stream. `stat`, `list`, `rename`, and `copyFile` work the same on every driver.
  :::

  :::product-feature-item{title="Ports and resume" icon="i-lucide-plug" to="/docs/sandbox/ports"}
  `fetch(port, request)` calls a server in the Sandbox. `useSandbox(id)` reaches a kept Sandbox again, and a snapshot starts a new one.
  :::

  :::product-feature-item{title="One API on five drivers" icon="i-lucide-cloud-cog" to="/docs/sandbox/hosts#capabilities"}
  Vercel, Cloudflare, `container`, `trusted-host`, and Crabbox pass the same conformance tests. The capability table is tested against the drivers.
  :::
::

## Next

- [Open your first Sandbox](/docs/sandbox/get-started)
- [Run commands](/docs/sandbox/commands)
- [Compare Sandbox hosts](/docs/sandbox/hosts)
- [Read Sandbox limits and errors](/docs/sandbox/limits-and-errors)

::agent-only
Use `useSandbox()` to run code away from the server. Only the Vercel, Cloudflare, and `container` drivers isolate it. `trusted-host` and Crabbox run trusted code only. Every method returns `[error, data]` and does not throw. Close the Sandbox in a `finally` block.

Read `sandbox.capabilities` before you use `fetch`, `extend`, `setNetworkPolicy`, `snapshot`, `cpu`, `memory`, `networkPolicy`, or `credentials`. A call that the driver cannot run returns `SANDBOX_OPERATION_UNSUPPORTED` with the `reason`.

A Sandbox Task is an execution boundary for a fixed package, not a general-purpose local shell. Keep images, network access, timeouts, and resources explicit. Pass only the files and secrets that the run needs.

Prove one successful run, one timeout, and cleanup on the selected driver. `status()` reports the state of one handle, not of a Sandbox that another handle opened.
::
