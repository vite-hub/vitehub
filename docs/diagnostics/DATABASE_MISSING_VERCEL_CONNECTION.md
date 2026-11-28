---
description: "Fix DATABASE_MISSING_VERCEL_CONNECTION in ViteHub. A Vercel build has a SQLite Database without a remote connection. Set a libSQL URL."
seo.title: "DATABASE_MISSING_VERCEL_CONNECTION: no remote Database on Vercel"
---

A Vercel build stops with `DATABASE_MISSING_VERCEL_CONNECTION`. The message names each SQLite Database that has no remote connection.

## Why it happens

A Vercel Function has no disk that lasts between requests, so it cannot keep a local SQLite file. On Vercel, a SQLite Database connects only through one of these:

- A remote libSQL URL in `connection.url`, such as Turso.
- D1 over HTTP, with `cloudflare.http` and `cloudflare.databaseId`.

A Postgres Database also works on Vercel. Without one of these, the build has no runtime for the Database, and Nitro cannot load `@vite-hub/database/runtime/registry`.

A Vite app reads `url: process.env.TURSO_DATABASE_URL` when a request arrives. A Nuxt app also needs the variable when it builds: when the variable is not set in the build, the Database falls back to the local file, and the build stops.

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

Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for the build and for the deployment. Then run `vitehub database migrate` with the same variables.

## Related

- [Select a hosted database for Vercel](/docs/database/hosts#select-a-hosted-database-for-vercel)
- [Database limits and errors](/docs/database/limits-and-errors)
