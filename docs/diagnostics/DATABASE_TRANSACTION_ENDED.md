---
description: "Fix DATABASE_TRANSACTION_ENDED in ViteHub by awaiting transaction work inside its callback."
seo.title: "DATABASE_TRANSACTION_ENDED: callback already ended"
---

The `db.transaction()` or `tx.transaction()` callback has already ended. A saved `tx` cannot run another `$query()`, register an `afterCommit()` hook, or stage a transactional Queue send.

## Fix it

Await the work inside the callback that receives `tx`. Return the rows or another value from the callback, not the transaction handle.

## Related

- [Database server API](/docs/database/server-api)
