---
title: Channels server API
description: Define a Channel, send messages through it from server code, and receive webhooks with signature checks, dedupe, and retry.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Define a Channel

A Channel is one connection to a platform, in `server/channels/<name>.ts`. The file name is the Channel name. A folder with an `index` module, such as `server/channels/teams/index.ts`, is one Channel named after the folder, and its other files are helpers.

```ts [server/channels/alerts.ts]
import { defineChannel } from 'vite-hub/channels'

export default defineChannel({
  adapter: {
    kind: 'telegram',
    async send(text: string, { chatId }: { chatId: string }) {
      const response = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
      })
      if (!response.ok) throw new Error(`Telegram answered ${response.status}`)
      const { result } = await response.json() as { result: { message_id: number } }
      return { id: String(result.message_id) }
    },
  },
})
```

| Option | Value |
| --- | --- |
| `adapter` | The connection, from `vite-hub/channels/adapters`. `stripe()` and `webhook()` receive webhooks. `slack()`, `teams()`, `discord()`, `telegram()`, `github()`, and `gmail()` from `vite-hub/channels/adapters` are chat, forge, and mail adapters. Your own adapter is an object with a `kind` and a `send(message, options)`. |
| `on` | Inbound targets by event name: a handler, or a trigger from `defineChannelTrigger()`. See [Receive webhooks](#receive-webhooks). |
| `instructions`, `capabilities`, `history` | Read by the Agent that lists the Channel in `defineAgent({ channels: ['name'] })`. |

## Send a message

`useChannel()` returns immediately. `send()` returns a `ChannelSendOutcome`: `[undefined, receipt]` on success or `[error, undefined]` on failure. The message is non-empty text, or an object that the adapter accepts, such as a card. Pass `interval` and `idempotencyKey` alongside the adapter's options. The receipt has the Channel name, a ViteHub delivery ID, and the optional provider message ID. Check the error before you use the receipt. See [Errors](#errors) for each code.

The optional provider `id` must be a string. Unreadable or non-string IDs are left out of the receipt and the delivery log.

Clients share one definition load per runtime registry. A failed load retries on the next send. A new registry clears the cache.

`useChannel(name)` first looks for `server/channels/<name>.ts`. When no file has the name, it uses the Channel that an Agent defines inline under that name, such as `defineAgent({ channels: { slack: slack() } })`. Two Agents cannot define the same inline name. If neither exists, `send()` returns `CHANNEL_DEFINITION_FAILED`. The Agent plugin writes the inline names to `.vitehub/types/agents.d.ts`, so `useChannel('slack')` type checks with the Chat SDK send options.

```ts [server/api/build-finished.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useChannel } from 'vite-hub/channels/server'

export default defineEventHandler(async () => {
  const [error, receipt] = await useChannel('alerts').send('Build finished.', { chatId: '@build_room' })
  if (error) throw error
  return receipt
})
```

The handler returns a result like this:

```json
{
  "channel": "alerts",
  "deliveryId": "e4875238-2922-4787-9f7f-b13e2e7839be",
  "id": "1730000000000"
}
```

When Channels calls the adapter, it tries to write `outbound.started` and either `outbound.completed` or `outbound.failed` JSON events under the `vitehub.channel.send` scope. Input checks and definition loading return before logging starts. Logging is best effort, and a logging failure does not change the result. In development (`NODE_ENV=development`, as in `vite dev` and `nuxt dev`), Channels prints one readable line for each finished attempt instead, such as `[channels] release: sent with slack, message 123 (delivery …)`.

The events include `deliveryId`, the Channel, the adapter `kind`, and, when available, the provider message ID or the error message. ViteHub leaves out the message text and the options. Failed events include up to 2,000 characters of the thrown error message, so adapters must remove credentials and message content from provider errors before they throw.

Channels passes the original options object to the adapter. It keeps object identity, methods, and private state.

### Send once with idempotencyKey

Every Channel accepts `idempotencyKey` next to the options of its adapter. For a Channels-managed key, the first send calls the adapter. A repeat through the same Channel skips the adapter and returns the stored receipt with the original `deliveryId`.

```ts [server/api/invoices/[id]/paid.post.ts]
import { defineEventHandler, getRouterParam } from 'vite-hub/server'
import { useChannel } from 'vite-hub/channels/server'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const [error, receipt] = await useChannel('alerts').send(`Invoice ${id} is paid.`, { chatId: '@billing', idempotencyKey: `invoice-paid:${id}` })
  if (error) throw error
  return receipt
})
```

For Channels-managed keys:

- A completed key answers repeats for one year. To send again later, put the time in the key, such as `` `daily-report:${day}` ``.
- A send that fails frees the key, so a retry with the same key calls the adapter again.
- A repeat while the first send holds its claim returns `CHANNEL_SEND_IN_PROGRESS`. A Database claim expires after five minutes, even if the send is still running.
- With a Database in `vitehub()`, the keys live in its table `vitehub_idempotency_keys` under the `channel:` prefix, and every server of the app shares them. Channels requests the implicit default Database when the app has no Database Definition. Without a Database, the keys live in the memory of the process. When the app has more than one Database, name one `default`.
- The first send returns the original receipt. A replay includes the Channel name, delivery ID, provider ID if present, and a JSON copy of `raw` if serializable.

Adapters with `handlesIdempotencyKey: true` do not use Channels replay or retention. Channels calls the adapter and assigns a new `deliveryId` even when the adapter returns a stored provider receipt. The chat adapters (`slack()`, `teams()`, `discord()`, `telegram()`) keep their own keys per recipient or thread and use KV for keyed sends. See [Send through a chat adapter](#send-through-a-chat-adapter).

### Space sends with interval

Use `interval: '15m'` to allow one new send through a Channel every 15 minutes. A blocked send returns `CHANNEL_SEND_PACED` without posting. `error.retryAfter` gives the remaining time in seconds, rounded up.

```ts fragment
const [error, receipt] = await useChannel('alerts').send('Report ready.', { interval: '15m' })
if (error?.code === 'CHANNEL_SEND_PACED') {
  return job.retry({ delay: Math.min(error.retryAfter, 3600) })
}
if (error) throw error
return receipt
```

Queue caps each retry delay at one hour. For a longer interval, set the Queue retry limit high enough to wait in several steps and still make the send.

- The lease starts when a new send goes through and is released on failure. Sends without `interval` do not use the lease.
- The app Database shares the lease `channel:<name>:interval` across servers in `vitehub_leases`. Without a Database, the lease lives in process memory.
- Channels-managed receipt replays do not take a new lease. The built-in chat adapters also check for a stored receipt before taking the lease.

## Receive webhooks

A Channel with `webhook()` or `stripe()` receives webhooks at `/_vitehub/channels/<name>`, and at `path` when you set it. ViteHub checks the signature, stores the delivery, drops a delivery whose ID it already has, and runs the target of the event. Without `@vite-hub/agent`, Channels serves the route: it checks the signature through Webhooks and gives the event to `useChannel(name).receive()`, which keeps the delivery ID in the Database and retries a handler that throws on the `vitehub-channels` Queue. A bad signature answers 401 with [`CHANNEL_WEBHOOK_UNVERIFIED`](/docs/channels/diagnostics/channel_webhook_unverified), and a delivery that the provider should send again answers 503. With `@vite-hub/agent`, the Agent webhook route serves the Channel and adds triggers and Agent State. Custom routes call `handleChannelWebhook(name, request)` from `vite-hub/channels/server`.

```ts [server/queues/fulfil.ts]
import type { StripeEvent } from 'vite-hub/channels/adapters'
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<StripeEvent>({
  run: async ({ payload }) => {
    console.log('fulfil', payload.data.object.id)
  },
})
```

```ts [server/channels/stripe.ts] fragment
import { defineChannel } from 'vite-hub/channels'
import { stripe } from 'vite-hub/channels/adapters'
import { useQueue } from 'vite-hub/queue'

export default defineChannel({
  adapter: stripe(),
  on: {
    'checkout.session.completed': event => useQueue('fulfil').send(event.data),
  },
})
```

A handler gets the event, `{ name, id, data }`, where `data` is the parsed body, and `{ channel }`. With a queue-capable Agent State, such as the default SQLite State on Node, the webhook answers when the delivery is stored, and the handler runs from the webhook queue. A handler that throws or returns a failed `Result` runs again, also after a restart. Deliveries of one event run one at a time. Without a queue-capable State, the handler runs before the webhook answers, and a failure answers 500 so that the provider retries.

An event without a target answers 200 with `{ accepted: false, reason }`, so the provider does not retry it.

| `webhook()` option | Value |
| --- | --- |
| `signature` | `'bearer'`, `'token'`, `'github'`, `'stripe'`, `{ type: 'hmac-sha256', prefix, encoding, secretEncoding }`, `{ type: 'stripe', tolerance }`, or `{ verify }`. The names are the ones of [Webhooks](/docs/webhooks). Required with `secret`. |
| `secret` | The name of the server variable that holds the secret, such as `'PREFECT_WEBHOOK_SECRET'`, or a function that returns the secret, such as `() => useServerEnv().prefect.webhookSecret`. A string that is not a variable name fails when the Channel loads. Required with `signature`. `secret: false` without `signature` accepts requests that anyone can send. |
| `header` | The header with the signature. `bearer` reads `authorization`, `github` reads `x-hub-signature-256`, and `stripe` reads `stripe-signature`. `token` has no default, so set it. |
| `event` | `(payload, request) => name`. The name selects the `on` target. Defaults to `'webhook'`. |
| `id` | `(payload, request) => id`. The delivery ID that drops repeats. Defaults to the SHA-256 of the body. |
| `path`, `aliases` | More routes. String literals, because ViteHub reads them without running the module. |
| `kind` | The provider name in logs and the Console. Defaults to `'webhook'`. |
| `stateScope`, `durableState`, `ackTimeout` | Delivery State options. `ackTimeout` is a duration, such as `"10s"`, or `false`. They need `@vite-hub/agent`. Without it, the build rejects options it can read from source with `CHANNELS_WEBHOOK_NEEDS_AGENT`. If the options are only available at runtime, the standalone host answers 500 with the same code. See [Triggers](/docs/agents/triggers). |

`stripe({ secret, path, tolerance, stateScope })` is `webhook()` with the `stripe` signature, the event type as the event name, and the event ID as the delivery ID. `secret` defaults to `'STRIPE_WEBHOOK_SECRET'`, and `tolerance`, the maximum age of the signed timestamp, to `'5m'`. `stateScope` needs `@vite-hub/agent`.

### Choose the delivery rules with a trigger

A trigger that selects no task runs the Agent that lists the Channel. Use `defineChannelTrigger()` from `vite-hub/channels` when you choose the delivery ID, `serialize`, `debounce`, a task, or an Agent for each delivery, or when you read a provider's change log with `context.pull()` and keep state with `channelState.transaction()`. See [Triggers](/docs/agents/triggers).

```ts [server/channels/prefect.ts]
import { defineChannelTrigger } from 'vite-hub/channels'
import { defineChannel } from 'vite-hub/channels'
import { webhook } from 'vite-hub/channels/adapters'

export default defineChannel({
  adapter: webhook({ kind: 'prefect', signature: 'bearer', secret: 'PREFECT_WEBHOOK_SECRET' }),
  on: {
    webhook: defineChannelTrigger({
      tasks: {
        triage: {
          // The task runs from the stored input, so `invoke` stays fast.
          // A task can also set `agent` to start an Agent instead.
          run: (_context, { input }) => console.log('triage', input.data),
        },
      },
      invoke: (_context, input: { payload: { flow_run_id: string } }) => ({
        task: 'triage',
        // One delivery per flow run, one triage at a time.
        webhook: { deliveryId: `prefect:${input.payload.flow_run_id}`, serialize: 'prefect' },
        input: { data: input.payload },
      }),
    }),
  },
})
```

```ts [server/agents/prefect.ts]
import { defineAgent } from 'vite-hub/agent'

export default defineAgent({
  channels: ['prefect'],
  driver: { model: 'openai/gpt-5.1-mini' },
})
```

Next to `on` handlers, a trigger must set `webhooks: []`, because the handlers receive the webhook. It then runs through `context.dispatch()` and `context.pull()`.

## Start a trigger from code

`sendChannelTrigger(channel, trigger, input)` starts a trigger or an `on` handler of a Channel from server code, such as a Schedule that reconciles a webhook that a provider lost. The trigger's `invoke` gets `input` as it gets a verified webhook body, and ViteHub admits the result to the webhook queue with the same delivery ID, `serialize`, `debounce`, and Channel State rules. A delivery ID that the queue already has is a duplicate, so the reconcile and the real webhook run the work once.

```ts [server/schedules/payments-reconcile.ts]
import { sendChannelTrigger } from 'vite-hub/channels'
import { defineSchedule } from 'vite-hub/schedule'

export default defineSchedule({
  cron: '0 * * * *',
  async run() {
    const event = { id: 'evt_missed', object: 'event', type: 'checkout.session.completed', created: 0, livemode: false, pending_webhooks: 0, data: { object: { id: 'cs_missed' } } }
    const [error, receipt] = await sendChannelTrigger('stripe', 'checkout.session.completed', event)
    if (error) throw error
    console.log(receipt.queued ? 'queued' : 'already queued', receipt.deliveryId)
  },
})
```

`sendChannelTrigger()` returns `[undefined, { deliveryId, queued }]` or `[error, undefined]` with `CHANNEL_TRIGGER_FAILED`. `queued` is `false` when the queue already had the delivery or the trigger answered without one, such as `ignored()`. The trigger's `context.dispatch()`, `context.pull()`, and `channelState.transaction()` work as on the webhook route. It needs the persistent server that hosts the Channel, with SQLite or libSQL Agent State, like `enqueueChannelTask()`.

## Receive events from server code

`useChannel(name).receive(event)` gives a Channel one inbound event from server code, such as a Daemon that reads a firehose or a Schedule that pulls notifications. The Channel runs the `on` handler of the event once per event ID, also across servers, and retries it when it throws.

The adapter's `receive(raw)` reads the raw platform event into `{ name, id, data }`, or returns `undefined` to skip it. An adapter without `receive()` takes `{ name, id, data }` as is.

Use plain JSON values for `data` with or without a Queue. For example, use an ISO string instead of a `Date`. Values that JSON loses or changes, such as `undefined` fields, sparse arrays, or non-finite numbers, return `CHANNEL_INVALID_RECEIVE` before the event ID is claimed.

```ts [server/queues/reply.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ uri: string }>({
  run: async ({ payload }) => {
    console.log('reply to', payload.uri)
  },
})
```

```ts [server/channels/custom-feed.ts]
import { defineChannel } from 'vite-hub/channels'
import { useQueue } from 'vite-hub/queue'

interface Post { uri: string, text: string }

export default defineChannel({
  adapter: {
    kind: 'custom-feed',
    receive: (post: Post) => post.text.includes('@bot') ? { name: 'mention', id: post.uri, data: post } : undefined,
  },
  on: {
    mention: event => useQueue('reply').send({ uri: event.data.uri }),
  },
})
```

```ts [server/schedules/custom-feed.ts] fragment
import { useChannel } from 'vite-hub/channels/server'
import { defineSchedule } from 'vite-hub/schedule'

export default defineSchedule({
  cron: '*/5 * * * *',
  async run() {
    for (const post of await listMentions()) {
      const [error, received] = await useChannel('custom-feed').receive(post)
      if (error) throw error
      console.log(received.status, received.id)
    }
  },
})
```

`receive()` never throws. It returns a tuple, like `send()`: `[undefined, { channel, id, name, status }]` or `[error, undefined]`. Check `error` first, as in the Schedule above. After the check, `received` is set. `id` and `name` are not set when the adapter skipped the event. `error.code` is `CHANNEL_INVALID_RECEIVE`, `CHANNEL_RECEIVE_FAILED`, `CHANNEL_RECEIVE_IN_PROGRESS`, `CHANNEL_DEFINITION_FAILED`, or `CHANNEL_STORE_FAILED`. `status` is:

- `queued`: the `vitehub-channels` Queue runs the handler. A handler that throws or returns a failed `Result` runs again with the Queue retries. `vitehub()` adds this Queue when the app has Queue enabled and discovers a Channel.
- `handled`: the app has no Queue, so the handler ran in the call. A handler that throws returns `CHANNEL_RECEIVE_FAILED` and frees the event ID, so the next `receive()` of the event runs it again.
- `duplicate`: an earlier `receive()` took the same event ID. The handler does not run.
- `ignored`: the adapter skipped the event, or no `on` handler takes its name.

The event IDs live with the send keys: in `vitehub_idempotency_keys` of the app Database for one year, or in process memory without a Database. The webhook route has its own delivery IDs, so a webhook and a `receive()` of the same event both run the handler. Use one of them for each event.

## Post to Bluesky and read mentions

`bluesky()` is the adapter for a Connection with the `bluesky()` provider from `@vite-hub/connections/bluesky`. The Connection signs in with an app password and refreshes the session. The adapter builds the post record, so you do not install `@atproto/api`. Install `@vite-hub/connections` next to `@vite-hub/channels`.

```ts [server/channels/bluesky.ts]
import { bluesky } from 'vite-hub/channels/adapters'
import { defineChannel } from 'vite-hub/channels'
import { useQueue } from 'vite-hub/queue'

export default defineChannel({
  adapter: bluesky({ connection: 'bluesky', replyTo: { dids: ['did:plc:owner'] } }),
  on: { mention: event => useQueue('reply').send(event.data) },
})
```

`send()` takes text, or `{ text, card, images, labels, reply }`. It returns the post URI as the receipt `id`.

| Field | Value |
| --- | --- |
| `text` | At most 300 graphemes and 3,000 UTF-8 bytes. A link that starts with `https://` becomes a link facet, and `@handle.domain` becomes a mention facet with the DID that the PDS resolves. A handle that does not resolve stays plain text. Tags and links without a scheme are plain text. |
| `card` | A link card: `{ uri, title, description?, thumb? }`. `thumb` is a `Blob` of at most 1 MB that the adapter uploads. |
| `images` | Up to 4 `{ data, alt, aspectRatio? }`. Each `data` is a `Blob` of at most 1 MB, and each image needs `alt` text. Use `card` or `images`, not both. |
| `labels` | Self labels: `porn`, `sexual`, `nudity`, or `graphic-media`. |
| `reply` | `{ root, parent }`, each `{ uri, cid }`. A `mention` event has the pair in `event.data.reply`. |

```ts [server/queues/reply.ts] fragment
const [error] = await useChannel('bluesky').send({
  text: 'Scan result: https://vitehub.dev/report',
  card: { uri: 'https://vitehub.dev/report', title: 'Report', thumb: await fetchThumb() },
  reply: event.data.reply,
})
```

Anyone can mention a public account. Set `replyTo: { dids }` and the adapter refuses a reply whose parent post is from another DID. `send()` then returns `CHANNEL_SEND_FAILED` with `error.cause.code` set to `BLUESKY_REPLY_NOT_ALLOWED`, before it calls the PDS. `dids` is a list or a function that reads it. An empty list refuses every reply. Without `replyTo`, replies go to anyone.

`receive(raw)` reads a Jetstream post event, a Firehose `create` event, or an item of `listNotifications` into a `mention` event. The event ID is the post URI, so one post from the Daemon and from a Schedule runs the handler once. A Jetstream or Firehose event is a mention only when its post has a mention facet with the DID of the Connection account. Other collections, deletes, posts of the account itself, and notifications with another reason are `ignored`. `event.data.links` has the URIs of the link facets, then the `http://` and `https://` links in the text that no link facet covers, each once.

A post without a mention facet is skipped before the adapter reads the Connection, so a Daemon can give it every firehose post. While the Connection has no account, firehose mentions are `ignored` too, and the adapter warns once with the fix: `vitehub connections set-key <name>`. After you set the key, the adapter can still ignore firehose mentions for up to 30 seconds. It does not replay the events it ignored.

```ts [server/daemons/firehose.ts] fragment
await useChannel('bluesky').receive(event)
```

`pull()` reads `listNotifications` for the reason `mention` and gives each item to `receive()`, oldest first. The Channel keeps the cursor, so a Schedule calls `pull()` and writes no cursor code. With the built-in Database integration, the cursor lives in the app Database and survives restarts and deploys. Otherwise, it lives in memory. The first pull has no cursor: it reads nothing and starts at now. Later pulls use a five-minute overlap to catch late mentions, but never read before that start time. Channel dedupe skips posts it already received. Mentions older than this overlap are not guaranteed to be found.

After a long stop, `pull()` reads at most `maxReplay` back, `"1h"` by default, such as `bluesky({ connection: 'bluesky', maxReplay: '6h' })`. Mentions older than that are skipped.

The Channel moves the cursor only after every event of the pull went through `receive()`. If a handler fails, the next pull reads the same events again. A `cursor` option overrides the kept cursor for one call and the Channel does not keep it. Pass a cursor returned by `pull()` unchanged, or pass an ISO timestamp to set a manual checkpoint. An invalid cursor returns `CHANNEL_PULL_FAILED` with cause `BLUESKY_PULL_CURSOR_INVALID`. One pull reads at most 10 pages of `limit` notifications (up to 100 per page). When the backlog is longer, the cursor keeps the next page. After a continued scan drains the backlog, the next pull starts at the newest notifications and scans under the old overlap again to pick up late mentions before advancing the checkpoint. Events are oldest first within each pull, not across pulls.

```ts [server/schedules/mentions.ts] fragment
const [error] = await useChannel('bluesky').pull()
if (error) throw error
```

The Connection actor needs `read` and `write` access to `bsky.notification.listNotifications`, `atproto.repo.createRecord`, `atproto.repo.uploadBlob`, and `atproto.identity.resolveHandle`. Pass `actor` to `bluesky()` for a Schedule or Queue actor.

### Read the Bluesky firehose in a Daemon

`firehose()` reads the live [Jetstream](https://github.com/bluesky-social/jetstream) stream of the record collections that you name, and gives the events to `onEvents` in batches. Run it in a Daemon and pass the Daemon's `signal`:

```ts [server/daemons/posts.ts] fragment
import { defineDaemon } from 'vite-hub/daemon'
import { useChannel } from 'vite-hub/channels'

export default defineDaemon({
  run: async ({ signal }) => {
    const [error] = await useChannel('bluesky').firehose({
      collections: ['app.bsky.feed.post'],
      onEvents: async (events) => {
        await savePosts(events)
      },
      signal,
    })
    if (error) throw error
  },
})
```

Each event is a Jetstream commit: `{ did, time_us, kind: 'commit', commit: { operation, collection, rkey, cid, record } }`. Pass one to `receive()` to run the `mention` handler for posts that mention the account.

- A batch has at most `batchSize` events (default `100`) and waits at most `batchWait` (default `"1s"`) for more.
- The Channel keeps the cursor of a batch only after `onEvents` resolves, in the same store as the `pull()` cursor. With the built-in Database integration, a restart or a deploy continues at that cursor.
- When the connection drops, `firehose()` reconnects from the kept cursor, with a backoff from 1 second up to 30 seconds. Events that a batch took do not come again. The cursor names the events of its Jetstream time that a batch took, so a commit that two batches split is not lost.
- When `onEvents` throws, `firehose()` returns `CHANNEL_FIREHOSE_HANDLER_FAILED` and keeps the cursor of the last batch that passed. Throw the error, and the Daemon restarts with backoff and reads the batch again.
- The first run keeps its start time as the cursor before it reads, so a first batch that fails comes again. After a long stop, it reads at most `maxReplay` back.
- When `signal` aborts, it returns `[undefined, { channel, cursor }]`. Events that no batch took yet come again on the next run.

`bluesky({ jetstream })` sets another Jetstream subscribe URL. The default is `wss://jetstream2.us-east.bsky.network/subscribe`. Jetstream is public, so `firehose()` does not use the Connection. It needs a server that keeps a WebSocket open: the Node and Docker Daemon, or the Vercel Daemon.

### Read the kept cursors

`vitehub channels cursors` shows the cursors that `firehose()` and `pull()` kept. It lists each Channel of `server/channels` with its driver, whether its adapter has `firehose()` and `pull()`, and the visible firehose and pull cursors. Pass a name to read one Channel.

```bash
pnpm vitehub channels cursors ticks
```

```txt
CHANNEL  DRIVER  FIREHOSE  PULL  FIREHOSE CURSOR  PULL CURSOR
ticks    ticker  yes       yes   2                page-7
```

- It reads the store that the Channel uses, so it needs no Agent. With the Database integration, `-` means no cursor was kept. Without a cursor store, `?` means this runtime has no cursor and cannot tell whether another runtime kept one. For example, Vite SSR and Nitro RPC can each have their own memory even at the same dev server URL. The operation includes `cursorScope` (`store` or `runtime`) so JSON consumers can make the same distinction.
- It shows the cursor, not the time when the Channel saved it. The store keeps no time.
- It does not list a Channel that an Agent defines inline. `channels status` and `channels deliveries` of the [Agent package](/docs/channels/conversations) cover those.
- The operation is `channels.cursors` with the optional input `name`. The Console and MCP run it too.

## Send through a chat adapter

The chat adapters in `vite-hub/channels/adapters` also send: `teams()`, `slack({ adapter })`, `discord()`, and `telegram()`. Each one resolves its Chat SDK adapter on the first send. Text is Markdown. An object goes to the Chat SDK adapter as is, so a card from `Card()` in `chat` shows as an Adaptive Card in Teams and as Block Kit in Slack. Use `{ raw }` for text without Markdown conversion. Enable KV when you use `thread` or `idempotencyKey`.

```ts [server/channels/teams.ts]
import { teams } from 'vite-hub/channels/adapters'
import { defineChannel } from 'vite-hub/channels'

export default defineChannel({ adapter: teams() })
```

| Adapter | Chat SDK adapter for sends | `thread` |
| --- | --- | --- |
| `teams()` | Built from `TEAMS_APP_ID`, `TEAMS_APP_PASSWORD`, `TEAMS_APP_TENANT_ID`, and the optional `TEAMS_API_URL`. Install `@chat-adapter/teams`. | Yes |
| `slack({ adapter })` | Required. Pass your adapter, such as `createSlackAdapter()` from `@chat-adapter/slack`. Without it, `slack()` only receives. | Yes |
| `discord()` | Built from `DISCORD_APPLICATION_ID` and `DISCORD_BOT_TOKEN`. `DISCORD_PUBLIC_KEY` is for interaction requests only; without it the Channel rejects them. Install `@chat-adapter/discord`. The build warns with `AGENT_CHANNEL_SEND_PREREQUISITES_MISSING` when the package or `@vite-hub/kv` is missing, and a send that fails for a missing package or store is not retried. | No |
| `telegram()` | Built from `TELEGRAM_BOT_TOKEN` and `TELEGRAM_API_BASE_URL`, or the `botToken` and `apiBaseUrl` options. | No |

Each adapter also accepts `{ adapter }` with your own Chat SDK adapter or a function that returns it. A send with `thread` on an adapter without thread support returns `CHANNEL_OPERATION_UNSUPPORTED`.

```ts fragment
const [error] = await useChannel('teams').send('**Build failed**', {
  recipient: teamsChannelThreadId,
  thread: { key: `build:${buildId}`, root: `Build ${buildId}` },
  idempotencyKey: `build:${buildId}:failed`,
})
if (error) throw error
```

| Option | Value |
| --- | --- |
| `recipient` | A Chat SDK thread ID, such as a channel or thread where the bot got a message, or `{ user: '<id>' }` for a direct message to that platform user. `user:<id>` is the same as `{ user: '<id>' }`. |
| `thread` | Optional. Sends with the same `key` reply under one root. ViteHub posts the root once, from `root` or the first message, and stores it in KV. The recipient must be a channel without a message ID. |
| `idempotencyKey` | Optional. A repeated key for the same recipient and thread reuses the stored provider receipt and posts nothing, even if the platform posted the message without returning its ID. The Channel response has a new `deliveryId`. |

Post from a Schedule to a Slack thread, and send a direct message by user ID, through the `slack()` Channel of an Agent:

```ts [server/schedules/daily-report.ts] fragment
import { useChannel } from 'vite-hub/channels/server'
import { defineSchedule } from 'vite-hub/schedule'

export default defineSchedule({
  cron: '0 8 * * *',
  async run({ scheduledAt }) {
    const slack = useChannel('slack')
    const day = scheduledAt.toISOString().slice(0, 10)
    const [threadError] = await slack.send(`Daily report for ${day} is ready.`, {
      recipient: 'slack:C0123:1700000000.000100',
      idempotencyKey: `daily-report:${day}`,
    })
    if (threadError) throw threadError
    const [dmError] = await slack.send('Your daily report is ready.', { recipient: { user: 'U0456' } })
    if (dmError) throw dmError
  },
})
```

The receipt has the message `id` and the `recipient` that holds it. If the platform posts a message without returning its ID, the receipt has no `id`.

Send a card with `fallbackText` for notifications and clients that cannot show it. The `ChatMessage` type from `vite-hub/channels/adapters` lists every form.

```ts fragment
import { Card, CardText } from 'chat'

const card = Card({ title: `Build ${buildId}`, children: [CardText(`Failed on ${branch}.`)] })
const [error] = await useChannel('teams').send({ card, fallbackText: `Build ${buildId} failed` }, { recipient: teamsChannelThreadId })
if (error) throw error
```

On Teams, `send()` also takes a raw Adaptive Card, `{ adaptiveCard, fallbackText }`, for card features that Chat SDK cards do not cover, such as `Badge`. The Teams adapter sends it as is. `TeamsChatMessage` from `vite-hub/channels/adapters` is the message type of a Teams Channel.

`useChannel(name).message(id, { recipient })` gives a handle on a message that the Channel sent. Pass the `id` and `recipient` from the send receipt. Each method returns `[error, data]`:

| Method | Does |
| --- | --- |
| `update(message)` | Edits the message. |
| `delete()` | Deletes the message. A message that the platform no longer has counts as deleted. |
| `react(emoji)` | Adds a reaction, such as `thumbs_up`. |

Use `update` to keep one message current, such as a status card:

```ts fragment
const teams = useChannel('teams')
const [sendError, sent] = await teams.send(`Build ${buildId}: running`, { recipient: teamsChannelThreadId })
if (sendError) throw sendError
if (!sent.id) throw new Error('Teams returned no message ID')
const [error] = await teams.message(sent.id, { recipient: sent.recipient }).update(`Build ${buildId}: ${status}`)
if (error) throw error
```

Teams and Slack do not notify users of edits. To notify, post the result as new and delete the temporary message:

```ts fragment
const teams = useChannel('teams')
const options = { recipient: teamsChannelThreadId, thread: { key: `ticket:${ticketId}`, root: `Ticket ${ticketId}` } }
const [draftingError, drafting] = await teams.send('Drafting a suggested reply...', options)
if (draftingError) throw draftingError
const [error] = await teams.send(suggestion, options)
if (error) throw error
if (drafting.id) await teams.message(drafting.id, { recipient: drafting.recipient }).delete()
```

Set `thread.root` on the first send so the temporary message is a reply, not the root. Use `await channel.loadCapabilities()` to check support before the first send. An operation that the adapter does not support returns `CHANNEL_OPERATION_UNSUPPORTED` with the reason in `error.data.reason`.

ViteHub stores roots and receipts in KV under the channel name, such as `teams:` or `slack:`, and keeps them until you remove them. Sends with the same key run one after another within one process. Two processes that send with the same new key at the same time can each post a root, so keep one sender per key or one replica.

## Answer chat mentions without an Agent

A chat Channel with an `on: { mention }` handler answers the messages to the bot with code. No model runs and no Agent Definition is needed. The `mention` handler runs for each message that mentions the bot, and for each direct message to it. The Channel serves its webhook route at `/_vitehub/channels/<name>` without an Agent, and in `vite dev` the Channel simulator sends to it.

This example sends each mention to a `scan` Queue:

```ts [server/queues/scan.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ thread: string, text: string }>({
  run: async ({ payload }) => {
    console.log('scan', payload.thread, payload.text)
  },
})
```

```ts [server/channels/discord.ts]
import { discord } from 'vite-hub/channels/adapters'
import { defineChannel } from 'vite-hub/channels'
import { useQueue } from 'vite-hub/queue'

export default defineChannel({
  adapter: discord(),
  on: {
    mention: event => useQueue('scan').send({ thread: event.data.thread, text: event.data.text }),
  },
})
```

`event.id` is the platform message ID, and `event.data` is a `ChatMention`:

| Field | Value |
| --- | --- |
| `thread` | The Chat SDK destination ID. Pass it as `recipient` to `useChannel(name).send()`. For a Discord Gateway mention in a guild text channel, this posts to the channel, not as a reply to the message. In an existing Discord thread or DM, it posts there. |
| `text` | The message text. |
| `id` | The platform message ID. |
| `direct` | `true` for a direct message to the bot. |
| `author` | `{ id, name, isBot }` of the sender. |

To type a handler in another file, import `ChatMention` from `vite-hub/channels/adapters` and `ChannelEvent` from `vite-hub/channels`. Use `ChannelEvent<ChatMention>` for the handler parameter.

For a discovered Channel, each mention goes through `useChannel(name).receive()`, which deduplicates messages by ID. With a Queue, the mention runs as a job on the `vitehub-channels` Queue, and a handler that throws or returns a failed `Result` runs again as a Queue retry. Without a Queue, the handler runs at once, and a failure frees the ID, so the next delivery can run it again if the provider and adapter deliver it to ViteHub. Keep the handler short and send slow work to a Queue. When an Agent lists the Channel, the `mention` handler answers the mentions instead of the Agent.

A Channel defined inline in an Agent runs its handler directly. If it fails, ViteHub records the failure and releases its claim, but does not retry the handler.

### Keep the Discord Gateway open

Discord sends messages to bots through its Gateway, a websocket that must stay open. When a `discord()` Channel has an `on.mention` handler, ViteHub turns on Daemons and adds the Daemon `discord-gateway/<channel>`. To receive messages, set `DISCORD_BOT_TOKEN`. To also send with the default `discord()` adapter, install `@chat-adapter/discord` and set `DISCORD_APPLICATION_ID` and `DISCORD_PUBLIC_KEY` as well.

The Daemon:

- identifies with the `GUILD_MESSAGES` and `DIRECT_MESSAGES` intents and sends heartbeats
- keeps the session ID and the last accepted sequence number in the Daemon state, so it can resume and replay missed messages; if the Channel rejects a handoff, the Daemon reconnects without advancing past that message
- connects again after a failure with a backoff of 1 s that doubles up to 60 s
- keeps one automatic connection per app because the Daemon Lease runs it on one server; only one Discord Channel can have an `on.mention` handler because they share the bot token
- sends each `MESSAGE_CREATE` that mentions the bot, or that is a direct message to it, to `useChannel(name).receive()`

A message that Discord sends again after a resume runs the handler once. Without `DISCORD_BOT_TOKEN`, the Daemon stays off: the server logs `[vitehub:daemon] discord-gateway/<channel> is off. Set DISCORD_BOT_TOKEN to turn on the Discord Channel "<channel>".` once, and `vitehub daemon get discord-gateway/<channel>` shows the reason in `disabled`. The Discord variables are optional Server Env, so a build, such as a Cloudflare build, needs no Discord secret, and `vitehub daemon list` shows the Daemon as `off`. Set the token and restart the server to turn it on. In a local `wrangler dev` preview, Wrangler loads only the local secrets in `secrets.required` when the list is not empty, and the Discord token is not in it. When another secret is required, run the preview with a local copy of the Wrangler config without `secrets.required`. See [Secrets in a local preview](/docs/frameworks-hosts/cloudflare#secrets-in-a-local-preview). A deployed Worker reads every secret that you set with `wrangler secret put`. An invalid token stops the Daemon with `AGENT_R0896`. The Daemon runs on the node, Cloudflare, and Vercel hosts. See [Daemon hosts](/docs/daemon/hosts). `vitehub daemon get discord-gateway/<channel>` shows its status, and `vitehub inspect definitions` shows why ViteHub added it.

To read message text, turn on the Message Content intent of the bot in the Discord Developer Portal. Without it, Discord sends an empty `content` for a guild message that does not mention the bot.

## Draw a chat page for a demo

`renderSimulatorPage()` from `vite-hub/channels/simulator` returns a full HTML page that looks like a direct message with a bot in Slack, Discord, Microsoft Teams, or Telegram. [Simulated Agent Channels](/docs/channels/agent-channels#try-channels-without-credentials) serve the same page. It needs no Vue and no Agent, so it also works for a demo on a landing page or in docs.

::example{name="ChatSimulatorExample" height=30 flush}
::

Pick a chat app above the page. In an iframe, the page shows only the chat, as here. Opened as its own page, it also shows the app's sidebars.

Install Channels and H3 2 for this standalone route. In a Nitro 3 app, import the H3 helpers from `nitro/h3` instead.

```bash
pnpm add @vite-hub/channels h3@^2.0.8
```

```ts [server/routes/demo/[platform].get.ts]
import { defineEventHandler, getRouterParam, HTTPError } from 'h3'
import { isSimulatorPlatform, renderSimulatorPage, simulatorPlatforms } from '@vite-hub/channels/simulator'

export default defineEventHandler((event) => {
  const platform = getRouterParam(event, 'platform') ?? ''
  if (!isSimulatorPlatform(platform)) throw new HTTPError({ status: 404 })
  const page = renderSimulatorPage({
    agent: 'Support Bot',
    platform,
    messages: [
      { role: 'user', text: 'My invoice shows the wrong address.' },
      { role: 'assistant', text: 'I updated it. The **new invoice** is in your inbox.' },
    ],
    links: simulatorPlatforms.map(name => ({ platform: name, href: `/demo/${name}`, current: name === platform })),
  })
  return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } })
})
```

| Option | Value |
| --- | --- |
| `agent` | The name of the bot. |
| `platform` | `"slack"`, `"discord"`, `"teams"`, or `"telegram"`. |
| `messages` | Optional. The messages that the page shows when it opens, each with `role`, `text`, and an optional `at` date. Bold, italic, links, code, lists, and quotes render as Markdown. |
| `route` | Optional. An AI SDK chat route. The page POSTs the whole conversation to it, the opening messages first, and streams the reply. Without it, the message box is off. |
| `links` | Optional. Links in the top bar, each with `platform`, `href`, an optional `name` shown in brackets, and `current` for this page. The bar shows with two or more links. |
| `theme` | Optional. `"dark"` or `"light"`. Without it, the page follows the system theme. Set it for an iframe on a site with its own theme switch, as here, because a browser gives the iframe the system theme. |
| `user` | Optional. The name of the person who chats. Defaults to `You`. |

The page uses no logo, font, or asset of the chat app and loads nothing from the network. A strip at the top says that it is an unofficial simulator. In an iframe, it hides the app chrome and posts `{ type: 'vitehub:channel-reply' }` to its parent when a reply ends.

## Errors

`send()`, `receive()`, `pull()`, `firehose()`, and the `message(id)` methods return these errors. Each one has `code`, `why`, `fix`, and `docs`. `error.cause` keeps the lower-level error. `JSON.stringify(error)` does not include `cause`, so an adapter error that contains private data does not leave the server.

### CHANNEL_DEFINITION_FAILED

No Channel Definition has this name, or its file failed to load. Add `server/channels/<name>.ts` with a default export from `defineChannel()`, and read `error.cause` for the load error. A later `send()` loads the definition again.

### CHANNEL_INVALID_SEND

The text is empty or the options are not an object. `error.why` names the problem. Pass non-empty text and an options object.

### CHANNEL_INVALID_RECEIVE

The adapter could not read the event, the event has no `name` or `id` or lacks JSON-safe `data`, or its `on` target is a trigger. `error.why` names the problem.

### CHANNEL_INVALID_MESSAGE

The message ID is empty, the options are not an object, or the new message or emoji is empty. `error.why` names the problem.

### CHANNEL_MESSAGE_FAILED

The adapter's `update()`, `delete()`, or `react()` threw. `error.cause` keeps the adapter error, and `error.why` names the method.

### CHANNEL_OPERATION_UNSUPPORTED

The adapter cannot do the operation, such as `send()` through `stripe()` or `pull()` through `slack()`. `error.data` has `driver`, `operation`, and `reason`. Use `loadCapabilities()` to read the flags without performing an operation:

```ts fragment
const channel = useChannel('teams')
const [error, flags] = await channel.loadCapabilities()
if (error) throw error
if (flags.send) {
  const [sendError] = await channel.send('Ready', { recipient: teamsChannelThreadId })
  if (sendError) throw sendError
}
```

`channel.capabilities` reports flags on the first read if the default export is an object literal or a direct `defineChannel()` call with an object literal, and its adapter is a direct call to `webhook()`, `stripe()`, or `bluesky()`. If the build cannot tell which adapter the Channel uses, each flag is `false` with a reason until the Channel loads. `channel.capabilitiesLoaded` is `false` while the flags are that placeholder. `loadCapabilities()` loads the Channel and returns the adapter's flags.

### CHANNEL_FIREHOSE_HANDLER_FAILED

The `onEvents` handler of `firehose()` threw. `error.cause` keeps the reason. The Channel did not keep the cursor of that batch, so the next `firehose()` reads it again. Throw the error from the Daemon to restart it with backoff.

### CHANNEL_PULL_FAILED

The adapter's `pull()` threw, for example because the PDS or the Connection failed. `error.cause` keeps the reason. Pull again. The Channel kept the last cursor. Events that `receive()` already took are `duplicate`.

### CHANNEL_RECEIVE_FAILED

The `on` handler threw or returned a failed `Result` in the call, or the Queue did not take the job. `error.cause` keeps the reason. The event ID is free again, so receive the event again to retry it.

### CHANNEL_RECEIVE_IN_PROGRESS

Another `receive()` of the same event ID is still running. Receive the event again later: the repeat then is a `duplicate`, or runs the event when the first `receive()` failed.

### CHANNEL_TRIGGER_FAILED

`sendChannelTrigger()` could not start the trigger. The Channel has no trigger or `on` handler with that name, no Agent webhook queue runs in this process, the State cannot queue, or the trigger threw. `error.cause` keeps the reason.

### CHANNEL_SEND_FAILED

The adapter threw, or it returned a value that is not an object. `error.cause` keeps the adapter error. If the adapter marks the error with `isRetryable: false`, the Channel keeps that flag for Queue drivers that honor it. Otherwise, the message can still have reached the recipient, so check before you send it again.

### CHANNEL_SEND_IN_PROGRESS

Another send with the same `idempotencyKey` is still running. Send again after it ends: the repeat then gets its receipt, or sends when the first send failed.

### CHANNEL_SEND_PACED

The Channel is in a send interval. Send again after `error.retryAfter` seconds. For Queue retries, cap each delay at 3600 seconds and allow enough attempts for the full wait.

### CHANNEL_STORE_FAILED

Channels could not read or claim the `idempotencyKey` or the event ID of `receive()`. The adapter and the handler did not run. `error.cause` keeps the store error.

### CHANNEL_RECEIPT_STORE_FAILED

The adapter reported success, but Channels could not save the receipt. Do not retry automatically. Read `error.cause` and check the delivery in the provider before you send again.
