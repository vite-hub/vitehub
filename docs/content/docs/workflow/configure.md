---
title: Workflows configuration
description: Name a Workflow with its file, check the payload with a Standard Schema, limit runs at once, and pick a driver and storage.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Define a Workflow

The file path is the Workflow name. ViteHub finds Workflows in these places:

| File | Name |
| --- | --- |
| `server/workflows/onboard-user.ts` | `onboard-user` |
| `server/workflows/onboard-user/index.ts` | `onboard-user` |
| `src/onboard-user.workflow.ts` | `onboard-user` |

The file default-exports `defineWorkflow()` with one object:

| Option | Type | Description |
| --- | --- | --- |
| `run` | `(event, step) => result` | The body of the run. Required. See [Steps](/docs/workflow/steps). |
| `schema` | Standard Schema | Checks the payload when a run starts. See [Check the payload](#check-the-payload). |
| `concurrency` | `number` | The most runs of this Workflow at the same time, on all servers. See [Limit runs at once](#limit-runs-at-once). |

`event` has `id`, `name`, `payload`, and `timestamp`, the `Date` when the run was created.

## Type the payload

Without `schema`, pass the payload type as the type argument, such as `defineWorkflow<{ email: string }>(...)` in [Define the Workflow](/docs/workflow/get-started#define-the-workflow). `useWorkflow()` reads it, so `start()` checks the payload in TypeScript only.

## Check the payload

Set `schema` to a [Standard Schema](https://standardschema.dev), such as a Valibot, Zod, or ArkType schema. `start()` checks the payload before it starts the run. `run` gets the output of the schema, so a transform or a default applies.

```ts [server/workflows/send-report.ts]
import * as v from 'valibot'
import { defineWorkflow } from 'vite-hub/workflow'

export default defineWorkflow({
  schema: v.object({
    teamId: v.string(),
    days: v.optional(v.number(), 7),
  }),
  async run(event, step) {
    return await step.do('build report', async () => ({ teamId: event.payload.teamId, days: event.payload.days }))
  },
})
```

`useWorkflow('send-report').start()` takes the input type of the schema, so `days` is optional there. A payload that the schema rejects starts no run. `start()` returns the error `WORKFLOW_PAYLOAD_INVALID`, and `error.data.issues` lists each problem with its `path` and `message`.

## Limit runs at once

Set `concurrency` to let at most that number of runs of one Workflow execute at the same time, on all servers. It is a whole number of 1 or more.

```ts [server/workflows/review.ts]
import { defineWorkflow } from 'vite-hub/workflow'

export default defineWorkflow<{ pullRequest: number }>({
  concurrency: 3,
  async run(event, step) {
    return await step.do('review', async () => ({ pullRequest: event.payload.pullRequest, approved: true }))
  },
})
```

A run that finds no free place waits before `run` and tries again, first after 1 second and then after up to 60 seconds. On a durable host, the waiting run sleeps and holds no worker.

A canceled run keeps its place while its code still runs. On OpenWorkflow, the server renews a 2 minute lease on the place while `run` runs, so the next run starts when the canceled `run` stops, sleeps, or waits. When the server stops, the place is free 2 minutes later.

| Driver | Where the count lives |
| --- | --- |
| Cloudflare | The `ViteHubWorkflowConcurrency` Durable Object, bound as `VITEHUB_WORKFLOW_CONCURRENCY`. The build adds it. Without the binding, the run fails with `WORKFLOW_CONCURRENCY_BINDING_MISSING`. |
| OpenWorkflow | The `vitehub_workflow_slots` table, shared by every worker on the same database. |
| Inline runs | The memory of the process. |
| Vercel | Not supported. The build fails with `WORKFLOW_CONCURRENCY_VERCEL_UNSUPPORTED`. |

## Configure the host

A file in `server/workflows` turns Workflows on. Set `workflow` only to change the driver or its storage, or set `workflow: false` to turn Workflows off. This config lets each Node server run 20 runs at once:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'node',
    workflow: { worker: { concurrency: 20 } },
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
      host: 'node',
      workflow: { worker: { concurrency: 20 } },
    }),
  ],
})
```
:::
::

Without `driver`, ViteHub picks the driver of the host:

| Host | Driver |
| --- | --- |
| Cloudflare | `cloudflare` |
| Vercel | `vercel` |
| Node and Docker | `openworkflow` |
| Netlify | None. Set `driver`, or the build fails. |
| Deno and other hosts | `openworkflow` when you set `postgres.url` or `sqlite.path`. Else the build fails with `WORKFLOW_C0020`. |

## Driver options

| Option | Driver | Default | Description |
| --- | --- | --- | --- |
| `driver` | all | inferred | `'cloudflare'`, `'vercel'`, or `'openworkflow'`. |
| `binding` | Cloudflare | generated | The Workflow binding name. Only for an app with one Workflow. |
| `name` | Cloudflare | file name | The Cloudflare Workflow name. Only for an app with one Workflow. |
| `namePrefix` | Cloudflare | none | Prefix of every generated Cloudflare Workflow name: `<namePrefix>workflow--<hex-name>`. See [Share a Cloudflare account](#share-a-cloudflare-account). |
| `postgres.url` | OpenWorkflow | none | The Postgres URL. A string or an env declaration. |
| `postgres.schema` | OpenWorkflow | OpenWorkflow's | The Postgres schema. |
| `sqlite.path` | OpenWorkflow | `.vitehub/data/openworkflow.sqlite.db` | The SQLite file. Set `sqlite.path` or `postgres.url`, not both. |
| `postgres.namespaceId`, `sqlite.namespaceId` | OpenWorkflow | OpenWorkflow's | Keeps the runs of two apps apart in one database. |
| `postgres.runMigrations`, `sqlite.runMigrations` | OpenWorkflow | OpenWorkflow's | Set to `false` when you set up the tables yourself. |
| `worker` | OpenWorkflow | `{ concurrency: 10 }` | The worker that each server starts. `false` starts none, for a separate worker process. |
| `remote` | OpenWorkflow | `false` | Lets `vite dev` use the configured Postgres instead of the local SQLite file. |

[Hosts](/docs/workflow/hosts) tells how each driver works, and how OpenWorkflow picks its storage.

## Share a Cloudflare account

Cloudflare keeps one Workflow per name in an account. ViteHub names a Workflow `workflow--<hex-name>` from its file name only, so two apps with `server/workflows/welcome.ts`, or two Agents with the same file name, ask for the same Cloudflare Workflow. The second deploy takes the Workflow from the first Worker. In a terminal, Wrangler warns and asks before it continues. In CI and in other shells without a terminal, it warns and continues.

Set `namePrefix` when two apps, or the staging and production builds of one app, deploy to the same account:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    workflow: { namePrefix: 'shop-staging-' },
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
      host: 'cloudflare',
      workflow: { namePrefix: 'shop-staging-' },
    }),
  ],
})
```
:::
::

The prefix goes on every generated Workflow name, including the recovery Workflow that ViteHub adds for each Agent. Use only letters, numbers, and dashes, and start with a letter or number, or the build fails with `WORKFLOW_NAME_PREFIX_INVALID`. A name over 64 characters becomes its first 47 characters plus a digest. Binding names and class names do not change, so your code does not change.

Without `namePrefix`, the names stay as they are. Changing `namePrefix` on a deployed app renames its Workflows:

- The next deploy creates new Cloudflare Workflows with no runs. The Worker bindings point at them, so `useWorkflow(name).get(id)` does not find a run that started under the old name.
- Wrangler does not delete the old Workflows. They stay in the account with their runs until you run `wrangler workflows delete <old-name>`, which also deletes the runs.
- Cloudflare does not document what happens to a run that is in progress under the old name. Let the runs finish before you change the prefix.

## Upgrade OpenWorkflow storage

OpenWorkflow 0.12 changes the schema for existing Postgres and SQLite stores.
If you set `runMigrations: false`, apply the migrations before starting any
app or worker that uses 0.12. Stop the old app instances and workers and back
up the database first.

From a Node project with `openworkflow@0.12.0` installed, run the snippet for
your store once with `node migrate.mjs`. Use the same database, Postgres
schema, and namespace as your app. For Postgres, use a direct or session-pooled
URL: the migrator holds an advisory lock on one session, so a transaction
pooler is not safe for setup.

```js [migrate.mjs (Postgres)]
import { BackendPostgres } from 'openworkflow/postgres'

const backend = await BackendPostgres.connect(process.env.OPENWORKFLOW_POSTGRES_URL, {
  schema: process.env.OPENWORKFLOW_SCHEMA || 'openworkflow',
  namespaceId: process.env.OPENWORKFLOW_NAMESPACE_ID || 'production',
  runMigrations: true,
})
await backend.stop()
```

```js [migrate.mjs (SQLite)]
import { BackendSqlite } from 'openworkflow/sqlite'

const backend = BackendSqlite.connect(process.env.OPENWORKFLOW_SQLITE_PATH, {
  namespaceId: process.env.OPENWORKFLOW_NAMESPACE_ID || 'production',
  runMigrations: true,
})
await backend.stop()
```

Set the URL or file path before running the script. After it exits successfully,
start the updated app instances and workers with their usual configuration,
including `runMigrations: false` if you manage migrations separately.
