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
| `blob.upload` | `{ pathname, size, contentType? }` |
| `comments.comment` | `{ thread, message }` |
| `content.publish` | `{ path }` |
| `forms.submit` | `{ form, submission }` |

These names are typed. ViteHub packages emit them when their producers are wired to Events: until then, declaring a listener for one does nothing, so check the page of the package. Failed runs of an Invocation, a Schedule, or a Workflow are not Events: they use the run-failed channel.

The built-in events carry IDs and metadata. A listener reads the submission, comment, or upload with its ID. Do the same with your events: the data stays in the Database until the sent delivery is deleted, so do not put secrets or personal data in it.

## Retries

Each listener has its own delivery for each event. A delivery is `pending` until its listener returns, then `sent`.

- A listener that throws runs again after 30 seconds, then twice as long after each failure, at most one hour. After 10 runs, the delivery is `failed`.
- A process that stops while a listener runs leaves the delivery claimed for five minutes. Then the next sweep runs it again. A listener can run more than once for one event: use the event `id` to skip work that is done.
- An emit runs only its own deliveries. It never retries older ones. For automatic recovery, install `@vite-hub/schedule` and enable [Schedule](/docs/schedule/get-started) in the app config. With Schedule enabled and a file or package listener present, the build adds `events/sweep` to run `useEvents().sweep()` every five minutes. Configure a wake for the deployment host as shown in the Schedule guide. Without Schedule, call `useEvents().sweep()` yourself to recover failed or interrupted deliveries.
- The error that a listener threw is not saved in the delivery, because it can hold secrets. `lastError` names the error type. The server log has the full error.

### Retention

The sweep deletes `sent` deliveries 7 days after they ran, and `failed` ones 30 days after the event was emitted. A `pending` delivery stays until it runs.

A `key` dedupes the event while its deliveries exist. After the sweep deletes them, an emit with the same key is a new event. So a key stops duplicates for 7 days after the last delivery ran, or 30 days when one failed. For a longer guard, keep the key in your own table. The sweep touches only the Events deliveries: the Queue rows in the same table keep their own rules.

## Read and replay deliveries

`useEvents()` gives operators the deliveries, without the event data:

| Call | Use |
| --- | --- |
| `deliveries({ event, listener, state, limit })` | The newest deliveries first, with `event`, `name`, `listener`, `state`, `attempts`, and `lastError`. `event` is an exact event ID, with its replays, and applies before `limit`. |
| `retry(deliveryId)` | Runs a `failed` delivery again, with new attempts. Returns `false` when no failed delivery has the ID. |
| `replay(deliveryId)` | Runs the listener of a delivery again, as a new delivery of the same event, when it is `sent` or `failed`. The other listeners do not run. Returns the new delivery ID. It returns `undefined` for a `pending` delivery, which runs by itself. |
| `sweep()` | Runs the due deliveries and deletes old sent and failed ones. |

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
- A listener runs in the request or task that emitted the event, after the commit. Keep it short, or send a Queue job from it.
