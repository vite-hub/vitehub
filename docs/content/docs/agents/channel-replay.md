---
title: Replay Agent Channel history
navigation.title: Replay history
description: Replay Agent Channel history to run an Agent on past messages, from the CLI or server code, without duplicate runs.
navigation.order: 40.7
navigation.group: Channels
icon: i-lucide-history
navigation.kind: Guides
---

Replay runs an Agent on Channel messages from before it existed, or again after a change.

## Replay Channel history

Add `history` to the Channel:

| Option | Value |
| --- | --- |
| `history.collection` | A [Collection](/docs/source/server-api#expose-a-typed-collection), a typed list that ViteHub reads page by page. Items have the shape of the trigger input, so replays take the live trigger path. |
| `history.key` | Returns a stable item key, such as the provider message ID. |
| `history.thread` | Optional. Returns the conversation ID of the item. |
| `history.trigger` | The trigger that replays use, when the Channel has several triggers. |
| `history.invocationItem` | Optional. Rebuilds an item from an older Invocation. See below. |

`vitehub channels history` uses this Collection for custom Channels, with `--thread`, repeatable `--query key=value`, and `--invocations`.

Older Invocations can have no `vitehub.channel.key`. To join them, add `history.invocationItem(invocation): TItem | undefined | Promise<TItem | undefined>`.

- This read-only hook gets the stored `AgentInvocationRecord` and rebuilds an item for `key()` and `thread()`.
- Existing key annotations win.
- The journal keeps no raw trigger input or `input.context`. Return `undefined` when observations and annotations cannot identify the item.
- A hook that throws also leaves the record unjoined.

Here the Channel reads and labels mail through two app helpers:

```ts [server/lib/mailbox.ts]
const api = 'https://mail.example.com/api'

export interface Email { id: string, subject: string }

export async function listEmails(query: { after?: string, folder: 'archive' | 'inbox', limit: number }): Promise<Email[]> {
  const url = new URL(`${api}/messages`)
  url.searchParams.set('folder', query.folder)
  url.searchParams.set('limit', String(query.limit))
  if (query.after) url.searchParams.set('after', query.after)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`The mail API answered ${response.status}`)
  return await response.json() as Email[]
}

export async function applyLabels(id: string, labels: string[]) {
  const response = await fetch(`${api}/messages/${id}/labels`, { method: 'POST', body: JSON.stringify(labels) })
  if (!response.ok) throw new Error(`The mail API answered ${response.status}`)
}
```

```ts [server/agents/labeller.ts]
import { defineAgent } from 'vite-hub/agent'
import { channelAdapter } from 'vite-hub/channels/adapters'
import { defineChannelTrigger } from 'vite-hub/channels'
import { defineCollection } from 'vite-hub/source'
import * as v from 'valibot'
import { applyLabels, listEmails } from '../lib/mailbox'

const email = v.object({ id: v.string(), subject: v.string() })

// `route: false` keeps this history Collection server-only.
const inbox = defineCollection(async ({ cursor, limit, query }) => {
  return await listEmails({ after: cursor, folder: query.folder, limit })
}, {
  route: false,
  cursor: message => message.id,
  cursorSchema: v.string(),
  querySchema: v.object({ folder: v.optional(v.picklist(['archive', 'inbox']), 'inbox') }),
})

const mailbox = channelAdapter('mailbox', {
  history: { collection: inbox, key: message => message.id },
  message: {
    data: v.object({ id: v.string() }),
    methods: {
      label: (context, labels: string[]) => applyLabels(context.message.id, labels),
    },
  },
  messages: false,
  triggers: {
    received: defineChannelTrigger({
      input: email,
      invoke: (context, message) => ({
        input: { prompt: `Choose one label for: ${message.subject}` },
        message: { id: message.id },
      }),
    }),
  },
})

export default defineAgent({
  channels: { mailbox },
  driver: { model: 'openai/gpt-5.1-mini' },
  hooks: {
    async 'agent:finish'(event) {
      if (event.message?.channel === 'mailbox' && event.text) await event.message.label([event.text.trim()])
    },
  },
})
```

Replay from the terminal with [`vitehub channels replay`](/docs/cli/agents#download-channel-history):

```sh
pnpm vitehub channels replay --agent labeller --channel mailbox --folder archive --dry-run
```

Or call `replayChannel()` from trusted server code:

```ts [server/api/backfill.post.ts] fragment
import { defineEventHandler, readBody } from 'vite-hub/server'
import { replayChannel } from 'vite-hub/agent/server'
import { getRuntimeContext } from 'vite-hub/runtime'
import labeller from '../agents/labeller'

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const { cursor } = await readBody<{ cursor?: string }>(event) ?? {}
  return await replayChannel(labeller, 'mailbox', {
    cursor,
    limit: 50,
    query: { folder: 'inbox' },
    runtime: getRuntimeContext(event),
  })
})
```

- `--label <label>` groups replayed Invocations by the `triggeredBy` annotation. The label must not be empty and has at most 512 characters. In code, use `replayChannel(agent, channel, { label })`.
- `--label` is not a query field. To filter a `label` field, use `--query label=value`.
- Repeatable `--query key=value` is an alias for `--filter key=value`.
- Forced rounds get separate Invocation IDs and labels. A replay without a label works as before.

With the Console on, the Vite dev loop uses the Invocation journal of the Console, which holds the stored Invocation records. This is also true for `@vite-hub/agent` definitions. Local dry-run replays need no Invocation config.

An authenticated replay uses the saved item, so it needs no provider signature. Live webhooks still verify signatures, and replayed input still passes the trigger schema.

`replayChannel()` validates `query` with the schema of the Collection and reads pages until `limit` or the end. It returns:

- `processed`, `skipped`, and `failed` counts
- one entry for each item
- `nextCursor`, which you pass as `cursor` to continue. It is `null` at the end.

A `completed` item has the answer of the Agent in `output`, such as the result of a [`driver.ask`](/docs/agents/agent-drivers#use-an-ask-driver) question. `vitehub channels replay` does not get `output`, because the output can quote the message.

## How replay avoids duplicate runs

Each item gets the run ID `channel:<channel>:<key>`, with percent signs and colons escaped. A live message [dispatched](/docs/agents/channel-hooks#start-several-invocations-from-one-webhook) with the same key gets the same ID. This needs an Invocation journal. Configure `invocations` or turn on the [Console](/docs/console).

- Replay skips terminal and running Invocations, and confirmed Workflow dispatches.
- An active claim stops one item from running twice at the same time.
- An inline run stays recoverable until ViteHub stores its terminal status. If the process is lost, a retry can claim the run after the lease expires.
- An unconfirmed pending Invocation that another claim holds reports a retryable failure.
- A Workflow dispatch records its attempt before it calls the provider. If recovery cannot see the run, the run stays pending with a retryable failure, and a later replay checks the provider again. An `unknown` provider status does not prove a rejection.
- A reservation without a recorded attempt is recoverable after its claim expires. Older journals without this marker stay pending while the status is unknown.
- Replay also checks older `channel-replay:<channel>:<key>` IDs.

`force: true` replays handled items under new IDs, as separate Invocations. `dryRun: true` [records Channel message writes](/docs/agents/channel-hooks#dry-run) and does not send them. Dry runs use `channel-dry-run:` IDs, which never block a later live replay.

| Agent | Each item |
| --- | --- |
| Inline | Runs before replay reads the next item, and reports `completed`. |
| With a [Workflow runtime](/docs/agents/invocations) | Starts one durable run, and reports `started`. |

A trigger error, such as invalid input, marks that item `failed`, and replay continues.

## Which Channels have history

[`gmail()`](/docs/agents/gmail#replay-past-mail) gives `history` from a Gmail search. Other built-in Channels do not:

- The Telegram Bot API cannot read past messages.
- Slack, Discord, Teams, and GitHub history are not built in.

For these providers, define a custom Channel with a history Collection.

## Next steps

::card-group
:::card{title="Hooks and dispatch" icon="i-lucide-workflow" to="/docs/agents/channel-hooks"}
Act on messages and dispatch Invocations.
:::

:::card{title="Webhook routes" icon="i-lucide-webhook" to="/docs/agents/channel-webhooks"}
Serve, verify, and answer Channel webhooks.
:::

:::card{title="Conversations" icon="i-lucide-scroll-text" to="/docs/agents/channel-conversations"}
See and export a conversation, and keep transcripts.
:::
::
