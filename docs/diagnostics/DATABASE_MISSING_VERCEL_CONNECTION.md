---
description: "Fix DATABASE_MISSING_VERCEL_CONNECTION in ViteHub. A Vercel build has a SQLite Database without a remote connection. Set a libSQL URL."
seo.title: "DATABASE_MISSING_VERCEL_CONNECTION"
---

A Vercel build stops with `DATABASE_MISSING_VERCEL_CONNECTION`. The message names each SQLite Database that has no remote connection.

## Why it happens

A Vercel Function has no disk that lasts between requests, so it cannot keep a local SQLite file. On Vercel, a SQLite Database connects only through one of these:

- A remote libSQL URL in `connection.url`, such as Turso.
- D1 over HTTP, with `cloudflare.http` and a Database ID from `cloudflare.databaseId` or provision state.

A Postgres Database also works on Vercel. A native D1 binding does not work there.

A connection URL can come from the deployment environment. This build check catches missing URLs and local file URLs that are known at build time. If the URL resolves at runtime, the deployment must supply a remote URL.

## Fix it

```diff [server/databases/default.ts]
 export default defineDatabase({
+  connection: {
+    url: process.env.TURSO_DATABASE_URL,
+    authToken: process.env.TURSO_AUTH_TOKEN,
+  },
   schema: { posts },
 })
```

Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for the deployment. Then run `vitehub database migrate` with the same variables.

## Related

- [Select a hosted database for Vercel](/docs/database/hosts#select-a-hosted-database-for-vercel)
- [Database limits and errors](/docs/database/limits-and-errors)
