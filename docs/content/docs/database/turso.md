---
title: Use Turso with ViteHub and Drizzle
description: Connect a ViteHub Database to hosted libSQL on Turso, apply Drizzle migrations, and query it from server routes.
navigation.title: Turso
navigation.order: 12
icon: i-lucide-database
navigation.kind: Guide
---

Use Turso for hosted libSQL with your SQLite Drizzle schema. ViteHub connects
through its libSQL driver. It does not copy local rows to Turso.

First, complete [Save your first Database row](/docs/database/get-started) and
keep its Database Definition and notes routes. Create a new Turso database and
copy its URL and auth token.

## Configure the hosted connection

Read `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` from the environment at runtime
with `database.connection` in `nuxt.config.ts` or `vite.config.ts`, as shown in
[Select a hosted database for Vercel](/docs/database/hosts#select-a-hosted-database-for-vercel).

A connection in the Database Definition wins over these options. If the app
still reads SQLite, remove the old connection from the Definition.

Set the variables in the migration shell and the server environment. For a
Cloudflare build without a usable D1 resource, also set `TURSO_DATABASE_URL` in
the build shell (see
[`DATABASE_MISSING_D1_RESOURCE`](/docs/database/limits-and-errors#database_missing_d1_resource)):

```bash [Terminal]
export TURSO_DATABASE_URL='libsql://your-database.turso.io'
export TURSO_AUTH_TOKEN='your-auth-token'
```

For Vercel, use `host: 'vercel'` with the same connection and routes. The
provider stays Turso.

## Apply the schema and check a row

Generate a migration if the schema changed. Review the SQL before you apply it:

```bash [Terminal]
pnpm vitehub database generate
pnpm vitehub database migrate --dry-run
pnpm vitehub database migrate
pnpm dev
```

Call the `notes` `POST` and `GET` routes from
[Save your first Database row](/docs/database/get-started). The read includes
the note. Restart, repeat the `GET`, and find the row in Turso. An older
database can return more rows.

## Diagnose connection errors

- Missing table: the database lacks the migration. Check the URL before you
  apply SQL.
- Authentication error: use a valid token for that database.
- Local rows: a Definition probably overrides the hosted connection.

Back up a database before you change its schema. See
[Database configuration](/docs/database/configure) for migration checks and the
[Turso docs](https://docs.turso.tech/) for access and limits.
