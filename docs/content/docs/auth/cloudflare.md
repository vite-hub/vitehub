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
| Cloudflare D1 | You need email and password, revocable sessions, or plugins that add tables. | Each schema change needs a new migration. |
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

To apply D1 migrations on deploy, replace `database: true` with `database: { migrateOnDeploy: true }` in the `vitehub` section of `nuxt.config.ts` or in the `vitehub()` call in `vite.config.ts`.

Sign in to Cloudflare, then deploy:

```bash [Terminal]
pnpm wrangler login
pnpm vitehub deploy
```

`vitehub deploy` creates the D1 database, builds the app, applies the migrations, and deploys the Worker. It asks before it creates a resource. If `VITEHUB_SECRET` is not set, it also asks to generate one, saves it in `.env.production.local`, and uploads it with the Worker. Keep that file, because the next deploy reads the secret from it. Git must ignore it.

Auth signs sessions with a secret derived from `VITEHUB_SECRET`. `BETTER_AUTH_SECRET` wins if set. With no secret, Auth fails in production. See [App secret](/docs/env/app-secret) and [Deploy from your machine](/docs/cli/project#deploy-from-your-machine).

A new `workers.dev` address can answer `404` with `error code: 1042` for the first minute. Wait, then try again.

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
- `vitehub database migrate` does not run on a native D1 binding. With `migrateOnDeploy: true`, each deploy applies new migrations before the new Worker gets traffic. See [Migrate when you deploy](/docs/database/migrations#migrate-when-you-deploy).

See [Auth limits and errors](/docs/auth/limits-and-errors) for all error codes and session limits.

## Move the same Auth to another host

`server/auth.ts` stays the same. Change the host, and the Database uses the new host's storage:

| Host | Database for Better Auth |
| --- | --- |
| `node` | A local SQLite file on the server disk. |
| `vercel` | Hosted libSQL from `database.connection`, or D1 over HTTP with `cloudflare.http`. |

Better Auth can also take a D1 binding directly, but `authDatabase()` keeps one Auth file for D1, local SQLite, libSQL, and Postgres. See [Database hosts](/docs/database/hosts) for each connection.
