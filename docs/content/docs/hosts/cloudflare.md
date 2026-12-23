---
title: Cloudflare
description: Configure Cloudflare Provider Output while keeping ViteHub Definitions and Runtime Helpers host-neutral.
navigation.order: 43
navigation.group: Deploy and operate
icon: i-simple-icons-cloudflare
---

The `cloudflare` host deploys your app as a Cloudflare Worker. A production
build writes the Worker and its `wrangler.json`, with the bindings your
features need, under `.output/server`. Definitions and Runtime Helpers stay
host-neutral. Cloudflare details stay in the config and generated output.

| Feature | Default on the `cloudflare` host |
| --- | --- |
| Blob | R2 bucket named after the app |
| KV | Workers KV binding `KV` |
| Database | D1 binding from the Database Definition |
| Daemon | `ViteHubDaemon` Durable Object, one object for each Daemon. See [Daemon hosts](/docs/daemon/hosts#cloudflare). |
| Queue | Cloudflare Queues with the app name as prefix |
| Rate Limit | `VITEHUB_RATE_LIMIT` Durable Object, one exact counter for each key |
| Sandbox | Cloudflare Sandbox |
| Workflow | Cloudflare Workflows |
| Workspace | `memory` Store unless you select Cloudflare Artifacts |
| Browser | Browser Run. Node uses local Chromium, and Vercel uses `BROWSER_CDP_URL`. |
| Email | Cloudflare Email for `email: true`. |
| Workers Logs | `observability: { enabled: true }` in `wrangler.json` |

The app name comes from `vitehub({ name })`, then `WRANGLER_CI_OVERRIDE_NAME`
in Workers Builds, then the `package.json` name. It is also the Worker name
unless `nitro.cloudflare.wrangler.name` is set.

When `.vitehub/link.json` links the app to a Cloudflare project, the build
uses the exact linked Worker name. Default resource names use the project
name, or the resource scope that `vitehub deploy` saved on the first deploy.
This keeps the same R2 bucket, default D1 database, and Queues when you change
`name`. Workers Builds uses `WRANGLER_CI_OVERRIDE_NAME` ahead of the link.

If an older link has no `resourceScope` and your existing resources use a name
that differs from the linked Worker, set their names explicitly before you
deploy (for example, set `blob.bucketName` and `queue.namePrefix`). Changing
a resource name does not migrate its data.

Cloudflare Workflow names do not use the app name. When two apps, or staging
and production, deploy to one account, set `workflow.namePrefix` in each, or
the second deploy takes the Workflows of the first. Read
[Share a Cloudflare account](/docs/workflow/configure#share-a-cloudflare-account).

## Do not write a Wrangler config

A ViteHub app on Cloudflare does not need its own `wrangler.json`, `wrangler.jsonc`, or `wrangler.toml`. The build writes `.output/server/wrangler.json` with the bindings of your features, and `wrangler deploy` from the app root follows Nitro's redirect to that file. Put each Worker setting in the config that ViteHub reads:

| Setting | Where to set it |
| --- | --- |
| Worker name | `name` |
| Custom domain | `publicUrl`. See [Serve a Cloudflare Worker on its custom domain](/docs/development/integrations-and-output#serve-a-cloudflare-worker-on-its-custom-domain). |
| D1 database id and name | `cloudflare` in the Database Definition, or `.vitehub/provision.json` after `vitehub provision run`. See [D1 with Drizzle](/docs/database/cloudflare-d1#select-cloudflare-and-identify-the-database). |
| R2, KV, Queues, and other primitive resources | The primitive's options. ViteHub writes the binding. |
| Compatibility date | `nitro.compatibilityDate` |
| Vars, assets, observability, and bindings that no primitive writes | `nitro.cloudflare.wrangler` |

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    name: 'notes',
    host: 'cloudflare',
    publicUrl: 'https://notes.example.com',
    database: true,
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
      name: 'notes',
      host: 'cloudflare',
      publicUrl: 'https://notes.example.com',
      database: true,
    }),
  ],
})
```
:::
::

To set a Worker variable in either example, add this property at the top level of the config object:

```ts fragment
nitro: {
  cloudflare: {
    wrangler: { vars: { NOTES_MODE: 'public' } },
  },
},
```

Do not copy ids or bindings from `.output/server/wrangler.json` into a project file. Keep a project Wrangler config only when a tool outside the build reads it, such as a Deploy to Cloudflare template, or while you move an app from NuxtHub. Then [A project Wrangler config](#a-project-wrangler-config) tells you how ViteHub merges it.

## Workers Logs

Cloudflare keeps no Worker logs unless `wrangler.json` turns on `observability`. ViteHub enables it in the generated `wrangler.json`, so `console.log` output and request logs appear in the Cloudflare dashboard after the first deploy. To turn it off or set a sampling rate, set `observability` in `nitro.cloudflare.wrangler`. ViteHub leaves your key unchanged:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts] fragment
nitro: {
  cloudflare: {
    wrangler: { observability: { enabled: false } },
  },
},
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts] fragment
nitro: {
  cloudflare: {
    wrangler: { observability: { enabled: false } },
  },
},
```
:::
::

## Cloudflare boundaries

| Concern | ViteHub boundary |
| --- | --- |
| Workers and generated bundles | Provider Output (generated host files) from production builds. |
| D1, R2, KV, Queues, Browser Run, the Rate Limit Durable Object, Workflows, and Sandbox resources | Primitive package configuration, plus Provision Steps where available. |
| Credentials | Provider env vars for provisioning, or runtime secrets through Server Env. |
| Runtime context | Runtime Host Context from the host integration, not global app state. |
| Agent state | A generated Durable Object, unless you select another State. It has no [webhook queue](/docs/agents/chat-history-sessions#partition-transcripts). |

## Install Wrangler

`vitehub deploy`, `vitehub provision`, and the Cloudflare guides use Wrangler,
the Cloudflare CLI. Install it in the project:

```bash [Terminal]
pnpm add -D wrangler
```

pnpm 11 and later stop this install with `ERR_PNPM_IGNORED_BUILDS`, because
`workerd` and `esbuild` have build scripts that pnpm did not approve. Wrangler
works without these scripts. Before you install, set them to `false` in
`allowBuilds`, and create the file when the app has none:

```yaml [pnpm-workspace.yaml]
allowBuilds:
  esbuild: false
  workerd: false
```

In a pnpm workspace, edit the `pnpm-workspace.yaml` at the workspace root.

## Configure the host

Select the `cloudflare` host and turn on the features you use.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    database: true,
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
      host: 'cloudflare',
      database: true,
      queue: true,
    }),
  ],
})
```
:::
::

Keep `host: 'cloudflare'` in development too. With the Vite configurations above, `vite dev` runs Nitro on Node by default. ViteHub supplies Node stubs for `cloudflare:workers` and `cloudflare:email`, as it does in `nuxt dev`. The `cloudflare:workers` stub reads request bindings and `process.env`.

In plain Vite, select the `miniflare` runner with `NITRO_DEV_RUNNER=miniflare` or `nitro.devServer.runner: 'miniflare'` to use the native modules in workerd. The `cloudflare-module` Nitro preset already selects Miniflare for `vite dev`. This runner selection does not remove the stubs in Nuxt.

Browser Definitions need `browser: { remote: true }` in Miniflare. To use local Chromium, set `nitro.devServer.runner` to `node-worker` instead.

workerd does not get the variables of your shell. It reads the Wrangler `vars` and the `.dev.vars` or `.env` files. ViteHub adds each `VITEHUB_*` shell variable, such as `VITEHUB_AGENT_STATE_URL`, to the Wrangler `vars` in development, so the server reads it in `process.env` and `env`. If Nitro selects an environment defined in inline Wrangler config, ViteHub adds the values to that environment's `vars`. A value in `.dev.vars` or `.env` wins. Put other variables in those files.

A Database Definition that names no D1 database uses `<app name>-db`, which `vitehub deploy` creates before the first build. To target another D1 database, set `cloudflare` in the Definition (see [D1 with Drizzle](/docs/database/cloudflare-d1#select-cloudflare-and-identify-the-database)):

```ts [src/database.ts] fragment
import { defineDatabase } from 'vite-hub/database'
import { notes } from './schema'

export default defineDatabase({
  cloudflare: {
    binding: 'DB',
    databaseId: '00000000-0000-0000-0000-000000000001',
    databaseName: 'app',
  },
  schema: { notes },
})
```

The Nuxt-only `database.driver: 'cloudflare'` option sets up one host resource for Nuxt Content and Nitro, not a Vite Database Definition.

With the Console and Agents on, a Cloudflare build stores the Console run journal in this D1 binding. The journal creates its `vitehub_agent_invocations` table on first use. See [Cloudflare journal](/docs/console/agents#which-journal-the-console-reads).

## Provision boundary

Pass `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`, with `--dry-run` to preview the plan first. A successful apply writes non-secret ids to `.vitehub/provision.json`. Secrets stay in environment variables or provider env stores. See [Provisioning](/docs/development/provisioning#preview-the-plan).

```bash [Terminal]
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... pnpm vitehub provision run --host cloudflare --dry-run
```

## Generated output

`.output/server` can hold Worker bundles, `wrangler.json`, D1 bindings, queue consumers, the Rate Limit Durable Object, cron triggers, and package runtime imports.

In Nuxt, the host turns on Nitro's `cloudflare.deployConfig` by default, so a production build writes `.output/server/wrangler.json` (`nitro.cloudflare.deployConfig: false` turns that file off). Run `pnpm build` and `pnpm vitehub inspect output` to inspect generated files.

The Worker gets ViteHub's tested `compatibility_date`, `2026-04-20`, not the day of the build, because Wrangler refuses a date newer than its own workerd. To use another date, set `nitro: { compatibilityDate: '2026-11-01' }` in `vite.config.ts` or `nuxt.config.ts`. You can also set `COMPATIBILITY_DATE` in the build environment or the project's `.env` file.

Some generated server files under `.vitehub/nitro/`, such as the Database middleware, import `cloudflare:workers`. ViteHub supplies the types that those files need, even without `@cloudflare/workers-types`. Install `@cloudflare/workers-types` to use other Worker APIs. The Nuxt server project loads the full Worker types. The app and `shared/` projects get `cloudflare:workers` and `DurableObjectState` without replacing browser DOM types, so Nuxt can check server auto-imports and typed routes. You do not need to add a `declare module "cloudflare:workers"` file or a `/// <reference types="@cloudflare/workers-types" />` line in the app.

### A project Wrangler config

Most apps do not need this file. See [Do not write a Wrangler config](#do-not-write-a-wrangler-config). A project `wrangler.json`, `wrangler.jsonc`, or `wrangler.toml` can declare bindings that ViteHub also writes, for example in a Deploy to Cloudflare template. Nitro merges that file into the generated config and joins the arrays. ViteHub then keeps one entry per name in `kv_namespaces`, `r2_buckets`, `ratelimits`, `hyperdrive`, `containers` (by matching `class_name` or `name`, with entries containing both linking the two forms), `durable_objects.bindings`, `migrations`, `queues`, `workflows`, `services`, `send_email`, and `analytics_engine_datasets`, at the top level and in each `env`. The Database integration does the same for `d1_databases`; see [Database hosts](/docs/database/hosts). It also removes repeated `compatibility_flags` and `secrets.required` names.

- ViteHub's entry wins. The project entry fills fields it lacks, such as a KV `id`.
- An all-zero id, such as `00000000000000000000000000000000` or `00000000-0000-4000-8000-000000000000`, never names a resource. A real id from either side replaces it.
- For KV and D1, a primary id that stays all-zero is left out, so Wrangler provisions the resource on deploy.
- Unresolved `preview_id` and `preview_database_id` placeholders stay, so remote development cannot fall back to production. Replace them with real preview ids first.
- Hyperdrive needs an existing resource. Replace its placeholder with a real Hyperdrive id before you deploy.
- Two entries that name different resources fail the build with `INTERNAL_B0051`. Remove the project entry, or rename one.

Container duplicates must agree on `scheduling_policy`, which defaults to `default`. ViteHub rejects a policy change or conflicting image settings. It does not combine the default policy's `image` with Durable Object-managed `images`.

### Resource check

After Nitro's `compiled` hooks run, the build checks that `wrangler.json` still has the D1, KV, R2, Queue, and Workflow bindings, the Durable Objects of Agent state, Realtime, and Sandbox Tasks, and the Schedule cron triggers that ViteHub generates for the app. A Worker without a binding fails only when code first reads it, so a missing entry fails the build with `VITE_HUB_CLOUDFLARE_RESOURCE_MISSING`. A missing or invalid `wrangler.json` counts as an empty config. The error names each missing entry and its Definition. Look for a project Wrangler config, Nitro hook, or module that removes or renames it. The check uses the resource inventory from `vitehub inspect resources` and also checks Realtime's Durable Object. It skips resources of a standalone Worker, which has its own Wrangler config, and does not run when `cloudflare.deployConfig` is `false`.

### Durable Object migration order

Wrangler applies only the migrations after the last tag that the Worker already applied. A tag that comes before that tag never runs, and the deploy fails with Cloudflare error 10061 when a binding needs its class. The build cannot ask Cloudflare which tag the Worker applied, so it keeps the order in `vitehub.lock.json` in the project root:

```json [vitehub.lock.json]
{
  "cloudflare": {
    "migrations": ["vitehub-workflow-concurrency-v1", "vitehub-daemon-v1", "vitehub-agent-state-v1"]
  }
}
```

Each Cloudflare build puts the tags of the lock first, in the lock order, and adds each new tag after them. A tag stays in the lock when a feature is turned off, so it keeps its place when the feature comes back. A named Wrangler environment with its own `migrations` has its own list in `cloudflare.env.<name>.migrations`.

If the Worker is already deployed and has no lock file, start with the Wrangler config from the last successful deploy. Copy its migration tags in order into the matching lists in the lock file before adding new migrations. For a new Worker, the first local build writes the lock from the current order.

When you add a migration, run the Cloudflare build locally and commit the updated lock before you deploy. CI does not update the lock and fails with `VITE_HUB_CLOUDFLARE_MIGRATIONS_LOCK_OUTDATED` if any tag is missing. An invalid file fails the build with `VITE_HUB_CLOUDFLARE_MIGRATIONS_LOCK_INVALID`.

### Your own Worker classes

Cloudflare finds a Durable Object, Workflow, or `WorkerEntrypoint` class only among the exports of the Worker entry. Export the class from `server/cloudflare.ts`, and ViteHub adds each named export of that file to the entry when it builds for Cloudflare:

```ts [server/cloudflare.ts]
export { Counter } from './utils/counter'
```

```ts [server/utils/counter.ts]
import { DurableObject } from 'cloudflare:workers'

export class Counter extends DurableObject {
  async increment() {
    const count = ((await this.ctx.storage.get<number>('count')) ?? 0) + 1
    await this.ctx.storage.put('count', count)
    return count
  }
}
```

Declare the binding and its migration in `nitro.cloudflare.wrangler`. ViteHub does not write them:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts] fragment
nitro: {
  cloudflare: {
    wrangler: {
      durable_objects: { bindings: [{ name: 'COUNTER', class_name: 'Counter' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['Counter'] }],
    },
  },
},
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts] fragment
nitro: {
  cloudflare: {
    wrangler: {
      durable_objects: { bindings: [{ name: 'COUNTER', class_name: 'Counter' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['Counter'] }],
    },
  },
},
```
:::
::

A route then reaches the class through `env.COUNTER` from `cloudflare:workers`. For the types of `DurableObject`, install `@cloudflare/workers-types`.

- ViteHub reads the file from Nitro's `serverDir`. In Nuxt, the app's `server/cloudflare.ts` wins over a layer's.
- The file must not have a default export, because the entry's default export is the app. A name that the entry already exports, such as the class of a ViteHub Workflow or Sandbox Task, fails the build with `VITE_HUB_CLOUDFLARE_EXPORT_CONFLICT`.
- Other hosts, the prerender build, and `vite dev` do not load the file.

### Node.js compatibility in Nuxt

With Nitro's `cloudflare.nodeCompat`, which the Nuxt `cloudflare` preset turns on, Nitro adds `nodejs_compat` to the generated `wrangler.json` for compatibility dates before 2026-08-04. From that date, Workers turn it on by default. ViteHub leaves the flags as the app wrote them in `nitro.cloudflare.wrangler.compatibility_flags` or in its project Wrangler config.

An explicit `no_nodejs_compat` in either configuration disables Nitro's `cloudflare.nodeCompat`, preserving the app's full Node.js compatibility opt-out.

Check the output before you deploy: run `pnpm build`, `pnpm wrangler deploy --dry-run` to validate the config, and `pnpm wrangler dev` to catch any Node module that the date and flags leave out.

Agent routes come from Provider Output. Raw Worker fetch handlers are not a public Agent API.

A required secret Server Env declaration that reads exactly one variable name goes to `secrets.required` in the Wrangler config, and to each named Wrangler environment, since they do not inherit secrets. Wrangler reuses an existing Worker secret and stops the deploy when it is missing. ViteHub records only the name, never the value. Optional secrets, non-secret values, defaults, and fallback source lists stay runtime-only, because Wrangler's list cannot express fallbacks.

With the default `VITEHUB_` prefix, a declaration reads two names: `env({ secret: true, source: env.source('EXECUTOR_API_KEY') })` reads `VITEHUB_EXECUTOR_API_KEY`, then `EXECUTOR_API_KEY`. Either one works at runtime, so Wrangler cannot require one of them, and the build leaves it out. To get `secrets.required`, set `env: { prefix: false }`, or use a source equal to the canonical name. See [Variable names](/docs/env/configure#variable-names).

### Secrets in a local preview

Run `pnpm wrangler dev` from the app root after the build. Wrangler follows Nitro's generated redirect to `.output/server/wrangler.json` and still looks for `.dev.vars` or `.env` in the app root.

If you pass `--config .output/server/wrangler.json`, Wrangler looks in `.output/server` instead. A required secret from the root `.env` can then fail with `ENV_REQUIRED_MISSING`. From the app root, pass the original `.env` by absolute path so Wrangler expands references like `${APP_ORIGIN}` without copying secrets into the build output:

```bash [Terminal]
pnpm wrangler dev --config .output/server/wrangler.json --env-file "$PWD/.env"
```

When the config sets `secrets.required`, Wrangler only loads local file keys that are listed there or already declared in `vars`. This applies with or without `--env-file`. A fallback name such as `GITHUB_TOKEN` can be missing even when it is in `.env`.

If the list filters out a key your app needs, copy `wrangler.json` to `wrangler.preview.json` in `.output/server` so relative paths still work. Remove `secrets.required` (and the `secrets` block if empty) from the copy, including from the selected environment if you use `--env`. Run the command above with `--config .output/server/wrangler.preview.json`. Use this copy only for local preview and leave the deployment config unchanged. See [Cloudflare's local development guidance](https://developers.cloudflare.com/workers/configuration/secrets/#local-development-with-secrets).

### Worker vars from Server Env

Set `cloudflare: { vars: true }` to write the non-secret Server Env values that are set when you build to `vars` in `.output/server/wrangler.json`:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    cloudflare: { vars: true },
    env: {
      server: {
        executorUrl: env({ source: env.source('EXECUTOR_URL') }),
        executorApiKey: env({ secret: true, source: env.source('EXECUTOR_API_KEY') }),
        dryRun: env.boolean({ default: true, source: env.source('LABELLER_DRY_RUN') }),
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'cloudflare',
      cloudflare: { vars: true },
      env: {
        server: {
          executorUrl: env({ source: env.source('EXECUTOR_URL') }),
          executorApiKey: env({ secret: true, source: env.source('EXECUTOR_API_KEY') }),
          dryRun: env.boolean({ default: true, source: env.source('LABELLER_DRY_RUN') }),
        },
      },
    }),
  ],
})
```
:::
::

With `EXECUTOR_URL=https://executor.example.com` and `LABELLER_DRY_RUN=false` in `.env`, the build writes `"vars": { "EXECUTOR_URL": "https://executor.example.com", "LABELLER_DRY_RUN": "false" }`. `EXECUTOR_API_KEY` stays out.

- ViteHub reads the process environment and the `.env` files that Vite loads for the build mode. `.env.development` never applies to `vite build`.
- Each value keeps the name that holds it, in the order Server Env reads names at runtime. `VITEHUB_EXECUTOR_URL` wins over `EXECUTOR_URL`.
- A name read by a secret declaration is not copied to `vars`, even if another declaration also reads it. Set secrets with `wrangler secret put` or [upload them with the version](#upload-secrets-with-the-version).
- A missing or empty value, a default, a literal, and a provider source stay out. The default applies at runtime.
- A var that your Wrangler config already sets keeps its value. Named Wrangler environments get the same vars, since they do not inherit them.
- Each `previews` block gets the same vars in `previews.vars`, since `wrangler preview` reads no other vars.

::warning
Build where the deployment values are set, such as Workers Builds. A build that reads a `.env` made for local testing sends those values to the Worker.
::

### Workers Builds

With deploy config generation on (the default), ViteHub writes `npx wrangler deploy --config ./server/wrangler.json` to `.output/nitro.json`. It works from a copy of `.output` alone and inside a workspace with its own Wrangler config. `vitehub deploy` supports this command shape, including the generated D1 migration steps and gradual Container rollout flag. It does not run arbitrary `nitro.commands.deploy` overrides or Nitro's default Wrangler command, which ViteHub keeps when `nitro.cloudflare.deployConfig` is `false`.

Workers Builds runs the deploy command set on the Worker. `nitro deploy --prebuilt` uses `commands.deploy` from the loaded Nitro config, which defaults to the preset's command, not the saved `commands.deploy` in `.output/nitro.json`. With deploy config generation on, run `npx wrangler deploy --config .output/server/wrangler.json` from the project root.

With `database: { migrateOnDeploy: true }`, create each D1 database before the first deploy, give the Workers Builds API token D1 Write access (D1 Edit in the dashboard), and apply pending D1 migrations for each binding before deploying (use the same `--env` value on every command for a named Wrangler environment). When a migration fails, `&&` stops the deploy. See [Migrate when you deploy](/docs/database/migrations#migrate-when-you-deploy).

```bash [Deploy command]
npx wrangler d1 migrations apply DB --remote --config .output/server/wrangler.json && npx wrangler deploy --config .output/server/wrangler.json
```

With Sandbox and config generation on, `.output/nitro.json` adds `--containers-rollout=gradual` to `wrangler deploy` so the Worker and its Container application deploy together; add the same flag in Workers Builds.

::warning
The default Workers Builds and Nitro prebuilt deploy commands do not apply D1 migrations or warn about pending ones. Apply the migrations first so the new code has the tables and columns it needs.
::

::warning
A direct Wrangler command with `--containers-rollout=none` skips ViteHub's deploy command. It can leave a new Sandbox binding without a Container application to run.
::

### Upload secrets with the version

`vitehub deploy` uploads the Worker secrets that the app reads with the new version. It writes the values to a temporary JSON file and passes it to `wrangler deploy --secrets-file`, or to `wrangler versions upload` for `--preview`. The file has mode 600 and is deleted after the deploy.

- A secret set before the deploy would roll the old code out with the new value. With the version, the old code keeps its values.
- A preview version gets the values of `.env.preview`, and production keeps its own.
- The file is JSON, because Wrangler's dotenv mode expands `$VAR` and lets the shell override file values.
- Wrangler keeps the secrets that the file does not name.

See [Deploy from your machine](/docs/cli/project#deploy-from-your-machine) for the names that deploy checks and the values that it sets.

### Rate Limit Durable Object

With `vitehub({ host: 'cloudflare', rateLimit: true })`, ViteHub selects the `durable-object` driver. Every Rate Limit counts in the `ViteHubRateLimit` Durable Object: one exact counter for each Rate Limit ID and key, which every Worker isolate and location shares. The build adds the `VITEHUB_RATE_LIMIT` binding to `durable_objects.bindings`, a `new_sqlite_classes` migration with the tag `vitehub-rate-limit-v1`, and the class export to the Worker entry. It keeps a binding or migration for the class that your Wrangler config already declares. Wrangler creates the class on the first deploy, so it needs no provisioning. Wrangler applies only the migrations after the last tag that the Worker already applied, so the build puts `vitehub-rate-limit-v1` after every other migration, unless your Wrangler config lists it. The class keeps its counters in SQLite, so a migration that lists `ViteHubRateLimit` under `new_classes` fails the build with `VITE_HUB_CLOUDFLARE_DURABLE_OBJECT_NOT_SQLITE`.

Each check is one Durable Object request. Every window works, `enforcement: 'strict'` holds, and refund, peek, and reset work from any isolate. The manifest reports `provider: 'durable-object'` and `scope: 'global'`. If the binding is missing at runtime, the check fails with `RATE_LIMIT_UNAVAILABLE`.

To trade exact counts for no Durable Object request, set `rateLimit: { driver: 'cloudflare-binding' }`. Then each `10s` or `1m` policy adds one `ratelimits` entry, with the app name as the namespace, and checks a local cached count in the best-effort Workers Rate Limiting binding and shares updates asynchronously within each location, so calls can pass the limit. The build rejects `enforcement: 'strict'` on these windows rather than weaken a policy silently, and other windows still count in the Durable Object. See [Use the Workers Rate Limiting binding](/docs/rate-limit/hosts#use-the-workers-rate-limiting-binding).

::warning
Give each Worker and environment its own app name. ViteHub uses it as the namespace, and Cloudflare shares counters across all Workers in an account that use the same namespace id.
::

Workspace defaults to the ephemeral `memory` Store on Cloudflare because Artifacts needs beta access. Configure `workspace.store` with `driver: 'cloudflare'` as shown in [Cloudflare Artifacts](/docs/workspace/hosts#cloudflare-artifacts), and check the `artifacts` entry in `wrangler.json` before you deploy; Workspace keeps your other Artifacts bindings.

### Browser Run bindings

Set `browser: true` (or `browser: { remote: true }` to use hosted Browser Run during local `wrangler dev`) on the `cloudflare` host to write the `browser` binding, a compatible default `compatibility_date`, and `nodejs_compat`. Browser Definitions import from `vite-hub/browser`, not provider modules or `wrangler.json`. See [Browser on Cloudflare](/docs/browser/hosts#cloudflare) and [Cloudflare Browser Run](/docs/browser/cloudflare-browser).

## Read a binding

For a Cloudflare feature that no primitive covers, such as a Range request on R2 or a `send_email` binding, declare the binding in `nitro.cloudflare.wrangler`, build the app, run `wrangler types --config .output/server/wrangler.json` for `Cloudflare.Env` types, and read it with `getHostBinding()` from `vite-hub/runtime`:

```ts [server/routes/videos/[file].ts] fragment
import { defineEventHandler, getRouterParam } from "vite-hub/server";
import { getHostBinding } from "vite-hub/runtime";

export default defineEventHandler(async (event) => {
  const [error, bucket] = getHostBinding("VIDEOS", event);
  if (error) return new Response(null, { status: 404 });
  const object = await bucket.get(`videos/${getRouterParam(event, "file")}`);
  return object ? new Response(object.body) : new Response(null, { status: 404 });
});
```

Call `getHostBinding()` without `event` in Schedules, Queues, and Workflows. It returns `RUNTIME_HOST_BINDINGS_UNAVAILABLE` off Cloudflare Workers and `RUNTIME_HOST_BINDING_NOT_FOUND` when the binding is missing, so code can fall back in `vite dev` on Node. See [Host bindings](/docs/reference/runtime-server-api#host-bindings).

## Production notes

Local development and deployed Workers do not always behave the same. Use Provider Output Contracts and Local Provider Runs for pull request checks, and keep Live Smoke tests on real deployments small.

::warning
The output can need real Worker bindings such as D1, R2, KV, Rate Limiting, Queues, Durable Objects, Cloudflare Artifacts, or Agent state. Check the bindings before you deploy, then smoke test the deployed Worker when they matter.
::

Agent Definitions run on Cloudflare through generated output when the Agent integration owns the route. Keep model keys, Durable Object state bindings, and other Runtime Env in Worker bindings.

### Console on Workers

Cloudflare can send two requests from one browser to different Workers. The [Console](/docs/console) sends each operation as one stateless `POST /_vitehub/rpc/<operation>`, so it needs no session affinity or memory state. Agent runs started from the Console pass background work to the Worker's `waitUntil`. Configure a durable hosted run journal, as the [Console guide](/docs/console) describes.

To open the Worker in the Console, set `console: true`, link the Worker URL in the Console, and set the `VITEHUB_CONSOLE_KEY_<NAME>` line that it shows with `wrangler secret put`. See [Protect the Console route](/docs/console/access#who-can-call-the-endpoint).

See [Runtime and host support](/docs/hosts/support-matrix), [Provisioning](/docs/development/provisioning), [Provider output](/docs/reference/provider-output), and [Verification](/docs/development/verification) for contracts and checks, or follow [Deploy an Agent](/docs/guides/deploy-agent-cloudflare-vercel), [D1 with Drizzle](/docs/database/cloudflare-d1), [R2 file storage](/docs/blob/cloudflare-r2), or [Browser Run](/docs/browser/cloudflare-browser).
