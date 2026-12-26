---
title: Configure Quotas
description: Choose meters and plans, commit a hold in a batch or transaction with your writes, abort with when, limit stock values, and keep one hold per record.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

Set the meters and plans in `server/quotas.ts`, then choose how each route settles its holds.

## Choose meters

A meter has one of two kinds:

| Kind | Option | What counts |
| --- | --- | --- |
| Flow | `per: 'hour' \| 'day' \| 'month'` | Quotas adds each commit to a counter of the UTC window. The counter starts again in the next window. |
| Stock | `current: subject => sql` | Your rows hold the value. `current` returns one SQL expression that reads it. Quotas adds pending holds. |

A meter name starts with a letter and uses only letters, digits, and `_`.

ViteHub writes `.vitehub/quotas.d.ts` from `server/quotas.ts` and the default Database dialect. Meter names are typed in `reserve()`, `hold.commit()`, `record()`, `list()`, and `reset()`. `record()`, `list()`, and `reset()` accept only `per` meters, and `hold.statements()` matches the Database dialect (`sqlite` or `pg`).

## Choose plans

Give each plan a limit for every meter. `null` is no limit. `plan()` returns the plan name of a subject and can query your Database with `useDatabase()`.

Define the app tables in `server/databases/default.ts`:

```ts [server/databases/default.ts]
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { defineDatabase } from 'vite-hub/database'

export default defineDatabase({
  schema: {
    accounts: sqliteTable('accounts', {
      id: text('id').primaryKey(),
      plan: text('plan').notNull(),
    }),
    pages: sqliteTable('pages', {
      id: text('id').primaryKey(),
      owner: text('owner').notNull(),
      body: text('body').notNull(),
      size: integer('size').notNull(),
      version: integer('version').notNull(),
      writer: text('writer'),
    }),
  },
})
```

Run `pnpm vitehub database generate` again and restart the dev server to apply the migration for `accounts` and `pages`.

Then read the subject's plan and stock total in `server/quotas.ts`:

```ts [server/quotas.ts]
import { eq, sql } from 'drizzle-orm'
import { useDatabase } from 'vite-hub/database'
import { defineQuotas } from 'vite-hub/quotas'

export default defineQuotas({
  meters: {
    runs: { per: 'day' },
    publishes: { per: 'month' },
    bytes: { current: userId => sql`SELECT coalesce(sum(size), 0) FROM pages WHERE owner = ${userId}` },
  },
  plans: {
    free: { runs: 2, publishes: 10, bytes: 50_000_000 },
    pro: { runs: null, publishes: null, bytes: 5_000_000_000 },
  },
  async plan(userId) {
    const { db, schema } = useDatabase()
    const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, userId))
    return account?.plan === 'pro' ? 'pro' : 'free'
  },
})
```

A plan that omits a meter, or sets a limit for an unknown meter, is a type error and fails at start with [`QUOTAS_DEFINITION_INVALID`](/docs/quotas/diagnostics/quotas_definition_invalid). If `plan()` returns a name that is not in `plans` at runtime, `reserve()` and `read()` return [`QUOTAS_PLAN_UNKNOWN`](/docs/quotas/diagnostics/quotas_plan_unknown) (`500`). If `plan()` throws, they return [`QUOTAS_PLAN_FAILED`](/docs/quotas/diagnostics/quotas_plan_failed) (`503`) with the thrown error in `error.cause`.

### Plan from a Better Auth subscription

When Auth uses [`authDatabase()`](/docs/auth/configure#add-fields-and-plugin-tables) with the `stripe()` plugin from `@better-auth/stripe` (see [Use it with Better Auth subscriptions](/docs/payments/configure#use-it-with-better-auth-subscriptions)), Auth adds the `subscription` table to `useDatabase().schema`. Read the user's live rows from that table in `plan()`:

```ts [server/quotas.ts] fragment
import { and, eq, inArray } from 'drizzle-orm'
import { useDatabase } from 'vite-hub/database'
import { defineQuotas } from 'vite-hub/quotas'

const paidPlans = ['team', 'pro'] as const

export default defineQuotas({
  meters: {
    runs: { per: 'day' },
    publishes: { per: 'month' },
  },
  plans: {
    free: { runs: 2, publishes: 10 },
    pro: { runs: 100, publishes: 500 },
    team: { runs: null, publishes: null },
  },
  async plan(userId) {
    const { db, schema } = useDatabase()
    const rows = await db
      .select({ plan: schema.subscription.plan })
      .from(schema.subscription)
      .where(and(
        eq(schema.subscription.referenceId, userId),
        inArray(schema.subscription.status, ['active', 'trialing']),
      ))
    const active = new Set(rows.map(row => row.plan.toLowerCase()))
    return paidPlans.find(name => active.has(name)) ?? 'free'
  },
})
```

- `subscription.referenceId` holds the user id (or the organization id for organization subscriptions).
- `@better-auth/stripe` writes eight `status` values: `active`, `trialing`, `canceled`, `incomplete`, `incomplete_expired`, `past_due`, `paused`, and `unpaid`. Only `active` and `trialing` give a paid plan. Every other status and no row give `free`.
- A user can have several rows, such as a past `canceled` subscription beside a new `active` one or two live plans during a switch. Filtering by status in the query and checking all returned rows in `paidPlans` order picks the highest live plan.
- `@better-auth/stripe` stores `plan` in lowercase from `subscription.plans`. Checking the returned names against `paidPlans` ensures `plan()` only returns keys of `plans`, so an unknown or retired Stripe plan name falls back to `free` instead of returning `QUOTAS_PLAN_UNKNOWN`. If your Stripe plan names differ from your Quotas plan names, map them before the lookup.

## Commit with your writes

When the work writes to the Database, put the hold statements in the same `db.batch()`. The writes and the count succeed or fail together:

```ts [server/api/publish.post.ts]
import { useDatabase } from 'vite-hub/database'
import { quotas } from 'vite-hub/quotas'
import { defineEventHandler, HTTPError, readBody } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const input = await readBody<{ id?: unknown, body?: unknown }>(event)
  if (typeof input?.body !== 'string' || typeof input.id !== 'string' || !input.id.trim()) {
    throw new HTTPError({ status: 400, message: 'Provide a valid page id and a string body.' })
  }
  const { id, body } = input
  const userId = 'user-1'
  const size = new TextEncoder().encode(body).byteLength
  const [error, hold] = await quotas.reserve(userId, { publishes: 1, bytes: size })
  if (error) throw error
  await using _ = hold
  const { db, schema } = useDatabase()
  await db.batch([
    db.insert(schema.pages).values({ id, owner: userId, body, size, version: 1 }),
    ...hold.statements(),
  ])
  return { id }
})
```

`await using` releases the hold when the batch fails. When `db.batch()` commits, ViteHub marks the hold committed in memory so `await using` sends no release query. Calling `hold.statements()` on a hold that is already committed or released throws [`QUOTAS_HOLD_SETTLED`](/docs/quotas/diagnostics/quotas_hold_settled) (`409`).

### Commit inside a transaction

On SQLite, libSQL, and Postgres, pass a Drizzle transaction as `transaction` to run the hold statements inside `db.transaction()`. Use `db.batch()` on Cloudflare D1, which has no multi-statement interactive transaction:

```ts [server/api/publish-tx.post.ts]
import { useDatabase } from 'vite-hub/database'
import { quotas } from 'vite-hub/quotas'
import { defineEventHandler, HTTPError, readBody } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const input = await readBody<{ id?: unknown, body?: unknown }>(event)
  if (typeof input?.body !== 'string' || typeof input.id !== 'string' || !input.id.trim()) {
    throw new HTTPError({ status: 400, message: 'Provide a valid page id and a string body.' })
  }
  const { id, body } = input
  const userId = 'user-1'
  const size = new TextEncoder().encode(body).byteLength
  const [error, hold] = await quotas.reserve(userId, { publishes: 1, bytes: size })
  if (error) throw error
  await using _ = hold
  const { db, schema } = useDatabase()
  await db.transaction(async (tx) => {
    await tx.insert(schema.pages).values({ id, owner: userId, body, size, version: 1 })
    for (const statement of hold.statements({ transaction: tx })) await statement
  })
  return { id }
})
```

Keep `await using _ = hold`. With `transaction`, the hold stays pending in memory, so `await using` sends one release query when the block ends: after a commit it finds no row and does nothing, and after a rollback it removes the hold right away.

## Abort the batch with `when`

Two requests can change the same record at the same time. Pass an SQL condition as `when`. When it is false at commit, the whole batch rolls back and nothing counts:

```ts [server/api/pages/[id].put.ts]
import { and, eq, sql } from 'drizzle-orm'
import { useDatabase } from 'vite-hub/database'
import { quotas } from 'vite-hub/quotas'
import { defineEventHandler, getRouterParam, HTTPError, readBody } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw new HTTPError({ status: 400, message: 'Missing page id.' })
  const input = await readBody<{ version?: unknown, body?: unknown }>(event)
  if (typeof input?.body !== 'string' || typeof input.version !== 'number' || !Number.isSafeInteger(input.version) || input.version < 1) {
    throw new HTTPError({ status: 400, message: 'Provide a valid page version and a string body.' })
  }
  const { version, body } = input
  const userId = 'user-1'
  const { db, schema } = useDatabase()
  const [page] = await db.select().from(schema.pages)
    .where(and(eq(schema.pages.id, id), eq(schema.pages.owner, userId)))
  if (!page) throw new HTTPError({ status: 404, message: 'Page not found.' })
  if (page.version !== version) throw new HTTPError({ status: 409, message: 'Page was updated by another request.' })
  const size = new TextEncoder().encode(body).byteLength
  const [error, hold] = await quotas.reserve(userId, { publishes: 1, bytes: Math.max(0, size - page.size) })
  if (error) throw error
  await using _ = hold
  const writer = crypto.randomUUID()
  try {
    await db.batch([
      db.update(schema.pages)
        .set({ body, size, version: version + 1, writer })
        .where(and(eq(schema.pages.id, id), eq(schema.pages.owner, userId), eq(schema.pages.version, version))),
      ...hold.statements({ when: sql`EXISTS (SELECT 1 FROM pages WHERE id = ${id} AND owner = ${userId} AND writer = ${writer})` }),
    ])
  }
  catch (cause) {
    const aborted = quotas.aborted(cause)
    if (aborted) throw aborted
    throw cause
  }
  return { id, version: version + 1 }
})
```

Checking `page.version !== version` first stops a stale client from reserving against an outdated size, and keeping `version` in the `UPDATE` catches a concurrent write that lands after the read. The route reserves only the byte growth (`Math.max(0, size - page.size)`) because the stock meter's `current` query already includes the page's current size. When another request writes first, the update changes no row, the `when` condition is false, and `quotas.aborted()` returns [`QUOTAS_ABORTED`](/docs/quotas/diagnostics/quotas_aborted) (`409`). Put the hold statements after your writes so the condition reads them. Your own statement can also fail on purpose, such as an update that a unique index refuses. `when` is for a condition that no constraint expresses.

## Commit the real amount

For Agent runs and model tokens, the [`quotas()` Capability](/docs/agents/capabilities/official#plan-quotas) reserves and commits the amounts for you.

`hold.commit(actual)` counts the hold alone. `actual` replaces the amounts of reserved meters. For a `per` meter, such as `tokens: { per: 'month' }` for AI tokens, reserve an estimate and commit the real count:

```ts fragment
const [error, hold] = await quotas.reserve(userId, { tokens: 4_000 })
if (error) throw error
await using _ = hold
const answer = await generate(prompt)
const [commitError] = await hold.commit({ tokens: answer.usage.totalTokens })
if (commitError) throw commitError
```

Passing a meter that the hold did not reserve returns [`QUOTAS_INPUT_INVALID`](/docs/quotas/diagnostics/quotas_input_invalid). Calling `commit()` on a settled hold returns [`QUOTAS_HOLD_SETTLED`](/docs/quotas/diagnostics/quotas_hold_settled). For a stock meter, `commit()` only ends the hold, so write the app's rows first.

## Keep one hold per record

Pass `key`, such as the id of the record that the work changes. A second pending hold of the subject with the same key returns [`QUOTAS_BUSY`](/docs/quotas/diagnostics/quotas_busy) (`409`):

```ts fragment
const [error, hold] = await quotas.reserve(userId, { publishes: 1 }, { key: pageId })
if (error) throw error
await using _ = hold
```

## Limit a stock value

A stock meter counts only in pending holds. After the commit your rows hold the value, so `current` reads it. When a user removes rows, the next reserve sees the lower value.

An amount of `0` always passes, even when the user is over the limit after a plan change. A reserve of `{ bytes: 0 }` for an update that does not grow the stored size succeeds.
