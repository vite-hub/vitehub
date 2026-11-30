---
title: Schedule
layout: landing
navigation.title: Overview
description: Run server code on a schedule as native cron on Cloudflare, Vercel, or Netlify, or inside a long-running Node process.
navigation.order: 1
icon: i-lucide-calendar-clock
---

::product-hero{headline="Run server code on a recurring schedule." tagline="Define cron files in `server/schedules`, or start a cron-less file with `startSchedule()`." hosts="Cloudflare, Vercel, Netlify, Node, Docker"}
  :landing-demo{name="schedule"}
::

::code-tree{feature="schedule"}
```ts [server/schedules/daily-report.ts]
import { defineSchedule } from 'vite-hub/schedule'

// Runs every day at 08:00 UTC.
export default defineSchedule({
  cron: '0 8 * * *',
  handler({ scheduledAt }) {
    console.log('Report for', scheduledAt.toISOString())
  },
})
```

:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'node',
    // Keeps Schedule Run history across restarts
    kv: true,
    // Checks for due schedules every minute
    schedule: true,
  },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'node',
      // Keeps Schedule Run history across restarts
      kv: true,
      // Checks for due schedules every minute
      schedule: true,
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
      host: 'node',
      // Keeps Schedule Run history across restarts
      kv: true,
      // Checks for due schedules every minute
      schedule: true,
    }),
  ],
})
```
:::
::

## Pick it when

Pick Schedule for clock triggers. Pick Queue for background jobs, or Workflows for durable multi-step runs.

::product-features
  :::product-feature-item{title="One file per schedule" icon="i-lucide-file-code-2" to="/docs/schedule/configure#define-a-static-schedule"}
  Add a file in `server/schedules`. Cron uses UTC unless you set an IANA `timeZone` literal. Failed runs do not retry.
  :::

  :::product-feature-item{title="Test without waiting" icon="i-lucide-play-circle" to="/docs/schedule/configure#schedule-definition-options"}
  In the dev server with Nitro, run static schedules with `vitehub schedule run` or the Console, unless `manual: false`.
  :::

  :::product-feature-item{title="Start schedules from code" icon="i-lucide-calendar-clock" to="/docs/schedule/server-api#start-a-schedule-from-code"}
  Omit `cron` and call `startSchedule()`. Needs persistent KV to survive restarts. Node and Cloudflare tested.
  :::

  :::product-feature-item{title="Host cron or Node process" icon="i-lucide-cloud-cog" to="/docs/schedule/hosts#provider-output"}
  Cloudflare and Vercel are live-tested; Vercel needs `CRON_SECRET`. Netlify and Deno are experimental. Node needs a long-running process.
  :::
::

## Next

- [Schedule your first task](/docs/schedule/get-started)
- [Read the Schedule server API](/docs/schedule/server-api)

::agent-only{skill="schedule"}
Use Schedule for recurring wakeups or static cron declarations. When users pick the time, such as reminders, define the Schedule without `cron` and call `startSchedule(name, { at | cron, timeZone, payload })` from `vite-hub/schedule`. A scheduled run should hand off to idempotent application or Agent work.

Keep the schedule definition separate from the work it starts. Use a stable key and record the last completed run when the action must not repeat.

Prove one manual run, one scheduled wake, retry or overlap behavior, and the terminal state. Inspect generated cron or provider output.
::
