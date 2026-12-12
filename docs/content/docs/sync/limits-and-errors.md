---
title: Sync limits and errors
description: What Sync does not do yet, its fixed limits, and the SYNC error codes that a pull, a push, a live stream, or one write can get.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Limits

| Limit | Value |
| --- | --- |
| Writes in one push | 100 writes, max 1 MiB body. The client splits larger queues across pushes, halving the batch size if a server or proxy responds with 413. A single oversized write fails with `SYNC_BAD_REQUEST`. |
| Push Database call budget | 40 calls (one batch counts as one call), excluding request setup. The first mutation runs without a budget check, but its calls count toward the budget for later mutations. Remaining mutations go in the next push. Workers Free caps D1 at 50 calls per invocation. |
| Changes in one pull | 500. The client keeps pulling until caught up. |
| Rows in one page of a full snapshot | 500, ordered by key. First pulls, new table versions, and expired cursors paginate so no response holds the full table. Reloads resume from the last stored page. |
| Values in a `where` list | No fixed limit. Lists bind as one SQL parameter, including on D1. |
| Live stream | Sends `: open` immediately, checks the change log every second, sends `: ping` every 15 seconds, and closes after 25 seconds. Same-process pushes wake the stream immediately, and the browser reconnects right away. |
| Database calls of one live stream | 40 calls (one batch counts as one call, at most 3 per check). The server closes the stream if the next check could exceed 40 calls, and the browser opens a fresh Worker invocation. Workers Free caps D1 at 50 calls per invocation. |
| Live streams per browser | One per visible tab across all synced tables and subsets. When two tabs show the same table or subset, only one streams it. |
| Pull while the page shows | Every 30 seconds (configure with `interval` in `useSync()`), or at most every 5 minutes while the live stream is open. |
| Retry after a network or server error | Starts at 1 second, doubles up to 30 seconds with jitter. `Retry-After` overrides automatic retry delay up to one hour. Reconnecting or calling `refresh()` retries immediately. Proxy 429, 408, or uncoded 404 responses keep writes queued; a 404 with `SYNC_UNKNOWN_NAME` rejects the request. |
| Write ids and action results that the server keeps | 7 days. Later retries apply again. |
| Deletes and moves that the server keeps | 30 days. Older cursors trigger a full snapshot. |

## Not in Sync yet

- **Relations.** A row of one definition does not load the rows that it points to in another definition. Use one `useSync()` for each table, with a subset where it helps.
- **Postgres.** Sync works with SQLite: libSQL, Cloudflare D1, and the local default Database.
- **Conflicts.** The last write wins for each column, in the order that the server got them. There is no conflict check beyond that.
- **Text merge.** Two people who edit one text field at the same time do not merge: the last write wins. There are no CRDT text fields.
- **Transactions in actions.** An action reads and then writes. The two steps are not one transaction, because D1 has no interactive transactions. When another write changes a row that the action read, the server runs the action function again, up to 3 times. Only its writes apply once, so put effects outside them, such as an email, in a [Queue](/docs/queue) job.
- **Dropping a column.** Sync needs a primary key. Before dropping a scope column (used by `subsets` or returned by `where`) or a column in a unique index, drop the table's Sync triggers in the same migration. For a scope column, remove it from `where` and `subsets` and delete its row from `vitehub_sync_columns`, as shown for `issues.team_id` below. Separately, remove SQLite schema dependencies before `DROP COLUMN`: for example, drop any standalone index that references the column. If a table constraint still references it, you may need to rebuild the table. Sync adds its triggers again at its next request, and each browser gets every row again.

  ```sql
  DROP TRIGGER IF EXISTS vitehub_sync_issues_insert;
  DROP TRIGGER IF EXISTS vitehub_sync_issues_update;
  DROP TRIGGER IF EXISTS vitehub_sync_issues_delete;
  DROP TRIGGER IF EXISTS vitehub_sync_issues_replace_insert;
  DROP TRIGGER IF EXISTS vitehub_sync_issues_replace_update;
  DELETE FROM vitehub_sync_columns WHERE table_name = 'issues' AND "column" = 'team_id';
  ```
- **Unique indexes on expressions.** `INSERT OR REPLACE` removes a row that has the same value in a unique column, and the triggers send that to the old scope. A unique index on an expression, such as `lower(email)`, has no column name, so a row that it replaces stays in the old scope. Use an upsert, such as Drizzle's `onConflictDoUpdate()`.
- **Queries.** The browser gets every row of its scope or subset. There is no paging or filter beyond `where` and subsets.
- **Offline files.** Sync keeps rows, not files. Use [Blob](/docs/blob) for files.
- **An app shell offline.** Sync keeps data. Loading the page itself offline needs a service worker, which Sync does not add.
- **One connection for all tabs.** Each tab that shows has its own live stream. A table or subset that two tabs show streams in one of them, and the other tab reads its changes from IndexedDB. There is no SharedWorker.
- **Server-side rendering.** On the server, `rows` is empty and `status` is `idle`. The rows show after the page loads in the browser.
- **Console section.** Use `vitehub sync list` and `vitehub sync changes`.

## Browser storage

IndexedDB stores rows and queued writes in `vitehub-sync`, with one copy per synced table and subset. If IndexedDB fails to open (such as in some private windows), data stays in memory (`persisted` is `false`) and reloads lose queued writes. Clear local data on sign-out so the next person on the device cannot see it. ViteHub Auth in Nuxt calls `clearSync({ keepWrites: true })` on sign-out, clearing cached rows while keeping queued writes for that account; call `clearSync()` without `keepWrites: true` to drop queued writes too. See [Accounts and sign-out](/docs/sync/vue#accounts-and-sign-out).

When a definition's table schema changes (for example after adding a column), the client drops cached rows for that definition and pulls fresh data while keeping queued writes.

If another tab or the browser deletes, upgrades, or closes `vitehub-sync`, open tabs lose their cached copy and reject unconfirmed writes with `SYNC_CLEARED`, even if the server already applied them. Each tab reopens the database, pulls a full snapshot, and queues new writes on the fresh copy. If another tab upgrades the database format, older tabs fall back to memory (`persisted: false`) without touching the newer database.

The next full snapshot shows current rows in scope. It does not tell you whether the server applied a specific write: an action can change another table without changing these rows. Repeat the write only if you can verify it did not apply or know it is safe to repeat.

## Errors

A pull, push, or live stream error shows in `error` and `status`. A refused write or action shows in `failures` and rejects its `SyncWrite`. Each error has a `code`.

See the [Sync diagnostic codes](/docs/sync/diagnostics) for each error and its fix.
