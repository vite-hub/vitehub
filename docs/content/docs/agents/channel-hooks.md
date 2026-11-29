---
title: Agent Channel hooks and dispatch
navigation.title: Hooks and dispatch
description: Act on the Agent Channel message in hooks, dry-run writes, dispatch and queue several Invocations from one webhook, pull change logs, and write Channel State in one step.
navigation.order: 40.6
navigation.group: Channels
icon: i-lucide-workflow
navigation.kind: Guides
---

Act on the triggering message, and start, queue, or order runs from one Agent Channel webhook.

## Act on the Channel message in hooks

Hooks let the Agent act on the message that started it, for example to label an email. The `agent:finish` and `agent:error` hooks get `event.message`, a handle for that message.

1. Declare the methods of the handle with `channelAdapter(kind, { message })`.
2. In the Trigger, return JSON `message` data that identifies the provider message.
3. Each method gets the Channel context first, with the Trigger data in `context.message`. A `message.data` Standard Schema validates it when you set one.

```ts [server/agents/labeller.ts] fragment
import { defineAgent } from 'vite-hub/agent'
import { channelAdapter } from 'vite-hub/channels/adapters'
import { defineChannelTrigger } from 'vite-hub/channels'
import * as v from 'valibot'
import { applyLabels, readEmail } from '../lib/mailbox'

// Inline, so TypeScript types `event.message` from the methods.
const mailbox = channelAdapter('mailbox', {
  message: {
    data: v.object({ id: v.string() }),
    methods: {
      label: (context, labels: string[]) => applyLabels(context.message.id, labels),
      subject: {
        read: true,
        handler: async context => (await readEmail(context.message.id)).subject,
      },
    },
  },
  messages: false,
  triggers: {
    received: defineChannelTrigger({
      input: v.object({ id: v.string(), subject: v.string() }),
      invoke(context, email) {
        return {
          input: { prompt: `Choose one label for: ${email.subject}` },
          message: { id: email.id },
          run: { channelId: context.trigger.channelId, origin: 'mailbox', runId: `mailbox:${email.id}` },
        }
      },
    }),
  },
})

export default defineAgent({
  channels: { mailbox },
  driver: { model: 'openai/gpt-5.1-mini' },
  hooks: {
    async 'agent:finish'(event) {
      if (event.message?.channel !== 'mailbox' || !event.text) return
      await event.message.label([event.text.trim()])
    },
  },
})
```

| `event.message` property | Value |
| --- | --- |
| `channel` | The Channel name in the `channels` map of the Agent. |
| `kind` | The Channel Kind, such as `'mailbox'` or `'telegram'`. |
| `data` | The `message` data of the Trigger, typed by `message.data`. |
| Methods | One async function for each method, without the context argument. |

- TypeScript infers the handle from `channels`. With several Channels, the handle is a union. Check `event.message.channel` to narrow it.
- Without a Channel, `event.message` is `undefined`.
- `channel`, `data`, and `kind` are reserved names.

Built-in Channels add what their adapter supports:

- `discord()`, `slack()`, `teams()`, and `telegram()` give `reply()` when an adapter is configured and messages are on.
- `github()` gives `reply()`, `reaction()`, and `status()` with a GitHub App.
- `event.reply()` still returns a reply. ViteHub delivers it after the hook, or the `reply` method of a custom Channel handles it.

### Dry run

A dry run runs an Agent on real messages and does not change them. Set `dryRun: true` in the Invocation input, from the `input` that a Trigger returns or in `runAgent()`.

- A method declared as a function is a write. A dry run skips writes and built-in delivery, including the automatic reply, records each call as a skipped delivery, and returns `undefined`.
- A method declared as `{ read: true, handler }` still runs.

The Console shows the call, such as `label(["Receipts"])`. This text is Invocation content. ViteHub keeps it only with `content: 'content'`, or when `metadataContent` lists `channel.effect.content`. The Console store does this.

## Start several Invocations from one webhook

One webhook can carry several messages. A trigger can answer it and call `context.dispatch(items, { trigger })`. This starts one Invocation for each item through a different trigger of the Channel.

Each item has an `input` and a `key`. It gets the [replay run ID](/docs/agents/channel-replay#how-replay-avoids-duplicate-runs), so ViteHub skips items that already ran.

```ts fragment
triggers: {
  push: defineChannelTrigger({
    async invoke(context, input: { messageIds: string[] }) {
      const messages = await readMessages(input.messageIds)
      context.waitUntil(context.dispatch(messages.map(message => ({ input: message, key: message.id })), { trigger: 'received' }))
      return new Response(null, { status: 204 })
    },
  }),
  received: defineChannelTrigger({ input: email, invoke: (context, message) => ({ input: { prompt: message.subject }, message: { id: message.id } }), webhooks: [] }),
},
```

Set `webhooks: []` on a dispatch-only trigger so the webhook route skips it.

On a webhook delivery, `context.channelState` is the State Adapter of the Channel. Store provider cursors under `context.channelState.keyPrefix`. Replayed deliveries get the same State.

A trigger that always needs State sets `durableState: true`.

- Its `invoke` gets `context.channelState` typed as present.
- An unbound State, for example outside the webhook route, throws `AGENT_R1005` before `invoke`.
- Pair it with `webhooks.durableState` on the Channel. The route then answers `503` when the State is not durable.

```ts fragment
triggers: {
  changed: defineChannelTrigger({
    durableState: true,
    async invoke(context, input: { cursor: string }) {
      await context.channelState.state.set(`${context.channelState.keyPrefix}cursor`, input.cursor)
      return new Response(null, { status: 204 })
    },
  }),
}
```

## Queue dispatched items

`context.dispatch(items, { trigger, queue: true })` queues each item as its own webhook delivery. It does not run the item now.

- The receiving trigger must answer with `webhook.deliveryId` and `webhook.serialize` or `webhook.concurrencyLimit`, so `debounce` and queue retries apply.
- ViteHub admits items in order. The first item that it cannot admit throws, and it does not admit the items after it.
- An item answered below 400 without a delivery, such as `ignored()`, is skipped as `handled`. An already-queued delivery ID is skipped as `duplicate`.
- When a queued item fails its last attempt, ViteHub runs the `failed` callback of the receiving trigger.

Queued dispatch needs the webhook route to run the calling trigger with a queue-capable State, such as SQLite or libSQL. `dryRun` and `queue` do not combine.

Providers can resend changes or send them out of order. Give an item `order: { key, version }`, and ViteHub skips it as `stale` before the trigger runs unless `version` beats the last one that the trigger admitted or answered for `key`.

- The version commits with the admission.
- If the trigger throws or answers 400 or above, the version does not change, so ViteHub admits a retry.

```ts fragment
await context.dispatch(changes.map(change => ({
  input: change,
  key: change.eventId,
  order: { key: change.recordId, version: change.sequence },
})), { queue: true, trigger: 'change' })
```

## Pull a provider's change log

Some providers send a short notification and keep changes in a cursor-read log. `context.pull({ key, initialCursor, fetch, trigger, signal? })` reads the log from the saved cursor:

1. It reads the cursor saved at `channelState.keyPrefix + key`. If there is none, it uses `initialCursor`.
2. It calls `fetch(cursor, signal)` to get a page `{ items, next, more, first? }`.
3. It admits each item in order through `trigger` with queued dispatch, so `order` applies.
4. It saves `next` only after it admits every item of the page. Then it fetches again while `more` is `true`.

`context.pull()` throws and keeps the cursor when:

- `first` is not the requested cursor, which shows a gap such as expired history.
- A number cursor moves back.
- `more` is `true` and the cursor does not change.

It checks `signal` before each fetch, item, and save. A failure or an abort keeps the cursor. The next pull fetches the page again and skips admitted items as `stale` or `duplicate`.

- A lock on the key allows one pull at a time.
- `items` can be an async iterable that loads each item just before admission.
- The cursor is a number or a string, with the same type as `initialCursor`.

```ts fragment
webhook: defineChannelTrigger({
  async invoke(context, notification: { webhookId: string }) {
    await context.pull({
      key: `cursor:${notification.webhookId}`,
      initialCursor: 1,
      trigger: 'change',
      async fetch(cursor, signal) {
        const page = await provider.payloads(notification.webhookId, { cursor, signal })
        return {
          items: page.changes.map(change => ({ input: change, key: change.eventId, order: { key: change.recordId, version: page.cursor } })),
          next: page.nextCursor,
          more: page.hasMore,
        }
      },
    })
    return ignored('pulled')
  },
}),
```

## Decide and write Channel State in one step

A trigger often reads a value, decides, and writes a new one, such as the last version of a record. A transaction stops two deliveries from doing this at once.

`context.channelState.transaction(key, run, { ttlMs?, waitMs? })` locks the key while `run` reads `value` and stages `set()` or `delete()`.

- `key` is relative to `channelState.keyPrefix`. The type argument gives the type of the value.
- A second delivery waits up to `waitMs`, 10 seconds by default, then throws so it retries.

```ts fragment
durableState: true,
invoke: (context, change: { id: string, version: number, text: string }) =>
  context.channelState.transaction<{ version: number }>(`record:${change.id}`, (record) => {
    if (record.value && record.value.version >= change.version) return ignored('stale_update')
    record.set({ version: change.version })
    return { input: { prompt: change.text }, webhook: { deliveryId: `${change.id}:${change.version}`, serialize: change.id } }
  }),
```

The staged write commits:

- with the queue admission of the returned Invocation, inside `invoke` on the webhook route or in a queued dispatch item
- at once, when the trigger answers below 400 without a queued delivery, such as `ignored()`, or when the delivery runs inline
- when `run` returns, in all other places

A throw, a `Response` of 400 or above, or a failed admission writes nothing and releases the lock, so the retry decides again. An expired lease fails the commit without a write. `ttlMs` sets the lease, 60 seconds by default. Run at most one transaction for each key in each trigger call.

| State | Commit |
| --- | --- |
| SQLite and libSQL | One transaction checks locks, queues, and writes. A crash before it keeps the old value and queues nothing. |
| A custom State with `commitWebhookState()` | Its own transaction, with the same contract. |
| Other States, such as Cloudflare Durable Objects | ViteHub extends the locks, queues the delivery, then writes the values. A crash between these steps keeps the delivery and loses the write. The retry decides again, and the delivery ID removes the duplicate. Without a webhook queue, only `ignored()` and inline deliveries commit. |

## Next steps

::card-group
:::card{title="Webhook routes" icon="i-lucide-webhook" to="/docs/agents/channel-webhooks"}
Paths, signatures, and early answers.
:::

:::card{title="Replay history" icon="i-lucide-history" to="/docs/agents/channel-replay"}
Run an Agent on past messages.
:::

:::card{title="Admission and delivery" icon="i-lucide-inbox" to="/docs/agents/channel-messages#control-admission-and-delivery"}
Control admission and replies.
:::
::
