---
title: Vercel
description: Generate Vercel Provider Output while preserving ViteHub package boundaries.
navigation.order: 44
navigation.group: Deploy and operate
icon: i-simple-icons-vercel
---

The `vercel` host deploys your app to Vercel. A production build writes
Vercel Build Output under `.vercel/output`. Definitions stay portable;
Vercel details stay in the config and output.

| Feature | Default on the `vercel` host |
| --- | --- |
| Blob | Vercel Blob with OIDC (`BLOB_STORE_ID`), or `BLOB_READ_WRITE_TOKEN` off Vercel |
| Browser | The remote Chromium at `BROWSER_CDP_URL`, such as Browserless or Browserbase |
| Daemon | [Vercel Daemons](https://vercel.com/docs/daemons), on production deployments. The Functions and Daemon containers need access to the same Database. Commit the files from `vitehub prepare`. See [Daemon hosts](/docs/daemon/hosts#vercel). |
| KV | Upstash Redis with `KV_REST_API_URL` and `KV_REST_API_TOKEN` |
| Queue | Vercel Queues |
| Sandbox | Vercel Sandbox |
| Schedule | Vercel Cron Jobs |
| Workflow | Vercel Workflow |
| Rate Limit | None. `rateLimit: true` fails the build. |

## Vercel boundaries

| Concern | ViteHub boundary |
| --- | --- |
| Build Output | `.vercel/output/**` files that package integrations write. |
| Vercel Blob | Blob Store or Workspace Store configuration, by owning primitive. |
| Vercel Queues | Queue provider config and generated callback output. |
| Vercel Workflow | Workflow provider config and generated runtime output. |
| Vercel Sandbox | Sandbox Provider config. Sandbox Identity only when a run reuses a sandbox. |
| Vercel Daemons | The `daemons` of `vercel.json`, `Dockerfile.vitehub`, and its `.dockerignore`, from `vitehub prepare`. You commit them. See [Daemon hosts](/docs/daemon/hosts#vercel). |
| Realtime | WebSocket rooms in Vercel Functions, shared across instances through Redis (`REDIS_URL` or a Redis `KV_URL`) or Postgres. See [Deploy Realtime to Vercel](/docs/realtime/configure#deploy-to-vercel). |
| External Database | A Database Definition on Cloudflare D1 over authenticated HTTP, or a Database integration `connection` to hosted libSQL. |
| Credentials | `VERCEL_TOKEN` and `VERCEL_PROJECT_ID`, plus an optional team id, for Blob Provision. Server Env for runtime secrets. |

## Configure the host

Select the `vercel` host and turn on the features you use.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'vercel',
    blob: true,
    queue: true,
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
      host: 'vercel',
      blob: true,
      queue: true,
    }),
  ],
})
```
:::
::

::warning
State on Vercel needs hosted stores. For Blob, use `driver: 'vercel'` with a connected store (`BLOB_STORE_ID`). For KV, use Upstash with `KV_REST_API_URL` and `KV_REST_API_TOKEN`, or set `kv: { driver: 'redis' }` for a Redis at `REDIS_URL`. `rateLimit: true` turns KV on and counts in that store, see [Rate Limit hosts](/docs/rate-limit/hosts#deploy-to-vercel). Local filesystem stores work only in development.
::

Database Definitions own tables and identity. The Database integration selects the hosted connection for Vercel output, and Marketplace credentials stay in Runtime Env.

A Definition uses Cloudflare D1 from Vercel only when it declares `cloudflare.http`: `true` calls Cloudflare's D1 raw API with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` from Server Env, and `{ url, authToken }` calls an authenticated proxy Worker, which Cloudflare recommends for steady traffic because the D1 REST API shares the global Cloudflare API rate limit:

```ts [server/databases/default/index.ts] fragment
import { defineDatabase } from 'vite-hub/database'

import { notes } from './schema'

export default defineDatabase({
  cloudflare: {
    databaseId: process.env.CLOUDFLARE_D1_DATABASE_ID,
    databaseName: process.env.CLOUDFLARE_D1_DATABASE_NAME,
    http: true,
  },
  schema: { notes },
})
```

Cloudflare deployments still prefer the D1 binding. Without `cloudflare.http`, the Definition uses hosted libSQL, even with a D1 database id. See [Use Cloudflare D1 over HTTP](/docs/database/hosts#use-cloudflare-d1-over-http) and [Select a hosted database for Vercel](/docs/database/hosts#select-a-hosted-database-for-vercel).

## Provision boundary

Pass `VERCEL_TOKEN` and `VERCEL_PROJECT_ID`, plus `VERCEL_TEAM_ID` or `VERCEL_ORG_ID` when the token needs team scope. Add `--dry-run` to preview the plan first. See [Provisioning](/docs/development/provisioning#preview-the-plan).

```bash [Terminal]
VERCEL_TOKEN=... VERCEL_PROJECT_ID=... VERCEL_TEAM_ID=... pnpm vitehub provision run --host vercel --dry-run
```

## Generated output

`pnpm build` writes Vercel Build Output to `.vercel/output`, with a `.vc-config.json` per server function and routing metadata in the root config. Inspect it with `pnpm vitehub inspect output`; see [Provider output](/docs/reference/provider-output).

## Production notes

The output bundles a provider's runtime package only when you select it. If it bundles an unselected one, that is a Provider Output Contract bug in the owning package.

Agent Definitions run through generated output when the Agent integration owns the route. Keep model keys, state credentials, and other Runtime Env in Vercel environment variables.

See [Runtime and host support](/docs/hosts/support-matrix), [Provisioning](/docs/development/provisioning), [Config options](/docs/reference/config-options), and [Provider output](/docs/reference/provider-output) for reference, or follow [Deploy an Agent](/docs/guides/deploy-agent-cloudflare-vercel), [private Blob storage](/docs/blob/vercel-blob), [Upstash KV](/docs/kv/upstash-redis), or [Turso](/docs/database/turso).
