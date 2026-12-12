---
title: Channels limits and errors
description: Adapter capability boundaries, delivery and firehose limits, and how CHANNEL and BLUESKY error codes work.
navigation.title: Limits and errors
navigation.order: 5.5
icon: i-lucide-circle-alert
---

Check Channel adapter limits, delivery rules, and error handling before sending or receiving messages in production.

## Limits

- **Per-adapter capabilities.** Not every adapter supports `send`, `pull`, `firehose`, `thread`, `update`, `delete`, or `react`. To check before the first operation, call `await channel.loadCapabilities()` on the client returned by `useChannel(name)`. The synchronous `channel.capabilities` can still show unloaded flags. See the [Platforms table](/docs/channels/hosts#capabilities).
- **Receive-only adapters.** `webhook()`, `stripe()`, `github()`, `gitlab()`, `forgejo()`, and `gmail()` only receive inbound events. Send email with `vite-hub/email` and write Forge comments or checks through Agent effects.
- **Threads in chat adapters.** Slack and Teams support `thread` in `send()`. If the adapter does not support sending or threading, `send()` returns `CHANNEL_OPERATION_UNSUPPORTED` without calling it.
- **Firehose cursor safety.** If an `onEvents` handler throws (`CHANNEL_FIREHOSE_HANDLER_FAILED`), the Channel does not advance the batch cursor so the next run replays that batch.
- **Gmail via Connections.** Channels cannot pause for approval prompts, so give the Agent actor `{ read: true, write: ["fetch"], approve: false }` on the Google Connection or calls fail with `CHANNEL_GMAIL_CONNECTION_FAILED`.

## Handle errors

Channel runtime operations return `[error, data]`. On failure, `error` carries `code`, `why`, `fix`, `docs` ([Channels diagnostics](/docs/channels/diagnostics)), and optional `cause`. Invalid `defineChannel()` definitions and missing build dependencies throw.

- If a chat adapter rejects the recipient or thread key, `send()` returns `CHANNEL_SEND_FAILED`. The adapter diagnostic is in `error.cause`, not `error.code`.
- `CHANNEL_RECEIVE_FAILED` means the app's inbound handler or enqueue operation failed. It does not mean the provider rejected the webhook.

```ts [server/utils/send-notice.ts] fragment
import { useChannel } from 'vite-hub/channels'

const [error, receipt] = await useChannel('support').send('Deploy complete.', {
  recipient: 'C0123456789',
})
if (error) {
  console.error(error.code, error.why, error.cause)
  throw error
}
console.log(receipt.id)
```

See [Channels diagnostics](/docs/channels/diagnostics) for every code and fix.
