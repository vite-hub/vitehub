---
description: "Fix DATABASE_INVALID_POOL_SIZE in ViteHub. connection.max of a Postgres Definition is not a whole number of 1 or more."
seo.title: "DATABASE_INVALID_POOL_SIZE: connection.max"
---

`defineDatabase()` throws `DATABASE_INVALID_POOL_SIZE` when `connection.max` of a Postgres Definition is not a whole number of 1 or more.

## Why it happens

`connection.max` sets the most connections that each client opens in a process. A value such as `0`, `2.5`, or `'3'` cannot be a pool size, so ViteHub throws instead of passing it to the driver.

## Fix it

Set `connection.max` to a whole number of 1 or more, or remove it to keep the driver default of 10.

```diff [server/databases/default.ts]
 export default defineDatabase({
   dialect: 'postgresql',
-  connection: { url: process.env.DATABASE_URL, max: 0 },
+  connection: { url: process.env.DATABASE_URL, max: 3 },
   schema,
 })
```

## Related

- [Database limits and errors](/docs/database/limits-and-errors)
- [Postgres](/docs/database/postgres)
