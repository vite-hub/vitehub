---
title: Chat History and sessions
description: Choose which earlier chat messages an Agent sees, and how this differs from Memory.
navigation.order: 30
navigation.group: Define
icon: i-lucide-messages-square
navigation.kind: Guide
---

Chat History is the earlier messages one chat Invocation can see, in order. A
Chat Session marks where one conversation starts and ends. Use them so the
Agent can continue a conversation. Neither one is lasting Agent Memory.

By default, the Agent gets only the current message. Set `triggerHistory` on
the Chat Capability to send a limited window of earlier messages. A Channel
adapter's `threadHistory` only controls backfill and caching, not model input.

| Need | Use |
| --- | --- |
| Continue the visible thread | Thread-backed Chat History |
| Continue a conversation when the transport thread changes | A Chat Session |
| Keep knowledge or preferences across conversations | [Memory Capability](/docs/agents/capabilities/memory) |

## Enable thread history

Configure history on the Chat Capability:

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { chat } from 'vite-hub/agent/capabilities'

export default defineAgent({
  driver: {
    model: 'openai/gpt-5.1-mini',
    instructions: 'Answer support chat messages.',
  },
  capabilities: [
    chat({
      concurrency: 'queue',
      lockScope: 'thread',
      triggerHistory: {
        maxAgeMs: 30 * 60 * 1000,
        maxMessages: 20,
        source: 'thread',
      },
    }),
  ],
})
```

The window limits what the next Invocation gets. It does not delete stored
history.

- `maxMessages` includes the current message.
- `maxAgeMs` is optional. It drops messages older than this, counted from the
  current message. A message without a timestamp starts a new window.
- `maxImages` is optional. See
  [Send recent history photos](#send-recent-history-photos).

Thread scope fits Discord and Slack threads, Teams conversations, GitHub
comment threads, and support chats in your app.

Adapter-backed Channels load thread history themselves. A route that calls
`runAgentTrigger()` or `streamAgentTrigger()` must pass the thread's messages
in order, with the new message. `triggerHistory` only trims that array. It does
not load messages by `threadId` or session id. See
[Consume a Capability Trigger](/docs/agents/triggers#consume-a-capability-trigger).

## What the model reads

For adapter-backed Channels, ViteHub adds a header line before each user
message. It has the send time with UTC offset, the platform message number, and
a label per attachment:

```txt
[Tue 2026-10-13 18:06:29 +02:00 · msg 109313 · photo AQADxyz]
```

- Set `timeZone` in the Channel `messages` options to an IANA time zone, such
  as `'Europe/Stockholm'`. The default, and the fallback for an invalid value,
  is UTC.
- An attachment label is `photo`, `voice`, `video`, or `file`. Telegram adds
  the permanent file id. `(not shown)` marks an attachment not in the model
  input.
- Outside direct messages, the header also names the sender and the sender id.
- `edited` marks an edited message.

A reply becomes one line after the header:

```txt
↪ replying to your msg 109315 (Tue 18:07): "Should I log the nachos or the banana?"
```

`your` means a message from the Agent. The quote is at most 280 characters.
If the replied message is already in the window, the line shows
`(shown above)` instead. Assistant messages get no header or reply line. The
header is model input only. Message `filter` hooks get the message without it.

Models sometimes copy these lines at the start of their answer. ViteHub removes
them from the start of the answer before the user sees it: in streamed replies,
the reply ViteHub posts, and `event.text` in the `agent:finish` hook. A line
that only looks similar, or a header later in the answer, stays.

## Send recent history photos

History messages keep their text. Codex and Claude Code Drivers also get the
4 newest history photos again, because they read images. Other Drivers get no
history photos, because ViteHub cannot tell whether their model reads images.
Set `maxImages` to change the number, or `0` to send none:

```ts [server/utils/meal-chat.ts]
import { chat } from 'vite-hub/agent/capabilities'

export const mealChat = chat({
  timeZone: 'Europe/Stockholm',
  triggerHistory: {
    maxAgeMs: 30 * 60 * 1000,
    maxImages: 3,
    maxMessages: 20,
    source: 'thread',
  },
})
```

- Only images sent within `maxAgeMs` of the current message count.
- The current message and queued messages keep all their attachments.
- ViteHub downloads the photos again through the Channel adapter on each
  Invocation. The adapter must support `rehydrateAttachment()`, as Telegram
  does.
- A photo that fails to download, or does not fit in the remaining
  `driver.execution.attachments.maxBytes` budget, is left out. The Invocation
  continues.

Provider Drivers, such as Codex and Claude Code, attach these photos to the
turn that starts a new provider thread. A resumed provider thread already has
the earlier turns, so it gets only attachments from the current message and
any queued or coalesced messages. A Sandbox provider gets no history photos.

### Check which photos went to the provider

A Provider Driver, such as Codex or Claude Code, records one
`agent.input.attachments` observation on the Invocation once the provider
accepts the turn. It lists what ViteHub handed to the provider with that turn.
A provider can still drop an image it accepted, for example when Claude Code's
own input budget is full. The Console shows the record as one row, such as
`Sent 3 images (2.1 MB), skipped 1: byte-budget`. Open the row to see each
attachment. The AI SDK Driver does not record it.

| Attribute | Value |
| --- | --- |
| `input.attachments.sent` | Each attachment handed to the provider: `messageId`, `partId`, `name`, `mediaType`, `bytes`, and `origin` (`current` or `history`). |
| `input.attachments.skipped` | Each attachment left out, with the same fields and a `reason`. |
| `input.attachments.sentCount`, `sentBytes`, `skippedCount` | Totals. |

| Reason | Why the attachment was left out |
| --- | --- |
| `max-images` | More history images than `maxImages`. |
| `max-age` | Sent longer than `maxAgeMs` before the current message. |
| `not-image` | A history file that is not an image. |
| `byte-budget` | It does not fit in the remaining `driver.execution.attachments.maxBytes`. |
| `fetch-failed:<code>` | The download failed. `<code>` is the error code, HTTP status, or error name. |
| `no-data` | The part has no data and no `fetchData()`. |
| `sandbox` | A Sandbox provider cannot read history images. |
| `not-inline` | The provider takes only GIF, JPEG, PNG, and WebP images as image input. Codex gets the path of the saved file for other image types. |

## Add a session

Use a session when your product has a stable conversation id that does not
depend on the provider thread.

```ts [server/agents/support.ts]
import { chat } from 'vite-hub/agent/capabilities'

export const supportChat = chat({
  sessions: {
    idleTimeoutMs: 30 * 60 * 1000,
    metadataKey: 'sessionId',
    strategy: 'hybrid',
  },
  triggerHistory: {
    maxMessages: 20,
    source: 'thread',
  },
})
```

| `strategy` | A new session starts when |
| --- | --- |
| `'manual'` | A trusted host passes a new session id. `sessions: true` selects this strategy. |
| `'idle-timeout'` | The conversation is inactive for `idleTimeoutMs`. |
| `'hybrid'` | Either of the two happens. |

Without `strategy`, ViteHub uses `'idle-timeout'` when `idleTimeoutMs` is set,
else `'manual'`.

ViteHub reads each message's session id from its metadata at `metadataKey`.
The `chat.message` input can also pick a session:
`session: { action: 'switch', id }` switches to it, and
`session: { action: 'new' }` starts one with only the current message.

::warning
The authenticated route or Channel supplies the session id. Never accept one
from an untrusted request. It can expose another conversation's history.
::

## Partition transcripts

Match transcript keys to your product's boundaries. Use thread keys when each
platform thread stands alone. Add the Channel or tenant identity when ids can
repeat across providers.

The Chat Capability picks the window. The Agent State store owns durability,
order, retention, and deletion.

| Host output | Default Agent State |
| --- | --- |
| Cloudflare | The generated Durable Object binding, also for Channel handlers that generated Workflows call. An explicit state provider wins. A state configuration with only `url` keeps automatic libSQL selection. |
| Node build with a Postgres Database named `default` | Tables in that Database, which every server shares. `VITEHUB_AGENT_STATE_URL` at boot selects libSQL instead. A State `url` or non-`auto` driver overrides the default. Setting `dataDir` supplies a local SQLite file unless you set a State URL or choose a different storage backend. |
| Other Node build | Local SQLite at `.vitehub/data/agent-state.sqlite`, relative to the running server's working directory. It is a local file, so run one instance. `VITEHUB_AGENT_STATE_URL` at boot, a State `url`, or `dataDir` moves it. To share State between instances, use a Postgres Database named `default` or a remote libSQL URL. |
| Vercel, Netlify, and `agent.runtime: "deno"` output | None. Set a durable `VITEHUB_AGENT_STATE_URL` or an explicit Agent State provider URL before stateful traffic. A Vercel or Netlify build warns if State needs a URL and the variable is not visible to the build. This does not check the deployed function's environment. If the function also lacks the URL, State fails with `AGENT_R0893`. On Netlify, use the Functions scope for the target deploy context. |
| `vite dev` | Local SQLite at `.vitehub/data/agent-state.sqlite`. On Nitro's `miniflare` dev runner, which cannot open files, none: conversations stay in memory, and queued Channel tasks and triggers are off. |

SQLite, libSQL, and Postgres State also hold the webhook queue. Durable Object and
memory State have no webhook queue. With them, a Trigger result that sets
`serialize` or `concurrencyLimit` answers `503`, and Channel tasks and queued
triggers fail with `AGENT_CHANNEL_STATE_QUEUE_UNSUPPORTED`. To queue webhooks on
Cloudflare, set `agent.providers.state.url` to a remote libSQL database.

Cloudflare, Vercel, and Netlify production output reject `file:` URLs, because
their filesystems are temporary.

## Keep SQLite transcripts

Pass `transcripts: { retention: 'forever' }` to `createLibsqlAgentState()` from
`vite-hub/agent/state`. The adapter then clears transcript expiry during
startup cleanup, including rows that already expired, and ignores later
transcript TTLs. Other cached state keeps its normal expiry. ViteHub cannot
recover rows that it deleted before you enabled this option.

## Inspect the result

Send two messages in the same thread or session. Inspect the second
Invocation with the [CLI](/docs/cli). Its input has the earlier
messages in the window and the current message. Another thread or session
starts with no history.

## Next steps

Use [Workspace context](/docs/agents/workspace-context) for project files and [Channels](/docs/channels/agent-channels) for message delivery. [Build a chat app](/docs/agents/build-a-chat-app) shows browser chat state with streaming. [Invocation storage](/docs/agents/invocation-storage) keeps run records apart from model history.
