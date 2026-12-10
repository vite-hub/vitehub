---
description: "Fix QUEUE_TRANSACTION_DATABASE_MISMATCH in ViteHub. Queue cannot save a job in the transaction that you passed."
seo.title: "QUEUE_TRANSACTION_DATABASE_MISMATCH"
---

`useQueue(name).send(payload, { transaction: tx })` returns `QUEUE_TRANSACTION_DATABASE_MISMATCH` in `[error, data]`. ViteHub saved no job. If the transaction is still open, this error does not roll it back.

## Why it happens

The postgres driver saves the job in its jobs table on the connection of `tx`. The other drivers save it in the outbox table of the Default Database in `tx`. That works only when `tx` is an open transaction of a ViteHub Database. Read `error.why` for the reason:

- The transaction runs on another database than the `vitehub_queue_jobs` table, for example because `QUEUE_POSTGRES_URL` points to another database than the Default Database. ViteHub compares the database name, the server start time, and the table of both connections, so two host names or a pooler for the same server still match.
- The value is not the `tx` of `db.transaction()` on a ViteHub Database, for example the `db` object in place of `tx`. On the postgres driver, the Database must use postgres.js or node-postgres.
- The transaction callback has already ended. Await the send inside the callback instead of keeping `tx` for later.

## Fix it

```diff [server/api/orders.post.ts]
 await db.transaction(async (tx) => {
   await tx.insert(schema.orders).values({ status: 'paid' })
-  await useQueue('send-receipt').send({ orderId }, { transaction: db })
+  await useQueue('send-receipt').send({ orderId }, { transaction: tx })
 })
```

Pass the `tx` of `db.transaction()` on the Database that holds the jobs: the Default Database, or on the postgres driver the database of `QUEUE_POSTGRES_URL` when it is set. When the jobs must live in another database, remove `transaction` and send the job after the commit.

## Related

- [Send after a Database commit](/docs/queue/server-api#send-after-a-database-commit)
- [Postgres delivery](/docs/queue/limits-and-errors#postgres-delivery)
