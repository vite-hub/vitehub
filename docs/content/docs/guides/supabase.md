---
title: Use Supabase with ViteHub Database, Auth and Blob
description: Connect to Supabase Postgres and Storage, keep Better Auth sessions in Postgres, and use the Supabase SDK for native features.
navigation.title: Supabase
icon: i-simple-icons-supabase
navigation.kind: Guide
---

Keep your current Vite host. Use Supabase for Postgres, file storage, or both. ViteHub Auth can store Better Auth users and sessions in the same Postgres database.

Start with an [installed ViteHub app](/docs/getting-started/installation) and a Supabase development project. These drivers connect to the configured project even in development. Use a separate project for production.

## Connect the app

Install the packages for the services you use.

```bash [Terminal]
pnpm add @vite-hub/database postgres drizzle-orm@1.0.0-rc.6
pnpm add -D drizzle-kit@1.0.0-rc.6
pnpm add @vite-hub/auth better-auth @better-auth/drizzle-adapter
pnpm add @vite-hub/blob @aws-sdk/client-s3 @aws-sdk/lib-storage @aws-sdk/s3-presigned-post @aws-sdk/s3-request-presigner
```

Set the drivers in your existing plugin. You can omit either option.

```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({
    database: { dialect: 'postgresql', driver: 'supabase' },
    blob: { driver: 'supabase', bucket: 'uploads' },
  })],
})
```

If you already have a [Postgres Definition](/docs/database/postgres), put `driver: 'supabase'` next to `dialect: 'postgresql'` in that file and keep `database: true` in the plugin. A Definition's `connection.url` overrides `SUPABASE_DB_URL`. Existing Drizzle queries and `useDatabase()` calls stay the same.

## Store Better Auth sessions in Postgres

Copy a [Postgres connection string](https://supabase.com/docs/guides/database/connecting-to-postgres) from **Connect** in Supabase. Set `SUPABASE_DB_URL` in the server environment and migration shell. Keep the TLS parameters. On Cloudflare Workers, configure [Hyperdrive](/docs/database/postgres) for the deployed app.

Set a private [`VITEHUB_SECRET`](/docs/env/app-secret) and add the Auth Definition. ViteHub discovers this file and adds the Better Auth tables to the default Database.

```ts [server/auth.ts]
import { defineAuth } from 'vite-hub/auth'
import { authDatabase } from 'vite-hub/auth/database'

export default defineAuth({
  database: authDatabase(),
  emailAndPassword: { enabled: true },
})
```

::warning
Protect the Auth tables **before migrating**. Supabase can expose tables in the public schema through its Data API. Disable the Data API if you do not use it, or [restrict access](https://supabase.com/docs/guides/database/secure-data) so `anon` and `authenticated` cannot read or change these tables. A privileged Postgres connection can bypass row-level security. Check access in your server handlers.
::

Run migrations with a direct or session pooler URL on port 5432. For the app server you can use the transaction pooler on port 6543. ViteHub turns off prepared statements for known Supabase transaction pooler URLs. Use a session connection for operations that need a session lock or `LISTEN`.

```bash [Terminal]
pnpm vitehub inspect definitions --kind database
pnpm vitehub database generate
pnpm vitehub database migrate --dry-run
pnpm vitehub database migrate
```

## Store private files

Create a private bucket called `uploads` and generate [S3 access keys](https://supabase.com/docs/guides/storage/s3/authentication) in Supabase Storage. Set these variables on your host.

| Variable | When needed | Value |
| --- | --- | --- |
| `SUPABASE_URL` | Build and development | Project URL such as `https://myproject.supabase.co` |
| `SUPABASE_S3_REGION` | Build and development | Region shown in Storage settings |
| `SUPABASE_S3_ACCESS_KEY_ID` | Server runtime | Storage S3 access key ID |
| `SUPABASE_S3_SECRET_ACCESS_KEY` | Server runtime | Storage S3 secret access key |

For a local stack or a custom domain, set `SUPABASE_S3_ENDPOINT` to the complete S3 endpoint instead of `SUPABASE_URL`. For example, use `http://127.0.0.1:54321/storage/v1/s3` for local Supabase with the default API port.

S3 keys bypass Storage policies. Keep them on the server and check the user's access before reading, writing, or signing a file. A publishable key or service role key cannot replace the S3 keys.

```ts [server/utils/check-storage.ts]
import { blob } from 'vite-hub/blob'

export async function checkStorage() {
  const [writeError] = await blob.put('checks/hello.txt', 'hello')
  if (writeError) throw writeError
  const [readError, file] = await blob.get('checks/hello.txt')
  if (readError) throw readError
  return file?.text()
}
```

## Use the native SDK

For Realtime, RPC, or Supabase Auth MFA, install `@supabase/supabase-js` and use the [Supabase client](https://supabase.com/docs/reference/javascript/initializing) directly. For this browser example, set `VITE_SUPABASE_URL` to the project URL and `VITE_SUPABASE_PUBLISHABLE_KEY` to the publishable key. Never prefix a server secret with `VITE_`.

```js
import { createClient } from '@supabase/supabase-js'

const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
)
const { data, error } = await supabase.auth.mfa.listFactors()
```

The MFA call requires a signed-in Supabase Auth user. Better Auth manages its own users and cookies. A Better Auth session cannot act as a Supabase user token. To add a second factor to a Better Auth account, use the [Better Auth two-factor plugin](https://www.better-auth.com/docs/plugins/2fa).
