---
title: Pull request triggers
navigation.title: Pull request triggers
description: Run code on GitHub pull request comments and reviews, start pull request triggers from server code, and publish Agent activity to a pull request.
navigation.order: 40.9
navigation.group: Channels and triggers
icon: i-lucide-clipboard-check
navigation.kind: Guide
---

## Run code on pull request comments and reviews

A `reconcile.triggers` entry always starts the Agent. To run your own code instead, such as a notification to another service, put a `githubPullRequestTrigger()` in the Channel's `triggers`. Its `invoke` gets the matched delivery and answers like every [Channel trigger](/docs/agents/triggers):

- `ignored(reason)` finishes without an Invocation.
- `{ input }` starts the Agent on the pull request.

```ts [server/agents/reviewer.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'
import { githubPullRequestTrigger } from 'vite-hub/agent/channels'
import { github } from 'vite-hub/channels/adapters'
import { ignored } from 'vite-hub/channels'

export default defineAgent({
  channels: {
    github: github({
      app: true,
      pullRequest: { reconcile: { events: [], mentions: ['@agent'] }, reply: false },
      triggers: {
        reviewFeedback: githubPullRequestTrigger({
          events: ['pull_request_review', 'issue_comment'],
          filter: { author: { allow: ['mona'] }, actor: { deny: ['mona', 'dependabot[bot]'] } },
          reviewStates: ['commented', 'changes_requested', 'approved'],
          debounceMs: 3 * 60_000,
          async invoke(context, event) {
            const response = await fetch('https://hooks.example.com/review-feedback', {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'idempotency-key': event.deliveryId ?? '' },
              body: JSON.stringify({
                repository: event.pullRequest.repository,
                number: event.pullRequest.number,
                head: event.pullRequest.headSha,
                reviewer: event.actor.login,
                state: event.reviewState ?? 'commented',
              }),
            })
            if (!response.ok) throw new Error(`Review hook answered ${response.status}`)
            return ignored('notified')
          },
        }),
      },
    }),
  },
  driver: codexDriver({ permissions: 'allow-all' }),
  workspace: { mode: 'write' },
})
```

- `events`, `filter`, `reviewStates`, `mentions`, `noFindingsReviews`, and `debounceMs` match deliveries the same way as a `reconcile.triggers` entry.
- ViteHub tries `reconcile.triggers` entries first, then the pull request triggers of the Channel in order. The first match wins.

The `event` argument has these fields:

| Field | Value |
| --- | --- |
| `event`, `deliveryId` | The event name and the GitHub delivery id. |
| `actor`, `body`, `url`, `reviewState` | The sender, text, URL, and state of the comment or review. |
| `pullRequest` | `repository`, `number`, `url`, `title`, `author`, `headSha`, `headRef`, and `baseRef`. A comment delivery has no head commit, so ViteHub reads `headSha` from GitHub before `invoke` runs. |
| `payload` | The GitHub payload. |

- `invoke` runs in the webhook queue of the pull request, after `debounceMs`.
- It does not mount the checkout. It starts no Invocation unless it returns `{ input }`. Then the Agent runs as a reconcile run, with `input.prompt` as the request and `input.context` next to the pull request context.
- Deliveries of one pull request share the queue slots of `reconcile.concurrencyLimit`. `invoke` waits while an Agent run of the same pull request uses the slot.

The trigger needs a webhook queue: a durable State, such as SQLite or libSQL, and the `x-github-delivery` header that GitHub sends.

- The queue stores the delivery before it answers GitHub, so a restart during `debounceMs` keeps it.
- A repeated or redelivered `x-github-delivery` does not run `invoke` again.
- If `invoke` throws or the process stops while it runs, the queue runs it again, up to three attempts. Send `event.deliveryId` as an idempotency key when a repeated call has an effect.
- Without `x-github-delivery`, such as a call from code, `invoke` runs before the answer.

The Channel delivery record of each delivery shows what the trigger did:

| Event | Fields |
| --- | --- |
| `trigger.started` | The `trigger` name. |
| `trigger.completed` | `outcome: 'response'` with the `status` and `reason` of the answer, or `outcome: 'input'` when the Agent starts. |
| `trigger.failed` | The `error`. |
| `completed` | For a delivery that no trigger matches. Its `reason` says why, such as `not_command` or `filtered`. |

### Start a pull request trigger from server code

Server code, such as a Schedule that finds a stuck pull request, can start the same trigger with [`sendChannelTrigger()`](/docs/channels/server-api#start-a-trigger-from-code). Pass the pull request, an optional `id`, and an optional `body`:

```ts [server/utils/wake.ts]
import { sendChannelTrigger } from 'vite-hub/channels'

export async function wakePullRequest(number: number) {
  const [error] = await sendChannelTrigger('github', 'reviewFeedback', {
    pullRequest: { repository: 'acme/app', number },
    id: `wake:${number}:${new Date().toISOString().slice(0, 10)}`,
    body: 'Rebase on main and fix the failing checks.',
  })
  if (error) throw error
}
```

- The send waits for the queue slot of the pull request, like a webhook delivery. It does not run next to an Agent run of the same pull request.
- `invoke` gets `event: 'server'`, the `body` from the send, and the `pullRequest` that ViteHub reads from GitHub when the slot is free. `filter`, `events`, `mentions`, and `debounceMs` do not apply, because the send names the trigger.
- The delivery ID is `<trigger>:<id>`. A second send with the same `id` is a duplicate and returns `queued: false`. Without `id`, every send runs.
- With `pullRequest.reconcile`, the send follows the [branch rules](/docs/agents/github-pull-requests#when-the-branch-moves-or-the-pull-request-closes) of a queued webhook run. A close while it waits or runs stops it. A push by a person while it waits adds a notice to the prompt, or drops it with `headMoves: 'cancel'`. A push while it runs stops it with `headMoves: 'cancel'`.
- A closed pull request finishes with `ignored('pull_request_closed')`, at the send and again when the slot is free.
- Input without an `owner/repo` repository and a positive `number` returns `CHANNEL_TRIGGER_FAILED` with the cause `AGENT_GITHUB_PULL_REQUEST_TRIGGER_INPUT_INVALID`.

## Publish Agent activity without opening a chat

Turn on `activity` to show Invocation progress in a Channel, such as a status comment on a GitHub pull request. It shows progress only, not the conversation.

On GitHub, the Agent keeps one pull request comment. Send GitHub App webhooks for `pull_request` events to the generated endpoint of the Agent. The app then creates the comment on `pull_request.opened`, and later Invocations reuse it. If `pullRequest.reconcile.events` excludes `opened`, or the webhook is not delivered, the first later Invocation creates it.

The comment shows, from top to bottom:

1. A "Starting" row that claims the work.
2. A newest-first table of current and recent sessions, with links, status, relative start times, and completed durations.
3. The normalized task checkboxes of the harness, which is the coding agent such as Codex.
4. The final answer of the newest session.
5. A collapsed section with all session answers, newest first, each with a session link.

The full transcript stays in the linked session, if you configure one.

Updates keep their order within one process, and older updates never replace the current or terminal run. Across concurrent hosts, GitHub delivery is best effort: intermediate updates can merge, and duplicate comments or briefly older state can appear. A later update fixes owned duplicates and old state when it can.

```ts [server/agents/reviewer.ts]
import { defineAgent } from 'vite-hub/agent'
import { github } from 'vite-hub/channels/adapters'

export default defineAgent({
  channels: {
    github: github({
      activity: { publicUrl: 'https://agent.example.com' },
      app: true,
    }),
  },
  driver: { model: 'openai/gpt-5.1-mini' },
})
```

Set `activity.publicUrl` to the Console origin so webhook runs link to their Invocation immediately. Use `activity: true` to supply links yourself when starting an Invocation from server code:

```ts fragment
import { runAgent } from 'vite-hub/agent'

const [error] = await runAgent(agent, { prompt: 'Converge this pull request.' }, {
  runtimeContext: {
    runtime: 'vite',
    run: {
      activity: {
        links: [
          { label: 'Session', url: sessionUrl },
          { label: 'Memory', url: memoryUrl },
        ],
        target: { repository: 'acme/storefront', issue: 42 },
      },
      channelId: 'github',
      runId: schedule.runId,
    },
  },
  schedule,
})
if (error) throw error
```

| State | When the runtime publishes it |
| --- | --- |
| `queued` | Before capacity admission. |
| `running` | After capacity admission. |
| `waiting` | While approvals wait. |
| Terminal state | On every exit. |

`data-agent-plan` events update the task list, so harnesses with normalized plans, such as Codex, need no GitHub code. ViteHub reports delivery failures, but they never replace the Agent result.

## Next steps

::card-group
:::card{title="GitHub pull requests" icon="i-lucide-git-branch" to="/docs/agents/github-pull-requests"}
Reconcile pull request events, hosted CI, and the pull request Workspace.
:::

:::card{title="Triggers" icon="i-lucide-route" to="/docs/agents/triggers"}
Turn product events into Agent input.
:::
::
