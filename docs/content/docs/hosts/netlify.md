---
title: Netlify
description: Use the ViteHub package contracts that have explicit Netlify runtime or function output.
navigation.order: 45
navigation.group: Deploy and operate
icon: i-simple-icons-netlify
---

Netlify support is experimental. Check the [test status](/docs/hosts/support-matrix#test-status) before you use it in production.

The `netlify` host deploys your app to Netlify. Support depends on the
package. ViteHub has Netlify output for Blob, Queue, generated Agent HTTP
routes, and static Schedule wake functions. Other primitives need an explicit remote
provider or are not available.

## Available boundaries

| Surface | Current contract |
| --- | --- |
| Blob | `vitehub({ blob })` selects the `netlify-blobs` driver when the build reports Netlify hosting. Your code still uses `vite-hub/blob`. |
| Agent routes | When Agent is on, `vitehub()` writes one `vitehub-agent` function when hosted Agent Definitions exist. It mounts the standard chat dispatcher and webhook route. Route-enabled Channels pick which Agents answer chat requests. `routes.discordGateway` stays explicit. |
| Queue | `vitehub({ queue })` selects the `netlify` driver. Each Queue Definition gets one Async Workloads function, and a person turns on the Async Workloads extension. See [Run on Netlify](/docs/queue/hosts#run-on-netlify). |
| Static schedules | `vitehub({ schedule })` writes one scheduled Netlify function per static Schedule Definition. |
| Local proof | Pull-request CI runs a real-project fixture through Netlify CLI. |

The Agent function goes to `.netlify/v1/functions`, and its source wrapper to `.vitehub/agent/netlify-function.mjs`. Both are Provider Output (generated host files), not public imports.
In Nuxt, the wrapper follows Nuxt's build directory, normally `.nuxt/vitehub/agent/netlify-function.mjs`. The deployed function path does not change.

## Configure the host

Each package writes only its own Netlify output. This example turns on Schedule with `providerOutput: 'standalone'` so each static Schedule Definition becomes a scheduled function; install `@vite-hub/schedule` first with `pnpm add @vite-hub/schedule`.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'netlify',
    agent: { invocations: false },
    blob: true,
    schedule: { providerOutput: 'standalone' },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'netlify',
      agent: { invocations: false },
      blob: true,
      schedule: { providerOutput: 'standalone' },
    }),
  ],
})
```
:::
::

The `netlify` host selects the Netlify Blobs driver and the Agent function output. Each static Schedule Definition becomes a function such as `.netlify/v1/functions/vitehub-schedule-heartbeat.mjs`.

The standalone Agent function does not install an app-wide Invocation journal. Set `agent.invocations: false` and configure `invocations` on each Agent Definition when records are needed. An omitted or configured app-wide journal fails with `VITE_HUB_R0132`.

## Generated functions

`pnpm build` writes generated functions and wrappers to Netlify's directories. Nitro's `netlify` preset writes `.netlify/v1/functions/server` and records it in `.netlify/deployment.json`, so Netlify finds it without `netlify.toml` function settings or redirects. Inspect generated files with `pnpm vitehub inspect output` (or list `.netlify/v1/functions`, `.vitehub/agent`, and in Nuxt `.nuxt/vitehub/agent`).

## Features without a Netlify provider

- **Rate Limit, Sandbox, Workflow:** ViteHub picks no Netlify driver. `rateLimit: true` and `sandbox: { tasks: true }` fail the build. `sandbox: { tasks: { driver: 'vercel' } }` uses Vercel Sandbox with Vercel credentials. Workflow stays off when only `agent` turns it on. An explicit `workflow` option needs `workflow.driver`. Pick an external driver only when it works from the Netlify runtime.
- **Provisioning:** The ViteHub Provision CLI does not create Netlify resources. It accepts only Cloudflare and Vercel plans. Netlify Blobs stores need no provisioning; see [Resources without provisioning](/docs/development/provisioning#resources-without-provisioning).
- **Database:** There is no Netlify database. Set a remote libSQL `connection.url`, D1 over HTTP, or Postgres. A SQLite Database without one fails the build with [`DATABASE_MISSING_HOSTED_CONNECTION`](/docs/database/diagnostics/database_missing_hosted_connection), because a Netlify Function keeps no local SQLite file. See [Select a hosted database for Vercel](/docs/database/hosts#select-a-hosted-database-for-vercel); the same connection works on Netlify.
- **KV:** There is no Netlify KV output. Set a remote KV driver for deployed state. Do not rely on the local `fs-lite` fallback in a serverless deployment.
- **Workspace:** There is no Netlify hosted store. Set a durable remote Workspace store. The local filesystem fallback does not persist safely across serverless instances.

## Production proof

Netlify is [Experimental](/docs/hosts/support-matrix#test-status). CI on `main` builds one Agent app and sends one chat request to it through Netlify CLI. No CI run calls a primitive on Netlify, and there is no live Netlify test. Check the generated functions on your Netlify site before you call your setup production-ready.

See [Runtime and host support](/docs/hosts/support-matrix), [Provider output](/docs/reference/provider-output), and [Import paths](/docs/reference/import-paths).
