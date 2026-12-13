---
title: Workflows hosts
description: What Workflows can do on Cloudflare, Vercel, OpenWorkflow on Node and Docker, and in vite dev, with the setup and limits of each host.
navigation.title: Hosts
navigation.order: 5
icon: i-lucide-cloud-cog
---

The same Workflow file and the same `useWorkflow()` calls run on every host. The conformance suite runs one set of tests on each driver: steps, retries, timeouts, JSON results, sleeps, events, ids, batches, schemas, and lists. This page lists what still differs.

## Capabilities

`useWorkflow(name).capabilities` returns this table for the host of the app. A method with `false` returns `WORKFLOW_OPERATION_UNSUPPORTED`. Its `error.data` has the `driver`, the `operation`, and the `reason` from the table. A test runs the table against the capabilities of each driver, so the two cannot differ.

| Capability | Cloudflare | Vercel | OpenWorkflow | Inline (`vite dev`) |
| --- | --- | --- | --- | --- |
| `durable` | Yes | Yes | Yes | No. Runs live in the memory of the dev server. |
| `cancel`, `sendEvent`, `startBatch` | Yes | Yes | Yes | Yes |
| `customId`, `delay` | Yes | Yes | Yes | Yes |
| `backoffs` | constant, linear, exponential | constant, linear, exponential | constant, linear, exponential | constant, linear, exponential |
| `retryMaxDelay` | No. A Cloudflare step retry has no longest wait. | Yes | Yes | Yes |
| `list` | No. The Workflows binding has no call that lists instances. | Yes | Yes | Yes |
| `pause` | Yes | No. Workflow DevKit has no call that pauses a run. | No. OpenWorkflow has no call that pauses a run. | Yes |
| `resume` | Yes | No. Workflow DevKit has no paused run to resume. | No. OpenWorkflow has no paused run to resume. | Yes |
| `restart` | Yes | No. Workflow DevKit has no call that runs a finished run again. | Yes | Yes |
| `concurrency` | Yes | No. Workflow DevKit has no shared counter, so the build fails. | Yes | Yes |
| `stepInspection` | No. The Workflows binding does not expose individual steps. | Yes | Yes | No. Inline runs do not populate `run.steps`. |

## What each host reports

| Behavior | Cloudflare | Cloudflare local (workerd) | Vercel | OpenWorkflow | Inline |
| --- | --- | --- | --- | --- | --- |
| `queued` before a worker takes the run | No | No | No | Yes | Yes |
| `waiting` while a run sleeps or waits | Yes | No, it reports `running` | Yes | Yes | Yes |
| Name and message of a `NonRetryableError` | Yes | No, only `failed` | Yes | Yes | Yes |

## Set up each host

::tabs
:::tabs-item{label="Cloudflare"}
ViteHub picks the `cloudflare` driver on the `cloudflare` host. The build writes one Cloudflare Workflow class and binding per Workflow file into the Wrangler config. You add nothing.

- Sleeps and event waits last at most 365 days.
- `startBatch()` takes at most 100 items or 1 MiB.
- `list()` is not supported. Store run ids in your own data.
- `retries.maxDelay` is not supported. A step that sets it fails with `WORKFLOW_OPERATION_UNSUPPORTED`.
- Without `timeout`, Cloudflare stops a step attempt after 10 minutes. ViteHub adds 1 second to the `timeout` that it gives Cloudflare, so the step `signal` aborts first.
- `concurrency` uses the `ViteHubWorkflowConcurrency` Durable Object, bound as `VITEHUB_WORKFLOW_CONCURRENCY`. The build adds it.
- A deployed Worker without the Workflow binding fails with `WORKFLOW_R0036`. Only `vite dev` runs the Workflow inline without it.
- Set `binding` and `name` only to use an existing Cloudflare Workflow, in an app with one Workflow.

Local dev on workerd keeps a sleeping run in `running`, and a run that fails with `NonRetryableError` loses the error name and message. A deployed Worker reports both.
:::

:::tabs-item{label="Vercel"}
ViteHub picks the `vercel` driver on the `vercel` host. The build turns each Workflow file into a Workflow DevKit function. Install the packages that the build uses:

```bash pm [commands/vercel-install]
pnpm add @vercel/functions workflow @workflow/builders
```

ViteHub needs `workflow` 5.7.1 or a later 5.x and `@workflow/builders` 5.1.4 or a later 5.x. Without them, the build fails with `WORKFLOW_R0006`.

- `run` replays in the DevKit sandbox. Code outside `step.do()` must follow the [rules for code in `run`](/docs/workflows/steps#rules-for-code-in-run) and must not use Node APIs. Step callbacks run in a normal function and can use Node APIs.
- `pause()`, `resume()`, and `restart()` are not supported.
- A custom run id (`start({ id })`) reserves the run for 30 days after it starts, the longest that the Workflow DevKit hook allows, or until the run ends when it runs longer. After that, the same id starts a new run.
- `list({ status })` filters after it reads a page, so a page can be shorter than `limit` while `cursor` is set. Keep paging until `cursor` is null.
- `concurrency` fails the build with `WORKFLOW_CONCURRENCY_VERCEL_UNSUPPORTED`.
- `sendEvent()` can wait up to 10 seconds when the run has not reached its first step or wait yet.

`vite dev` does not build DevKit functions. It runs Vercel Workflows inline. Test durable behavior on a preview deployment.
:::

:::tabs-item{label="Node and Docker"}
ViteHub picks the `openworkflow` driver on the `node` and `docker` hosts, also in `vite dev`. Each server starts an OpenWorkflow worker that runs 10 runs at once. Set `worker: { concurrency }` to change it.

OpenWorkflow picks its storage in this order:

1. `sqlite.path` or `postgres.url` in the config. Set only one.
2. The `OPENWORKFLOW_SQLITE_PATH` env variable.
3. The `OPENWORKFLOW_POSTGRES_URL` env variable.
4. The Postgres [Default Database](/docs/database) of the app.
5. The SQLite file `.vitehub/data/openworkflow.sqlite.db`.

`DATABASE_URL` alone is not read. When it holds a Postgres URL and nothing above picks storage, the server fails with `WORKFLOW_OPENWORKFLOW_DATABASE_URL_IGNORED`, so runs never go to a SQLite file by accident.

> [!WARNING]
> The SQLite file needs a disk that lasts. A new container loses its runs, and other servers do not see them. Use Postgres for more than one server.

- Several servers can share one Postgres database. One server at a time sets up the tables, and each run goes to one worker.
- Each retry wait lasts at most 365 days.
- Run views omit `payload`: OpenWorkflow stores the original input for execution and restart, not the schema output that `run` receives.
- `list({ status })` filters after it reads a page, so a page can be shorter than `limit` while `cursor` is set. Keep paging until `cursor` is null.
- `pause()` and `resume()` are not supported.
- `vite dev` keeps runs in the local SQLite file, also when `.env` has a Postgres URL. Set `remote: true` to use that database in dev.
- Set `worker: false` to start no worker in the web servers. Then start one in its own process with `startOpenWorkflowWorker()` from `@vite-hub/workflow/openworkflow`, on the same storage.
:::

:::tabs-item{label="Dev and other hosts"}
In `vite dev` without a durable driver, such as for the `cloudflare` host without a binding or the `vercel` host, runs execute inline in the dev server. Inline runs support every method, but a restart of the dev server loses them, and `capabilities.durable` is `false`.

`vitehub workflow runs list` lists the inline runs that the dev server recorded, and `vitehub workflow runs clear --yes` removes them.

Netlify has no Workflow driver of its own. Set `driver`, or the build fails. Deno and other hosts need `driver: 'openworkflow'` with `postgres.url` or `sqlite.path`, or the build fails with `WORKFLOW_C0020`.
:::
::

## Turn the worker off on Node

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'node', workflow: { worker: false } },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'node', workflow: { worker: false } })],
})
```
:::
::

The [Workflow package README](https://github.com/vite-hub/vitehub/tree/main/packages/workflow#openworkflow-storage-and-worker) shows the worker process.
