---
title: Better Auth on Cloudflare Workers and D1 with ViteHub
description: Run Better Auth on Cloudflare Workers from a Vite app with ViteHub. Keep users and sessions in Cloudflare D1, or use cookie sessions with no database.
navigation.title: Better Auth on Cloudflare
navigation.order: 11
icon: i-simple-icons-betterauth
navigation.kind: Guide
---

Set `host: 'cloudflare'` in `vitehub()`, and add `server/auth.ts` with `defineAuth()`. The file turns Auth on and mounts Better Auth at `/api/auth/**` (see [Auth hosts](/docs/auth/hosts) for who owns what). To keep users and sessions in Cloudflare D1, add `database: true` and `database: authDatabase()`, and ViteHub adds the tables and their migration. For social sign-in with no database, use the `stateless()` preset.

## Choose where sessions live

| Storage | Use it when | Limits |
| --- | --- | --- |
| Cloudflare D1 | You need email and password, revocable sessions, or plugins that add tables. | You create the database and apply the generated migration. |
| `stateless()` cookies | Users sign in only with social providers, and there is no database. | You cannot revoke one session. Email and password fails with `AUTH_C0046`. |

## Set up Better Auth with D1

### Install the packages

```bash [Terminal]
pnpm add vite-hub @vite-hub/auth @vite-hub/database better-auth drizzle-orm@1.0.0-rc.6
pnpm add -D drizzle-kit@1.0.0-rc.6 wrangler
```

### Enable Auth and Database

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'cloudflare', database: true },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'cloudflare', database: true })],
})
```
:::
::

On the `cloudflare` host, `database: true` picks the D1 driver. `vitehub()` includes the Nitro Vite plugin.

### Connect Better Auth to the database

Configure `server/auth.ts` with `authDatabase()` as shown in [Keep users in the app Database](/docs/auth/configure#keep-users-in-the-app-database). With no Database Definition, ViteHub uses an implicit `default` Database with the D1 binding `DB`. To name the D1 database, add `server/databases/default.ts`:

```ts [server/databases/default.ts]
import { defineDatabase } from 'vite-hub/database'

export default defineDatabase({
  cloudflare: { databaseName: 'my-app-auth' },
  schema: {},
})
```

Generate the migration SQL in `server/databases/default/migrations/` and apply it locally with `pnpm vitehub database generate` and `pnpm vitehub database migrate`. See [Database configuration](/docs/database/configure) for all Database options.

## How to run Better Auth locally

In dev, the `cloudflare` host uses the local SQLite file `.vitehub/data/database/sqlite.db` instead of D1. It uses the real D1 database only when the Definition sets `cloudflare.http`. If `VITEHUB_SECRET` is not set, dev generates one in `.vitehub/env/secret`, so sessions survive a restart.

Start the server with `pnpm dev`, then sign up and read the session as in [Create your first Auth session](/docs/auth/get-started#create-and-verify-one-session).

## Deploy Better Auth to Cloudflare

Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in your terminal, then create the D1 database. Provision writes its id to `.vitehub/provision.json`:

```bash [Terminal]
pnpm vitehub provision run --host cloudflare --dry-run
pnpm vitehub provision run --host cloudflare
```

The build adds the `DB` binding to `.output/server/wrangler.json` and copies the migration SQL next to it. Apply the migrations with Wrangler, then deploy:

```bash [Terminal]
pnpm build
pnpm exec wrangler d1 migrations apply my-app-auth --remote --config .output/server/wrangler.json
pnpm exec nitro deploy --prebuilt
```

Auth signs sessions with a secret derived from `VITEHUB_SECRET`. After the deploy, generate a value of at least 32 characters and store it as a Worker secret:

```bash [Terminal]
pnpm vitehub secret generate
pnpm exec wrangler secret put VITEHUB_SECRET --config .output/server/wrangler.json
```

Auth reads `VITEHUB_SECRET` from each request's Cloudflare bindings. `BETTER_AUTH_SECRET` wins if set. With no secret, Better Auth fails in production. See [App secret](/docs/env/app-secret) and [Cloudflare](/docs/hosts/cloudflare).

### Get the first admin

Store `VITEHUB_ADMINS` (or `VITEHUB_ADMIN_CLAIM` from `vitehub auth claim`) as a Worker secret:

```bash [Terminal]
pnpm exec wrangler secret put VITEHUB_ADMINS --config .output/server/wrangler.json
```

See [Give the first admin role](/docs/auth/configure#give-the-first-admin-role) for entry formats and claim codes.

## Use cookie sessions without D1

For social sign-in with no database, set `host: 'cloudflare'` and configure `stateless()` as shown in [Sessions without a database](/docs/auth/configure#sessions-without-a-database).

Store `GITHUB_CLIENT_SECRET` and `VITEHUB_SECRET` with `wrangler secret put`. The build lists required secrets in `secrets.required` in `wrangler.json`, and Wrangler stops the deploy if one is missing.

## Limits worth knowing

- D1 allows 50 queries per Worker invocation on Workers Free and 1,000 on Workers Paid. A database holds 500 MB on Free and 10 GB on Paid. See [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).
- Wrangler applies D1 migrations, not `vitehub database migrate`. Run `wrangler d1 migrations apply` after each schema change, before the new Worker gets traffic.

See [Auth limits and errors](/docs/auth/limits-and-errors) for all error codes and session limits.

## Move the same Auth to another host

`server/auth.ts` stays the same. Change the host, and the Database uses the new host's storage:

| Host | Database for Better Auth |
| --- | --- |
| `node` | A local SQLite file on the server disk. |
| `vercel` | Hosted libSQL from `database.connection`, or D1 over HTTP with `cloudflare.http`. |

Better Auth can also take a D1 binding directly, but `authDatabase()` keeps one Auth file for D1, local SQLite, libSQL, and Postgres. See [Database hosts](/docs/database/hosts) for each connection.
