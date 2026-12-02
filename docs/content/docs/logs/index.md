---
title: Logs
layout: landing
navigation.title: Overview
navigation.order: 1
description: "Structured request logs for Vite apps with Evlog. Capture events locally, read an existing backend, and inspect them in the Console and the CLI."
icon: i-lucide-logs
---

::product-hero{headline="Inspect dev request logs and read your production backend." tagline="Capture Evlog events locally, or read your production log backend in Console and CLI." hosts="Local development, existing backends"}
  :landing-demo{name="logs"}
::

::code-tree
:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { logs: { source: './server/logs.ts' } },
  $development: {
    vitehub: { logs: true },
  },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import { nitro } from 'nitro/vite'
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig(({ command }) => ({
  plugins: [
    vitehub({
      logs: command === 'serve' ? true : { source: './server/logs.ts' },
    }),
    nitro(),
  ],
}))
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig(({ command }) => ({
  plugins: [
    vitehub({
      logs: command === 'serve' ? true : { source: './server/logs.ts' },
    }),
  ],
}))
```
:::
::

## Pick it when

Pick Logs for request events locally or from your backend. Pick Database for durable app records.

::product-features
  :::product-feature-item{title="Capture dev events locally" icon="i-lucide-terminal" to="/docs/logs/get-started"}
  On Nitro 3, `logs: true` buffers 256 events of up to 16 KiB each in memory. Restarts clear it.
  :::

  :::product-feature-item{title="Read your production backend" icon="i-lucide-plug" to="/docs/logs/configure#read-an-existing-backend"}
  Builds reject `logs: true`. Point `logs.source` to a `LogSource` module that queries your log backend.
  :::

  :::product-feature-item{title="Keep Evlog, log client errors" icon="i-lucide-logs" to="/docs/logs/configure#log-browser-errors"}
  Keep Evlog drains. Set `observability.browserErrors: true` for client errors, capped at 20/min per address per process.
  :::

  :::product-feature-item{title="Search Console and CLI" icon="i-lucide-search" to="/docs/logs/limits-and-errors"}
  Query via `vitehub logs` or Console, up to 500 events. Follow polls every 2s and can miss events.
  :::
::

## Next

- [Capture dev logs](/docs/logs/get-started)
- [Configure a log source](/docs/logs/configure)
- [Check Logs hosts](/docs/logs/hosts)
