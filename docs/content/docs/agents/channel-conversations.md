---
title: Agent Channel conversations
navigation.title: Conversations
description: See, export, and keep Agent Channel conversations, control who reads transcripts, and choose the State that serves them.
navigation.order: 40.4
navigation.group: Channels
icon: i-lucide-scroll-text
navigation.kind: Guides
---

## See and export a conversation

A chat Channel keeps one conversation per provider thread, such as one Telegram chat. The Console **Channels** section, the `channels.*` operations, and the CLI show every message in order. Each message has its author, its attachments, and the Invocation that answered. Download a conversation as Markdown or as the `channels history` archive.

The conversation merges three sources, and no message appears twice:

| Source | What it holds | Limit |
| --- | --- | --- |
| Provider history and thread cache | Messages and attachments. Telegram has no history API, so ViteHub reads the adapter's thread cache. | The `threadHistory` window: 100 messages for seven days. |
| Transcripts | Every inbound and outbound message, in the Chat SDK transcript store. See [Keep transcripts](#keep-transcripts). | `transcripts.maxPerUser` and `retention`. At most 500 entries per person, then the result is marked `truncated`. |
| Invocations | The starting message and later replies carry its `invocationId`. With `invocations: { content: 'content' }`, it also adds a prompt or reply that no other source still has. | The journal's retention. |

- Entries with the same platform message id are one message.
- An entry without an id matches a message with the same role and text within one minute, at most once per message.
- An edit repeats the id, and the last entry wins.
- A message that the provider reports as deleted is dropped with its transcript copies.
- At equal times, the person sorts before the Agent. A reply never sorts before its starting message.
- Overlapping Invocations can record identical replies. ViteHub keeps each delivered message, with `invocationId` unset when the records cannot tell the sender, and makes no copy from the records.

## Keep transcripts

A transcript keeps messages after the provider forgets them. With durable Agent State, such as libSQL or a Cloudflare Durable Object, every chat message in and out goes to the transcript store. Your State then holds conversation text for each author.

Set `transcripts: false` on a Channel, or `messages: { transcripts: false }` for all Channels, to keep none. Pass a config to set limits:

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { telegram } from 'vite-hub/channels/adapters'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  channels: {
    support: telegram({ messages: { transcripts: { maxPerUser: 500, retention: '90d' } } }),
    private: telegram({ messages: { transcripts: false } }),
  },
})
```

`channels.list` reports `durable-transcripts` for a Channel with transcripts in durable State. Any other Channel reports `provider-window`. For those, the Console and the Markdown export warn that older messages can be missing, because Telegram keeps only 100 messages for seven days.

To delete a person's transcripts, call `history.user.delete()` from Chat SDK.

## Who can read a conversation

Conversations are private. Every surface answers `AGENT_CHANNELS_THREAD_UNKNOWN` with status 404 for a thread with no Invocation of this Channel and no transcript. The check runs before ViteHub asks the provider, so nobody can use the bot token to read another chat.

- A group thread with a transcript but no Invocation is not found.
- ViteHub keeps the evidence of admitted Invocations in State, so group transcripts stay readable without the journal.
- Rejected messages do not make a group known.

On the Console, the CLI, and the [ViteHub MCP](/docs/console/mcp), anyone allowed into the `channels` section reads every thread. `console.authorize` decides who that is.

An Agent that uses `operations()` reads nothing until the Capability sets `conversations`:

```ts [server/agents/support.ts] fragment
operations({ include: ['channels.*', 'conversations.export'], conversations: 'participant' })
```

`channels.*` does not match `conversations.export`, so list both.

| `conversations` | The Agent can read |
| --- | --- |
| `'participant'` | The threads where its Invoker takes part. The Invoker id, its Auth user id `invoker.meta.authUserId`, or the user id of the call must equal the id of a person in the thread: an author, the user key of a transcript, or the person who started an Invocation. Otherwise ViteHub refuses with `AGENT_CHANNELS_FORBIDDEN` and status 403. |
| `'all'` | Every thread that the Channel knows. |

An Agent's `conversations.export` always waits for approval, unless `approve` is `'never'`. It never includes media.

## Operations and commands

| Operation | Input | Answer |
| --- | --- | --- |
| `channels.list` | none | Every Channel with its `agent`, provider, retention, and `simulated`. A Channel that runs without an Agent, such as a `webhook()` or a send-only Channel, has no `agent`. A Channel with no webhook, such as `webChat()`, has no retention. `deliveries` tells whether the Channel records received messages. A simulated Channel has its chat page path in `simulator`. |
| `channels.threads` | `agent?`, `channel`, `cursor?`, `limit?` | Journal threads, newest first, with title, people, last activity, and run count. No message count. |
| `channels.conversation` | `agent`, `channel`, `thread`, `cursor?`, `limit?` | The messages in order, each with `role`, `author`, `text`, `attachments`, `at`, and `invocationId`, and the `messageCount`. |
| `conversations.export` | `agent`, `channel`, `thread`, `format`, `media?` | `text` in `markdown` or `json`, and the attachment files when `media` is on. |
| `channels.status` | `agent?`, `channel` | Sync health of a cursor-reading Channel such as [Gmail](/docs/agents/gmail#failed-messages): `status`, `failures`, `error`, `syncedAt`, and the `retrying` and `skipped` messages. Other Channels answer `AGENT_CHANNELS_NO_STATUS`. An Agent needs `conversations: 'all'`. |
| `channels.deliveries` | `agent?`, `channel`, `limit?` | The newest messages that the Channel received, each with `status`, `reason` or `error`, `events`, and the `invocationId` it started or steered. An Agent needs `conversations: 'all'`. |

`channels.threads`, `channels.status`, and `channels.deliveries` use the standalone webhook Channel if its name matches and you leave out `agent`. Otherwise, they find the Agent of the Channel. Pass the Agent to select its Channel with the same name or when more than one Agent hosts that name (`AGENT_CHANNELS_AGENT_REQUIRED`). `channels.conversation` and `conversations.export` need `agent`.

A `cursor` names the last item of the previous page by id and time. Pages stay stable when messages arrive or the window moves.

```bash [Terminal]
pnpm vitehub channels list
pnpm vitehub channels threads support telegram
pnpm vitehub channels conversation support telegram telegram:456
pnpm vitehub channels status labeller gmail
pnpm vitehub channels deliveries support teams
pnpm vitehub channels deliveries builds
pnpm vitehub agent conversations export support telegram telegram:456 > chat.md
pnpm vitehub agent conversations export support telegram telegram:456 --format json --output ./chat
```

Without `--output`, the export goes to stdout without attachments. `--output <directory>` writes the file and a `media/` directory in the `channels history` layout. It refuses server file names or paths that leave the directory. Add `--url <origin>` for a deployed app. See the [CLI](/docs/cli/agents#export-a-channel-conversation).

The Markdown export is safe to open:

- Each message sits in a fence longer than any backtick run in it.
- Names in headings and links are escaped.
- Only `http(s)` URLs and export files become links.

The JSON export is the `channels history` archive with `schemaVersion: 1`:

- Messages keep every provider field, plus `role`, `source` (`provider`, `transcript`, or `invocation`), and `invocationId`.
- ViteHub searches quoted messages in `replyTo` for attachments at any depth.
- `retention` adds `durable`. `truncated: true` marks that the transcript limit cut the oldest messages.

`vitehub channels history` writes the same messages from a signed request to the deployed webhook route. It needs no known thread and never breaks on a failing journal. See [Replay Channel history](/docs/agents/channel-replay#replay-channel-history).

| Error | Status | Cause |
| --- | --- | --- |
| `AGENT_CHANNELS_EXPORT_TOO_LARGE` | 413 | The export is over 35 MiB. |
| `AGENT_CHANNELS_ADAPTER_MISSING` | 500 | The Channel has no Chat adapter. |
| `AGENT_CHANNELS_HOST_UNAVAILABLE` | 503 | The Agent State cannot read lists. |

## State

The Console reads conversations with the State and the adapters that the webhook routes use. The generated webhook route module installs the reader when the server starts, for these States:

- libSQL State. This is the default in `vite dev` and in a Node build. `VITEHUB_AGENT_STATE_URL` and `agent.providers.state` also select it.
- Cloudflare Durable Object State, with `agent.providers.state.driver: 'cloudflare'`. The reader runs in a Worker that starts the webhook route module.

With a custom State that the generated code does not install, the operations answer `AGENT_CHANNELS_HOST_UNAVAILABLE` and name the State options to use.

A Channel with its own `history` collection has no per-thread conversation. Use `channels history` and `channels replay` for it. See [Replay Channel history](/docs/agents/channel-replay).

## Next steps

::card-group
:::card{title="Replay history" icon="i-lucide-history" to="/docs/agents/channel-replay"}
Run the Agent again on messages that a Channel already received.
:::

:::card{title="Admission and delivery" icon="i-lucide-inbox" to="/docs/agents/channel-messages"}
Choose which messages start the Agent and inspect delivery custody.
:::

:::card{title="Chat History and sessions" icon="i-lucide-messages-square" to="/docs/agents/chat-history-sessions"}
Choose which prior messages reach the model.
:::
::
