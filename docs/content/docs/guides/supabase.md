---
title: Use Supabase with ViteHub
description: Verify Supabase sessions and MFA in a server route, query rows as the caller, and connect ViteHub Database and Blob for server work.
navigation.title: Supabase
navigation.order: 7
icon: i-lucide-database
navigation.kind: Guide
---

Use `vite-hub/supabase` in a server route to run the native Supabase SDK as the caller. Use [Database](/docs/database/postgres) for Drizzle and migrations, and [Blob](/docs/blob/configure) for server files. Each uses separate credentials.

## Connect a project

```bash pm
pnpm add @supabase/ssr @supabase/supabase-js
```

Copy the project URL and publishable key from Supabase into the server environment. The helper also reads Cloudflare bindings. It rejects secret and legacy JWT keys.

```dotenv [.env]
SUPABASE_URL=https://PROJECT_REF.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

Sign in with [Supabase SSR](https://supabase.com/docs/guides/auth/server-side/creating-a-client) in the browser or use the [Nuxt Supabase module](https://supabase.nuxtjs.org/). Use the same project and default SSR cookie name on both sides. A session held only in browser local storage does not reach the server. Let one server client refresh the session per request.

## Read the caller's rows

Row-level security (RLS) lets Postgres check each row against the caller's identity. In a disposable Supabase project, run this script in the SQL editor.

```sql
begin;
create table public.notes (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid(),
  title text not null
);
alter table public.notes enable row level security;
grant select, insert on public.notes to authenticated;
create policy own_notes on public.notes for all to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
commit;
```

Sign in as two different users. Call `supabase.from('notes').insert({ title: 'First note' })` in the browser as the first user. Repeat with a different title as the second user. Each user should see only their own note in this route.

```ts [server/api/notes.get.ts]
import { defineHandler, HTTPError } from 'nitro/h3'
import { requireSupabaseUser } from 'vite-hub/supabase'

export default defineHandler(async (event) => {
  const { supabase } = await requireSupabaseUser(event)
  const { data, error } = await supabase.from('notes').select('id, title')
  if (error) throw new HTTPError({ status: 502, message: 'Could not load notes.' })
  return data
})
```

For typed queries, [generate the Database type](https://supabase.com/docs/guides/api/rest/generating-types) after creating the table. Import `Database` from the generated file and call `requireSupabaseUser<Database>(event)` or `useSupabase<Database>(event)`.

The guard verifies the token with `auth.getClaims()` and returns `{ claims, supabase }`. Use `claims.sub` as the user ID. Missing, invalid and anonymous sessions get HTTP 401. Token verification alone cannot detect every session revoked before token expiry. Use `supabase.auth.getUser()` when you need the current account from Auth.

For routes that allow guests, call `useSupabase<Database>(event)` from the same import. Both helpers share one native client per request. Refreshed cookies and cache headers go to the response. Keep personalized routes out of shared caches and prerendering.

## Require MFA for sensitive actions

```ts [server/api/security.get.ts]
import { defineHandler } from 'nitro/h3'
import { requireSupabaseUser } from 'vite-hub/supabase'

export default defineHandler(async (event) => {
  const { claims } = await requireSupabaseUser(event, { mfa: 'required' })
  return { userId: claims.sub, assurance: claims.aal }
})
```

- `mfa: 'required'` requires `aal2` for everyone.
- `mfa: 'enrolled'` requires `aal2` only if Supabase confirms a verified factor.
- Omit `mfa` to require sign-in alone.

On HTTP 403, read `data.action` in the error body. For `enroll`, call `auth.mfa.enroll()` in the browser. For `challenge`, select a verified factor with `auth.mfa.listFactors()`. Finish with `auth.mfa.challengeAndVerify()` and retry the request. Keep sign-in, callback and MFA pages reachable. A [Nuxt page guard](https://supabase.nuxtjs.org/getting-started/mfa) handles navigation. Protect the API too.

A Supabase session is separate from a [ViteHub Auth](/docs/auth) session. Using `authDatabase()` on Supabase Postgres stores Better Auth tables there. It does not sign a Supabase user in to Better Auth.

## Use other native features

The client keeps the Supabase SDK methods and result types. Call `.rpc()` for Postgres functions, `.storage.from(bucket)` for objects under user policies, and `.functions.invoke()` for Edge Functions. Use `.channel()` on a long-lived browser client for Realtime. A request ends when its response is sent.

## Connect trusted server work

**Database.** Set `database: true`, install the [Postgres dependencies](/docs/database/postgres), and set `DATABASE_URL` to the direct or session pooler URL from Connect in Supabase. Keep the TLS parameters. Use the same URL for migrations and listeners.

```ts [server/databases/default.ts]
import { defineDatabase } from 'vite-hub/database'
import { pgTable, text, uuid } from 'drizzle-orm/pg-core'

export default defineDatabase({
  dialect: 'postgresql',
  driver: 'postgres-js',
  connection: { url: process.env.DATABASE_URL },
  schema: {
    notes: pgTable('notes', {
      id: uuid('id').primaryKey(),
      owner: uuid('owner').notNull(),
      title: text('title').notNull(),
    }),
  },
})
```

This maps the existing table for queries. Keep one migration history for the table. Drizzle runs with the database role. A role with `BYPASSRLS` can read every row, even after an MFA check. Use a private schema for internal tables or restrict access from the Supabase Data API. The default database can also back [KV](/docs/kv) and [Queue on Node](/docs/queue/hosts).

If you use [transaction pooling](https://supabase.com/docs/guides/database/connecting-to-postgres) on port 6543 for queries, add `prepare=false` to the postgres.js URL query string. Run migrations separately with a direct or session URL. Avoid transaction pooling for session locks and `LISTEN`.

**Blob.** Create the bucket first. Install the [Blob](/docs/blob/configure) dependencies.

```bash pm
pnpm add @vite-hub/blob @aws-sdk/client-s3 @aws-sdk/lib-storage @aws-sdk/s3-presigned-post @aws-sdk/s3-request-presigner
```

Set `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` on the server to the [Supabase Storage S3 credentials](https://supabase.com/docs/guides/storage/s3/authentication). These keys bypass Storage policies. Use the endpoint and region shown for your project.

```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({
    blob: {
      driver: 's3',
      bucket: 'exports',
      endpoint: 'https://PROJECT_REF.storage.supabase.co/storage/v1/s3',
      region: 'eu-west-1',
      forcePathStyle: true,
    },
  })],
})
```

An explicit S3 store reaches the bucket even in development. Use a separate bucket for tests.
