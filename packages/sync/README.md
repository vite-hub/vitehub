# @vite-hub/sync

`@vite-hub/sync` gives the browser a local copy of a table. The browser reads and writes the copy at once, also offline and across reloads. The server stays the authority for every row: it decides which rows each caller sees, applies each write once and in order, and refuses writes outside the caller's rows.

## The server

Put one definition in `server/sync/<name>.ts`. In a ViteHub app, this file turns on Sync and Database. Sync ignores subfolders, declarations, tests, and spec files.

```ts fragment
// server/sync/todos.ts
import { defineSync } from "vite-hub/sync"
import { todos } from "../database/schema"

export default defineSync({
  table: todos,
  where: ({ user }) => user ? { ownerId: user.id } : false,
})
```

## User reference

- [Sync server API](https://vitehub.dev/docs/sync/server-api) for `defineSync()` options (`table`, `where`, `write`, `identify`, `schema`, `subsets`, `actions`, `live`, `onCommit`), moved rows, live pulls, routes, triggers, `vitehub sync list` / `changes`, and `vitehub_sync_*` tables.
- [Sync in Vue](https://vitehub.dev/docs/sync/vue) for `useSync()`, `createSync()`, subsets, optimistic actions, `clearSync()`, and `setSyncUser()`.
- [Sync hosts](https://vitehub.dev/docs/sync/hosts) and [Sync limits and errors](https://vitehub.dev/docs/sync/limits-and-errors) for D1 budgets, column-drop migrations, IndexedDB rules, and `SYNC_*` codes.

## Contributor contracts and protocol notes

- **Discovery and table validation**: Sync ignores subfolders, declarations, tests, and spec files under `server/sync/`. `subsets` cannot include the primary key. `defineSync()` throws `SYNC_UNSUPPORTED_TABLE` for a Postgres table, an integer key, a composite key, or a `blob({ mode: "buffer" })` column, and `SYNC_INVALID_DEFINITION` for other invalid options.
- **Standalone handlers and protocol**: `syncRoute(name)` is `/_vitehub/sync/<name>`, `syncLiveRoute` is `/_vitehub/sync`, and `syncPushLimit` is 100. Full snapshots with `paged=1` return 500-row pages by key with an `after` cursor (`null` after the last page) while preserving the client cursor across pages. `protocol.ts` defines the request and response types. Outside a ViteHub app, pass one `SyncLiveServices` object (`{ db, identify, definitions }`, with optional `push: { calls }` and `live: { seconds, calls }`) to both `handleSyncRequest(name, definition, request, services)` and `handleSyncLiveRequest(request, services)` so pushes wake live streams in the same process; `db` must be a Drizzle SQLite Database with `batch()` (libSQL or D1).
- **Pull answers and update scope**: A pull sends at most 500 changes, then `more: true`. Without a cursor, with another `scope` or `version`, or with a cursor older than the oldest kept change, the answer is a full snapshot with `reset: true`. An update of a row outside the caller's scope fails with `SYNC_NOT_FOUND`.
- **Query parameters and triggers (`src/capture.ts`)**: Pulls join changed rows and bind `where` lists and action read-checks with one `json_each()` parameter per table to stay under D1's 100-parameter limit. Triggers inspect `pragma_table_xinfo()` (keeping unmigrated code columns out until the table has them), compare against `sqlite_master` on first request per process, and replace stale triggers in one batch (failing if another process registers a column concurrently). The change log is keyed by SQL table name, so two definitions on one table share changes.
- **Database package and compaction**: `@vite-hub/sync/database` exports `syncSchema` and `syncTables`. At most once an hour per name, a push prunes mutation IDs older than 7 days and exits older than 30 days and raises `vitehub_sync_state.floor`.

## Prepare views and send changes from the browser

Install `@vite-hub/sync` and import these composables from `vite-hub/sync/vue`.
Nuxt also imports them in apps without a Sync table.

- Call `useAdjacentQueries({ items, current, key, queries })` in the list. Return an array of
  `{ key, load(signal) }` reads for each item. Use your normal query cache in each loader.
  Call `step(1)` or `step(-1)` to choose the next item and `settle()` when navigation ends.
  Call `refresh()` after invalidation. Return zero from `concurrency` to pause the reads.
- Call `useDelivery({ name, account, send })` once when the app starts. Use a unique name
  per operation schema. Return the signed-in user ID from `account`. Verify this account
  and deduplicate by the entry ID at the endpoint. A retry can reach it after a lost response.
  Return `{ sent: true }` on confirmation, `{ retryAfter: milliseconds }` to delay a retry or
  `{ failed: reason }` for a refusal. Return `{ paused: true }` if authentication has expired.
  This waits for the account to reopen. A network exception schedules a retry. Each group
  sends in order. Resolve a failed entry with `retry(id)` or `dismiss(id)`.
- Call `useDraft(account, key)` in the editor and bind `text` after `ready`. On submit,
  take `const draft = await editor.snapshot()`, await `sender.enqueue(group, input, draft)`
  and call `editor.clear(draft)`. Enqueue resolves after IndexedDB commits, before delivery.
  Leave the text in the editor if storage fails or another editor changed that revision.
- Use `createLocalCache({ name, account, maxAge, maxBytes, maxEntries })` for JSON that the
  user can keep offline. Set the age in milliseconds. Remove revoked entries with `remove(key)`
  and call `clear()` on sign-out.

Tabs share storage within one browser profile and origin. Delivery resumes when a tab runs.
Clearing site data removes unsent changes. The browser can also evict this storage.
