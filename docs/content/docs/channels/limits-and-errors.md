---
title: Channels limits and errors
description: Adapter capability boundaries, delivery and firehose limits, and how CHANNEL and BLUESKY error codes work.
navigation.title: Limits and errors
navigation.order: 5.5
icon: i-lucide-circle-alert
---

Check Channel adapter limits, delivery rules, and error handling before sending or receiving messages in production.

## Limits

- **Per-adapter capabilities.** Not every adapter supports `send`, `pull`, `firehose`, `thread`, `update`, `delete`, or `react`. Calling an unsupported operation returns `CHANNEL_OPERATION_UNSUPPORTED` without invoking the adapter. Inspect `useChannel(name).capabilities` or check the [Platforms table](/docs/channels/hosts#capabilities).
- **Receive-only adapters.** `webhook()`, `stripe()`, `github()`, `gitlab()`, `forgejo()`, and `gmail()` only receive inbound events. Send email with `vite-hub/email` and write Forge comments or checks through Agent effects.
- **Threads in `send()`.** Only `slack()` and `teams()` support the `thread` option in `send()`; other adapters return `CHANNEL_CHAT_THREAD_UNSUPPORTED`.
- **Firehose cursor safety.** If an `onEvents` handler throws (`CHANNEL_FIREHOSE_HANDLER_FAILED`), the Channel does not advance the batch cursor so the next run replays that batch.
- **Gmail via Connections.** Channels cannot pause for approval prompts, so give the Agent actor `{ read: true, write: ["fetch"], approve: false }` on the Google Connection or calls fail with `CHANNEL_GMAIL_CONNECTION_FAILED`.

## Handle errors

Channel runtime operations return `[error, data]`. On failure, `error` carries `code`, `why`, `fix`, `docs` ([Channels diagnostics](/docs/channels/diagnostics)), and optional `cause`. Invalid `defineChannel()` definitions and missing build dependencies throw.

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

## Common codes

| Code | Cause |
| --- | --- |
| `CHANNEL_OPERATION_UNSUPPORTED` | Adapter lacks the requested capability (`send`, `pull`, `firehose`, `thread`, `update`, `delete`, `react`). |
| `CHANNEL_DEFINITION_FAILED` | Missing or broken `server/channels/<name>.ts` Definition. |
| `CHANNEL_CHAT_RECIPIENT_MISSING`, `CHANNEL_CHAT_RECIPIENT_INVALID` | Missing or malformed channel/thread recipient ID on Slack or Teams. |
| `CHANNEL_CHAT_THREAD_UNSUPPORTED`, `CHANNEL_CHAT_THREAD_KEY_MISSING` | Invalid or unsupported `thread` option in `send()`. |
| `CHANNEL_SEND_FAILED`, `CHANNEL_RECEIVE_FAILED`, `CHANNEL_PULL_FAILED` | Provider rejected an outbound send, inbound webhook, or pull request. |
| `CHANNEL_GMAIL_CREDENTIALS_MISSING`, `CHANNEL_GMAIL_CONNECTION_FAILED`, `CHANNEL_GMAIL_OAUTH_REFRESH_FAILED` | Missing Gmail OAuth variables, denied Connection access, or failed token refresh. |
| `CHANNEL_FORGE_SYNC_CREDENTIAL_MISSING`, `CHANNEL_FORGE_SYNC_PERMISSION_MISSING`, `CHANNEL_FORGE_SYNC_FAILED` | Missing Forge token/webhook secret or insufficient webhook permissions during `vitehub channels sync`. |
| `BLUESKY_NOT_CONNECTED`, `BLUESKY_POST_INVALID`, `BLUESKY_PULL_CURSOR_INVALID` | Disconnected Bluesky Connection, invalid post payload, or invalid pull cursor. |

See [Channels diagnostics](/docs/channels/diagnostics) for every code and fix.
