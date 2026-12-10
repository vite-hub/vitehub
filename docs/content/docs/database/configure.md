---
title: Database configuration
description: Define default and named databases, configure integration options, and connect without a Definition.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Define a database

A Database Definition holds your tables. A file in `server/databases/` turns Database on.

```ts [server/databases/default.ts]
import { defineDatabase } from 'vite-hub/database'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export default defineDatabase({
  schema: {
    notes: sqliteTable('notes', {
      id: integer('id').primaryKey({ autoIncrement: true }),
      title: text('title').notNull(),
    }),
  },
})
```

- In the folder form `server/databases/<name>/index.ts`, ViteHub skips the other files, `migrations/`, and the [seed file](/docs/database/manage-data#seed-data) `seed.ts`.
- `schema` can be a literal, an imported object, a namespace import, or a spread. Migrations cover every table and view in it.
- The schema keys `schema`, `relations`, and `default` are reserved.
- Vite and Nuxt aliases work, through `.vitehub/database/tsconfig.json` for drizzle-kit. If an import still fails, dev and builds warn and read a literal `schema`, but `generate` fails, so it never drops a table.

### Query related tables

Pass `relations` from Drizzle's `defineRelations()` to read related rows:

```ts [server/databases/blog.ts]
import { defineDatabase } from 'vite-hub/database'
import { defineRelations } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

const users = sqliteTable('users', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
})
const posts = sqliteTable('posts', {
  id: integer('id').primaryKey(),
  authorId: integer('author_id').notNull(),
  title: text('title').notNull(),
})

export default defineDatabase({
  name: 'blog',
  schema: { users, posts },
  relations: defineRelations({ users, posts }, r => ({
    users: { posts: r.many.posts() },
    posts: { author: r.one.users({ from: r.posts.authorId, to: r.users.id }) },
  })),
})
```

`with` reads typed related rows:

```ts [server/api/users.get.ts]
import { useDatabase } from 'vite-hub/database'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(() => {
  const { db } = useDatabase('blog')
  return db.query.users.findMany({ with: { posts: true } })
})
```

- Without `relations`, ViteHub uses `defineRelations(schema)`. Postgres takes `relations` too.
- `useDatabase(name).relations` holds the merged relations of layers and contributed tables.
- A relation to a missing or replaced table fails with `DATABASE_INVALID_RELATIONS` at server start.

### Name columns in snake_case

Drizzle 1.0 sets column casing per table. `snakeCase.table()` stores camelCase keys as snake_case columns, here `display_name`.

```ts [server/databases/default/index.ts]
import { defineDatabase } from 'vite-hub/database'
import { integer, snakeCase, text } from 'drizzle-orm/sqlite-core'

export default defineDatabase({
  schema: {
    users: snakeCase.table('users', {
      id: integer().primaryKey(),
      displayName: text().notNull(),
    }),
  },
})
```

Postgres imports it from `drizzle-orm/pg-core`.

## Named databases

An app can define several databases. Each database has a name. The name comes from the file path.

```txt [File tree]
server/databases/
  default.ts
  default/
    migrations/
    seed.ts
  analytics.ts
  analytics/
    migrations/
    seed.ts
```

Set `name` to the file name:

```ts [server/databases/analytics.ts]
import { defineDatabase } from 'vite-hub/database'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export default defineDatabase({
  name: 'analytics',
  schema: {
    events: sqliteTable('events', {
      id: integer('id').primaryKey({ autoIncrement: true }),
      type: text('type').notNull(),
    }),
  },
})
```

Query it by name:

```ts [server/api/events.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'

export default defineEventHandler(() => {
  const { db } = useDatabase('analytics')
  return db.query.events.findMany()
})
```

What the name sets:

| | `default` | `analytics` |
| --- | --- | --- |
| Definition file | `server/databases/default.ts` | `server/databases/analytics.ts` |
| `name` option | Not needed | `'analytics'`, else `DATABASE_NAME_MISMATCH` |
| Migrations | `server/databases/default/migrations/` | `server/databases/analytics/migrations/` |
| Seed file | `server/databases/default/seed.ts` | `server/databases/analytics/seed.ts` |
| Local file | `.vitehub/data/database/sqlite.db` or `pglite` | `.vitehub/data/database/analytics.sqlite.db` or `analytics.pglite` |
| D1 / Hyperdrive binding | `DB` / `HYPERDRIVE` | `DB_ANALYTICS` / `HYPERDRIVE_ANALYTICS` |
| Runtime | `useDatabase()` | `useDatabase('analytics')` |
| CLI | `--database default` | `--database analytics` on `seed`, `export`, `sql`, `drop`, `reset` |

- `generate` and `migrate` have no `--database` flag and always run every database. With several databases, `sql`, `drop`, and `reset` need the flag.
- `useDatabase()` without a name returns `default`, else the only database. With several databases and no `default`, it throws `DATABASE_NAME_REQUIRED`.
- Nested files give nested names. `server/databases/tenants/eu.ts` is named `tenants/eu`, with the binding `DB_TENANTS_EU`.
- A folder that contains `index.ts` is one database.
- Without `index.ts`, every other file in the folder is its own Definition, so `server/databases/default/schema.ts` becomes the database `default/schema`. Use the folder form for schema modules.

In production, separate names and bindings do not guarantee separate databases:

- For a separate native D1 database, give `analytics` a distinct `cloudflare.databaseName`, such as `'app-analytics'`. Before deploying, set the matching `cloudflare.databaseId` or provision that Definition and build with its recorded ID. Without either field, a named Definition can inherit the app's D1 database under its own binding. Setting either field stops inheritance of both. An active D1 binding takes precedence over `connection.url`.
- For libSQL, give each Definition its own `connection.url`. Without one, it uses `database.connection`. A libSQL URL does not override D1 over HTTP or an active D1 binding.
- For Postgres, give each Definition its own `connection.url`, or its own `cloudflare.hyperdriveId` when using Hyperdrive. Without a URL or Hyperdrive, the Definitions read the same `PG*` variables.

### Vite apps without a server folder

A Vite app can keep Definitions in `src/` with `database: true`.

| File | Database | Migrations |
| --- | --- | --- |
| `src/database.ts` | `default` | `src/migrations/` |
| `src/<name>.database.ts` | `<name>`, with `name: '<name>'` | `migrations/` beside the file |

- `src/database.ts` beside a named database fails with `DATABASE_MIXED_DEFINITIONS`. To add one, move `src/database.ts` to `server/databases/default.ts` and `src/migrations/` to `server/databases/default/migrations/`.
- `src/analytics.database.ts` also uses `src/migrations/`, so prefer `server/databases/` for several databases.
- With no Definition, a Vite app gets an empty `default` database that receives contributed tables. Nuxt adds it only when a package contributes tables to it.

## Database Definition options

| Option | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | `string` | Named only | Must match the file or folder name. |
| `dialect` | `'sqlite' \| 'postgresql'` | No | Defaults to `sqlite`. Write a string literal. See [Postgres](/docs/database/postgres#define-a-postgres-database). |
| `schema` | `Record<string, Drizzle table>` | Yes | Your tables. Packages can [contribute more](/docs/database/layers-and-packages#contribute-tables-from-a-package). |
| `connection.url` | `DatabaseConfigValue` | No | SQLite or libSQL URL. Defaults to the local file. Env is not read: write `url: process.env.TURSO_DATABASE_URL`. |
| `connection.authToken` | `DatabaseConfigValue` | No | Hosted auth token. |
| `remote` | `boolean` | No | `vite dev` queries the [real D1 database](/docs/database/hosts#use-the-real-d1-database-in-development). Builds ignore it. |
| `cloudflare.binding` | `string` | No | D1 binding. Defaults to `DB`, or `DB_<NAME>`. |
| `cloudflare.databaseId` | `DatabaseConfigValue` | No | D1 database id. |
| `cloudflare.previewDatabaseId` | `DatabaseConfigValue` | No | D1 preview database id. |
| `cloudflare.databaseName` | `DatabaseConfigValue` | No | D1 database name. |
| `cloudflare.http` | `true \| { url?, authToken? }` | No | D1 over HTTP: `true` for Cloudflare's API, an object for a proxy. Implies `remote: true` in `vite dev`. |
| `cloudflare.migrationsTable` | `string` | No | D1 migrations table. Default: `d1_migrations`. |
| `cloudflare.readReplication` | `boolean` | No | Reads from [D1 read replicas](/docs/database/hosts#read-from-d1-replicas). Inherits `database.readReplication`. |

::details{summary="D1 resource inheritance and static analysis"}
A Definition that owns a native D1 resource needs a nonblank database name at build time. The build can omit the ID until you provision the database and rebuild for deployment. For a native D1 binding, write the `cloudflare` block as a literal that ViteHub can read. An opaque expression, such as an identifier or a top-level spread, fails the Cloudflare build when no D1 HTTP or remote libSQL connection is known, even if the block would inherit. With such a connection, opaque Definitions work.

- Without `cloudflare.databaseId` or `databaseName`, a Definition uses the top-level D1 resource. With either, it owns its resource and inherits no ID, name, or preview ID.
- HTTP URL and token inherit per field. HTTP access needs both.
- Without `cloudflare.binding`, a named Definition uses its per-name binding and the default one keeps the top-level binding. Binding names must be unique.
- For a fully opaque Definition, set `database: { driver: 'cloudflare' }`, or ViteHub writes no native D1 output. An opaque Definition with its own resource uses HTTP or libSQL and gets no top-level provisioned IDs.
- Provisioned IDs fill unset runtime env values. Provision State is read from the Vite root, even with `projectRoot`.

A Definition that owns a native D1 resource needs a nonblank database name at build time. The build can omit the ID until you provision the database and rebuild for deployment. For a native D1 binding, write the `cloudflare` block as a literal that ViteHub can read. An opaque expression, such as an identifier or a top-level spread, fails the Cloudflare build when no D1 HTTP or remote libSQL connection is known, even if the block would inherit. With such a connection, opaque Definitions work.
::

## Configure the integration

Pass these options to `database`. A Database owner plugin next to `vitehub()` fails the config with `VITE_HUB_DATABASE_PLUGIN_CONFLICT`. Doctor rule [VHUB0040](/docs/reference/doctor-rules#vhub0040) also reports it.

To migrate, run `npx @vite-hub/codemods owner-plugins`. It moves the plugin options to `vitehub({ database: { ... } })`. If you have no options to move, set `database: true` to turn Database on explicitly, for example for a Definition in `src/database.ts`. A Definition in `server/databases/` turns Database on when `database` is unset.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    database: {
      cli: { generate: false },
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
      database: {
        cli: { generate: false },
      },
    }),
  ],
})
```
:::
::

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `database` | `boolean` or `DatabaseOptions` | on with a server Definition | `true` or an object turns Database on. `false` keeps it off. |
| `database.projectRoot` | `string` | app root | Root for Definitions, generated files, and provisioning. Relative to the Vite root or Nuxt `rootDir`. |
| `database.cli.<command>` | `false` | enabled | Turns off `drop`, `export`, `generate`, `migrate`, `reset`, `seed`, `sql`, or `up`. |
| `database.connection` | `DatabaseConnectionConfig` | local SQLite | libSQL connection for Definitions that set none. With `dialect: 'postgresql'`, it takes `url`, `max`, and `replicas` for the default Database. |
| `database.dialect` | `'sqlite'` or `'postgresql'` | `sqlite` | `postgresql` describes the [default Database without a Definition file](#configure-the-default-database-without-a-definition). |
| `database.driver` | `'cloudflare'` or a Postgres driver | none | `cloudflare` selects D1 output. With `dialect: 'postgresql'`, it takes `postgres-js`, `drizzle-postgres`, `node-postgres`, or `pglite`. `d1` fails with [`DATABASE_UNKNOWN_DRIVER`](/docs/database/diagnostics/database_unknown_driver). |
| `database.migrationsSchema` | `string` | `drizzle` | Postgres only. Schema of the migration ledger of the default Database. |
| `database.cloudflare.hyperdriveId` | `DatabaseConfigValue` | none | Postgres only. Hyperdrive configuration id of the default Database. `database.cloudflare.binding` sets the binding name. |
| `database.binding` | `string` | `DB` | D1 binding of the default database. |
| `database.databaseId` | `DatabaseConfigValue` | Provision State | D1 database id. |
| `database.previewDatabaseId` | `DatabaseConfigValue` | none | D1 preview database id. |
| `database.databaseName` | `DatabaseConfigValue` | `<app name>-db` on Cloudflare | Cloudflare D1 database name. SQLite Definitions that do not select a database use `<app name>-db`. A matching named Wrangler binding or a Definition's remote libSQL connection takes priority over the default. The app name comes from the linked Cloudflare Worker, then `vitehub({ name })`, then `package.json`. |
| `database.migrationsTable` | `string` | provider default | D1 migrations table. |
| `database.migrateOnStart` | `boolean` or `{ allowDataLoss?, backup? }`, where `allowDataLoss` is `true` or a list of migration folder names | on for Postgres and local SQLite in Node builds, and for local SQLite and PGlite in development | Node also migrates local SQLite when the URL comes from the environment. `true` adds D1 over HTTP; remote libSQL is not supported. See [Migrate when the server starts](/docs/database/migrations#migrate-when-the-server-starts). |
| `database.migrateOnDeploy` | `boolean` | `false` | [Migrates D1 in the deploy command, and Postgres after a deploy build](/docs/database/migrations#migrate-when-you-deploy). |
| `database.readReplication` | `boolean` | `false` | Reads from [D1 read replicas](/docs/database/hosts#read-from-d1-replicas). |

If the link has a saved resource scope, the D1 default uses it instead of the Worker name. A Nuxt app on Cloudflare with no Definition can also use this default when it selects D1 without configuring a resource.

A Definition in `server/databases/` turns Database on. `src/database.ts` needs `database: true`. With `database: false`, importing `vite-hub/database` fails with `VITE_HUB_B0013`, and `vitehub database generate` and `migrate` fail.

## Configure the default Database without a Definition

An app can have an empty schema and hand-written SQL migrations. It needs no `server/databases/default.ts`: the `database` option describes the default Database.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    database: {
      dialect: 'postgresql',
      driver: 'node-postgres',
      migrationsSchema: 'app',
      connection: { url: env({ secret: true, source: env.source('DATABASE_URL') }) },
      cloudflare: { hyperdriveId: env({ source: env.source('HYPERDRIVE_ID') }) },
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
        dialect: 'postgresql',
        driver: 'node-postgres',
        migrationsSchema: 'app',
        connection: { url: env({ secret: true, source: env.source('DATABASE_URL') }) },
        cloudflare: { hyperdriveId: env({ source: env.source('HYPERDRIVE_ID') }) },
      },
    }),
  ],
})
```
:::
::

Put the migrations in `server/databases/default/migrations/`. A Definition file replaces these options: when `server/databases/default.ts` exists, ViteHub ignores `dialect`, `driver`, `migrationsSchema`, `connection`, and `cloudflare` for Postgres, and the Definition sets them. `vitehub inspect definitions --kind database` shows the Database as `Implicit`.

Packages such as Forms add their own tables to this Database. Run `vitehub database generate` to write a migration for them, and commit it. Until a migration creates each added table, the build fails with [`DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED`](/docs/database/diagnostics/database_contributed_tables_not_generated).

## Connect without a Definition

A package such as [Comments](/docs/comments/configure#choose-the-database) can reach the app's database without a Definition. `connectDatabase()` takes a location and returns a Drizzle SQLite database:

```ts [server/utils/notes.ts] fragment
import { connectDatabase } from '@vite-hub/database/connect'
import { notes } from './schema'

export const db = connectDatabase('env:NOTES_DATABASE_URL', {
  schema: { notes },
  setup: ['CREATE TABLE IF NOT EXISTS notes (id integer PRIMARY KEY, body text NOT NULL)'],
})
```

| Location | Connects to |
| --- | --- |
| `undefined` | `DATABASE_URL`, else `TURSO_DATABASE_URL`, else the D1 binding `DB`. Postgres URLs are skipped. |
| `'d1:NAME'` | The D1 binding `NAME`. |
| `'env:NAME'` | The libSQL URL in `NAME`. The token is its `authToken` parameter, or `NOTES_AUTH_TOKEN` for `NOTES_DATABASE_URL`. |
| `'libsql://<host>'`, `'https://<host>'` | That libSQL URL. A token in it goes into the build. |
| `'file:./data/app.sqlite'` | A SQLite file. Import from `@vite-hub/database/connect/node`. Not on Workers. |

- Remote connections use libSQL over HTTP. `ws://`, `wss://`, and Postgres are not supported.
- Each query reads variables and bindings again.
- `setup` runs before the first query, and again if it fails. Use repeatable statements.
- `fallback` is a second location.
- Drizzle query errors carry [`DATABASE_NOT_CONNECTED`](/docs/database/limits-and-errors#database_not_connected) or [`DATABASE_UNSUPPORTED_URL`](/docs/database/limits-and-errors#database_unsupported_url) in `error.cause`.

::card-group
:::card{title="Migrations" icon="i-lucide-git-compare" to="/docs/database/migrations"}
Generate and apply migrations.
:::

:::card{title="Manage data" icon="i-lucide-table" to="/docs/database/manage-data"}
Seed, export, and query.
:::

:::card{title="Postgres" icon="i-lucide-database" to="/docs/database/postgres"}
Define a Postgres database.
:::

:::card{title="Layers and packages" icon="i-lucide-layers" to="/docs/database/layers-and-packages"}
Share tables from layers and packages.
:::
::
