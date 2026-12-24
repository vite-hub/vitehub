---
title: Layers and packages
description: Merge Database Definitions across Nuxt layers and contribute tables, SQL migrations, or databases from packages.
navigation.title: Layers and packages
navigation.order: 11
icon: i-lucide-layers
---

## Tables from Nuxt layers

In Nuxt, Definitions with the same name across layers join into one database with one set of migrations.

```ts [layers/blog/server/databases/default.ts]
import { defineDatabase } from 'vite-hub/database'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export default defineDatabase({
  schema: {
    posts: sqliteTable('posts', {
      id: integer('id').primaryKey(),
      title: text('title').notNull(),
    }),
  },
})
```

- One Definition supplies the database options, such as `connection`, `cloudflare`, and `remote`. If the app sets any option, it must repeat every top-level database option set by the layers, with its own values or the same values. The app and each layer that sets options must then pass an object literal to `defineDatabase()`. If the app sets no options, only one layer can set them.
- An app table replaces a layer table with the same key. Two layers that define the same table key fail unless the app defines that key itself.
- `relations` merge, and the app wins a name. A layer that replaces a table must also define that table's relations. Relate tables across layers with `defineRelationsPart()`.
- Migrations go to the app, in `server/databases/<name>/migrations`.

Query it with `useDatabase()`, not with the Definition object.

## Contribute tables from a package

A Vite plugin adds tables with `vitehub.databases`:

```ts [my-package/vite.ts]
import type { Plugin } from 'vite'
import type { DatabaseContributingPlugin } from '@vite-hub/database/vite'

export function myPackage(): Plugin & DatabaseContributingPlugin {
  return {
    name: 'my-package/vite',
    vitehub: {
      databases: () => [{
        name: 'history',
        definition: { module: 'my-package/schema', export: 'historySchema' },
        reason: 'Stores Workspace history.',
      }],
    },
  }
}
```

```ts [my-package/schema.ts]
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const historySchema = {
  historyRefs: sqliteTable('history_refs', { workspace: text('workspace').primaryKey(), head: text('head') }),
  historyRevisions: sqliteTable('history_revisions', { id: integer('id').primaryKey() }),
}
```

| Field | Type | Description |
| --- | --- | --- |
| `name` | `string` | Unique contribution name. |
| `definition.module` | `string` | Absolute path, `file:` URL, or package specifier. Relative paths are rejected. |
| `definition.export` | `string` | Export of the tables. Defaults to `default`. |
| `reason` | `string` | Optional. Shown by inspect and the Console. |
| `database` | `string` | Optional. Target. Defaults to `default` or the only database. |
| `dialect` | `'sqlite' \| 'postgresql'` | Optional. Must match the target. |
| `tables` | `Record<string, string>` | Optional. Each key and SQL name, so the build skips loading the module. A key missing here is missing from the generated schema. |
| `relations` | `string` | Optional. Export of `defineRelationsPart()` relations. |
| `migrations` | `string` | Optional. Absolute folder of `.sql` files. |

`vitehub.databases` is an array or an async factory of `{ root, projectRoot, rootDir, serverDirs, plugins }`. The factory must return the same result each time. Contributions sort by name.

### Contribute tables from a Nuxt module

A Nuxt module pushes the plugin in `setup`:

```ts [my-package/nuxt.ts]
import { defineNuxtModule } from '@nuxt/kit'
import { myPackage } from './vite'

export default defineNuxtModule({
  setup(_options, nuxt) {
    nuxt.options.vite.plugins ||= []
    nuxt.options.vite.plugins.push(myPackage())
  },
})
```

Do not use `addVitePlugin()`, which runs too late. Contributed tables appear in:

- The generated schema and its migrations.
- `useDatabase(name).schema`, `db.query`, and the `DatabaseRegistry` types.
- `Contributed tables` in inspect and the Console.
- The production check for missing migrations. After a package update, run `vitehub database generate`.

`resolveDefaultDatabase(names)` from `@vite-hub/database/config` returns the target of a contribution without `database`.

### Need the default Database

When the app has no Definition, ViteHub adds an empty `default` database in Vite and Nuxt. It uses the contributed `dialect`, or SQLite. Comments and Connections work this way.

A raw SQL package omits `definition`:

```ts [my-package/vite.ts] fragment
vitehub: {
  databases: () => [{ name: 'my-package', database: 'default', dialect: 'sqlite', reason: 'Stores state with its own SQL.' }],
},
```

`vitehub inspect definitions` shows `Definition: Implicit`, `Contributed tables`, and `Used by`. A later `server/databases/default.ts` keeps the migrations folder. Mixed dialects fail with `DATABASE_INVALID_CONTRIBUTION_TARGET`.

### Contribute SQL migrations

Set `migrations` to a folder of `.sql` files:

```ts [my-package/vite.ts] fragment
vitehub: {
  databases: () => [{ name: 'my-package', migrations: fileURLToPath(new URL('./migrations', import.meta.url)) }],
},
```

`vitehub database generate` copies each new file to `<timestamp>_<name>_<file>/migration.sql`, in file name order. Commit them. Each file applies once.

- Contributed files go after the generated migrations, so they can refer to generated tables.
- A Postgres file with only `CREATE EXTENSION`, and `CREATE SCHEMA` for it, goes before them, so a table can use a type such as `vector`. If an earlier file creates the extension’s target schema, it goes first too. If that file also contains other SQL, both files stay after the generated tables.
- `<name>.<dialect>.sql` applies only to that dialect.
- ViteHub adds `--> statement-breakpoint` at semicolons. Add them yourself for triggers.
- Inspect shows `Contributed migrations`. A build fails with `DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED` until every file is copied.

### Contribute a Database

Return a Definition module path as `definition`:

```ts [my-package/vite.ts] fragment
vitehub: {
  databases: async ({ rootDir }) => {
    const definition = await writeDefinition(rootDir) // export default defineDatabase({ name: 'history', schema: {} })
    return [{ name: 'history', definition }]
  },
},
```

It does not work with `src/database.ts`.

| Field | Type | Description |
| --- | --- | --- |
| `name` | `string` | Database name. The app must not define it. |
| `definition` | `string` | Absolute module path that exports `defineDatabase()` with the same `name`. |
| `reason` | `string` | Optional. Shown by `vitehub inspect`. |

The CLI, registry, provision, and inspect include it. Migrations go to `server/databases/<name>/migrations/`.

### Contribution errors

See [Build errors](/docs/database/limits-and-errors#build-errors) for `DATABASE_DUPLICATE_TABLE`, `DATABASE_INVALID_CONTRIBUTION_TARGET`, `DATABASE_INVALID_CONTRIBUTION`, `DATABASE_DUPLICATE_DEFINITION`, and `DATABASE_SCHEMA_LOAD_FAILED`.

Build tools can call `collectDatabaseContributions()` and `resolveDatabaseContributionTargets()` from `@vite-hub/database/vite`.

::card-group
:::card{title="Configure" icon="i-lucide-settings" to="/docs/database/configure"}
Define default and named databases.
:::

:::card{title="Migrations" icon="i-lucide-git-branch" to="/docs/database/migrations"}
Generate and apply migrations.
:::

:::card{title="Limits and errors" icon="i-lucide-triangle-alert" to="/docs/database/limits-and-errors"}
Find each Database error and its fix.
:::
::
