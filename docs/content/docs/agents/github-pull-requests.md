---
title: GitHub pull requests
navigation.title: GitHub pull requests
description: Reconcile GitHub pull requests in an Agent Channel. Start runs on pull request events, handle CI and deadlines, and mount the pull request in a Workspace.
navigation.order: 40.8
navigation.group: Channels and triggers
icon: i-lucide-git-branch
navigation.kind: Guide
---

## Reconcile GitHub pull requests

Reconcile lets pull request events, such as a push, start the Agent.

- `pullRequest: true` accepts declared slash commands in pull request comments.
- `pullRequest.reconcile` also starts an Invocation on selected events, and slash commands still work.
- Mention commands are opt-in and app-owned, so no bot name is reserved.

```ts [server/agents/reviewer.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'
import { github } from 'vite-hub/channels/adapters'

export default defineAgent({
  channels: {
    github: github({
      activity: true,
      app: true,
      pullRequest: {
        reconcile: {
          concurrencyLimit: 4,
          events: ['opened', 'reopened', 'ready_for_review', 'synchronize'],
          mentions: ['@agent'],
          prompt: 'Review this pull request and make any needed changes.',
        },
      },
    }),
  },
  driver: codexDriver({ permissions: 'allow-all' }),
  workspace: { mode: 'write' },
})
```

- Each repository and pull request gets `pullRequest.reconcile.concurrencyLimit` slots. The default is `1`. A value such as `4` runs up to four deliveries for one pull request. Keep `1` for tasks that write the same branch.
- The slots need Agent State with a webhook queue: SQLite, libSQL, or Postgres. With the default State on Cloudflare, these webhooks answer `503`. Set the State `url` to a remote libSQL database there.
- ViteHub ignores bot `synchronize` events, so a bot push never restarts the bot.
- Reconciliation only starts work. Merge rules and human consent stay in your instructions or Capabilities.
- Queued reconciliation reloads the pull request head, comments, and files before the Driver starts.
- ViteHub decides eligibility when it accepts a delivery and keeps that decision while the delivery waits.

`activity: true` keeps a [status comment](/docs/agents/pull-request-triggers#publish-agent-activity-without-opening-a-chat) on the pull request.

## When the branch moves or the pull request closes

`concurrencyLimit: 1` stops two Agent runs from writing one branch, but a person can still push to it. ViteHub watches `pull_request` events for this even when `reconcile.events` leaves them out, such as `events: []`. `pullRequest.reconcile.headMoves` sets what happens after a push by an account that is not a bot:

| Run state | `headMoves: 'notify'` (default) | `headMoves: 'cancel'` |
| --- | --- | --- |
| Queued | Starts on the new head. Its prompt names the commit and the person who pushed it, and tells the Agent to check that the request still applies before it edits or pushes. | Is dropped and does not start. |
| Running | Continues. | Is cancelled. |

```ts fragment
reconcile: {
  concurrencyLimit: 1,
  events: [],
  headMoves: 'cancel',
  mentions: ['@agent'],
}
```

A `closed` event, including a merge, always drops the queued runs of the pull request and cancels its running runs. `reopened` lets new runs start again.

- ViteHub ignores pushes from bot accounts, such as the Agent's own GitHub App, the same as for `synchronize` runs.
- A cancelled run is final. The queue does not retry it, and the Invocation shows as cancelled.
- Cancellation reaches runs in the server process that receives the webhook. With one server process, that is every run. With more than one, a run on another process continues until it ends.
- Queued runs need a durable webhook State, such as SQLite or libSQL, to see a push that came while they waited.
- A run that is already running gets no notice with `notify`. Use `cancel` when a person and the Agent often push to the same branch.

## Hosted CI

`pullRequest.ci` tells the run what to do with hosted CI after it pushes:

| `ci` | What the run does |
| --- | --- |
| `'report'` (default) | The Agent runs the local checks of the project before it pushes. Then it reports the hosted checks that are still pending and finishes. The run does not wait for CI. |
| `'wait'` | The Agent waits for hosted CI after it pushes and fixes failures until all checks pass. The run stays open, and spends tokens and time, until CI finishes. Use it only when the Agent must see green checks before it finishes, and set a [deadline](#deadline) that covers your CI time. |

```ts [server/agents/reviewer.ts] fragment
github({ app: true, pullRequest: { ci: 'wait', reconcile: { mentions: ['@agent'] } } })
```

Reconcile does not start a run on a failed check. To fix CI failures, ask the Agent in a comment, or let a workflow post a comment on failure that `reconcile.comments` accepts. Mention triggers skip bot comments.

## Deadline

Persisted inline webhook runs time out after 15 minutes by default. Set `messages.timeout` in milliseconds, such as `30 * 60_000`.

- A timeout on the persisted input wins.
- Values must be positive, finite, and at most `2_147_483_647`. Otherwise the default applies.
- Replayed or rehydrated input can change the deadline after setup, minus the setup time already spent. Setup keeps the first deadline.
- The deadline includes Workspace preparation. Expiry cancels the Invocation.

## Skip and group review bot deliveries

Review bots often post on every push, even with no findings. List those body prefixes in the `noFindingsReviews` of a trigger, such as `['> ✅ No new issues found.']`. Matching `commented` reviews then do not match the trigger.

Set `debounceMs` to delay delivery. A later delivery from the same trigger and pull request replaces a queued one, so a burst starts one Invocation. Deliveries of other triggers, such as mention commands, are never replaced, and running deliveries never stop.

## Pull request Workspace

The Workspace gets the pull request checkout at `pullRequest.workspace.mount`.

| `pullRequest.workspace` | Mount |
| --- | --- |
| Not set or `{}` | The repository name, such as `api` for `acme/api`. A repository named `.agents` uses `.agents-checkout`. |
| `true` | The Workspace root |
| `{ mount: "path" }` | The specified path |
| `false` | No checkout |

With the Workspace, the Channel also adds the `vitehub-resolving-merge-conflicts` Skill at `.agents/skills/vitehub-resolving-merge-conflicts/SKILL.md`. The prompt tells the Agent to use it for merge and rebase conflicts. Without the Workspace, the prompt gives the same steps in one line.

The checkout uses the exact head SHA, so the pull request loads before the Invocation starts. If that fails, the delivery fails with `AGENT_R0370` and the GitHub error, such as a connection reset, 401, or 404. With `workspace: false`, pull request details are best effort: a failure leaves them out and sets `pullRequest.metadata.unavailable`.

::warning
Only queued deliveries retry automatically. A first metadata failure happens before admission and needs redelivery, which GitHub does not do on its own. With durable webhook State and acknowledgement, the inbox replays failed admissions at startup, not while the process runs. See [Answer slow webhooks early](/docs/channels/webhooks#answer-slow-webhooks-early).
::

A GitHub Source is a repository declared as Workspace files. The pull request checkout replaces a Source with the same repository, scope, and non-root mount for that Invocation, and reads the head SHA. The Source stays unchanged for other Invocations. Different repositories, a different `root`, `include`, or `ignore` scope, overlapping parent or child mounts, and Sources from other Capabilities still conflict.

## Forge access for Git and Drivers

A `github()` Channel with `app` gives its Agent forge access, which is GitHub repository access, for these consumers:

- The pull request checkout.
- The [`git()`](/docs/agents/capabilities/git) and `forge()` Capabilities.
- Provider Drivers. They get `GH_TOKEN`, `GITHUB_TOKEN`, and Git credentials before `driver.env`.

Each repository gets one token, from the first source that is set:

1. `app.token`.
2. An App installation token from the `app` options or Server Env: `VITEHUB_GITHUB_APP_ID`, `VITEHUB_GITHUB_PRIVATE_KEY`, and optional [installations](/docs/forge/configure#installations). The installation of the webhook delivery or `app.installationId` comes first.
3. `VITEHUB_GITHUB_TOKEN`.

Git credentials come from `forgeGitCredentials()` and `forgeGitAuthHeader()` in [`@vite-hub/forge`](/docs/forge/server-api#public-imports). They go in `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`, never in arguments.

- Credentials reach only the base and head repositories of the pull request.
- A run without a pull request, such as Teams or chat, gets credentials for the reachable GitHub Workspace Sources of the Agent so it can clone them. Without Sources, it gets none.
- An Agent with two `github()` Channels that set `app` gets no forge access.

```ts [server/agents/reviewer.ts] fragment
import { codexDriver, defineAgent } from 'vite-hub/agent'
import { github } from 'vite-hub/channels/adapters'

export default defineAgent({
  channels: {
    github: github({
      app: { token: async (_context, { repository }) => await vault.githubToken(repository) },
      pullRequest: true,
    }),
  },
  driver: codexDriver(),
  workspace: { mode: 'write' },
})
```

## Next steps

::card-group
:::card{title="Pull request triggers" icon="i-lucide-clipboard-check" to="/docs/agents/pull-request-triggers"}
Run your own code on pull request comments and reviews, and publish Agent activity.
:::

:::card{title="Webhook routes" icon="i-lucide-webhook" to="/docs/channels/webhooks"}
Verify signatures and answer slow webhooks early.
:::

:::card{title="Forge Channels" icon="i-lucide-git-pull-request" to="/docs/agents/forge-channels"}
Connect the Agent to other Git forges.
:::
::
