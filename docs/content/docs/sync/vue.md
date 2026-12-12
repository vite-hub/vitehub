---
title: Sync in Vue
description: Read and write a synced table in Vue with useSync(), load subsets, call actions, show pending rows and live changes, and use the store without Vue.
navigation.title: Vue
navigation.order: 8
icon: i-lucide-panels-top-left
---

## `useSync()`

`useSync(name)` returns a reactive object, so `todos.rows` works in a template and `todos.rows.length` in a script. Nuxt imports it for you. In a Vue app without Nuxt, import it from `vite-hub/sync/vue`:

```vue [app/components/TodoList.vue] fragment
<script setup lang="ts">
import { useSync } from 'vite-hub/sync/vue'

const todos = useSync('todos')
</script>

<template>
  <p v-if="todos.status === 'loading'">Loading</p>
  <li v-for="todo in todos.rows" :key="todo.id">{{ todo.title }}</li>
</template>
```

Components that use one name share one store. It stops when the last of them unmounts. The rows have the type of the table, from the file `server/sync/<name>.ts`.

| Field | What it holds |
| --- | --- |
| `rows` | Server rows with queued writes applied on top. New rows appear last. |
| `status` | `idle` on the server and until cached rows load, avoiding hydration mismatches. Switches to `loading` until the first pull (or final snapshot page) completes, then `ready`. Shows `offline` on network failure and `error` when the server rejects or fails. |
| `complete` | `true` once the store holds a full snapshot. Stays `true` offline, after errors, and across reloads; stays `false` until paginated snapshots finish. Use it to distinguish partial data from a complete snapshot. |
| `error` | Last pull or push error with its `code`, or `null` after success. |
| `queued` | Count of unconfirmed writes for the signed-in account. |
| `failures` | Rejected writes, oldest first. Each entry has `key`, `mutation`, and `error`. |
| `persisted` | `true` when rows and the queue live in IndexedDB. |
| `live` | `true` while this tab's live stream is open for this table or subset; `false` while reconnecting. See [Live changes](#live-changes). |

| Method | Does |
| --- | --- |
| `get(key)` | The row with this key, or `undefined`. |
| `pending(key)` | `true` while a write that waits changes this row. |
| `insert(value)` | Adds a row. It makes the key with `crypto.randomUUID()`, unless `value` has one in the primary key column, and adds the defaults of the table and the `where` values. Before the first pull, the row can show a temporary `id`. Use `write.key` to edit the row while the insert is queued. After the first pull, `write.key` holds the final key. |
| `update(key, patch)` | Changes the columns in `patch`. The other columns stay as the server has them. |
| `delete(key)` | Deletes the row. |
| `actions.<name>(args)` | Calls a server action. See [Actions](#actions). |
| `refresh()` | Pulls now and sends the queue. |
| `retry(failure)` | Sends a refused write again, on top of the latest rows. |
| `dismiss(failure)` | Drops a refused write. |

| Option | Default | Does |
| --- | --- | --- |
| `where` | none | A subset of the rows, such as `{ issueId }`. A plain object, a ref, or a getter. See [Subsets](#subsets). |
| `actions` | none | Optimistic functions of actions, by name. See [Actions](#actions). |
| `interval` | `30000` | Milliseconds between pulls while the page shows. While the live stream is open, it pulls every 5 minutes at most. `false` turns it off. |
| `persist` | `true` | `false` keeps the rows and the queue in memory only. |
| `baseURL` | the app base | The base of the app, when it is not at the root. |
| `fetch` | `fetch` | The function that sends the requests. |

The first `useSync()` of a name and subset sets the options. Later calls share that store. Optimistic functions of later calls are added when the store does not have one with that name.

## Wait for the server

A write changes `rows` at once. You do not have to wait. To know that the server stored it, await the write. It gives the row as the server stored it, and throws a `SyncError` when the server refused it:

```ts [app/composables/rename.ts] fragment
import { SyncError } from 'vite-hub/sync/client'

const todos = useSync('todos')

try {
  await todos.update(id, { title })
}
catch (error) {
  if (error instanceof SyncError && error.code === 'SYNC_INVALID') showIssues(error.issues)
}
```

`SyncError` comes from `vite-hub/sync/client`. Writes waiting on the network do not throw; they stay queued until sent.

Writes made in the same tick batch into one push, and multiple updates to one row merge with the latest value winning. Updates in later ticks stay separate and apply in order, even offline, so retries never overwrite newer values.

## Pending rows

`pending(key)` is `true` while a write or an optimistic action that waits changes the row. Use it to show that a change is not on the server yet:

```vue [app/components/TodoRow.vue] fragment
<script setup lang="ts">
const props = defineProps<{ id: string }>()
const todos = useSync('todos')
</script>

<template>
  <li :class="{ 'opacity-60': todos.pending(props.id) }">
    {{ todos.get(props.id)?.title }}
  </li>
</template>
```

## Subsets

A large table, such as the comments of every issue, does not have to come to the browser at once. Pass `where` to load only a subset. A getter or a ref works, so the subset follows a prop or a route:

```vue [app/components/IssueComments.vue] fragment
<script setup lang="ts">
const props = defineProps<{ issueId: string }>()
const comments = useSync('comments', { where: () => ({ issueId: props.issueId }) })
</script>

<template>
  <p v-for="comment in comments.rows" :key="comment.id">{{ comment.body }}</p>
  <button @click="comments.insert({ body: 'Thanks' })">Reply</button>
</template>
```

- Each subset is its own store, with its own rows and queue in IndexedDB. When the issue changes, `useSync()` moves to the store of the new issue. The old store stops when no component uses it.
- A subset that the browser saw before shows at once, before its pull. Going back to an issue is local.
- `insert()` adds the subset values, so the new comment has `issueId` at once.
- The server adds the subset to `where` of the definition. A subset can only narrow what the caller may see. A subset outside `where` gets `SYNC_OUT_OF_SCOPE`.
- Each value of a subset is one value of a column: a string, a number, a boolean, or `null`. An `undefined` value is left out.

## Actions

An action is a named write with server logic, such as `complete` or `rate`. Define it in the Sync definition. Annotate `args`, so the browser call has the type:

```ts [server/sync/todos.ts] fragment
export default defineSync({
  table: todos,
  where: ({ user }) => user ? { ownerId: user.id } : false,
  actions: {
    complete: async ({ get, update, refuse }, { id }: { id: string }) => {
      const todo = await get(id)
      if (!todo) refuse('This todo is gone.')
      update(id, { done: true })
      return { done: true }
    },
  },
})
```

The [Server API](/docs/sync/server-api) tells what an action gets and how its writes apply.

Call it in the browser. It waits in the same queue as row writes, in order with them, and survives offline time and a reload. Await it for the value that the server action returned:

```ts [app/components/TodoRow.vue] fragment
const todos = useSync('todos')

const result = await todos.actions.complete({ id })
```

Without more, the rows change when the server answers, since the answer has the rows that the action wrote. To show the change at once, give an optimistic function. It changes a local copy as the server action will:

```ts [app/components/TodoRow.vue] fragment
const todos = useSync('todos', {
  actions: {
    complete: (local, { id }) => local.update(id, { done: true }),
  },
})
```

- `local` exposes `get`, `insert`, `update`, and `delete` over rows with pending writes applied, plus `sync(name)` for other stores.
- Optimistic functions re-run whenever rows change until the server responds. Keep them pure: no network calls, randomness, or clocks.
- An `insert()` without a key derives a stable key from the call id. To share the same key with the server, generate it in the browser and pass it in `args`: `todos.actions.add({ id: crypto.randomUUID(), title })`.
- If the server rejects the action, the optimistic change rolls back, the promise rejects with `SyncError`, and the action moves to `failures` (use `retry()` to re-send). Actions calling `refuse(message)` return `SYNC_ACTION_REFUSED` with that message. See [Server action rules](/docs/sync/server-api#actions).
- Errors inside the optimistic function log to the console while the action still runs on the server.
- The promise resolves even when another tab sends the action; that tab keeps the result in IndexedDB until read or for 10 minutes.

When the server action writes another definition with `sync(name)`, the optimistic function can change the open stores of that name with `local.sync(name)`:

```ts [app/pages/issues/new.vue] fragment
const issues = useSync('issues', {
  actions: {
    create: (local, { id, teamId, title, comment }) => {
      local.insert({ id, teamId, title })
      local.sync('comments').insert({ issueId: id, teamId, body: comment })
    },
  },
})
```

- An insert shows in each open store of that name on the page whose subset the row matches, such as `useSync('comments', { where: { issueId } })`. A store that opens later gets the row from the server.
- An update that changes a subset column moves the row: it leaves the stores whose subset it does not match now, and shows in the stores whose subset it matches.
- `local.sync(name).get(key)` reads the row as that store has it without the changes of optimistic functions, plus the changes of the earlier actions in the queue. So when the function runs again, it does not apply its own change twice, such as a count that goes up by one.
- When the server refuses the action, the change goes away in every store.
- When the server applies the action, the stores that show a change of it pull at once, and keep the change until their pull brings the rows of the server. A row does not go away or come back in between.

## Live changes

The rows of other people show within about a second. Each tab that shows and is online keeps one live stream open for all its synced tables and subsets, so many `useSync()` calls use one connection. A table or subset that two tabs show streams in one of them, and the other tab gets its changes from that tab. You do not have to turn anything on.

- `live` is `true` in the tab that streams the table or subset. When that tab hides, another tab that shows takes over.
- When a component opens or closes a table or subset, the tab opens its stream again after a short pause, once for all the changes of that pause.
- While the stream is open, the interval pull runs every 5 minutes at most. The client still pulls when the page shows again and when the network comes back.
- The server ends a stream after about 25 seconds, and the client opens a new one at once. After a failure, it waits 1 second, doubling to 30 seconds.
- A stream belongs to the account, scope and table version of the rows when it opens. When they change, such as after a sign-in or after the person left a team, the client ends the stream, drops its changes, and opens a new one.
- A definition with `live: false` has no stream. The client then pulls as before: on start, when the page shows, every `interval`, and after each write.

## Accounts and sign-out

Each write belongs to the account that was signed in when it was made: the user that `identify` returns, else the user of ViteHub Auth, else the scope. When another person signs in on the device, the old writes wait in IndexedDB. They do not show in `rows`, do not count in `queued`, and are never sent with the other person's session. When the first person signs in again, they go out.

Rows stay in the browser after a sign-out unless the app clears them. `clearSync()` empties every synced table and subset in every tab, and drops the writes that wait, also those of other accounts. They reject with `SYNC_CLEARED`. Unconfirmed writes from an old stored copy also reject with `SYNC_CLEARED` if another tab or the browser deletes, upgrades, or closes the local IndexedDB database; see [Browser storage](/docs/sync/limits-and-errors#browser-storage).

With ViteHub Auth in Nuxt, `signOut()` of `useUserSession()` calls `clearSync({ keepWrites: true })` for you, after the server ended the session and before the next page opens. Signing in again also retries writes from subsets that are no longer open. A write made before the first pull waits for the same Auth user; that user's first pull establishes the Sync account, including for definitions with `identify`. To drop every queued write on sign-out instead, add `onSignOut(() => clearSync())` in a plugin: it runs after the one of ViteHub. In a Vue app without Nuxt, add it once with `onSignOut()`:

```ts [src/main.ts] fragment
import { onSignOut } from 'vite-hub/auth/vue'
import { clearSync } from 'vite-hub/sync/client'

onSignOut(() => clearSync())
```

With another sign-in, call `clearSync()` after the sign-out request ended. Active stores stay paused after `clearSync()`. After signing in again, call `refresh()` to resume syncing, or create a new store after destroying the old one:

```ts [app/composables/sign-out.ts] fragment
import { clearSync } from 'vite-hub/sync/client'

export async function signOutEverywhere() {
  await $fetch('/api/logout', { method: 'POST' })
  await clearSync()
}
```

If the app does not clear Sync, the next person still never gets the old rows from the server, and old writes are never sent with their session. But the old rows show until the first pull.

To clear the rows and keep queued writes that belong to an account, such as changes that a person made offline, pass `keepWrites: true`. These writes stay in IndexedDB, hidden from the next person, and go out when their owner signs in again. Their promises stay pending until then. A write made before the first pull belongs to the user that `setSyncUser()` named, with the id that `user.id` has on the server. If no user was set, the write has no account, so `clearSync({ keepWrites: true })` drops it and it rejects with `SYNC_CLEARED`:

```ts [app/composables/sign-out.ts] fragment
import { clearSync, setSyncUser } from 'vite-hub/sync/client'

// After each sign-in, and on start once the session is known.
setSyncUser(user.id)

export async function signOut() {
  await $fetch('/api/logout', { method: 'POST' })
  await clearSync({ keepWrites: true })
  setSyncUser(null)
}
```

## Refused writes

A refused write leaves `rows`, so the row shows what the server has. The write goes to `failures`. Show them, and let the person try again or drop them:

```vue [app/components/SyncFailures.vue] fragment
<script setup lang="ts">
const todos = useSync('todos')
</script>

<template>
  <div v-for="failure in todos.failures" :key="failure.mutation.id" role="alert">
    {{ failure.error.message }}
    <button @click="todos.retry(failure)">Try again</button>
    <button @click="todos.dismiss(failure)">Discard</button>
  </div>
</template>
```

`retry()` sends the same change on top of the row as it is now, so it keeps the changes that other people made since. For an action, it calls the action again.

## Without Vue

`createSync()` is the same store without a framework. `getState()` returns the same object until something changes, so it works with `useSyncExternalStore` in React and with stores in other frameworks:

```ts [app/todos.ts] fragment
import { createSync } from 'vite-hub/sync/client'

const todos = createSync('todos', {
  actions: { complete: (local, { id }) => local.update(id, { done: true }) },
})
const stop = todos.subscribe(() => render(todos.getState().rows))
todos.insert({ title: 'Milk' })
todos.actions.complete({ id: 'a' })

// A subset is its own store.
const comments = createSync('comments', { where: { issueId: 'i1' } })

// When the view goes away
stop()
todos.destroy()
comments.destroy()
```

A store keeps sending its queue after `destroy()`, and stops when the queue is empty or the server refuses the caller. This also holds when a component unmounts in the tick of its write. When the page closes first, the next page sends the writes on its first `createSync()` and when the network comes back, also when it never opens that table or subset again.

On the server, `createSync()` makes no request and starts no timer. Its writes and actions throw, since they belong in the browser.
