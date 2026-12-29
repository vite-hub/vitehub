---
title: Sync
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Keep a local copy of a table in the browser. Writes show at once and work offline, and the server stays the authority for every row.
navigation.order: 1
icon: i-lucide-refresh-cw
---

::product-hero{install="pnpm add @vite-hub/sync @vite-hub/database drizzle-orm@1.0.0-rc.6 && pnpm add -D drizzle-kit@1.0.0-rc.6" headline="Sync SQLite rows to browsers for offline edits." tagline="Define scoped tables with `defineSync()` from `vite-hub/sync` and edit offline with `useSync()`."}
  :landing-demo{name="sync"}
::

## How it works

::how-it-works
### [Choose the rows](/docs/sync/server-api#where)

The server checks `where` on every read and every write.

```ts [server/sync/todos.ts] {3} fragment
export default defineSync({
  table: todos,
  where: ({ user }) => user ? { ownerId: user.id } : false,
})
```

| Request | Result |
| --- | --- |
| Ada reads | Only the rows with her `ownerId` |
| Ada adds a row | The server sets her `ownerId` |
| Ada adds a row for Ben | `SYNC_OUT_OF_SCOPE` |
| A visitor reads | `SYNC_UNAUTHORIZED` |

### [Write while offline](/docs/sync/get-started#go-offline)

The browser saves the change first. It sends the change when the network returns.

```vue [app/pages/todos.vue] {1} fragment
<form @submit.prevent="todos.insert({ title }); title = ''">
<p v-if="todos.queued">{{ todos.queued }} changes wait for the network</p>
```

| Phone | `queued` | Laptop shows |
| --- | --- | --- |
| Offline, adds two todos | `2` | The old list |
| Online again | `0` | Both new todos |
::

## Use it when

| You need | Use |
| --- | --- |
| Offline browser tables synced to SQLite, libSQL, or D1 | Sync |
| Server-only SQL tables or Postgres | [Database](/docs/database) |
| Live collaborative rooms or CRDT text | [Realtime](/docs/realtime) |

## Hosts

::support-matrix{feature="sync"}
::

Sync uses SQLite, libSQL, or D1 via [Database](/docs/database/hosts). No Postgres or Deno.

## Limits

- Pushes cap at 100 writes or 1 MiB (40 Database calls); pulls page at 500 rows.
- Live streams poll every second and close after 25 seconds.
- Server keeps write IDs 7 days and deletes 30 days. Last write wins per column.

See [Limits and errors](/docs/sync/limits-and-errors).

## Next

- [Build an offline todo list](/docs/sync/get-started)
- [Read the server API](/docs/sync/server-api)
- [Use Sync in Vue](/docs/sync/vue)

::agent-only
Import `defineSync` from `vite-hub/sync` and `useSync` from `vite-hub/sync/vue` (Nuxt auto-imports `useSync`). Install with `pnpm add @vite-hub/sync @vite-hub/database drizzle-orm@1.0.0-rc.6` and `pnpm add -D drizzle-kit@1.0.0-rc.6`.

Place Sync Definitions in `server/sync/<name>.ts`. Each synced table must be a SQLite table (local SQLite, libSQL, or Cloudflare D1; no Postgres, no Deno) with one text primary key. Adding a Sync Definition enables Sync and adds metadata tables to the default Database. Run `vitehub database generate` and `vitehub database migrate`.

Every Sync Definition needs a `where` function. By default, `write` allows only signed-in users to mutate rows in scope. ViteHub Auth in Nuxt clears cached rows on sign-out and keeps queued account writes. For Vue or custom Auth, see [Accounts and sign-out](/docs/sync/vue#accounts-and-sign-out) and import `clearSync` from `vite-hub/sync/client`. Use `keepWrites: true` to retain queued account writes; omit it only to discard all queued writes, including those from other accounts.

Key error codes: `SYNC_OUT_OF_SCOPE`, `SYNC_BAD_REQUEST`, `SYNC_UNKNOWN_NAME`, `SYNC_CLEARED`. Inspect state with `vitehub sync list` and `vitehub sync changes <name>`.
::
