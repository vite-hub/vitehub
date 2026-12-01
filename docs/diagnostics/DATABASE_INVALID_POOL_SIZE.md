---
description: "Fix DATABASE_INVALID_POOL_SIZE in ViteHub by setting connection.max to a whole number from 1 to 4,294,967,295."
seo.title: "DATABASE_INVALID_POOL_SIZE: connection.max"
---

`defineDatabase()` throws `DATABASE_INVALID_POOL_SIZE` when `connection.max` of a Postgres Definition is not a whole number from 1 to 4,294,967,295.

## Why it happens

`connection.max` caps connections in each query pool. A value such as `0`, `2.5`, `'3'`, or `2 ** 32` is invalid, so ViteHub rejects it before opening the pool. The upper bound comes from the array used by postgres.js.

## Fix it

Choose a whole number in range that your database can support, or remove `connection.max` to use the default of 10 connections per query pool. Inside a Cloudflare request the limit remains 5.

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
