---
title: Channels
layout: landing
landingTemplate: v2
navigation.title: Overview
description: One connection to Slack, Teams, Stripe, or any HTTP sender, for messages in both directions.
navigation.order: 1
icon: i-lucide-send
---

::product-hero{install="vitehub add channels" headline="Receive webhooks and send chat messages." tagline="Define channels in `server/channels/` with `vite-hub/channels` and send replies with `useChannel()` from `vite-hub/channels/server`."}
  :landing-demo{name="channels"}
::

## How it works

::how-it-works
### [Receive each message once](/docs/channels/server-api#receive-webhooks)

The file name sets the webhook URL. Slack can send the same event twice.

```ts [server/channels/slack.ts] {2} fragment
export default defineChannel({
  adapter: slack({ adapter: createSlackAdapter() }),
})
```

| `POST /_vitehub/channels/slack` | Result |
| --- | --- |
| A new event | Stored, and the Agent starts |
| The same event again | `"duplicate": true`, and nothing runs |

### [Let an Agent answer](/docs/channels/agent-channels#add-a-channel)

The Agent lists the Channel by name. Its answer goes to the same thread.

```ts [server/agents/support.ts] {2} fragment
export default defineAgent({
  channels: ['slack'],
  driver: { model: 'openai/gpt-5.1-mini' },
})
```

> Looking at order 8812 now. I will reply in this thread.

### [Send from your code](/docs/channels/get-started#send-one-message)

Any route can send. The receipt holds the message id from the adapter.

```ts [server/api/build-finished.post.ts] {1} fragment
const [error, receipt] = await useChannel('alerts').send('Build finished.', { label: 'release' })
if (error) throw error
return receipt
```

```json
{ "channel": "alerts", "deliveryId": "...", "id": "log-release" }
```
::

## Use it when

| You need | Use |
| --- | --- |
| Stored inbound webhooks and two-way chat platforms | Channels |
| Outbound signed webhooks with debounce and retries | [Webhooks](/docs/webhooks) |
| Live updates pushed to many browser clients | [Realtime](/docs/realtime) |

## Hosts

::support-matrix{rows="channels"}
::

The matrix shows Agent routes. [Compare Channel adapters](/docs/channels/hosts).

## Limits

- Channels-managed `idempotencyKey` receipts replay for 1 year, and an in-flight Database claim expires after 5 minutes.
- `stripe()` checks signed timestamps with a 5-minute default tolerance.
- `useChannel().send()` never retries silently. Chat adapter `thread` and `idempotencyKey` require KV.

See [Channel errors](/docs/channels/server-api#errors).

## Next

- [Build a Channel](/docs/channels/get-started)
- [Read the server API](/docs/channels/server-api)
- [Compare platform adapters](/docs/channels/hosts)

::agent-only
A Channel is one connection to a platform, defined once in `server/channels/<name>.ts` with `defineChannel({ adapter, on })` from `vite-hub/channels`. Turn Channels on with `vitehub add channels`. Use it for both directions: inbound webhooks go to the `on` targets (a handler, a Queue or Workflow through a handler, or a `defineChannelTrigger()`), or to the Agent that lists the Channel in `defineAgent({ channels: ['name'] })`. Outbound messages go through `useChannel(name).send()` from `vite-hub/channels/server`. `sendChannelTrigger(name, trigger, input)` starts a trigger from code, such as a Schedule, with the same delivery rules as a webhook. Call it from the persistent server that hosts the Channel and runs the Agent webhook queue with SQLite or libSQL Agent State.

Import `defineChannel()` and `defineChannelTrigger()` from `vite-hub/channels`, and every adapter from `vite-hub/channels/adapters`: `stripe()` or `webhook({ signature, secret })` for HTTP senders, `bluesky({ connection })` for a Bluesky account, and `slack()`, `teams()`, `discord()`, `telegram()`, `github()`, or `gmail()` for chat, forge, and mail. An app with only outbound Channels, such as a custom `{ kind, send }` adapter, needs no `@vite-hub/agent`. Keep secrets in Server Env: a string `secret` is the name of the server variable, and signature names follow Webhooks. Never parse or verify a webhook by hand. To only check the signature in a plain route without Agents, use `verifyWebhook()` from `vite-hub/env`.

Prove one signed delivery reaching its target, one duplicate that does not run twice, and one outbound send with its receipt.
::
