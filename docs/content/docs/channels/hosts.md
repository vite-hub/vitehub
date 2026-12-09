---
title: Channels platforms
description: See which operations each Channel adapter supports, from send, pull, and firehose to thread, update, delete, and react.
navigation.title: Platforms
navigation.order: 6
icon: i-lucide-layout-grid
---

## Capabilities

This table lists what each adapter supports. `useChannel(name).capabilities` reports the same flags for the adapter of a running Channel. A call that needs a flag that is `false` returns `CHANNEL_OPERATION_UNSUPPORTED` with the reason, and the adapter is not called. A test checks the table against the adapters.

| Capability | Slack | Teams | Discord | Telegram | Bluesky | Webhook | Stripe |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `send` | Yes | Yes | Yes | Yes | Yes | No. The adapter only receives webhooks. | No. The adapter only receives webhooks. |
| `pull` | No. Slack pushes events to a webhook. | No. Teams pushes events to a webhook. | No. Discord pushes events to a webhook. | No. Telegram pushes events to a webhook. | Yes | No. The adapter only receives webhooks. | No. Read missed events with the Stripe events API. |
| `firehose` | No. Slack pushes events to a webhook. | No. Teams pushes events to a webhook. | No. Discord pushes events to a webhook. | No. Telegram pushes events to a webhook. | Yes | No. The adapter only receives webhooks. | No. Stripe pushes events to a webhook. |
| `thread` | Yes | Yes | No. Send to the thread ID that the bot received a message in. | No. Send to the chat ID that the bot received a message in. | No. Reply to a post with `send({ text, reply })`. | No. The adapter only receives webhooks. | No. The adapter only receives webhooks. |
| `update` | Yes | Yes | Yes | Yes | No. Bluesky posts cannot be edited. | No. The adapter only receives webhooks. | No. The adapter only receives webhooks. |
| `delete` | Yes | Yes | Yes | Yes | No. The `bluesky()` adapter does not delete posts yet. | No. The adapter only receives webhooks. | No. The adapter only receives webhooks. |
| `react` | Yes | Yes | Yes | Yes | No. Bluesky has likes, not reactions. | No. The adapter only receives webhooks. | No. The adapter only receives webhooks. |

`slack()` without a Chat SDK adapter only receives events, so all its flags are `false`. A custom adapter reports a flag as `true` when it has the method of the same name.

## Check a flag before you call

```ts fragment
const channel = useChannel('support')
const [error, flags] = await channel.loadCapabilities()
if (error) throw error
if (flags.update) {
  const [updateError] = await channel.message(sent.id, { recipient: sent.recipient }).update('Done')
  if (updateError) throw updateError
}
```

## Next

- [Read the server API](/docs/channels/server-api)
- [Build a Channel](/docs/channels/get-started)
