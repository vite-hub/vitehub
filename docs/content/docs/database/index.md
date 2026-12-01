---
title: Database
layout: landing
navigation.title: Overview
description: Define SQL tables in TypeScript and query them from your server routes with typed results.
navigation.order: 1
icon: i-lucide-database
---

::product-hero{headline="Define SQL tables in TypeScript and query rows." tagline="Declare Drizzle tables in `defineDatabase()` and query via `useDatabase()` on SQLite, libSQL, D1, or Postgres." hosts="Node, Docker, Cloudflare, Vercel, Netlify, Deno"}
  :landing-demo{name="database"}
::

::code-tree{feature="database"}
```ts [server/databases/default.ts]
import { defineDatabase } from 'vite-hub/database'
import {
  integer,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core'

// Your tables, written with Drizzle
export default defineDatabase({
  schema: {
    notes: sqliteTable('notes', {
      id: integer('id').primaryKey(),
      title: text('title').notNull(),
    }),
  },
})
```

:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'node',
    // On Node, tables are saved in local SQLite
    database: true,
  },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import { nitro } from 'nitro/vite'
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'node',
      // On Node, tables are saved in local SQLite
      database: true,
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
      // On Node, tables are saved in local SQLite
      database: true,
    }),
  ],
})
```
:::

```ts [server/api/notes.get.ts]
import { defineEventHandler } from 'h3'
import { useDatabase } from 'vite-hub/database'

// List every note
export default defineEventHandler(() => {
  const { db, schema } = useDatabase('default')
  return db.select().from(schema.notes)
})
```

```ts [server/api/notes.post.ts]
import { defineEventHandler, readValidatedBody } from 'h3'
import * as v from 'valibot'
import { useDatabase } from 'vite-hub/database'

// Add a note and return the new row
export default defineEventHandler(async (event) => {
  const body = await readValidatedBody(event, v.object({ title: v.string() }))
  const { db, schema } = useDatabase('default')

  const [note] = await db
    .insert(schema.notes)
    .values({ title: body.title })
    .returning()
  return note
})
```

```ts [server/api/notes/[id].get.ts]
import { eq } from 'drizzle-orm'
import { defineEventHandler, getRouterParam } from 'h3'
import { useDatabase } from 'vite-hub/database'

// Read one note by its id
export default defineEventHandler(async (event) => {
  const id = Number(getRouterParam(event, 'id'))
  const { db, schema } = useDatabase('default')

  const [note] = await db
    .select()
    .from(schema.notes)
    .where(eq(schema.notes.id, id))
  return note ?? null
})
```
::

## Pick it when

Pick Database for SQL tables. Pick KV for keyed values, Sync for offline browser rows, or Blob for files.

::product-features
  :::product-feature-item{title="Tables, migrations, and named databases" icon="i-lucide-arrow-right-left" to="/docs/database/migrations#apply-migrations"}
  Define tables in `server/databases/default.ts`, or isolate data in named databases. Use one dialect per file. Migrations block data-loss SQL without `--allow-data-loss`, except D1 bindings.
  :::

  :::product-feature-item{title="Typed Drizzle queries in routes" icon="i-lucide-code-2" to="/docs/database/server-api#use-it-at-runtime"}
  `useDatabase(name)` returns typed `{ db, schema }`. Queries reject on failure.
  :::

  :::product-feature-item{title="Local SQLite, D1, or Postgres" icon="i-lucide-database" to="/docs/database/hosts#providers"}
  Use SQLite or dev-only PGlite locally. Move SQLite to Turso or D1 with the same routes. Postgres supports replicas through `db.$replica`, except with Hyperdrive.
  :::

  :::product-feature-item{title="CLI tools and host limits" icon="i-lucide-terminal-square" to="/docs/database/limits-and-errors#d1-limits"}
  Seed, query, or reset local data unless you pass `--remote`. D1 caps 100 parameters.
  :::
::

## Next

- [Save a row](/docs/database/get-started)
- [Read the server API](/docs/database/server-api)
- [Compare hosts](/docs/database/hosts)
- [Configure named databases](/docs/database/configure#named-databases)
- [Define a Postgres database](/docs/database/postgres#define-a-postgres-database)
- [Seed, query, and reset data](/docs/database/manage-data#seed-data)

::agent-only{skill="database"}
Use Database for relational data with Drizzle. Define tables in a Database Definition and query through the generated `useDatabase()` handle.

Import `useDatabase` from `vite-hub/database` and select the discovered database by name. Do not import generated database definitions or provider bindings into application code. Keep migrations and transaction boundaries with the Database owner.

For Postgres, set `dialect: 'postgresql'`. ViteHub connects with postgres.js, or with `pg` when the Definition sets `driver: 'node-postgres'`. Put read replica URLs in `connection.replicas` and read from them with `db.$replica`; writes and reads of your own writes use `db`. On D1, use `readReplication: true` instead.

For starting rows, write `server/databases/<name>/seed.ts` and run `vitehub seed database`. Inspect data with `vitehub database sql "<query>"`. `vitehub database drop` and `vitehub database reset` delete every table; they ask first, and need `--yes` without a terminal. Each command touches only the local database unless you pass `--remote`.

Prove a migration, a typed read, a write, and a restart or remote-host read. Inspect generated schema and provisioning output before deployment.
::
