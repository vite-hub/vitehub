---
description: "Fix DATABASE_WRITE_INSIDE_TRANSACTION in ViteHub. A write on db ran inside a db.transaction() callback on the same local SQLite file."
seo.title: "DATABASE_WRITE_INSIDE_TRANSACTION: write on db"
---

A write on `db`, or a second `db.transaction()`, throws `DATABASE_WRITE_INSIDE_TRANSACTION` when it runs inside a `db.transaction()` callback on the same local SQLite file.

## Why it happens

In one server process, writes and transactions on a local SQLite file take turns. A write on `db` inside the callback would wait for the transaction, and the transaction would wait for the write. ViteHub throws instead of letting the server stall.

With native SQLite, ordinary reads on `db` inside the callback see only committed rows. In a WebContainer, read on `tx`: the SQLite WASM driver can make a read on `db` wait for the transaction to end.

## Fix it

Run the write on `tx`, the argument of the callback, or move it after the transaction ends.

```diff [server/api/orders.post.ts]
 await db.transaction(async (tx) => {
   await tx.insert(orders).values(order)
-  await db.insert(auditLog).values(entry)
+  await tx.insert(auditLog).values(entry)
 })
```

## Related

- [Database limits and errors](/docs/database/limits-and-errors)
