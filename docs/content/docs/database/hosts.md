---
title: Database hosts
description: Pick local SQLite, hosted libSQL, Cloudflare D1, or Postgres, see what each host output holds, and check production rules.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

## Capabilities

This table lists what each driver supports. `useDatabase(name).capabilities` reports the driver of the running app. A call that the driver cannot run rejects with `DATABASE_OPERATION_UNSUPPORTED`. A test checks the table against the driver capabilities.

| Capability | D1 | D1 HTTP | libSQL | SQLite | PGlite | Postgres |
| --- | --- | --- | --- | --- | --- | --- |
| `batch` | Yes. D1 runs the batch as one transaction. | Yes. D1 runs the batch as one transaction. | Yes | Yes | Yes | Yes |
| `replicas` | Yes, with D1 Sessions. | No. D1 HTTP queries the primary database. | No. ViteHub does not open embedded replicas. | No. A local file has no replicas. | No. PGlite is one database in this process. | Yes |
| `transaction` | No. D1 has no interactive transaction. Use `db.batch()`. | No. D1 has no interactive transaction. Use `db.batch()`. | Yes | Yes | Yes | Yes |

ViteHub does not support MySQL. It tests two dialects on every driver, SQLite and Postgres, and MySQL would be a third dialect to test, document and keep in step on every host.

## Providers

| Provider or runtime | Configure with | Notes |
| --- | --- | --- |
| Local SQLite | `connection.url` or no connection config | Default for local development and generated Drizzle files. |
| Hosted libSQL (for example Turso) | `connection.url` and optional `connection.authToken` | Keep secret URLs and tokens in Server Env. |
| Cloudflare D1 | `cloudflare` Definition options or top-level `database.driver: 'cloudflare'` | Uses a D1 binding on Cloudflare. Local development uses D1 only with `remote: true` or `cloudflare.http`. Vercel uses D1 only with `cloudflare.http`. |
| Postgres (for example Neon) | `dialect: 'postgresql'` with `connection.url` and optional `cloudflare.hyperdriveId` | Uses a Hyperdrive binding on Cloudflare and `connection.url` elsewhere. See [Use Postgres](#use-postgres). |

In one server process, writes and transactions on a local SQLite file take turns in a queue. If an operation does not get its turn within 5 seconds, it fails with `SQLITE_BUSY` without blocking the server thread. Ordinary reads skip the queue. In a WebContainer, use `tx` for reads inside the transaction callback: the SQLite WASM driver can make a read on `db` wait for the transaction to end.

Several server processes can share one local SQLite file, for example with the `node-cluster` preset or PM2. By default, a write waits up to 5 seconds for the lock of another process before it fails with `SQLITE_BUSY`. With native SQLite, this wait blocks the server thread, so keep each write short.

A local SQLite file opens in WAL mode, and each write runs with `synchronous = NORMAL`. A commit does not wait for the disk, so a small write takes well under a millisecond. A crash of the server process loses no commit. A power loss or an operating system crash can lose the last commits, but it cannot corrupt the file. WAL keeps the data in a `-wal` file beside the database until a checkpoint. A server that stops cleanly moves that data into the database file, but a running or killed server does not, so copy the file with `VACUUM INTO` or `vitehub database export`, not with a file copy of `sqlite.db` alone. WAL does not work on a network file system, so keep the file on a local disk. When SQLite refuses the switch, ViteHub leaves the file in its journal mode and logs a warning. `:memory:` databases and remote libSQL URLs are not changed.

### Use the real D1 database in development

`vite dev` uses local SQLite for every Database by default. Set `remote: true` on a Definition to query its real D1 database instead. The development server sends each query over HTTP to Cloudflare's D1 API, with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` from Server Env, like `cloudflare.http: true`. A local D1 binding does not replace it.

```ts [server/databases/default/index.ts] fragment
import { defineDatabase } from 'vite-hub/database'

import { notes } from './schema'

export default defineDatabase({
  cloudflare: {
    databaseId: process.env.CLOUDFLARE_D1_DATABASE_ID,
  },
  remote: true,
  schema: { notes },
})
```

::warning
Writes from `vite dev` then change real data. The development server prints `Database "default" is remote` on the first query, and `vitehub inspect definitions --kind database` shows `Development: Remote`.
::

The database id comes from `cloudflare.databaseId` or from `vitehub provision run`. ViteHub development never creates a cloud resource. `remote` changes only `vite dev`: builds ignore it, so Cloudflare output keeps its D1 binding and Node output keeps local SQLite. `vitehub database migrate` follows `cloudflare.http`, not `remote`, so it still migrates the local SQLite file.

`cloudflare.http` already makes `vite dev` remote, so `remote: true` is not needed with it. To send queries through a D1 proxy in development, set `cloudflare.http: { url, authToken }`. `remote: false` with `cloudflare.http` fails with [`DATABASE_REMOTE_CONFLICT`](/docs/database/limits-and-errors#database_remote_conflict).

### Use Cloudflare D1 over HTTP

Use one D1 database in local development and on other hosts. Cloudflare output still prefers the binding. Set `cloudflare.http: true` to call Cloudflare's D1 raw API with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` from Server Env.

```ts [server/databases/default/index.ts] fragment
import { defineDatabase } from 'vite-hub/database'

import { notes } from './schema'

export default defineDatabase({
  cloudflare: {
    databaseId: process.env.CLOUDFLARE_D1_DATABASE_ID,
    databaseName: process.env.CLOUDFLARE_D1_DATABASE_NAME,
    http: true,
    // Or send raw queries to an authenticated proxy:
    // http: { authToken: process.env.D1_HTTP_TOKEN, url: process.env.D1_HTTP_URL },
  },
  schema: { notes },
})
```

With the object form `cloudflare.http: { url, authToken }`, both values are required at runtime, and the proxy never falls back to `CLOUDFLARE_API_TOKEN`.

Production Nuxt builds with only D1 HTTP do not bundle libSQL or native SQLite. A Cloudflare build bundles libSQL only when a Database has a remote libSQL connection URL, a URL from the environment, or a Definition that the build cannot read. Local SQLite development keeps its local driver.

D1 HTTP also generates Drizzle Kit `d1-http` credentials. `vitehub database migrate` applies D1 HTTP migrations directly (without Drizzle Kit) and records them in Wrangler's `d1_migrations` table so `wrangler d1 migrations apply` stays in sync. With `http: true`, migrations use `CLOUDFLARE_ACCOUNT_ID`, the database id, and `CLOUDFLARE_API_TOKEN`; object `http` uses its proxy `url` and `authToken`. A Node server with `migrateOnStart: true` runs the same migrations at startup. Proxies must execute each migration request atomically; otherwise [run migrations directly before deployment](/docs/database/migrations#several-instances-on-d1-over-http). ViteHub never writes credentials into generated output.

::warning
Cloudflare says its D1 REST API is best for admin use, because the global Cloudflare API rate limit applies. For steady app traffic, use a proxy Worker with narrow auth that checks which queries or tables it allows. See Cloudflare's [D1 proxy Worker guide](https://developers.cloudflare.com/d1/tutorials/build-an-api-to-access-d1/).
::

Outside Cloudflare output, ViteHub keeps local SQLite and hosted libSQL without `cloudflare.http`, even when `cloudflare.databaseId` is set.

### Read from D1 replicas

D1 keeps one primary database in one region, so a far-away Worker waits on each query. Set `readReplication: true` to read from [D1 read replicas](https://developers.cloudflare.com/d1/best-practices/read-replication/) near the Worker.

```ts [server/databases/default/index.ts] fragment
import { defineDatabase } from 'vite-hub/database'

import { notes } from './schema'

export default defineDatabase({
  cloudflare: { readReplication: true },
  schema: { notes },
})
```

In Nuxt, or for every Definition that uses the top-level resource, set it at the top level: `database: { driver: 'cloudflare', readReplication: true }`.

ViteHub then opens one D1 session per request, with the [Sessions API](https://developers.cloudflare.com/d1/worker-api/d1-database/#withsession):

| Request | Session starts on | After the request |
| --- | --- | --- |
| `GET`, `HEAD`, or `OPTIONS` | The replica that the client's bookmark cookie names, or any replica | No cookie, unless the session may have written |
| Any other method | The primary database | A `vitehub-d1-bookmark-<binding>` cookie with the session's bookmark |

D1 sends every write to the primary, also from a session that started on a replica. So a `GET` that writes, such as an OAuth callback, also gets the cookie, and the page that it redirects to sees the new session. Reads before that write can still come from a replica.

For `batch()`, the database uses the result metadata to detect writes. For a statement run directly, it checks the SQL, because `raw()` and `first()` do not return that metadata. Some reads, such as `WITH ... SELECT`, can also set a cookie.

With the cookie, a client's next read sees its own writes. Other clients can read a replica without those writes yet. Code that must read the latest data of all clients must run in a request that can write, such as a `POST` handler.

All queries of one request use the same session. Work outside a request, such as a Schedule or a Queue consumer, uses the primary database.

`vitehub provision run --host cloudflare` enables read replication for D1 databases with `readReplication: true` (showing `update  cloudflare-d1  <name>  read replication: disabled -> auto` when off, or `exists` when already enabled), and never disables it. For unmanaged databases, enable replication in the Cloudflare dashboard or via `PATCH /accounts/<account_id>/d1/database/<database_id>` with `{ "read_replication": { "mode": "auto" } }`. Without replication enabled on the database, all sessions hit the primary.

`vitehub inspect definitions --kind database` shows `Read replication` for each database that uses it. D1 over HTTP, libSQL, and local SQLite ignore the option.

### Use Postgres

A Postgres Definition uses [postgres.js](https://github.com/porsager/postgres) through Drizzle. See [Define a Postgres database](/docs/database/postgres#define-a-postgres-database) for the Definition shape and connection priority (Hyperdrive, `connection.url`, `PG*`, and dev-only [PGlite](/docs/database/postgres#run-postgres-locally-with-pglite); production output has no PGlite).

Use `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` (or `PGUSERNAME`), and `PGPASSWORD` on Node, Vercel, and container hosts that give separate credentials, not a URL. Workers ignore them.

Workers cannot reuse sockets across requests. Inside a Cloudflare request, ViteHub creates one client (up to 5 connections) for the request's queries; Hyperdrive pools origin connections underneath. On Node, Vercel, and local development, one client pool serves the process.

ViteHub finds the request through a request scope:

- Vite Cloudflare output runs each request in its own scope.
- Nitro 3 apps, including Nuxt 5, get a generated middleware that does the same.

Create a Hyperdrive config for your Postgres database, such as Neon, with `wrangler hyperdrive create`. Set `cloudflare.hyperdriveId` to its id. Cloudflare output then has a `hyperdrive` binding named `HYPERDRIVE`, or `HYPERDRIVE_<NAME>` for a named database. It replaces a Nitro Wrangler binding with the same name. Without `cloudflare.hyperdriveId`, add the binding to your Wrangler config yourself, or the Worker connects directly with `connection.url`.

`vitehub database generate` writes Drizzle Kit migrations with `dialect: 'postgresql'` next to the Definition, without a database connection. `vitehub database migrate` applies them with `connection.url`, or the PG* variables when the URL is empty. Drizzle Kit then needs `PGHOST` and `PGDATABASE`. With neither, the command uses the local PGlite folder only if `driver` is unset or set to `pglite`. An explicit server driver fails with `DATABASE_MISSING_CONNECTION`. Run migrations from a deployment workflow, not the Worker, and set the URL there.

For `wrangler dev`, set `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>` to a local Postgres URL. See Cloudflare's [Hyperdrive local development guide](https://developers.cloudflare.com/hyperdrive/configuration/local-development/).

### Select a hosted database for Vercel

Keep only tables in the Definition, and set the hosted libSQL connection in the `database` option. Runtime env declarations make the output read the Vercel Marketplace variables at runtime, so credentials are not built in.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    database: {
      connection: {
        url: env({ source: env.source('TURSO_DATABASE_URL') }),
        authToken: env({ secret: true, source: env.source('TURSO_AUTH_TOKEN') }),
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
      database: {
        connection: {
          url: env({ source: env.source('TURSO_DATABASE_URL') }),
          authToken: env({ secret: true, source: env.source('TURSO_AUTH_TOKEN') }),
        },
      },
    }),
  ],
})
```
:::
::

This connection is a default. A Definition can still set its own `connection.url` or `connection.authToken`, which win for that database.

Netlify needs the same setup. A Netlify Function keeps no local SQLite file either, so a Netlify build of a SQLite Database without a remote libSQL URL, D1 over HTTP, or Postgres fails with [`DATABASE_MISSING_HOSTED_CONNECTION`](/docs/database/diagnostics/database_missing_hosted_connection). An app that turns on `database` and never uses the default Database still builds.

## Host output

Nitro writes all host output. The Database package finds Definitions, generates the Drizzle runtime and schema files, and adds host bindings to the Nitro config. Your code names a database by `default` or its name, never by a provider binding.

Put D1 bindings, hosted libSQL URLs, and Nuxt host resources in Database config or host setup. Route code keeps the generated Drizzle imports.

Run `vitehub inspect definitions --kind database` to list the Definitions that ViteHub found.

A Vite app with the Nitro Vite plugin and a Cloudflare host gets each Definition's `cloudflare` binding in `nitro.cloudflare.wrangler.d1_databases`, so you do not repeat it in Nitro config. The Definition's binding replaces one with the same name there, except that a binding without an id can use the id and migration directory from a Nitro binding with the same `database_name`. An explicit Definition migration table or preview ID still wins. Other bindings stay. A Definition is added when it has a `databaseName`. Its `database_id` comes from `databaseId` or provision state, and the binding has none until the database is provisioned. Its migration SQL is copied next to the generated Wrangler config.

Cloudflare Nuxt output also copies D1 migration SQL next to the Wrangler config, so `.output/server` can apply migrations without the sources.

Definitions that inherit the same default D1 database use separate migration tables. Apply migrations for each binding, even if two files have the same name. The `default` Definition keeps Wrangler's `d1_migrations` table unless configured otherwise.

### Try the Cloudflare build with `wrangler dev`

Wrangler's local D1 database is empty at first. `vitehub database migrate` does not change it. From the app root, apply the migrations and start the Worker in local mode:

```bash [Terminal]
pnpm wrangler d1 migrations apply DB --local --config .output/server/wrangler.json
pnpm wrangler dev --local --config .output/server/wrangler.json
```

`wrangler dev --local` disables remote bindings, so the Worker uses the local D1 database even if the binding sets `remote: true`.

Use the binding name of your Database, `DB` by default. Wrangler keeps the local database in `.output/server/.wrangler/state`, and each build replaces `.output`. Apply the migrations again after each build. Without them, the first query fails with `D1_ERROR: no such table`.

A project `wrangler.json`, `wrangler.jsonc`, or `wrangler.toml` can still declare a D1 binding that ViteHub also writes, for example one kept from NuxtHub. Nitro merges that file into the generated config. ViteHub then keeps one entry per binding name, at the top level and in each `env`:

- ViteHub's entry wins. The project entry only fills missing fields, such as `preview_database_id` or `migrations_table`.
- An all-zero `database_id` or `preview_database_id`, such as `00000000-0000-4000-8000-000000000000` in a Deploy to Cloudflare template, names no database. A real ID from either side replaces it. ViteHub leaves out a primary `database_id` that stays all-zero. On a production deploy, Wrangler can bind an existing database with the same name or create one for a project-owned binding. ViteHub-managed bindings need a provisioned ID before deploy.
- An unresolved `preview_database_id` is kept, so remote development does not fall back to production. Replace it with a real preview database ID before you use remote development.
- ViteHub keeps its own `migrations_dir` and ignores the project's `migrations_dir` and `migrations_pattern`, because the staged migrations live there.
- A different `database_id`, `database_name`, or `preview_database_id` fails the build with [`DATABASE_WRANGLER_BINDING_CONFLICT`](/docs/database/limits-and-errors#database_wrangler_binding_conflict).

The simplest setup removes the binding from the project file.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    database: {
      driver: 'cloudflare',
      databaseName: 'app-content',
    },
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
      database: {
        driver: 'cloudflare',
        databaseName: 'app-content',
      },
    }),
  ],
})
```
:::
::

Run `vitehub provision run --host cloudflare` to write the D1 ID to `.vitehub/provision.json`. A Cloudflare production build without an ID in provision state or `database.databaseId` writes the D1 binding with `database_name` and no `database_id`. `vitehub deploy` provisions the database before the build, so its output has the ID. Deploying output with an ID-less ViteHub-managed binding, such as with `vitehub deploy --no-build --no-provision`, stops with [`SETUP_DEPLOY_D1_DATABASE_ID_MISSING`](/docs/cli/diagnostics/setup_deploy_d1_database_id_missing). The build fails only when it finds no `database.databaseName` and no matching Nitro Wrangler binding with a `database_name`.

`driver` takes only `'cloudflare'` unless `dialect` is `'postgresql'`. An unsupported driver fails with [`DATABASE_UNKNOWN_DRIVER`](/docs/database/diagnostics/database_unknown_driver).

::note
In Nuxt, `vitehub.database` declares one D1 Database Host Resource. It keeps Nuxt Content and Cloudflare `wrangler.d1_databases` in sync. Discovered Database Definitions still own the Drizzle Runtime Surface. For Cloudflare and Vercel builds, `vite-hub/nuxt` writes the hosted runtime, schema modules, and Definition defaults before Nitro resolves their imports. Explicit Nitro aliases take precedence.
::

## Nuxt Content

When a Nuxt app uses `@nuxt/content` and sets no `content.database`, a production build gives Content the default Database, as Content's NuxtHub preset does:

| Default Database | Content `database` |
| --- | --- |
| `dialect: 'postgresql'` with `connection.url` | `{ type: 'postgresql', url }` |
| SQLite with a remote or env `connection.url`, such as Turso | `{ type: 'libsql', url, authToken }` |
| Local SQLite file, D1, or PGlite | Not changed. Content keeps its own SQLite file or D1 binding. |

Content stores its tables in that database next to yours. Content's Postgres connector uses `pg`, so install it with `pnpm add pg`. Content's libSQL connector uses `@libsql/client`.

A URL or token from `process.env.NAME` or `env()` is not built in. The build writes an empty string, and the server reads the variable when it starts. `NUXT_CONTENT_DATABASE_URL` and `NUXT_CONTENT_DATABASE_AUTH_TOKEN` still win. A string literal in the Definition is built in, as it is for your own queries.

In `nuxt dev`, Content reads its local SQLite file, so nothing changes. On Cloudflare, Content keeps its D1 rule: set `content.database` or add a D1 binding named `DB`. Content keeps one database client for the whole Worker, and a Worker cannot reuse a Postgres socket across requests, so Content does not use Hyperdrive. To use another database for Content, set `content.database` yourself.

## Preview deployments

> [!WARNING]
> A Cloudflare Version URL uses the production resources of its Worker version, so it reads and writes production rows ([Compare workflows](https://developers.cloudflare.com/workers/previews/compare-workflows/)).

A Cloudflare Preview uses only the bindings in the Wrangler `previews` block. Two Previews that bind the same `database_id` share rows ([Resources and isolation](https://developers.cloudflare.com/workers/previews/resources/)). ViteHub does not write that block, so declare a preview database in `previews.d1_databases` yourself. Apply its migrations with a separate Wrangler migration config before you deploy, as [Preview deployments share data](/docs/development/provisioning#preview-deployments-share-data) shows.

For a separate preview Worker, read `cloudflare.databaseName` from an env declaration and provision it in that build's CI job. Leave `cloudflare.databaseId` unset to use the provisioned id, or set it to the preview id. A configured `cloudflare.databaseId` wins over provision state. Changing only `cloudflare.databaseName` does not override it. Provisioning never creates a database for a set `cloudflare.databaseId` or looks one up by name. With `readReplication: true`, it turns on read replication for that id.

## Production checks

- The schema in code can differ from the live schema when migrations have not run or an Agent can change the schema.
- A Definition has one dialect. Local SQLite, hosted libSQL, and D1 use SQLite-compatible SQL. A `postgresql` Definition uses Postgres SQL on every host.
- The Console database browser and the Agent `db_query` guard are written for SQLite. With Postgres, the Agent tools run statements through Drizzle `execute()` and read the schema from `information_schema`.
- Keep provider credentials in Server Env. Direct D1 HTTP sends `CLOUDFLARE_API_TOKEN` only as the Cloudflare Bearer credential. A proxy gets only its `cloudflare.http.authToken`.
- Run migrations, backups, and hosted database lifecycle in deployment workflows, not route code.

## Related guides

Read the [Turso](/docs/database/turso), [Neon Postgres](/docs/database/neon-postgres),
and [Cloudflare D1](/docs/database/cloudflare-d1) guides for setup and checks.
