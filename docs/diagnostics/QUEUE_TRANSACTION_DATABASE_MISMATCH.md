---
description: "Fix QUEUE_TRANSACTION_DATABASE_MISMATCH in ViteHub. The postgres Queue provider cannot save a job in the transaction that you passed."
seo.title: "QUEUE_TRANSACTION_DATABASE_MISMATCH"
---

`useQueue(name).send(payload, { transaction: tx })` on the postgres provider returns `QUEUE_TRANSACTION_DATABASE_MISMATCH` in `[error, data]`. ViteHub saved no job. If the transaction is still open, this error does not roll it back.

## Why it happens

The job and the `NOTIFY` that wakes the workers run on the connection of `tx`. That works only when `tx` is active and reaches the jobs table. Read `error.why` for the reason:

- The transaction runs on another database than the `vitehub_queue_jobs` table, for example because `QUEUE_POSTGRES_URL` points to another database than the Default Database. ViteHub compares the database name, the server start time, and the table of both connections, so two host names or a pooler for the same server still match.
- The value is not a Drizzle transaction from a ViteHub Postgres Database on postgres.js or node-postgres, for example the `db` object in place of `tx`.
- The transaction callback has already ended. Await the send inside the callback instead of keeping `tx` for later.

## Fix it

```diff [server/api/orders.post.ts]
 await db.transaction(async (tx) => {
   await tx.insert(schema.orders).values({ status: 'paid' })
-  await useQueue('send-receipt').send({ orderId }, { transaction: db })
+  await useQueue('send-receipt').send({ orderId }, { transaction: tx })
 })
```

Pass the `tx` of `db.transaction()` on the Database that holds the jobs: the Default Database, or the database of `QUEUE_POSTGRES_URL` when it is set. When the jobs must live in another database, remove `transaction` and send the job after the commit.

## Related

- [Postgres options](/docs/queue/server-api#postgres-options)
- [Postgres delivery](/docs/queue/limits-and-errors#postgres-delivery)
