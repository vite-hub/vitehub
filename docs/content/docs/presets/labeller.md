---
title: Gmail Labeller preset
description: Label Gmail messages with ordered rules and a constrained Jev fallback.
navigation.order: 4
icon: i-lucide-tags
navigation.kind: Guide
---

`labeller` labels your Gmail messages. It runs your rules in order, lets Jev pick a label when no rule matches, and runs only the message actions you allow. You give the labels and rules. ViteHub handles Gmail OAuth, Pub/Sub, history, and message methods.

```ts [server/agents/inbox.ts]
import { defineAgent } from 'vite-hub/agent'
import { labeller } from 'vite-hub/presets/labeller'

export default defineAgent({
  extends: labeller,
  options: {
    labels: {
      Work: {
        description: 'Colleagues and work systems',
        color: { textColor: '#000000', backgroundColor: '#fad165' },
      },
      Receipts: {
        description: 'Purchases and invoices',
        color: { textColor: '#ffffff', backgroundColor: '#16a766' },
      },
      Newsletters: { description: 'Mailing lists and product updates' },
    },
    rules: {
      receipts: {
        from: ['/billing\\./i'],
        subject: ['invoice', 'receipt'],
        label: 'Receipts',
        archive: true,
      },
    },
    actions: { Newsletters: { archive: true } },
  },
})
```

How a message gets its label:

- Rules run in the order you write them. A matching rule with a `label` ends there, without Jev.
- Otherwise Jev picks one label that has a `description`, or `none`. Its pick needs `minConfidence` (default `0.6`).
- A label without a `description` is never offered to Jev. Only a rule sets it, such as a `GitHub` label for `notifications@github.com`.
- Unknown labels are ignored and never sent to Gmail.

Labels accept the Gmail Channel's `color`, `labelListVisibility`, and `messageListVisibility`. Colors must come from Gmail's label palette, or defining the Agent fails. See [Label colors and visibility](/docs/agents/gmail#label-colors-and-visibility).

## Synchronize the labels

`vitehub channels sync` creates your labels in Gmail and updates their color and visibility. It prints the plan, and changes Gmail only when you pass `--apply`:

```sh
vitehub channels sync --stage production --channel gmail --apply
```

Set `hideUnmanagedLabels: true` in `options` to also hide undeclared Gmail labels from the sidebar. Messages keep those labels.

Set `connection: 'google'` in `options` to call Gmail through a [Connection](/docs/agents/gmail#call-gmail-through-a-connection) instead of a refresh token. Its access rule names your Agent, such as `'agent:inbox': { read: true, write: ['fetch'], approve: false }`. With a Connection, `channels sync` cannot reach Gmail from the CLI, so call `syncGmailChannel()` in the app.

## Defaults

The defaults are `dryRun: true`, `minConfidence: 0.6`, `hideUnmanagedLabels: false`, `relabel: false`, and `trashEnabled: false`. Set `dryRun: false` only when you want Gmail writes. Trash needs `trashEnabled: true` and a rule or label action with `trash: true`, or a `cleanup` rule.

A message that fails a sync is tried again on the next sync. After `maxAttempts` syncs (default `5`), the Gmail Channel skips it so that later mail is not blocked. `vitehub channels status` lists the skipped messages.

The Agent's Gmail Channel is `channels.gmail`. Pass it to `pollGmailChannel()` or `syncGmailChannel()` from a [Schedule](/docs/agents/gmail#poll-without-pubsub):

```ts [server/schedules/poll.ts]
import { defineSchedule } from 'vite-hub/schedule'
import { pollGmailChannel } from 'vite-hub/agent/channels'
import inbox from '../agents/inbox'

export default defineSchedule({
  cron: '*/5 * * * *',
  async run() {
    await pollGmailChannel(inbox.channels.gmail)
  },
})
```

## Clean up old mail

`cleanup` moves labelled mail to Trash after some days. Each rule names a declared label and an age in days. Starred mail stays. `cleanup` is empty by default, so cleanup is off. Add it to `options` in `server/agents/inbox.ts`:

```ts [server/agents/inbox.ts] fragment
cleanup: {
  promotions: { label: 'Promotions', olderThan: 14 },
},
```

Run the rules from a daily [Schedule](/docs/schedule) with `cleanupLabeller()`:

```ts [server/schedules/cleanup.ts]
import { defineSchedule } from 'vite-hub/schedule'
import { cleanupLabeller } from 'vite-hub/presets/labeller'
import inbox from '../agents/inbox'

export default defineSchedule({
  cron: '0 4 * * *',
  async run() {
    await cleanupLabeller(inbox, { apply: true })
  },
})
```

For each rule, `cleanupLabeller()` searches `label:"<label>" older_than:<days>d -is:starred -in:trash` and returns the message IDs. It moves them to Trash only with `apply: true`, and `dryRun: false` and `trashEnabled: true` on the Agent. Otherwise it is a preview. `trashEnabled: false` stops every move to Trash: cleanup and the `trash` action of rules and labels.

- Each run moves at most 500 messages per rule, so a large backlog takes several runs.
- One or two matches move to Trash one by one. From three on, a rule's matches move with one Gmail `messages.batchModify` request, which also removes `INBOX`. When Gmail refuses that request with `400` or `404`, cleanup moves them one by one. Gmail answers the batch with an empty body, so a dropped connection leaves unknown whether Gmail applied it. The next run lists what is left.
- `vitehub schedule run cleanup` starts a run now.

## Label older mail

The Gmail Channel has history replay, so you need no script. Start with a dry run:

```sh
vitehub channels replay \
  --agent inbox \
  --channel gmail \
  --query 'in:inbox older_than:30d' \
  --limit 100 \
  --dry-run
```

Check the result before a live run. Without `--dry-run`, `channels replay` changes Gmail. Use `--force` only to repeat completed invocations on purpose. Replay uses the same Gmail history collection and trigger as new mail. The CLI prints IDs and statuses, not message bodies.

To correct labels that are already on older mail, replay from server code with an Agent that sets `relabel: true`. Each message then keeps only its new label: the preset removes the other declared labels, and all of them when no label fits. `replayChannel()` returns each decision as the `output` of its item:

```ts [server/api/relabel.post.ts] fragment
import { defineAgent } from 'vite-hub/agent'
import { replayChannel } from 'vite-hub/agent/server'
import inbox from '../agents/inbox'

const relabel = defineAgent({ extends: inbox, options: { relabel: true } })

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const result = await replayChannel(relabel, 'gmail', { force: true, limit: 50, query: { query: 'in:inbox' } })
  return result.items.map(item => ({ messageId: item.key, decision: item.output }))
})
```

A rule decision is `{ label, rule }`. A Jev decision is `{ label: { choice, confidence, probabilities } }`.

> [!WARNING]
> The preset sends size-limited message bodies to your Jev provider. Treat email as untrusted data. Gmail Channel instructions stop email content from becoming Agent instructions.
