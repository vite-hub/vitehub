---
title: Use Supabase with ViteHub
description: Run Database, Auth, KV, Queue, Workflow and Realtime on Supabase Postgres, and store files in Supabase Storage.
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

Set the drivers in your existing config. You can omit either option.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    database: { dialect: 'postgresql', driver: 'supabase' },
    blob: { driver: 'supabase', bucket: 'uploads' },
  },
})
```
:::

:::tabs-item{label="Vite"}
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
:::
::

If you already have a [Postgres Definition](/docs/database/postgres), put `driver: 'supabase'` next to `dialect: 'postgresql'` in that file and keep `database: true` in the config. A Definition's `connection.url` overrides `SUPABASE_DB_URL`. Existing Drizzle queries and `useDatabase()` calls stay the same.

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

Then create and apply the migrations.

```bash [Terminal]
pnpm vitehub inspect definitions --kind database
pnpm vitehub database generate
pnpm vitehub database migrate --dry-run
pnpm vitehub database migrate
```

## Choose a connection string

| Use | Connection | Port |
| --- | --- | --- |
| App server or serverless function | Transaction pooler | 6543 |
| Long-running server with few connections | Session pooler | 5432 |

Start with the transaction pooler. The session pooler gives each connection its own database session, and a small project allows 15. A server that runs Database and Workflow can pass that limit under load, and Postgres then returns `EMAXCONNSESSION`. The direct host `db.<project>.supabase.co` needs IPv6 unless you buy the IPv4 add-on.

You need one URL for everything. ViteHub turns off prepared statements on the transaction pooler. It uses port 5432 of the same host for work that needs a session: `vitehub database migrate`, the Workflow tables, and the Realtime listener. If you set `migrateOnStart` and a migration starts with `-- vitehub:no-transaction`, connect the server on port 5432 or run `vitehub database migrate` instead.

## Keep tables out of the Data API

Supabase serves the `public` schema through its Data API. A table without row level security is readable and writable by anyone with the publishable key.

With `driver: 'supabase'`, ViteHub turns on row level security for the tables that its migrations create, including the Better Auth tables, and for its own `vitehub_*` tables. It installs an event trigger called `vitehub_protect_tables` for this. Your server connects as `postgres`, which skips row level security, so your queries do not change.

`supabase-js` sees no rows in these tables until you add a [policy](https://supabase.com/docs/guides/database/postgres/row-level-security) for the ones you want to share. This includes `vitehub_*` tables that existed in `public` before you chose this driver.

ViteHub does not change your other existing tables. If another driver created your Better Auth tables, they can still be open to anyone with the publishable key. Check them in **Advisors** in Supabase and run `alter table <name> enable row level security` for each one.

A migration stops if ViteHub cannot install the trigger. A running server logs `Could not turn on row level security`, keeps serving, and tries again on its next connection. Until that works, a new `vitehub_*` table can be readable with the publishable key, so treat that log line as an error.

Row level security does not protect your own server handlers. Check access there.

## Use the other primitives

On a Node server, KV, Queue, Workflow and Realtime use the default Database, so they need no other service.

| Primitive | On Supabase |
| --- | --- |
| [KV](/docs/kv) | Set `kv: true`. Keys live in Postgres. |
| [Queue](/docs/queue) | Jobs live in Postgres, and the app server runs them. |
| [Workflow](/docs/workflow) | OpenWorkflow keeps runs in the `openworkflow` schema, which the Data API does not serve. |
| [Realtime](/docs/realtime) | Servers share rooms through Postgres `LISTEN` and `NOTIFY`. |

Cloudflare and Vercel have their own services for some of these. Read the Hosts page of each primitive before you deploy there.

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

Two options differ from other providers:

- `put()` rejects `ifMatch`, because Supabase Storage ignores it and would replace a newer file. `overwrite: false` works.
- `sign()` rejects `maxSize` for uploads. Pass the exact size as `contentLength`.

Supabase Storage also rejects some characters in file names, such as `ñ`, `%`, `#`, `[`, `]` and `~`. Clean the name of an uploaded file before you use it as a path.

## Use the native SDK

For Supabase Realtime, RPC, or Supabase Auth MFA, install `@supabase/supabase-js` and use the [Supabase client](https://supabase.com/docs/reference/javascript/initializing) directly. For this browser example, set `VITE_SUPABASE_URL` to the project URL and `VITE_SUPABASE_PUBLISHABLE_KEY` to the publishable key. Never prefix a server secret with `VITE_`.

```js
import { createClient } from '@supabase/supabase-js'

const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
)
const { data, error } = await supabase.auth.mfa.listFactors()
```

The MFA call requires a signed-in Supabase Auth user. Better Auth manages its own users and cookies. A Better Auth session cannot act as a Supabase user token. To add a second factor to a Better Auth account, use the [Better Auth two-factor plugin](https://www.better-auth.com/docs/plugins/2fa).
