---
title: Configure Quotas
description: Choose meters and plans, commit a hold in the batch of your writes, abort the batch with when, limit stock values, and keep one hold per record.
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
| Stock | `current: subject => sql` | Your rows hold the value. `current` returns one SQL expression that reads it. Quotas adds the pending holds. |

A meter name starts with a letter and has only letters, digits, and `_`.

## Choose plans

Give each plan a limit for each meter. `null` is no limit. `plan()` returns the plan name of a subject:

```ts [server/quotas.ts] fragment
import { defineQuotas } from 'vite-hub/quotas'
import { sql } from 'drizzle-orm'

export default defineQuotas({
  meters: {
    publishes: { per: 'month' },
    bytes: { current: userId => sql`SELECT coalesce(sum(size), 0) FROM files WHERE owner = ${userId}` },
  },
  plans: {
    free: { publishes: 10, bytes: 50_000_000 },
    pro: { publishes: null, bytes: 5_000_000_000 },
  },
  plan: async userId => (await readUser(userId)).plan,
})
```

A plan that has no limit for a meter, or a limit for an unknown meter, is a type error and fails at start with [`QUOTAS_DEFINITION_INVALID`](/docs/quotas/diagnostics/quotas_definition_invalid).

## Commit with your writes

When the work writes to the Database, put the statements of the hold in the same batch. The writes and the count then succeed or fail together:

```ts [server/api/publish.post.ts] fragment
import { db } from 'vite-hub/database'
import { quotas } from 'vite-hub/quotas'
import { pages } from '../database/schema'

const [error, hold] = await quotas.reserve(userId, { publishes: 1, bytes: body.length })
if (error) throw error
await using _ = hold
await db.batch([
  db.insert(pages).values({ id, owner: userId, body, size: body.length }),
  ...hold.statements(),
])
```

`await using` releases the hold when the batch fails. A committed batch marks the hold as done, so `await using` sends no release query.

## Abort the batch with `when`

Two requests can change the same record at the same time. Pass an SQL condition as `when`. When it is false at commit, the whole batch rolls back and nothing counts:

```ts [server/api/publish.post.ts] fragment
import { and, eq, sql } from 'drizzle-orm'

const writer = crypto.randomUUID()
try {
  await db.batch([
    db.update(pages).set({ body, version: version + 1, writer }).where(and(eq(pages.id, id), eq(pages.version, version))),
    ...hold.statements({ when: sql`EXISTS (SELECT 1 FROM pages WHERE id = ${id} AND writer = ${writer})` }),
  ])
}
catch (cause) {
  const aborted = quotas.aborted(cause)
  if (aborted) throw aborted
  throw cause
}
```

The update changes no row when another request wrote first, so the condition is false. Put the hold statements after your writes, so the condition reads them. `quotas.aborted()` returns the [`QUOTAS_ABORTED`](/docs/quotas/limits-and-errors#errors) error, status `409`, for a false `when`. Your own statement can also fail on purpose, such as an update that a unique index refuses. `when` is for a condition that no constraint expresses.

## Commit the real amount

`hold.commit(actual)` counts the hold alone. `actual` replaces the amounts of reserved meters. For a `per` meter, such as `tokens: { per: 'month' }` for AI tokens, reserve an estimate and commit the real count:

```ts fragment
const [error, hold] = await quotas.reserve(userId, { tokens: 4_000 })
if (error) throw error
await using _ = hold
const answer = await generate(prompt)
const [commitError] = await hold.commit({ tokens: answer.usage.totalTokens })
if (commitError) throw commitError
```

A meter that the hold did not reserve fails with `QUOTAS_INPUT_INVALID`. For a stock meter, `commit()` only ends the hold, so write the row of the app first.

## Keep one hold per record

Pass `key`, such as the id of the record that the work changes. A second pending hold of the subject with the same key fails with `QUOTAS_BUSY`, status `409`:

```ts fragment
const [error, hold] = await quotas.reserve(userId, { publishes: 1 }, { key: pageId })
if (error) throw error
await using _ = hold
```

## Limit a stock value

A stock meter counts only in pending holds. After the commit your rows hold the value, so `current` reads it. When a user removes rows, the next reserve sees the lower value.

An amount of `0` always passes, also when the user is over the limit after a plan change. A reserve of `{ bytes: 0 }` for an update that does not grow the files then succeeds.
