---
description: "Fix DATABASE_MISSING_HOSTED_CONNECTION in ViteHub. A Vercel build found a Database that would use a local SQLite file."
seo.title: "DATABASE_MISSING_HOSTED_CONNECTION: no hosted Database on Vercel"
---

A Vercel build fails with `DATABASE_MISSING_HOSTED_CONNECTION` when a Database would use a local SQLite file. The message names the Databases.

## Why it happens

A Vercel Function keeps no file between requests, so a local SQLite file loses its data. The build needs a hosted connection: a remote libSQL URL, D1 over HTTP, or Postgres.

## Fix it

Set a remote libSQL `connection.url` and `connection.authToken`, for example from `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. In Nuxt, set them in `vitehub.database.connection`.

```diff [nuxt.config.ts]
+import { env } from "vite-hub/env"
+
 export default defineNuxtConfig({
   modules: ["vite-hub/nuxt"],
   vitehub: {
-    database: true,
+    database: {
+      connection: {
+        url: env({ source: env.source("TURSO_DATABASE_URL") }),
+        authToken: env({ secret: true, source: env.source("TURSO_AUTH_TOKEN") }),
+      },
+    },
   },
 })
```

See [Select a hosted database for Vercel](/docs/database/hosts#select-a-hosted-database-for-vercel).
