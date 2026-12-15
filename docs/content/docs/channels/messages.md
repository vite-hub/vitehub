---
title: Admission and delivery
navigation.title: Admission and delivery
description: Choose which messages start an Agent Channel, who can steer a running Invocation, how replies return, and how to inspect delivery custody.
navigation.order: 11
icon: i-lucide-inbox
navigation.kind: Guide
---

Admission decides which messages start the Agent. Delivery decides how replies return. Set `messages` options on the Agent, or on one Channel as an override.

## Answer replies in subscribed threads

Built-in chat Channels answer in a shared channel only when mentioned. To also answer human messages in threads that the Agent follows, the subscribed threads, set `messages.replyToSubscribedThreads: true`:

```ts
import { teams } from 'vite-hub/channels/adapters'

teams({
  messages: {
    replyToSubscribedThreads: true,
  },
})
```

- A mention subscribes the conversation through the chat state of the Agent. A host that creates bot threads must subscribe them through the same store.
- Unmentioned messages in other threads, and messages from other bots, stay ignored. Direct messages and mentions work as before.
- Message filters get `deliveryKind: 'subscribed'`. All concurrency modes use the same admission rules.
- The provider must deliver the messages. A Teams app installation needs permission and consent to read channel messages.

## Ignore other bots

Built-in chat Channels ignore bot messages, also mentions and direct messages, so two bots cannot answer each other forever. The Chat SDK already skips the messages of the Agent itself. To accept other bots, set `messages.allowBots: true`:

```ts
import { teams } from 'vite-hub/channels/adapters'

teams({
  messages: {
    allowBots: true,
  },
})
```

ViteHub records an ignored bot message as a `rejected` delivery with the reason `bot-author`. It never reaches `messages.filter`.

### Why a message started no work

Each message that a chat Channel receives has a delivery record. `vitehub channels deliveries [agent] <channel>` and the Console Channels page list them. The webhook answer is `acknowledged`, because Chat handles the message after the answer. A message that starts no work ends `rejected` with a `reason`:

| Reason | Message |
| --- | --- |
| `not-addressed` | A group message that does not mention the Agent, in a thread that the Agent does not follow |
| `bot-author` | Another bot wrote it, and `messages.allowBots` is not set |
| `unauthorized` | `access({ chat })` refused its author |
| `no-chat-access` | The Agent [acts with the owner's authority](/docs/agents/capabilities/access#chat-admission) and has no `access({ chat })`, so the Channel refuses every author. The server logs `AGENT_CHANNELS_REFUSE_ALL_AUTHORS` once |
| `empty` | It has no text or attachment |
| `filtered` | `messages.filter` returned `false` |
| `edit-without-mention`, `edit-already-mentioned`, `edit-in-direct-message` | An edit that does not add the first mention |
| `unhandled` | Chat called no message handler, such as for an activity that is not a message |

A webhook request with a delivery ID that ViteHub already has starts no work either. Its record stays `received` with the reason `duplicate`.

## Steer with other participants

With `messages.concurrency: 'steer'`, a new message can redirect, or steer, the active Invocation. By default, only the invoker who started it can steer. Other people wait and start their own Invocation. To let others in the thread steer, set `messages.steerFromParticipants: true`:

```ts
import { teams } from 'vite-hub/channels/adapters'

teams({
  messages: {
    concurrency: 'steer',
    durable: false,
    steerFromParticipants: true,
  },
})
```

- The message must pass admission. Groups still need a mention, and `messages.filter` and `access()` apply.
- Only human authors in the same thread can steer, also when `lockScope` covers several threads.
- The Invocation keeps the identity and authority of the first invoker. The steering message is input only, and its header names its author.
- The Driver, the part that runs the Agent, adds the message to the active run as text: the header and reply lines, then the message. A reply line quotes the message that it answers.
- Drivers steer with text only. A message with an image, or with a file that stays an attachment, cannot steer. When ViteHub reads a text file into the message, it checks the file contents for commands along with the caption.
- A message that cannot steer runs as its own Invocation afterwards, as for one invoker. Its Channel delivery record shows one `steer.deferred` event with the `runId` of the active run and a `reason`, such as `attachments` for an image or file attachment, `not-invoker` when only the invoker can steer, or `input-command` for a command.
- A message that runs an [`inputCommands()`](/docs/agents/capabilities/input-commands) command never steers, even when the invoker sends it. Commands run when an Invocation starts, so the message runs as its own Invocation afterwards.
- Each attempt to submit input to the running Invocation adds an `agent.input.steer` observation with `input.steer.outcome`, which is `accepted`, `deferred`, or `failed`. It also has `input.steer.reason` when available, `channel.delivery.id`, and `input.steer.messageId`. The Console shows it as a step of the run.
- This applies to inline steering. With durable Workflow delivery, a message from another invoker still queues separately.

## Control admission and delivery

Direct conversations need no mention. Groups, channels, and shared chats need a mention on every message, unless `messages.replyToSubscribedThreads` lets a subscribed thread accept unmentioned human replies. Unmentioned messages from bots or from unsubscribed threads stay ignored. The same rules apply to queued messages and to steering.

`messages.filter` adds your own rules before an Invocation. When it returns `false`, the Agent never starts, so ViteHub posts no loading message and no fallback error. Accepted deliveries have the `deliveryKind` `'direct'`, `'mention'`, or `'subscribed'`. A `'subscribed'` delivery is an unmentioned human reply that `messages.replyToSubscribedThreads` accepted.

Set `messages.meta` to a Standard Schema to validate Channel metadata before Capabilities, hooks, or the Driver run. The schema can normalize values or add defaults, but its output must be an object. Set a stable `metaRevision` and change it with the schema. Durable Workflows then reuse the parsed metadata across processes and do not validate again.

```ts
import { defineAgent } from 'vite-hub/agent'
import * as v from 'valibot'

export default defineAgent({
  driver: { run: ({ context }) => context.get('channel')?.meta },
  messages: {
    meta: v.object({ audience: v.optional(v.picklist(['support', 'technical'])) }),
    metaRevision: '1',
  },
})
```

Commentary is hidden by default, and ViteHub never posts reasoning as a message. Set `messages.commentary: 'message'` only when the Driver emits explicit commentary phases for public progress.

Concurrency and delivery modes:

- Use `messages.delivery: 'manual'` when finish hooks send replies. A generated Workflow can carry it across a durable boundary when the Channel and host support it.
- An explicit `messages.timeout` limits inline execution and the typing indicator of the handoff, not the durable Workflow.
- `steer` queues overlapping messages and keeps the handoff.
- `serial`, `drop`, `queue`, and `reject` stay inline and cannot combine with required durable delivery.

When the adapter supports native replies, as Telegram does among the built-ins, a non-streamed reply quotes the starting message. The user then sees which photo or question it answers. Inline, finish hook, and durable Workflow delivery all do this. Streamed replies, retries after a restart, and adapters without native replies post a new thread message. History and custody record the reply like any other message.

`messages.loading` shows a progress message that ViteHub edits while the Agent works:

- `text` is required: a string, rotating strings, a callback, or `null`.
- `intervalMs` sets the minimum time between updates.
- `updates: 'commentary'` shows explicit commentary and the reasoning summaries of a provider Driver such as Codex, for example "Inspecting the config". Each part replaces the last, so the current step is visible. Text that a custom Driver marks as `phase: 'reasoning'` stays hidden.
- It selects manual delivery, so it excludes `messages.stream` and `messages.commentary`.
- `messages.final.delivery: 'new-message'` posts the answer separately, then removes the placeholder.

```ts fragment
messages: {
  loading: {
    text: ['Looking into it...', 'Still working...'],
    intervalMs: 1_500,
    updates: 'commentary',
  },
  final: { delivery: 'new-message' },
}
```

Some group messages need no answer. `messages.allowSilentReply: true` gives the Agent a `skip_reply` tool. When the Agent calls it with a short reason, the Invocation ends without the final reply and ViteHub removes the loading message. Errors still post, and sent messages stay. It needs `messages.loading` and excludes `delivery: 'manual'`, because ViteHub can skip only a held-back final reply.

```ts fragment
messages: {
  allowSilentReply: true,
  final: { delivery: 'placeholder' },
  loading: { text: 'Thinking...' },
}
```

ViteHub records the skip as a final reply effect with `channel.effect.skipped: "skip_reply: <reason>"`. `vitehub agent invocations export` lists it under `deliveries`.

## Inspect delivery custody

Delivery custody shows what happened to each incoming message, so you can find where one was lost. Every Agent Channel records a timeline before the Agent starts: the provider event id, separate from the ViteHub delivery id, then admission, Invocation, retry, outbound, completion, and failure events. Discord Gateway and Telegram polling listeners also emit lifecycle events, so you can tell a listener gap from an event that arrived.

::note
No ViteHub record can prove a provider event that never reached the process. Use provider audit logs and Gateway session history for that.
::

Timelines live in the State Adapter of the Channel:

- ViteHub keeps at least the 10,000 most recent admissions. Inspection merges concurrent or retried admissions of one timeline.
- Each delivery and its newest 256 events expire 30 days after the last update, or earlier when 10,000 newer admissions push the delivery out.
- The index trims at most once a minute, so it can briefly hold the extra admissions of that minute.
- Records hold identifiers, timestamps, attempts, provider reply ids, and size-limited error messages. They never hold message text, attachment data, webhook bodies, or connector options.
- Records are as durable as the Agent state provider. The default in-memory dev state stays in one process.

To read the records:

- Hooks and Drivers get the active record as `context.channelDelivery`.
- Trace Events repeat `channel.delivery.id`, `channel.delivery.provider`, and `channel.delivery.source.id`.
- JSON logs use the `vitehub.channel.delivery` and `vitehub.channel.listener` scopes.
- Host integrations read records with `handler.deliveries(request, webhookId, options)` on the webhook handler, through the scoped State Adapter of the Channel.

## Next steps

::card-group
:::card{title="Agent Channels" icon="i-lucide-radio" to="/docs/channels/agent-channels"}
Add a Channel and connect an adapter platform.
:::

:::card{title="Conversations" icon="i-lucide-scroll-text" to="/docs/channels/conversations"}
See, export, and keep Channel conversations.
:::

:::card{title="Hooks and dispatch" icon="i-lucide-workflow" to="/docs/channels/hooks"}
Act on the Channel message in hooks.
:::

:::card{title="Attachments and forms" icon="i-lucide-paperclip" to="/docs/channels/attachments-and-forms"}
Files, images, and forms.
:::
::
