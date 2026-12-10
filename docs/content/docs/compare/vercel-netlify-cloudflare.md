---
title: Vercel vs Netlify vs Cloudflare
description: Compare Vercel, Netlify, and Cloudflare for Vite apps and Agents by queues, cron, storage, sandboxes, run time, and pricing, with what ViteHub uses on each.
seo.title: Vercel vs Netlify vs Cloudflare for Vite apps
navigation.title: Vercel, Netlify, Cloudflare
navigation.order: 9
navigation.group: Hosts
icon: i-lucide-columns-3
---

- **Cloudflare** runs your server as a Worker. It has its own queue, cron,
  object storage, KV, SQL database, Durable Objects, and sandbox products.
- **Vercel** runs Node functions. It has queues, cron, blob storage, workflows,
  and sandboxes. Databases and KV come from Marketplace providers.
- **Netlify** runs Node functions. It has blob storage, scheduled functions,
  background functions, and a managed Postgres database.

For a ViteHub app, the hosts differ in which features have a default provider,
how long work can run, and how the host bills. The `cloudflare` host rejects
no ViteHub feature. The `vercel` host counts Rate Limits in Upstash Redis. The `netlify`
host rejects Queue, Rate Limit, and Sandbox when you turn them on with
`true`.

The ViteHub column in each table comes from the
[Cloudflare](/docs/frameworks-hosts/cloudflare),
[Vercel](/docs/frameworks-hosts/vercel), and
[Netlify](/docs/frameworks-hosts/netlify) pages and the
[support matrix](/docs/frameworks-hosts/support-matrix).

## Queues

| Host | Host service | From the host docs | ViteHub on this host |
| --- | --- | --- | --- |
| Vercel | [Vercel Queues](https://vercel.com/docs/queues) | Beta on all plans. At-least-once delivery with automatic retries. | Vercel Queues is the default Queue provider. |
| Netlify | [Async Workloads](https://docs.netlify.com/build/async-workloads/overview/) | An extension for event-driven work with retries and steps. | No Netlify Queue provider. `queue` fails the build, also with `queue.driver`, because Cloudflare and Vercel Queues deliver jobs only to their own platform. |
| Cloudflare | [Cloudflare Queues](https://developers.cloudflare.com/queues/platform/pricing/) | Workers Free and Paid plans. Cloudflare bills each 64 KB that a queue writes, reads, or deletes. | Cloudflare Queues is the default Queue provider. |

Read [Queue hosts](/docs/queue/hosts) for the generated consumer output, and
the [Vercel Queues](/docs/guides/vercel-queues) and
[Cloudflare Queues](/docs/guides/cloudflare-queues) guides for setup.

## Cron

| Host | Host service | From the host docs | ViteHub on this host |
| --- | --- | --- | --- |
| Vercel | [Cron Jobs](https://vercel.com/docs/cron-jobs/usage-and-pricing) | All plans, 100 cron jobs per project. Hobby runs at most once per day, at any minute of the hour you set. Pro and Enterprise run as often as once per minute. | Vercel Cron Jobs output for static Schedules. |
| Netlify | [Scheduled functions](https://docs.netlify.com/build/functions/scheduled-functions/) | All plans. 30-second run limit, UTC. Run only on published deploys. | One scheduled function per static Schedule. |
| Cloudflare | [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) | UTC. A Cron Trigger can run for 15 minutes of wall-clock time. | Cron trigger output. |

ViteHub Schedule needs a five-field UTC cron string and does not retry a
failed run. Read [Schedule hosts](/docs/schedule/hosts) and the
[Vercel Cron Jobs](/docs/guides/vercel-cron-jobs) guide.

## Daemons

| Host | Host service | From the host docs | ViteHub on this host |
| --- | --- | --- | --- |
| Vercel | [Vercel Daemons](https://vercel.com/docs/daemons) | Public beta on all plans. Containers that stay on, in production deployments only. Hobby has monthly quotas for Active CPU and Provisioned Memory. | One Vercel Daemon container for each Daemon. The Functions and Daemon containers need access to the same Database. Commit the files from `vitehub prepare`. See [Daemon hosts](/docs/daemon/hosts#vercel). |
| Netlify | None | No process that stays on. | No. A Daemon fails the build with `DAEMON_HOST_UNSUPPORTED`. See [Daemon host support](/docs/daemon/hosts#host-support). |
| Cloudflare | [Durable Objects](https://developers.cloudflare.com/durable-objects/) | Cloudflare bills the time that an object is active in memory. | One `ViteHubDaemon` Durable Object for each Daemon. A deploy or an eviction stops it without `onStop()`. See [Daemon hosts](/docs/daemon/hosts#cloudflare). |

Read [Daemon hosts](/docs/daemon/hosts).

## Blob storage

| Host | Host service | From the host docs | ViteHub on this host |
| --- | --- | --- | --- |
| Vercel | [Vercel Blob](https://vercel.com/docs/storage) | All plans. Public or private stores. | `vercel` with OIDC (`BLOB_STORE_ID`) or `BLOB_READ_WRITE_TOKEN`. |
| Netlify | [Netlify Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/) | Eventually consistent by default. Changes reach all edge locations within 60 seconds. Strong consistency is opt-in. 5 GB per object. | `netlify-blobs`. No provisioning step. |
| Cloudflare | [R2](https://developers.cloudflare.com/r2/pricing/) | Bills storage and operations. Egress is free. | An R2 bucket named after the app, with the `BLOB` binding. ViteHub can provision it. |

Read [Blob hosts](/docs/blob/hosts) and the [Vercel Blob](/docs/guides/vercel-blob)
guide.

## KV

| Host | Host service | From the host docs | ViteHub on this host |
| --- | --- | --- | --- |
| Vercel | [Marketplace storage](https://vercel.com/docs/storage) | Key-value stores come from providers such as Upstash. Vercel adds their credentials as env variables. | Upstash Redis with `KV_REST_API_URL` and `KV_REST_API_TOKEN`. |
| Netlify | [Netlify Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/) | Can also work as a simple key/value store. | No Netlify KV provider. Set `KV_REST_API_URL` and `KV_REST_API_TOKEN` at build time to use Upstash Redis, or set a remote driver explicitly. |
| Cloudflare | [Workers KV](https://developers.cloudflare.com/kv/concepts/how-kv-works/) | Eventually consistent. A change can take 60 seconds or more to show in other locations. | Workers KV with the `KV` binding. |

Read [KV hosts](/docs/kv/hosts).

## Database

| Host | Host service | From the host docs | ViteHub on this host |
| --- | --- | --- | --- |
| Vercel | [Marketplace storage](https://vercel.com/docs/storage) | Postgres and other databases from providers such as Neon and Supabase. | Hosted libSQL, such as Turso, Cloudflare D1 over HTTP, or Postgres with `connection.url`. |
| Netlify | [Netlify Database](https://docs.netlify.com/build/data-and-storage/netlify-db/) | Managed Postgres, on credit-based plans only. | Hosted libSQL, or Postgres with `connection.url`. |
| Cloudflare | [D1](https://developers.cloudflare.com/d1/platform/limits/) | 10 GB per database on Workers Paid, 500 MB on Free. | A D1 binding from the Database Definition. Postgres can use a Hyperdrive binding. |

Read [Database hosts](/docs/database/hosts).

## Sandboxes

| Host | Host service | From the host docs | ViteHub on this host |
| --- | --- | --- | --- |
| Vercel | [Vercel Sandbox](https://vercel.com/docs/sandbox) | Each sandbox runs in a Firecracker microVM. Vercel bills CPU only while code is active. | Vercel Sandbox is the default Sandbox provider. |
| Netlify | None that ViteHub uses | Not checked for this page | No Netlify Sandbox provider. `sandbox: { tasks: true }` fails the build. Vercel Sandbox works with Vercel credentials. |
| Cloudflare | [Sandbox SDK](https://developers.cloudflare.com/sandbox/) | Runs on Containers or Dynamic Workers. Needs the Workers Paid plan. Containers use a Durable Object scheduling policy that is in public beta. | Cloudflare Sandbox, with a generated Container and Durable Object binding. Local runs need `wrangler dev` and Docker. |

Read [Sandbox hosts](/docs/sandbox/hosts) and
[AI sandbox providers compared](/docs/guides/sandbox-providers).

## Long-running work and Agents

| Host | Host limit | ViteHub Workflow default | ViteHub Agents |
| --- | --- | --- | --- |
| Vercel | [Functions](https://vercel.com/docs/functions/configuring-functions/duration) run for 300 seconds by default. The maximum is 300 seconds on Hobby and 800 seconds on Pro and Enterprise. Pro and Enterprise can set 1,800 seconds in beta. | Vercel Workflow | Agent routes in Vercel Build Output. Runs use Vercel Workflow by default. |
| Netlify | [Synchronous functions](https://docs.netlify.com/build/functions/configuration/) stop after 60 seconds, a fixed limit. [Background functions](https://docs.netlify.com/build/functions/background-functions/) run for up to 15 minutes. | None. Set `workflow.driver` explicitly. | One `vitehub-agent` function. Agents run inline because `agent` alone does not turn on Workflow on Netlify. |
| Cloudflare | [Workers](https://developers.cloudflare.com/workers/platform/limits/) get 10 ms of CPU time per request on Free. On Paid, the default is 30 seconds and the maximum is 5 minutes. HTTP requests have no hard wall-clock limit while the client stays connected. | Cloudflare Workflows | Agent routes in the Worker. Runs use Cloudflare Workflows by default. Agent State uses a Durable Object. |

On Vercel and Netlify, Chat History that must survive a restart needs
`VITEHUB_AGENT_STATE_URL` or explicit Agent State options.
[Workflows hosts](/docs/workflows/hosts) lists which Vercel entries survive a
function restart.

## Pricing model

| Host | How the host bills | Source |
| --- | --- | --- |
| Vercel | Hobby includes fixed usage. Pro gives a monthly usage credit, then bills on demand, and charges for each extra paid seat. Functions bill Active CPU, Provisioned Memory, and Invocations. | [Pricing on Vercel](https://vercel.com/docs/pricing) |
| Netlify | Credit plans: Free, Personal, Pro, and Enterprise. Production deploys, compute, bandwidth, and web requests use credits. | [Netlify pricing](https://www.netlify.com/pricing/) |
| Cloudflare | Workers bill requests and CPU time, not duration. The Paid plan starts at $5 per month per account. KV, D1, R2, Queues, Durable Objects, Workflows, and Containers have their own prices. Durable Objects also bill duration. | [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) |

## Features with different host support

- Rate Limit uses the Cloudflare Rate Limiting binding. On Vercel it counts
  in Upstash Redis through KV. `rateLimit: true` fails the build on Netlify.
- Realtime uses Durable Objects on Cloudflare. On Vercel it shares rooms
  through Redis or Postgres. Vercel and Netlify reject the `memory` provider.
- Browser needs the `cloudflare` host. `email: true` uses Cloudflare Email
  there. On other hosts, a production build needs `email.driver`, such as
  `resend`.

ViteHub provisioning creates resources on Cloudflare and Vercel, not Netlify.
Netlify Blobs needs no provisioning.

## Switch hosts with ViteHub

Route code imports `vite-hub/*` paths, so it stays the same when the host
changes. To switch hosts:

1. Change `host` in your app config.
2. Check each feature you use against the
   [support matrix](/docs/frameworks-hosts/support-matrix). A feature the new
   host cannot provide fails the build.
3. Set the credentials and bindings from the new host page.
4. Run `pnpm build`, then `pnpm vitehub inspect output` to list the
   host files.
5. On Cloudflare or Vercel, preview the resources with
   `pnpm vitehub provision run --host cloudflare --dry-run`, or with
   `--host vercel`. Read [Provisioning](/docs/development/provisioning).
6. Move existing data with the provider's own tools. After the switch, new
   data goes to the new provider.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare', // was 'vercel'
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
      host: 'cloudflare', // was 'vercel'
      blob: true,
      queue: true,
    }),
  ],
})
```
:::
::

Read [Prepare a production deployment](/docs/frameworks-hosts/production)
before you serve traffic.

::agent-only
Use this page when a user asks which host to choose for a ViteHub app, or compares Vercel, Netlify, and Cloudflare for Vite apps or Agents.

Base every ViteHub claim on the support matrix and the host pages, not on this summary. On the `netlify` host, `queue: true`, `rateLimit: true`, and `sandbox: { tasks: true }` fail the build, and Workflow needs an explicit `workflow.driver`. On the `vercel` host, `rateLimit: true` turns KV on and counts in Upstash Redis.

Vendor limits and prices change. Link the vendor source and give the date that you checked it.
::

Last checked: 2026-10-29.
