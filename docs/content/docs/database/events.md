---
title: Database events
description: Emit typed app events in a Database transaction and run each listener after the commit, with its own retries.
navigation.title: Events
navigation.order: 12
icon: i-lucide-radio
---

`vite-hub/events` runs code when something happens in the app, such as a paid order or a form submission. Pass the transaction that changes the Default Database to save each listener’s delivery with that change. If the transaction rolls back, the listeners see nothing.

## Add a listener

Each file in `server/events/` is one listener. Export `on(eventName, handler)` as the default.

```ts [server/events/notify-team.ts] fragment
import { on } from 'vite-hub/events'

export default on('forms.submit', async ({ id, data }) => {
  await notifyTeam({ form: data.form, submission: data.submission, event: id })
})
```

The file name, `notify-team`, is the identity of the listener. Its deliveries and retries use it, so keep it stable after the first deploy. A name has lowercase letters, digits, and dashes. Files that start with `_` are not listeners: use them for shared code. Two listener files with one name, across server directories and layers, fail the build with `DATABASE_EVENT_LISTENER_DUPLICATE`.

The handler gets:

| Field | Value |
| --- | --- |
| `id` | The event ID. Retries and replays keep it, so use it to make the work idempotent. |
| `name` | The event name. |
| `data` | The data of the event, typed by its name. |
| `emittedAt` | When the event was emitted, in milliseconds since the epoch. |
| `attempt` | `1` on the first run of this listener for this event. |
| `listener` | The file name of the listener. |

A ViteHub package, such as Webhooks, can register a package listener named `@<package>`. It takes events without a file in `server/events/`, whatever the order in which listeners install. Its deliveries show with that name in `deliveries()`. App files cannot use names that start with `@`.

A listener that throws retries independently. A listener that runs longer than 30 seconds counts as failed and runs again later: keep it short. If a file starts listening to a different event, deliveries for the previous event wait for the original listener to return, up to the retry limit.

## Emit an event

Pass the `tx` of `db.transaction()`. The event exists only when the transaction commits:

```ts [server/api/orders.post.ts] fragment
import { useDatabase } from 'vite-hub/database'
import { emit } from 'vite-hub/events'

const { db, schema } = useDatabase()
await db.transaction(async (tx) => {
  await tx.insert(schema.orders).values({ id: orderId, status: 'paid' })
  await emit('order.paid', { order: orderId }, { transaction: tx })
})
```

After the commit, the listeners run before `await db.transaction()` resolves. Without `transaction`, `emit()` saves the event at once.

`emit()` returns `{ id, listeners, duplicate }`. When no listener takes the event, `listeners` is empty and nothing is saved. With `key`, two emits of one event name with the same key are one event: the second returns `duplicate: true` and runs nothing. Use a key that the cause of the event gives, such as the ID of a payment.

### Emit on Cloudflare D1

D1 has no `db.transaction()`. Put the statements of `stageEvent()` in the `db.batch()`:

```ts [server/api/orders.post.ts] fragment
import { stageEvent } from 'vite-hub/events'

const { statements } = await stageEvent('order.paid', { order: orderId })
await db.batch([db.insert(schema.orders).values({ id: orderId, status: 'paid' }), ...statements])
```

The listeners run after the batch commits. The `id` from `stageEvent()` is provisional. If the key is already taken when the batch runs, no listeners run and the original event keeps its ID.

## Declare your events

Declare the events of the app on `HubEvents`. TypeScript then checks the names and data of `on()`, `emit()`, and `stageEvent()`:

```ts [server/types/events.d.ts]
declare module 'vite-hub/events' {
  interface HubEvents {
    'order.paid': { order: string }
  }
}

export {}
```

You do not need to declare an event in another file or register it. ViteHub declares these events:

| Event | Data |
| --- | --- |
| `auth.event` | `{ type, user? }` |
| `blob.upload` | `{ store, pathname, size, contentType? }` |
| `comments.comment` | `{ thread, message }` |
| `content.publish` | `{ path, tenant, collection, id }`, with `tenant` null for the base content |
| `forms.submit` | `{ form, submission }` |

Built-in events carry IDs and metadata. A listener can use the ID to read the submission, comment or upload. Delivery data stays in the Database until the delivery expires. Keep secrets and personal data out of your own events.

Failed Invocations, Schedules and Workflows use the existing run-failed channel.

### Forms and Comments

Forms emits `forms.submit` when it saves a submission or confirms a reservation. Comments emits `comments.comment` when someone starts a thread or adds a reply. Invalid submissions, duplicate requests and denied comments produce no event.

When a listener takes the event, the built-in stores on a ViteHub Database save it with the change. On SQLite, including libSQL and Cloudflare D1, they use one batch. On Postgres they use one transaction. If a conditional write changes no rows, there is no event. For example, a reply that loses a race with someone closing the thread creates no delivery.

### Named Databases

On the Default Database, the write includes one delivery per listener. On a named Database, the write includes one message in that Database’s `vitehub_outbox`. After the commit, Events copies the original event ID, emission time, data and listener list to the Default Database and creates the deliveries there. A listener added later cannot receive an older event from this transfer.

The first use of each named event source in a process needs the Default Database to register its name. If registration fails, Forms and Comments reject the write. After registration, a transfer can wait for the Default Database to recover. A [sweep](#retries) resumes interrupted transfers after a restart. Transfer failures do not count as listener attempts. Keep the named Database configured until its transfers finish.

### Auth

Auth emits `auth.event` when it records an audit event. The built-in store on a ViteHub Database saves the delivery or transfer with the audit row. The original auth action has its own commit. Calling `store.append()` directly only writes the audit log.

If the combined write fails, Auth tries to save the audit row alone with the same ID. It emits after the write only if that insert created a row. This protects the audit log and avoids a second delivery when the first commit succeeded but the server lost the response.

### Writes outside the transaction

Blob emits `blob.upload` after a successful `put()`, a completed direct upload or a multipart upload that passes the route's checks. Conflicts and internal Workspace history writes produce no event. Content emits `content.publish` for each document that `publish()` commits to the published branch. A draft, an empty publish or opening a pull request leaves that branch unchanged. An `onPublish()` callback that throws still reports its error and cannot suppress the events of a committed revision.

Blob, Content, custom Auth stores and the separate audit insert above save events after the write. The same applies to the built-in Forms and Comments stores on an external database that cannot stage events. If the event save fails, the producer retries once with the same key. If both attempts fail, the server logs a warning. A process that stops after the write and before a successful save can lose the event. A sweep can recover only events that reached an outbox.

## Retries

Each listener has its own delivery for each event. A delivery is `pending` until its listener returns, then `sent`.

- A listener that throws runs again after 30 seconds, then twice as long after each failure, at most one hour. After 10 runs, the delivery is `failed`.
- A process that stops while a listener runs leaves the delivery claimed for five minutes. Then the next sweep runs it again. Saved events use at-least-once delivery. A listener can run more than once for one event. Use the event `id` to skip work that is done.
- An emit runs only its own deliveries. It never retries older ones. For automatic recovery, install `@vite-hub/schedule` and enable [Schedule](/docs/schedule/get-started) in the app config. With Schedule enabled and a file or package listener present, the build adds `events/sweep` to run `useEvents().sweep()` every five minutes. Configure a wake for the deployment host as shown in the Schedule guide. Without Schedule, call `useEvents().sweep()` yourself to recover failed or interrupted deliveries.
- The error that a listener threw is not saved in the delivery, because it can hold secrets. `lastError` names the error type. The server log has the full error.

### Retention

The sweep deletes `sent` deliveries 7 days after they ran, and `failed` ones 30 days after the event was emitted. A `pending` delivery stays until it runs.

A `key` dedupes the event while its deliveries exist. After the sweep deletes them, an emit with the same key is a new event. So a key stops duplicates for 7 days after the last delivery ran, or 30 days when one failed. For a longer guard, keep the key in your own table. Queue rows in the same table keep their own retention rules.

## Read and replay deliveries

`useEvents()` gives operators the deliveries, without the event data:

| Call | Use |
| --- | --- |
| `deliveries({ event, listener, state, limit })` | The newest deliveries first, with `event`, `name`, `listener`, `state`, `attempts`, and `lastError`. `event` is an exact event ID, with its replays, and applies before `limit`. |
| `retry(deliveryId)` | Runs a `failed` delivery again, with new attempts. Returns `false` when no failed delivery has the ID. |
| `replay(deliveryId)` | Runs the listener of a delivery again, as a new delivery of the same event, when it is `sent` or `failed`. The other listeners do not run. Returns the new delivery ID. It returns `undefined` for a `pending` delivery, which runs by itself. |
| `sweep()` | Resumes transfers from named Databases, runs due deliveries and deletes old sent and failed ones. |

### Console, CLI, and MCP

The Console Databases section has an Events tab, and `vitehub events` and the ViteHub MCP run the same operations. They need the `databases` section and a single Database or a Database named `default`. The first read of an empty outbox leaves the schema unchanged. A `databases:read` grant lists deliveries and cannot change them.

| Operation | CLI | Use |
| --- | --- | --- |
| `events.deliveries` | `vitehub events deliveries --listener notify-team --state failed --event evt_...` | Lists the newest deliveries. Each has its ids, listener, state, and attempts, and `failed` when an attempt failed. It never has the event data or the error text. |
| `events.retry` | `vitehub events retry <delivery>` | Runs a `failed` delivery again. |
| `events.replay` | `vitehub events replay <delivery> --yes` | Runs one finished delivery again, as a new delivery. Only its listener runs. The call asks for confirmation, and over MCP it needs `run_destructive_operation`. |

`events.retry` and `events.replay` run app code, so they need `console.invoke`, which is off in a production build.

## Limits

- Events need a Default Database. They use its table `vitehub_outbox`, which Queue also uses. Queue reads and sweeps only its own jobs there.
- Data must be JSON. A listener gets the data as JSON returns it, so a `Date` arrives as a string.
- A listener runs after the commit, either in the request or task that emitted the event or in a later sweep. Keep it short, or send a Queue job from it.
