---
title: Use Neon Postgres with ViteHub
description: Configure a Postgres Database Definition for Neon, generate Drizzle migrations, and query rows through ViteHub.
navigation.title: Neon Postgres
navigation.order: 13
icon: i-lucide-database
navigation.kind: Guide
---

Use Neon through ViteHub's Postgres driver, which uses postgres.js and
Drizzle, not the Neon HTTP or WebSocket driver.

Start with the app from [Installation](/docs/getting-started/installation).
Create a Neon branch for this check. Copy its connection string from the Neon
dashboard, with its TLS parameters.

## Install the Postgres dependencies

```bash [Terminal]
pnpm add @vite-hub/database postgres drizzle-orm@1.0.0-rc.6
pnpm add -D drizzle-kit@1.0.0-rc.6
```

Set `database: true` in your ViteHub options.

## Define a Postgres table

Create `server/databases/default.ts` with `dialect: 'postgresql'`,
`connection: { url: process.env.DATABASE_URL }`, and `pgTable` from
`drizzle-orm/pg-core`, as shown in
[Define a Postgres database](/docs/database/postgres#define-a-postgres-database)
(omit `cloudflare.hyperdriveId` if you do not use Hyperdrive). If the file
exists, change it instead of adding a second one. Changing the URL does not turn
a SQLite schema into a Postgres one.

Set `DATABASE_URL` in the migration shell and the server environment. Keep it
out of Git and client code.

## Apply migrations and query the database

Generate a new Postgres migration history. Do not apply SQLite migrations to
Postgres.

```bash [Terminal]
pnpm vitehub database generate
pnpm vitehub database migrate --dry-run
pnpm vitehub database migrate
```

The notes POST and GET routes from
[Save your first Database row](/docs/database/get-started) work with this
table. Start the app, insert a note, read it back, and find the row in your
Neon branch.

## Choose the host connection

Pick the endpoint with
[Neon's connection guide](https://neon.com/docs/connect/connect-from-any-app),
and see [Use Postgres](/docs/database/hosts#use-postgres) for Node pools,
Vercel, and Cloudflare Hyperdrive.

ViteHub does not create Neon branches or offer Neon management APIs. See
[Database configuration](/docs/database/configure) for migrations.
