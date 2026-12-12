---
title: Database server API
description: Query a database from server code with a typed Drizzle client and handle errors.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `defineDatabase` from `vite-hub/database` | Declare a Database Definition. |
| `useDatabase` from `vite-hub/database` | Select a generated Drizzle database and its schema, by name or the only one. |
| `useDatabaseBinding` from `vite-hub/database/cloudflare` | Get the D1 binding or request session of a database. |
| `chunkParameters` from `vite-hub/database` | Split values so each statement stays under the D1 parameter limit. |
| `getPostgresConnectionUrl` from `vite-hub/database/postgres` | Read the connection URL of a Postgres Database, for a package that opens its own Postgres client, such as OpenWorkflow. |
| `ensureMigrations` from `vite-hub/database` | Apply the pending migrations once in this process, from a task, a test, or a plugin. |
| `withIdempotency` from `vite-hub/database` | Run work once for a key, such as a webhook delivery id, and give repeats the first result. |
| `useLeases` from `vite-hub/database` | Let one server at a time hold a key, such as a sync or a leader job, and renew it while the work runs. |
| `afterCommit` from `vite-hub/database` | Run a function after the outermost transaction commits, and not after a rollback. |
| `useOutbox` from `vite-hub/database` | The transactional outbox that Queue uses for `send(payload, { transaction: tx })`. |
| `on`, `emit`, `stageEvent`, `useEvents` from `vite-hub/events` | Run listeners of `server/events/` after a commit, each with its own retries. See [Events](/docs/database/events). |
| `hubDatabase` from `@vite-hub/database/vite` | The plugin that `vitehub({ database })` adds, for `vitehub()` and library authors. It adds database discovery, the generated schema, and Nitro host bindings. |
| `@vite-hub/database/config` | Resolve config values and discovery config. |
| `@vite-hub/database/cli` | The `vitehub database` CLI commands. |

`vite-hub/database` exports all Definition, option, connection, D1, Drizzle, and runtime config types.

## Use it at runtime

Call `useDatabase()` from server code with the discovered database name. Use `default` for a Default Database. It returns the Drizzle client as `db` and the Definition schema as `schema`, and the relations of `db.query` as `relations`. Without a name, it returns the Default Database, or the only Database when the app has one Named Database.

| Call | App Databases | Result |
| --- | --- | --- |
| `useDatabase()` | A Default Database, or one Named Database | That Database |
| `useDatabase()` | Several Named Databases | Throws [`DATABASE_NAME_REQUIRED`](/docs/database/limits-and-errors#database_name_required) |
| `useDatabase(name)` | A Definition with this name | That Database |
| `useDatabase(name)` or `useDatabase()` | No Definition with this name, or no Database | Throws [`DATABASE_NOT_FOUND`](/docs/database/limits-and-errors#database_not_found) |

Both errors list the Database names. The generated types reject the same calls before the app runs. Check the names with `vitehub inspect definitions --kind database`.

This route reads the `notes` table of the Default Database. The `files` table is for [the parameter limit](#stay-under-the-bound-parameter-limit) below:

```ts [server/databases/default.ts]
import { defineDatabase } from 'vite-hub/database'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export default defineDatabase({
  schema: {
    notes: sqliteTable('notes', {
      id: integer('id').primaryKey({ autoIncrement: true }),
      title: text('title').notNull(),
    }),
    files: sqliteTable('files', {
      id: text('id').primaryKey(),
      ownerId: text('owner_id').notNull(),
      name: text('name').notNull(),
    }),
  },
})
```

```ts [server/api/notes.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'

export default defineEventHandler(() => {
  const { db, schema } = useDatabase('default')
  return db.select().from(schema.notes)
})
```

`db`, `schema`, and `useDatabase()` read the Databases that the ViteHub Vite Integration generates for server code that Nitro builds. Run them through your Nitro server output. In plain `node`, outside Vite, they find no Database.

### Use Named Databases

Use named databases when the app needs more than one separate database. Split for a real data or deployment reason, not to mirror a source folder. This Definition sits beside the Default Database above. Read [Named databases](/docs/database/configure#named-databases) for the file paths, bindings, and migrations of each name.

```ts [server/databases/analytics.ts]
import { defineDatabase } from 'vite-hub/database'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

const events = sqliteTable('events', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
})

export default defineDatabase({
  name: 'analytics',
  schema: { events },
})
```

```ts [server/api/events.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'

export default defineEventHandler(() => {
  const { db, schema } = useDatabase('analytics')
  return db.select().from(schema.events)
})
```

### Run queries in one batch

On every Database, `db.batch()` runs a list of queries in one transaction. On SQLite, D1, and libSQL it is one call. On Postgres and PGlite, ViteHub runs the queries in order in one `db.transaction()`. A literal list types each result. A list that the handler builds works too:

```ts [server/api/notes/import.post.ts]
import type { BatchItem } from 'drizzle-orm/batch'
import { defineEventHandler, readBody } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'

export default defineEventHandler(async (event) => {
  const { db, schema } = useDatabase('default')
  const { titles } = await readBody<{ titles: string[] }>(event) ?? { titles: [] }
  const writes: BatchItem<'sqlite'>[] = []
  for (const title of titles) writes.push(db.insert(schema.notes).values({ title }))
  await db.batch(writes)
})
```

An empty list runs nothing and resolves `[]`. D1 rejects an empty batch, so ViteHub does not send it.

Type a Postgres list with `BatchItem<'pg'>`.

### Run SQL with positional parameters

`db.$query(text, params)` runs one SQL statement and returns its rows as objects. `tx.$query(text, params)` does the same in `db.transaction()` and in a nested `tx.transaction()`, and rolls back with the transaction. Every dialect has it, with the same signature and the same return shape. Write the parameters in the syntax of the dialect:

| Dialect | Parameters | Example |
| --- | --- | --- |
| SQLite, libSQL, D1 | `?` | `db.$query('select id from notes where title = ?', [title])` |
| Postgres, PGlite | `$1`, `$2` | `db.$query('select id from notes where title = $1', [title])` |

```ts [server/api/notes/search.get.ts]
import { defineEventHandler, getQuery } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'

export default defineEventHandler(async (event) => {
  const { db } = useDatabase('default')
  const { title } = getQuery<{ title?: string }>(event)
  return await db.$query<{ id: number, title: string }>('select id, title from notes where title = ?', [title ?? ''])
})
```

- `$query<Row>()` types the rows as `Row[]`. ViteHub does not check that the SQL returns these columns. Without `Row`, each row is a `Record<string, unknown>`.
- A statement with no rows, such as an `update` without `returning`, resolves `[]`.
- D1 has no interactive transactions, so `db.transaction()` rejects with `DATABASE_OPERATION_UNSUPPORTED` and there is no `tx.$query()`. Use `db.$query()` for one statement, or `db.batch()` for statements that must commit together.
- After the callback of `db.transaction()` ends, `tx.$query()` rejects with [`DATABASE_TRANSACTION_ENDED`](/docs/database/diagnostics/database_transaction_ended).
- `isDatabaseTransaction(value, dialect?)` from `vite-hub/database` returns `true` for a `tx` of `db.transaction()` and `false` for the root `db`. With a dialect, `'sqlite'` or `'postgresql'`, it also checks the dialect of the transaction.

### Run code after a commit

`afterCommit(tx, hook)` runs `hook` after the outermost transaction of `tx` commits. `await db.transaction()` resolves after the hooks. A rollback drops them, and a hook of a nested `tx.transaction()` waits for the outermost commit:

```ts [server/api/notes.post.ts]
import { afterCommit, useDatabase } from 'vite-hub/database'

const { db, schema } = useDatabase()
await db.transaction(async (tx) => {
  const [note] = await tx.insert(schema.notes).values({ title: 'Hello' }).returning()
  afterCommit(tx, () => console.log(`note ${note.id} saved`))
})
```

It works on Postgres, PGlite, libSQL, and SQLite. Outside an open transaction it throws `DATABASE_AFTER_COMMIT_NO_TRANSACTION`, or `DATABASE_TRANSACTION_ENDED` after the callback ends. A hook that fails cannot undo the commit, so ViteHub logs the error. A process that stops after the commit does not run the hooks: to send a Queue job, use `send(payload, { transaction: tx })`, which keeps the job in the outbox until it is sent. See [Send after a Database commit](/docs/queue/server-api#send-after-a-database-commit).

### Check what the driver can do

`useDatabase(name).capabilities` tells what the active driver supports. Each `false` flag has a reason.

| Flag | `false` on | Reason |
| --- | --- | --- |
| `batch` | none | Every driver runs `db.batch()`. |
| `transaction` | D1, D1 over HTTP | D1 rejects `BEGIN` and `SAVEPOINT`. Use `db.batch()`. |
| `replicas` | D1 over HTTP, libSQL, local SQLite, PGlite | These drivers query one database, so `db.$replica` is that database. |

On D1, `db.transaction()` rejects with `DATABASE_OPERATION_UNSUPPORTED` and does not run the callback. `error.data` has `driver`, `operation`, and `reason`. The local SQLite stand-in for D1 does the same, so code that works in dev works on Cloudflare.

```ts [server/api/database/capabilities.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'

export default defineEventHandler(() => {
  const { capabilities } = useDatabase('default')
  return capabilities
})
```

`vitehub inspect capabilities database` prints the flags and reasons of every driver. `@vite-hub/database/capabilities` exports them.

### Pass the D1 binding to other code

Some code takes a Cloudflare D1 binding instead of a Drizzle client, such as the [D1 Agent Invocation store](/docs/agents/invocation-storage#store-invocations-in-cloudflare-d1). `useDatabaseBinding(name)` returns the D1 binding of a database, or the D1 session of the request when `cloudflare.readReplication` is on. Call it for each operation, inside the request or the task that uses it, because the binding belongs to the running Worker. It is the same value as `db.$client`, so its calls do not appear in the [request database stats](#see-database-work-on-each-request).

The return type, `DatabaseD1Binding`, exposes `prepare()` and `batch()`, which both bindings and sessions support. It fits consumers of these operations, including the D1 Agent Invocation store. It is not the full Cloudflare `D1Database` type: sessions have no `exec()`, `withSession()`, or `dump()`.

It throws `DATABASE_NO_D1_BINDING` when the database does not run on a D1 binding, such as local SQLite during `vite dev` or D1 over HTTP.

### Stay under the bound parameter limit

D1 binds at most 100 parameters per statement. A longer `inArray()` list or a multi-row insert rejects with [`DATABASE_D1_TOO_MANY_PARAMETERS`](/docs/database/limits-and-errors#database_d1_too_many_parameters) on D1, and in a Cloudflare dev server on local SQLite. `chunkParameters(values, options)` splits the values into arrays that each fit one statement. ViteHub does not split a statement for you, because the parts of one statement would no longer commit or fail together. Send the chunks of a write in one `db.batch()`, which D1 runs as one transaction, so all chunks commit or none does. Reads can run one query for each chunk. This example uses the `files` table of the Default Database above:

```ts [server/utils/files.ts]
import { and, eq, inArray } from 'drizzle-orm'
import { chunkParameters, useDatabase } from 'vite-hub/database'

const { db, schema } = useDatabase('default')

export async function saveFiles(rows: (typeof schema.files.$inferInsert)[]) {
  // For rows of plain values, allow one parameter for each column of each row.
  const [first, ...rest] = chunkParameters(rows, { per: schema.files }).map(chunk => db.insert(schema.files).values(chunk))
  if (first) await db.batch([first, ...rest])
}

export async function deleteFiles(ownerId: string, ids: string[]) {
  // `reserved` keeps room for the other parameter of the statement, `ownerId`.
  for (const chunk of chunkParameters(ids, { reserved: 1 })) {
    await db.delete(schema.files).where(and(eq(schema.files.ownerId, ownerId), inArray(schema.files.id, chunk)))
  }
}
```

| Option | Default | Use |
| --- | --- | --- |
| `per` | `1` | Parameters that one value binds. A Drizzle table counts its columns, for inserts that bind at most one parameter per column. |
| `reserved` | `0` | Other parameters in the same statement. |
| `limit` | `100` | Most parameters per statement. 100 is the D1 limit, the lowest of the supported drivers. |

The helper trusts your counts. It does not read row contents or SQL defaults. An SQL expression can bind several parameters in one column: a one-column row with `` sql`${first} || ${second}` `` binds two, so use `{ per: 2 }`, not the table. Pick a `per` that covers the most a whole row can bind, SQL defaults included.

Each array has at most `(limit - reserved) / per` values. When one value does not fit, it throws `DATABASE_CHUNK_VALUE_TOO_LARGE`, and `DATABASE_CHUNK_INVALID_COUNT` when a count is not a whole number in range. Chunks are separate statements, so wrap them in `db.batch()` or a transaction when they must apply together.

## Run work once for a key

Webhook senders, queues, and browsers retry. `withIdempotency(key, fn)` runs `fn` once for each key, on every instance of the app. A repeat gets the stored result and does not run `fn`:

```ts [server/api/webhooks/payments.post.ts]
import { defineEventHandler, HTTPError, readBody } from 'vite-hub/server'
import { withIdempotency } from 'vite-hub/database'

export default defineEventHandler(async (event) => {
  // A Standard Webhooks sender retries a delivery with the same `webhook-id`.
  const delivery = event.req.headers.get('webhook-id')
  if (!delivery) throw new HTTPError({ status: 400, statusText: 'The webhook-id header is missing.' })
  const payment = await readBody<{ orderId: string }>(event)

  const [error, receipt] = await withIdempotency(`payments:${delivery}`, async () => {
    const response = await fetch('https://mail.example.com/send', {
      method: 'POST',
      body: JSON.stringify({ template: 'receipt', orderId: payment?.orderId }),
    })
    if (!response.ok) throw new Error(`The receipt mail failed with HTTP ${response.status}.`)
    return { mailed: payment?.orderId }
  })
  if (error) throw new HTTPError({ status: 409, statusText: error.why })
  return receipt
})
```

| Case | Result |
| --- | --- |
| First call for the key | Runs `fn`, stores its result, and returns `[undefined, result]`. |
| Repeat after the first call finished | Returns `[undefined, result]` with the stored result. `fn` does not run. |
| Repeat while the first call runs | Returns [`DATABASE_IDEMPOTENCY_IN_PROGRESS`](/docs/database/diagnostics/database_idempotency_in_progress). Answer 409 so the client retries, or return from a Queue handler. |
| `fn` throws | Rethrows the error and frees the key, so a retry runs `fn` again. |

| Option | Default | Use |
| --- | --- | --- |
| `ttl` | `"1d"` | How long the stored result answers repeats. After that, the key is new again. |
| `timeout` | `"5m"` | How long a running call holds the key. When a call crashes, the next call after `timeout` runs `fn` again. |
| `database` | the default or only Database | The Database that stores the keys. |

The keys live in the table `vitehub_idempotency_keys`, which the first call creates, on SQLite, D1, libSQL, and Postgres. Read it with `vitehub database sql "SELECT * FROM vitehub_idempotency_keys"`. The result must be JSON: a repeat gets `JSON.parse(JSON.stringify(result))`, so a `Date` comes back as a string. Pick a `timeout` longer than `fn` can run. A call that runs past it no longer holds the key, and a repeat runs `fn` a second time.

`fn` and the stored result are separate writes. When the process stops after `fn` and before the result is stored, the key frees itself after `timeout` and a retry runs `fn` again. Make the work safe to repeat when that matters, for example with the idempotency key of your payment or mail provider.

## Hold a lease

`useLeases()` lets one server at a time hold a key. A lease ends at `release()` or when its `ttl` passes, and the holder can `renew()` it while the work runs:

```ts [server/api/sync/stripe.post.ts]
import { defineEventHandler, HTTPError } from 'vite-hub/server'
import { useLeases } from 'vite-hub/database'

export default defineEventHandler(async () => {
  const [error, lease] = await useLeases().acquire('sync:stripe-payouts', { ttl: '1m' })
  if (error) throw new HTTPError({ status: 503, statusText: error.why })
  if (!lease) return { skipped: true }
  try {
    const response = await fetch('https://api.stripe.com/v1/payouts?limit=100')
    const { data }: { data: { id: string }[] } = await response.json()
    return { synced: data.length }
  }
  finally {
    await lease.release()
  }
})
```

The leases live in the table `vitehub_leases` of the default or only Database, which the first call creates, on SQLite, D1, libSQL, and Postgres. Pass `{ database }` to use another Database. The [locks and leases guide](/docs/guides/run-one-at-a-time) shows `renew()`, `get()`, and when to use `kv.lock()` instead.

## Apply migrations from server code

`ensureMigrations(name?)` applies the pending migrations of the Database `name`, or of every Database without a name. It uses the same code as [migrate on start](/docs/database/migrations#migrate-when-the-server-starts): the same migrations table, the same data loss check, and the Postgres advisory lock. Use it where the start plugin does not run first: a Nitro task, a Nitro plugin, an app test, or a build with `migrateOnStart: false`.

```ts [server/tasks/db/migrate.ts]
import { ensureMigrations } from 'vite-hub/database'
import { defineTask } from 'nitro/task'

export default defineTask({
  meta: { description: 'Apply the pending migrations' },
  async run() {
    await ensureMigrations()
    return { result: 'ok' }
  },
})
```

A process runs the migrations of a Database once. Calls during that run, and calls after it succeeds, wait for the same run and apply nothing. The start plugin shares this run, so a call after the start does no work. When a run fails, the call rejects and the process forgets the run, so the next call tries again. A new run waits for the run before it, so Definitions that share a SQLite file apply each migration once. Several processes on one Postgres database apply each migration once: one process takes the lock and the others wait, then find nothing pending.

The build writes the migrations into the server output, and the server reads them at the first call. A Cloudflare or Vercel build ships none, and a call rejects with `DATABASE_MIGRATE_ON_START_UNSUPPORTED`: migrate those from the deployment with `vitehub database migrate` or Wrangler. Remote libSQL rejects with the same error. D1 over HTTP in a Node build migrates with Wrangler's migrations table. In app tests with `vite-hub/test`, a SQLite Database is an in-memory copy that already has its migrations, so the call skips it.

A Nitro plugin that calls `ensureMigrations()` also runs in the prerender server during the build. Check `import.meta.prerender` first if the build must not migrate the runtime database.

## See database work on each request

With the evlog Nitro module, added through `vitehub({ observability })` or by hand, each request's wide event gets a `database` field:

```json
{ "path": "/api/notes", "status": 200, "database": { "calls": 9, "ms": 480, "maxConcurrent": 1 } }
```

| Field | Meaning |
| --- | --- |
| `calls` | Calls to a database. A batch is one call. |
| `ms` | Milliseconds with at least one call running: how long the request waited for its databases. |
| `maxConcurrent` | The most calls running at once. `1` means each call waited for the one before. |

`calls: 9`, `maxConcurrent: 1`, and a high `ms` mean the calls ran one after another. Run independent queries together, with `Promise.all()` or `db.batch()`, to cut the wait.

It counts every database and driver: a D1 binding, D1 over HTTP, libSQL, and Postgres, also on local PGlite. A request with no call gets no `database` field. A sub-request through the app, such as a server-rendered page's `$fetch('/api/…')`, gets its own event. Only queries through `db` count. Calls made directly on `db.$client`, the raw driver client, do not count, and neither do calls after the response, in `waitUntil()`. Without evlog, nothing is measured.
