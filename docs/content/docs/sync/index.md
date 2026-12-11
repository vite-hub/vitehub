---
title: Sync
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Keep a local copy of a table in the browser. Writes show at once and work offline, and the server stays the authority for every row.
navigation.order: 1
icon: i-lucide-refresh-cw
---

::product-hero{install="pnpm add @vite-hub/sync @vite-hub/database" headline="Sync SQLite rows to browsers for offline edits." tagline="Define scoped tables with `defineSync()` from `vite-hub/sync` and edit offline with `useSync()`."}
  :landing-demo{name="sync"}
::

## Use it when

| You need | Use |
| --- | --- |
| Offline browser tables synced to SQLite, libSQL, or D1 | Sync |
| Server-only SQL tables or Postgres | [Database](/docs/database) |
| Live collaborative rooms or CRDT text | [Realtime](/docs/realtime) |

## Hosts

::support-matrix{rows="database"}
::

Sync uses SQLite, libSQL, or D1 via [Database](/docs/database/hosts). No Postgres or Deno.

## What you get

- [Offline IndexedDB queue](/docs/sync/vue): rows and writes survive reloads when IndexedDB is open.
- [Server scope](/docs/sync/server-api#where): `where` filters reads, fills insert scope, and rejects outside writes.
- [Typed actions](/docs/sync/server-api#actions): run named mutations on the same queue, or call `refuse()`.
- [Live pulls](/docs/sync/server-api#live-pulls): each visible online tab receives changes in about a second.
- [Subsets](/docs/sync/server-api#subsets): slice tables by team or project so browsers sync active rows only.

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
Import `defineSync` from `vite-hub/sync` and `useSync` or `clearSync` from `vite-hub/sync/vue` (Nuxt auto-imports `useSync`). Install with `pnpm add @vite-hub/sync @vite-hub/database drizzle-orm@1.0.0-rc.6`.

Place Sync Definitions in `server/sync/<name>.ts`. Each synced table must be a SQLite table (local SQLite, libSQL, or Cloudflare D1; no Postgres, no Deno) with one text primary key. Adding `server/sync/` enables Sync and adds Sync metadata tables to the default Database; run `vitehub database generate` and `vitehub database migrate`.

Default `where` denies anonymous writes unless `write` allows them. Call `clearSync()` on sign-out so the next user on the browser cannot see cached rows.

Key error codes: `SYNC_OUT_OF_SCOPE`, `SYNC_BAD_REQUEST`, `SYNC_UNKNOWN_NAME`, `SYNC_CLEARED`. Inspect state with `vitehub sync list` and `vitehub sync changes <name>`.
::
