---
title: Sync
layout: landing
navigation.title: Overview
description: Keep a local copy of a table in the browser. Writes show at once and work offline, and the server stays the authority for every row.
navigation.order: 1
icon: i-lucide-refresh-cw
---

::product-hero{headline="Sync SQLite rows to browsers for offline edits." tagline="Scope SQLite, libSQL, or D1 rows in `server/sync` and edit with `useSync()`." hosts="Node, Docker, Cloudflare, Vercel, Netlify"}
  :landing-demo{name="sync"}
::

## Pick it when

Pick Sync when users or teams edit their own rows. Last write wins. Pick Database for server-only tables, or Realtime for live rooms.

::product-features
  :::product-feature-item{title="Queue writes in IndexedDB" icon="i-lucide-database" to="/docs/sync/vue"}
  Rows and writes survive reloads when IndexedDB is available. Sync keeps data, not offline pages.
  :::

  :::product-feature-item{title="Enforce scope on server" icon="i-lucide-shield-check" to="/docs/sync/server-api#where"}
  The server's `where` filters reads, fills insert scope, and blocks outside writes. No Postgres or Deno.
  :::

  :::product-feature-item{title="Run typed server actions" icon="i-lucide-play-circle" to="/docs/sync/server-api#actions"}
  Define named writes with server logic on the same queue, or call `refuse()` to reject them.
  :::

  :::product-feature-item{title="Pull live changes" icon="i-lucide-radio" to="/docs/sync/server-api#live-pulls"}
  Each visible online tab keeps one live stream. Others' edits arrive within about a second.
  :::
::

## Next

- [Build an offline todo list](/docs/sync/get-started)
- [Read the server API](/docs/sync/server-api)
- [Check Sync limits](/docs/sync/limits-and-errors)
