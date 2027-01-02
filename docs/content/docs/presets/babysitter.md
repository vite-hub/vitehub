---
title: Babysitter
description: Run an Agent that fixes your pull requests, waits for checks, and merges the ready ones.
navigation.order: 2
icon: i-lucide-git-pull-request
navigation.kind: Guide
---

The Babysitter preset (an Agent Definition that your Agent extends) fixes review feedback and failing checks on your pull requests, waits for new results without another model run, and can merge ready ones. One model run on a pull request is a *pass*.

## Minimal setup

Without options, the Babysitter repairs pull requests from people with write access to the repository, skips a pull request labelled `babysitter:skip`, and merges a ready one into the default branch. It serves the repositories its GitHub App can access. To limit them, name the repositories:

```ts [server/agents/babysitter/agent.ts]
import { defineAgent } from 'vite-hub/agent'
import { babysitter } from 'vite-hub/presets/babysitter'

export default defineAgent({
  extends: babysitter,
  options: { filter: { repository: { allow: ['acme/app'] } } },
})
```

Then:

1. Turn on `agent: true` with the Node host ([Agent setup](/docs/agents/get-started)). The host needs Git, Corepack, and persistent SQL Agent State.
2. Create and install the GitHub App and set its environment variables and `VITEHUB_AGENT_STATE_URL` ([Configure GitHub](#configure-github)).
3. Sign in the provider CLI on the host, such as `codex login` for the default `codex` driver ([Agent Drivers](/docs/agents/agent-drivers)).

When a GitHub variable is missing, the host does not start and logs `PRESETS_BABYSITTER_ENV_MISSING` with every missing name. It retries with backoff, so a fixed variable needs no restart. At startup, the host creates the labels that the filter names, such as `babysitter:skip`, in each repository that lacks them.

| Default | Change it with |
| --- | --- |
| Only authors whose `author_association` is `OWNER`, `MEMBER`, or `COLLABORATOR` | Any `filter.author` or `filter.authorAssociation` rule replaces it. `filter.authorAssociation: {}` selects every author. |
| A pull request labelled `babysitter:skip` gets no work | `lifecycle.labels` or `filter.labels` replace it. `lifecycle: { labels: {} }` turns it off. |
| Ready pull requests merge directly, and a pull request from someone without write access waits for a maintainer's approval ([Gate outside contributors](#gate-outside-contributors)) | `merge: false` never merges. `merge: { strategy: 'direct', ready: () => true }` drops the approval gate. |

## Add the Agent

Extend the preset in `server/agents`. `filter.repository.allow` limits it to the listed repositories. Without it, the Babysitter serves every repository its GitHub App can access ([Choose repositories](#choose-repositories)).

```ts [server/agents/babysitter/agent.ts]
import { defineAgent } from 'vite-hub/agent'
import { babysitter } from 'vite-hub/presets/babysitter'

export default defineAgent({
  extends: babysitter,
  options: {
    filter: {
      repository: { allow: ['acme/app'] },
      author: { allow: ['octocat'] },
    },
    lifecycle: {
      labels: { require: ['agent:repair'], deny: ['agent:paused'] },
    },
    merge: 'direct',
    concurrency: 2,
  },
  driver: { model: 'gpt-5.6-sol' },
})
```

Add project guidance in `instructions.md` next to `agent.ts`. The preset puts it in its instruction slot.

The preset prompt already carries the generic repair rules: it classes findings from P0 (security hole, data loss, broken main path) to P3 (style), repairs automated reviewers' P0 and P1 findings and only small in-scope P2s, treats findings from people separately because a person does not re-review every push, fixes failing required checks before review findings, compares a failing check with the base before pushing, makes at most one repair commit per pass, and runs the repository's focused-test recipe. Keep `instructions.md` for what is specific to your project, such as the names of your review bots or a rule about screenshots.

| Option | Default | Purpose |
| --- | --- | --- |
| `filter` | `{}` | Pull requests to repair, with the [GitHub Channel filter rules](/docs/channels/agent-channels). Without an `author` or `authorAssociation` rule, only authors with write access are selected. Without `repository.allow`, every repository the GitHub App can access ([Choose repositories](#choose-repositories)). `author` and `authorAssociation` combine ([Choose whose pull requests](#choose-whose-pull-requests)). |
| `lifecycle` | `{}` | Label rules (`labels.require`, `labels.deny`) that decide which pull requests can get work. Without them or `filter.labels`, `babysitter:skip` pauses a pull request. |
| `driver` | `'codex'` | `'codex'` or `'claude-code'`. Set model and provider settings with the usual `driver` field. |
| `failedRepairModel` | unset | Use this model when a GitHub Actions job or a required check fails because of a repair the Babysitter pushed. Checks listed in `reviewChecks` do not trigger this override, even if required. Other passes use `driver.model`. Both models use the same Driver settings. |
| `merge` | `'direct'` | `false`, `'auto'` (request GitHub auto-merge), `'direct'` (merge a ready PR on the host), or `{ strategy: 'direct', method, ready, trustedAuthors, markDraftsReady, bypassInheritedChecks, foldStacks, foldChecks, conventionalTitles }`. `ready` is a callback or `'approved-if-outside'` (the default for a direct merge; [Gate outside contributors](#gate-outside-contributors)). `bypassInheritedChecks` is off by default ([Failures from the base branch](#failures-from-the-base-branch)). |
| `merge.trustedAuthors` | `[]` | Logins, such as `'renovate[bot]'`, whose pull requests the default gate merges without an approval ([Gate outside contributors](#gate-outside-contributors)). |
| `merge.markDraftsReady` | `[]` | Logins whose drafts the host marks ready for review once a pass has reviewed the head and no required check failed. Only drafts from a branch in the repository itself qualify, so a fork's draft stays a draft. |
| `merge.foldStacks` | `true` | Merge a ready stacked pull request into its open parent's branch, so the whole stack lands with the parent ([Stacked pull requests](#stacked-pull-requests)). Set `false` to make each child wait for its parent to merge first. |
| `merge.conventionalTitles` | `false` | Merge only a pull request whose title is a conventional commit, such as `fix(ui): keep the row`: a type (`build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style` or `test`), an optional scope, `!` for a breaking change, and a summary that does not start with a capital letter. A pull request with another title gets a pass that renames it with `updatePullRequest`. A squash merge uses the title and the PR number as the commit title, so a pull request with one commit lands its title, not its commit message. |
| `reviewChecks` | `[]` | Check names, such as a review bot check. A PR waits while these run. |
| `noFindingsReviews` | `[]` | Body prefixes of comment-only reviews with no findings, such as `'> ✅ No new issues found.'`. They do not wake a waiting PR. |
| `ignoreFeedbackAuthors` | Preview bots | Logins whose feedback needs no assessment, blocks no direct merge, and wakes no PR. The default lists the deployment preview bots `pkg-pr-new[bot]`, `vercel[bot]`, `cloudflare-workers-and-pages[bot]`, and `netlify[bot]`. A list replaces it. To add a login, extend it: `[...babysitter.options.ignoreFeedbackAuthors, 'review-bot[bot]']`. List a bot once: `vercel[bot]` also matches `vercel`. |
| `deferWhilePending` | `true` | Wait for running checks on the head, even after a fast failure, so one pass handles CI and review together. A conflict starts the pass at once. A GitHub Actions check counts as stuck after 24 hours in the queue or 8 hours running. Other checks count as stuck after 30 minutes. |
| `noProgressBudget` | `3` | Passes on one head that can end without a push or a recorded wait. Then the PR waits for a new head or a person's comment. `false` turns it off. |
| `dailyPassBudget` | `16` | Model passes per PR in a rolling 24 hours. Then the PR parks until its oldest pass is 24 hours old ([Limit passes per pull request](#limit-passes-per-pull-request)). `false` turns it off. |
| `dailyPushBudget` | `false` | Repair pushes per PR in a rolling 24 hours ([Limit pushes per pull request](#limit-pushes-per-pull-request)). `false` turns it off. |
| `repositoryPriorityMinutes` | `{}` | Give a repository a head start in whole minutes among otherwise equal PRs. Keys are case-insensitive `owner/name` pairs. All budgets still apply. |
| `priorityLabels` | `[]` | Labels that put a PR first in the queue, after main repairs, and exempt it from `dailyPassBudget` and `dailyPushBudget`. Matched case-insensitively. |
| `mainRepairBranchPrefix` | None | Head branch prefix of PRs that repair the base branch, such as `'repair-main-'`. These PRs go first in the queue, and `noProgressBudget` never stops them. |
| `mainRepair` | `false` | Open a pull request that repairs the default branch when a watched workflow fails on it: `{ workflows, repositories, stuckJobMinutes }`. Needs `mainRepairBranchPrefix` ([Repair a red default branch](#repair-a-red-default-branch)). |
| `counterparts` | `false` | Let a pass ask the host to open a draft pull request in another served repository that owns part of the change: `{ targets, maintainers }` ([Open counterpart pull requests](#open-counterpart-pull-requests)). |
| `reviewPushBudget` | `3` | Review-driven pushes per PR. Then bot feedback and failed `reviewChecks` start no model pass ([Stop review ping-pong](#stop-review-ping-pong)). `false` turns it off. |
| `minorReviewRounds` | `false` | Heads in a row whose automated review has no valid finding above P2. Then automated review settles as if `reviewPushBudget` were spent ([Stop review ping-pong](#stop-review-ping-pong)). Needs `reviewPushBudget`. |
| `reviewConvergencePushes` | `false` | Review-driven pushes after which each pass is asked to fix a recurring class of finding at its root instead of one more case. |
| `ignoreAssessedBotThreads` | `false` | Unresolved review threads with only bot comments stop blocking a direct merge and stop waking the PR once a pass assessed their comments. |
| `codeReview` | `false` | Each selected pass asks a reviewer to check the commit it leaves, fixes the valid P0 and P1 findings, and keeps the review off GitHub. `{ maxRounds, instructions }` caps reviewer rounds per pass (default `3`) and replaces the built-in instructions ([In-pass code review](#in-pass-code-review)). |
| `install` | `true` | Host install before the model starts. `true` runs a frozen pnpm, npm, or Yarn install from the lockfile. `{ command, args }` replaces the command, `{ cache: { directory, entries } }` sets the pnpm cache, `{ concurrency }` sets parallel installs (default `2`), `{ required: true }` parks the PR on failure (default `false`), and `{ refreshes }` limits `refreshDependencies` calls per pass (default no limit). `false` skips it. See [Dependency installation](#dependency-installation). |
| `ciRecovery` | `true` | Rerun failed GitHub Actions runs once before a model pass repairs them. |
| `warmWorkspaces` | `false` | Keep one workspace per open PR between passes, so a pass on the head the last pass left skips the clone, copy, and install. `{ resumeThreads: true }` also continues the last pass's provider thread. `{ budgetGb, idleDays, minFreePercent, sweepMinutes }` bound the disk it uses ([Warm workspaces](#warm-workspaces)). |
| `repairStackChildren` | `false` | Repair a pull request whose base is another open pull request's branch alongside its parent, instead of waiting for the parent to merge. Requires `merge: 'direct'`. |
| `mentionAllowlist` | `[]` | Exact GitHub logins that the worker can notify with `mentionOnPullRequest`, only for verified blockers that need one person to act. |
| `concurrency` | `1` | Pull requests repaired at the same time. Host work, such as direct merges and stack retargets, also uses this limit. |
| `modelConcurrency` | `concurrency` | Model passes at the same time. Match what your provider accounts can serve. |
| `providerRetries` | `3` | Retries of a provider rate limit before the cooldown starts. Use `0` when the provider already retries, as Codex does. |
| `providerCooldownMs` | `300000` | First cooldown after a pass uses all its provider rate-limit retries ([Provider rate limits](#provider-rate-limits)). |
| `admission` | `{}` | Token budgets, a free-space check, and custom checks that stop model passes ([Limit model passes](#limit-model-passes)). |
| `status` | `{ comment: true, checkRun: true }` | Where the PR shows the Babysitter's state: the activity comment and a `babysitter` check run on the head ([Status on the pull request](#status-on-the-pull-request)). |
| `capacity` | Process defaults | Host admission settings: `memory`, `cpu`, and `fallbackConcurrency`. |
| `webhookPressure` | `false` | Pauses new local passes while slow webhooks coincide with high Linux I/O pressure. |
| `placement` | None | Runs each pass on this host or in a Sandbox on another host ([Bound local verification](#bound-local-verification)). |

For a token or USD limit per pass, use the Agent's [`budget`](/docs/agents/capabilities/budget). `admission` is a host gate over time windows that can delay a new pass, based on journal usage. You can use both.

## Choose whose pull requests

Select authors by their role in the repository with `filter.authorAssociation`, the `author_association` that GitHub reports on each pull request: `OWNER`, `MEMBER`, `COLLABORATOR`, `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, `FIRST_TIMER`, or `NONE`. A bot's association is usually `NONE` or `CONTRIBUTOR`, so add bots by login in `filter.author`:

```ts fragment
filter: {
  repository: { allow: ['acme/app'] },
  authorAssociation: { allow: ['OWNER', 'MEMBER', 'COLLABORATOR'] },
  author: { allow: ['renovate[bot]'] },
},
```

- A pull request passes when its author matches `author.allow` or `authorAssociation.allow`. With only one of them set, that one decides.
- A match on `author.deny` or `authorAssociation.deny` excludes the pull request, even when an allow list matches.
- Logins match without case, and a bot matches in either spelling: GitHub's REST API names it `renovate[bot]` and its GraphQL API `renovate`. List each bot once. The same applies to `filter.actor` and `ignoreFeedbackAuthors`.
- The rules apply to discovery, webhook admission, and the checks before each claim and before each push or merge.

## Gate outside contributors

A direct merge uses `merge: { strategy: 'direct', ready: 'approved-if-outside' }` unless you pass another `ready`. The host then merges a pull request from someone without write access only after a maintainer approves it:

- A pull request whose author's GitHub `author_association` is `OWNER`, `MEMBER`, or `COLLABORATOR` merges as usual.
- Any other pull request waits until a reviewer with one of those associations approves its current head.
- Each reviewer's latest `APPROVED` or `CHANGES_REQUESTED` review counts. Comments and dismissed reviews leave it standing.
- A maintainer whose latest review requests changes blocks the merge, even when another maintainer approved.
- An approval carries over to the repairs that the Babysitter pushes on top of the approved commit. A push by anyone else, a maintainer included, needs a new approval.

To land an outside pull request that you fixed yourself, push the fix, then approve that commit. The push alone does not count as an approval.

When your `filter` selects the author, the Babysitter repairs the pull request while it waits. The default filter leaves outside authors out. Set `lifecycle.approval` to select their pull requests too, once a maintainer approves the current head:

```ts fragment
lifecycle: { approval: true },
```

The Babysitter then repairs and merges the pull request, and the approval also carries over to its own base updates. `filter.author.deny`, `filter.authorAssociation.deny`, and labels still exclude an approved pull request.

A bot's `author_association` is usually `NONE` or `CONTRIBUTOR`, so its pull requests wait for an approval too. List the authors you trust in `trustedAuthors`, alongside the `filter` above, and the gate merges their pull requests like a maintainer's:

```ts fragment
merge: { strategy: 'direct', trustedAuthors: ['renovate[bot]'] },
```

Write a bot with its `[bot]` suffix. An entry with the suffix matches only a bot account, and one without it matches only a user, so a person cannot sign up as `renovate` and pass as the bot. The filter still decides which pull requests get work, so add the bot there too. `trustedAuthors` works only with the default gate: a `ready` function decides every author itself.

For another policy, pass a function: `ready({ repository, number, head, snapshot, requiredChecks })` returns `true` or the reason the pull request waits. `ready: () => true` merges every ready pull request, including bot pull requests, whose author has no write access.

## Control work with labels

At startup, the host creates the configured labels in repositories that lack them. With the example above, add `agent:repair` to start work, add `agent:paused` to pause, and remove it to resume.

- `lifecycle.labels.require` needs at least one listed label. An empty or omitted list adds no requirement.
- `lifecycle.labels.deny` excludes a pull request with any listed label.
- The rules apply to discovery and to `opened`, `labeled`, and `unlabeled` webhook events.
- Removing a required label or adding a denied label also cancels the host's active claim on the pull request.

Use `lifecycle.labels` or `filter.labels`, not both: both is a configuration error. Labels only select pull requests. They do not report progress, allow a merge, or skip check and review gates.

## Choose repositories

Without `filter.repository.allow`, the Babysitter serves every repository that its GitHub App can access. Installing the App on a repository enrolls it, and removing the App stops new work there. Use `filter.repository.deny` (such as `['acme/website']`) to skip specific repositories.

- The host lists the repositories of every App installation when it starts and again every 10 minutes. Suspended installations are skipped.
- `installation` and `installation_repositories` webhooks update the list at once. GitHub sends them to every App, without a subscription.
- A delivery from a repository that the list does not have yet adds it, because GitHub sends an App only events of repositories it is installed on.
- Archived repositories and those in `repository.deny` are skipped.
- With `repository.allow`, the Babysitter serves only the listed repositories and never lists installations.

The health route reports the current list in `repositories` and where it came from in `repositorySource`: `allow` or `installations`.

## Limit model passes

`admission` stops model passes when a limit is spent. The host checks it before it claims a pull request. Direct merges and recorded waits continue, so a ready pull request still merges.

```ts [server/agents/babysitter/agent.ts] fragment
admission: {
  inputTokens: { daily: 1_000_000_000 },
  paused: process.env.BABYSITTER_PAUSED === '1',
  async check() {
    const quota = await readProviderQuota()
    if (quota.usedPercent >= 80) return { reason: 'provider-quota', detail: `${quota.usedPercent}% of the weekly quota used` }
  },
},
```

| Field | Default | Purpose |
| --- | --- | --- |
| `inputTokens.hourly`, `inputTokens.daily` | No limit | Input tokens for the Agent's passes in the local clock hour and local day. Leave a window out for no limit. A pass over the limit continues; the next pass waits for the next window. |
| `minFreeTmpMb` | `4096` | Free MiB that the temporary directory needs before a pass. `false` turns it off. |
| `paused` | `false` | Stop every claim, including direct merges, for a smoke boot or maintenance. |
| `check` | None | An extra check before each claim, such as a provider quota. Return `{ reason, detail, retryAt }` to stop model passes, or `undefined` to continue. If it throws, health shows the error and passes continue. |

The preset reads no token-budget or provider-quota environment variables or provider status files. Map old `BABYSITTER_HOURLY_INPUT_TOKENS`, `BABYSITTER_DAILY_INPUT_TOKENS`, or provider quota guards into these options and `admission.check`.

Health shows the decision in `admission`, and token use, limits, and the `check` result in `budget`.

## Provider rate limits

Before a pass uses its daily budget, the host checks the selected model with the provider's status API. Concurrent owners share this inspection for each model, including `failedRepairModel`. If the provider reports that model as incompatible, the host checks again in one minute. Unknown or stale reports let the pass continue. The host skips this inspection for Sandboxes by default. When a placed Sandbox routes calls through the host provider and shares its model catalog, return `sharesHostProvider: true` from `placement.place` to include it.

On a provider rate limit (HTTP 429), a regular pass retries `providerRetries` times (default `3`), 10 seconds apart. Then the host starts a cooldown.

- Model passes stop until it ends. Host work continues: ready pull requests still merge directly and stacks still retarget. Pull requests that need a pass stay queued, unchanged.
- The pass that ran out of retries waits for the cooldown. It is not reported as failed and does not count against `noProgressBudget`, and neither does a pass cancelled after a rate limit.
- When the cooldown ends, one pass tests the provider for all models on the host. A 429 starts the next cooldown immediately. If the pass stops without a result, the next pass can test again. A pass that started before the cooldown cannot clear it.
- A successful test restores reduced capacity. Each cooldown halves concurrency down to two, subject to the configured limits. A successful pass removes one step only after 30 minutes have passed since the cooldown ended.
- The first cooldown lasts `providerCooldownMs`. Each next one doubles, up to one hour. Passes that fail together count as one.
- A pass that the provider fails with a rate limit or a dropped stream within 10 minutes of its start does not count against `dailyPassBudget`, and gives back the exemption it used.

A GitHub rate limit uses a separate breaker that stops every GitHub request of the host, including merges. The error does not say when the limit resets, and a secondary limit lifts within minutes. So the first stop lasts five minutes, and each stop that starts within two hours of the previous one doubles, up to one hour.

## Bound local verification

On a shared Linux host, start with one repair at a time, then set `options.capacity.memory`:

- `perInvocationBytes`: how much each worker can grow.
- `reserveBytes`: memory that other services need, applied to host memory only.
- `serviceReserveBytes`: the reserve inside the process or cgroup budget. Default 1 GiB.

On Linux, admission checks pressure on the host and on each visible cgroup (a group of processes with shared resource limits) ancestor, including a delegated service parent. It uses the smallest remaining headroom, watches ancestor pressure and high events, and keeps growth headroom for active workers. It does not read above a namespaced cgroup mount. When it cannot read a known cgroup, it uses the configured sample fallback. Set `options.capacity.fallbackConcurrency` to zero to pause admission when a sample fails.

A Babysitter Sandbox uses the host-prepared pull request checkout as its `cwd`. You configure its runtime, Home, and requirements; the preset owns the working tree.

To add capacity beyond one host, set `options.placement`:

- `place({ repository, number, warm })` runs before the host install and returns `{ sandbox?, release }`. `warm` is `true` when [`warmWorkspaces`](#warm-workspaces) kept a workspace for the current head, so a pass on this host skips the clone and the cold install.
- A pass with a `sandbox` runs there and skips the host install, for example on a custom SSH runtime with `network: "direct"`. The Sandbox installs dependencies through its session's `refreshDependencies`. It also skips this host's worker queue, so a host whose memory admits no pass still starts it.
- A pass without a `sandbox` runs on this host.
- `release()` runs once when the pass ends.
- An optional `remoteActive()` function next to `place` counts remote passes toward `concurrency`. They reserve no local memory.
- An optional `admitted()` function returns how many slots the hosts admit now, counting passes already running. Each reconcile then claims at most that many pull requests minus the active ones, so it does not claim work that `place` would turn away. Without it, claims follow `concurrency` alone.
- When no host can take a pass, throw `BabysitterPlacementCapacityError` from `place`. The pull request waits 30 seconds, or the error's `retryAfterMs`, and is claimed again. The wait does not count against its no-progress budget. Any other error from `place` fails the pass.

A configured `sandbox` always takes precedence over placement.

With `webhookPressure: true`, an accepted delivery that took at least 5 seconds triggers a background read of Linux I/O pressure. If `some avg10` is at least 25%, the host pauses new local passes for 30 seconds. Another slow delivery can renew the pause. The host samples at most once every 5 seconds. A low or unavailable sample clears the pause. Running passes and direct merges continue.

During a pause, `admitted(signal, true)` should count the passes already running plus free remote slots. `place({ repository, number, localPaused: true })` should return a remote Sandbox or throw `BabysitterPlacementCapacityError`. A local lease waits without installing dependencies or spending the daily pass budget. Without placement, the host defers new passes until the pause ends.

The host health entry for the Agent includes `webhooks`. It counts local intake successes, duplicates and failures since startup, reports the last I/O sample and pause state, and computes `p99Ms` over the last 1,000 successful intakes. It keeps only timings and counts. Each stage has its own percentile.

| Field | Interval |
| --- | --- |
| `route` | From JavaScript route entry through signature verification to local intake. Forwarded deliveries lack this measurement and are excluded from `routeSamples`. |
| `prepare` | Repository observation and payload parsing. |
| `transactionWait` | Opening the transaction, including initialization and inbox clock synchronization. |
| `update` | Looking up the delivery and updating matching pull requests. |
| `persist` | Recording the delivery and committing. Zero for a duplicate. |
| `afterCommit` | Checking default branch repairs, waking the scheduler and preparing the response. |
| `total` | Route entry to prepared intake response, starting at intake for forwarded deliveries. Excludes time before JavaScript handles the request and network time. |


Admission only controls when new work starts. To contain provider commands and native tools, set [Sandbox memory limits](/docs/agents/sandboxes). The preset runs focused local tests and lint and leaves full typechecks and builds to hosted CI, unless a maintainer asks for a bounded local reproduction. After a memory-limit failure, shrink the workload or change the budget before you retry.

## Share the Agent journal

The Babysitter uses the invocation journal assigned to its discovered Agent. Set `agent: { invocations: { databaseUrl: 'file:/var/lib/babysitter/agent-invocations.sqlite' } }` and `console: { authorize: './server/console-authorize.ts' }` in your ViteHub project configuration ([default journal](/docs/agents/invocation-storage#use-the-default-journal)), so the Console and the long-lived worker inspect the same records.

Create `server/console-authorize.ts` to decide which Console users and CLI keys may use the Babysitter sections, as [Limit a user to some sections](/docs/console/access#what-authorize-returns) shows. Every Console call runs it before it reads data.

The worker records and recovers Invocations under `<discovered-agent-name>-worker`, such as `babysitter-worker`, so each Babysitter Agent has its own recovery scope. Other Agents can share the journal without their active Invocations failing. A standalone process host without an assigned journal keeps its own `dataDir/invocations.sqlite`.

## Configure GitHub

Create a GitHub App with read and write access to contents, pull requests, issues, checks (to publish the `babysitter` check run), and Actions (to rerun failed workflow jobs). Subscribe it to pull request, review, review comment, review thread, issue comment, check run, check suite, status, push, and workflow run events. The workflow run event lets [`mainRepair`](#repair-a-red-default-branch) react to a failed run at once. Set its webhook URL to `https://<host>/_vitehub/agents/babysitter/webhooks/github`.

Set these variables on the host, or declare them in `env.server.github`:

| Variable | Purpose |
| --- | --- |
| `VITEHUB_GITHUB_APP_ID` | The App ID. |
| `VITEHUB_GITHUB_PRIVATE_KEY` or `VITEHUB_GITHUB_PRIVATE_KEY_PATH` | The App private key. |
| `VITEHUB_GITHUB_WEBHOOK_SECRET` | The webhook secret. The host rejects deliveries without a valid signature. |
| `VITEHUB_GITHUB_INSTALLATION_ID` | Optional fixed installation, only for `VITEHUB_GITHUB_APP_OWNER`, which it needs. |
| `VITEHUB_GITHUB_APP_OWNER` | Repository owner for the fixed installation, such as `vite-hub`. Server Env field `env.server.github.appOwner`. |
| `VITEHUB_GITHUB_APP_INSTALLATIONS` | Optional JSON object that maps repository owners to installation IDs. Server Env field `env.server.github.appInstallations`. |
| `VITEHUB_AGENT_STATE_URL` | Agent State, such as `file:/var/lib/babysitter/state.sqlite`. Without a configured State URL, a production Node build with a Postgres Database named `default` can use Postgres when the State driver is `auto`; otherwise it uses `.vitehub/data/agent-state.sqlite` relative to the server's working directory. Setting `dataDir` supplies a local `agent-state.sqlite` instead unless you configure another State store. On Postgres State, the pull request inbox stays in a SQLite file in the data directory. |

Declare the fixed ID as `env.server.github.installationId` with `appOwner`; without an owner, startup fails with `FORGE_INVALID_ENV`. Other owners use GitHub App discovery, which needs access to the App API.

The worker (the provider session of a pass) gets no GitHub tokens, only tools bound to its pull request:

- `readRepairState` shows the assigned head and base, the verified publication, the installation status, and whether the claim is valid. It does not query GitHub.
- `pushRepair` returns the verified published `head` with `pushed: true`.
- `readFeedback` reads a comment, review, or inline review comment from the PR's durable snapshot, by `kind` (`comment`, `review`, or `review-comment`) and `id`. Bodies come in pages of at most 16,000 JavaScript string characters; follow `next.offset` and `next.version` until `complete` is true. An edit invalidates the version, and a stale claim cannot read another head. In this release, the full feedback is also in the first context.
- `checkDependencies` lists the manifests, lockfiles, patches, and local dependency files that changed since the last host install, with `current: false` until `refreshDependencies` installs them again.
- `commitRepair` commits with a message and explicit file paths. Workers must use it because the provider sandbox protects Git metadata. Commits use the App's bot identity.
- `readCheckLogs` reads the failed jobs of a GitHub Actions run on the PR head, without color codes or fetch branch listings and capped at the last 4 MB of each job. By default it returns a failure-focused excerpt of at most 200,000 characters with its `includedLineRanges`. Pass `tailLines` for the end of the log or `startLine` and `endLine` for up to 1,000 complete lines. `readBaseCheckLogs` returns the same excerpt for a run on the exact base.

The host install before the provider starts ([Dependency installation](#dependency-installation)):

- accepts the pnpm workspace settings `peerDependencyRules`, `minimumReleaseAge`, and `minimumReleaseAgeExclude`, because they run no code
- accepts HTTPS downloads from `registry.npmjs.org`, `registry.yarnpkg.com`, `pkg.pr.new`, `github.com`, and `codeload.github.com`
- needs local dependencies and workspace patterns inside the checkout
- rejects other registries, network protocols, and custom ports before the package manager runs

For other sources, use `install: false` and prepare dependencies in an isolated workspace.

### Status on the pull request

Follow routine work in the `babysitter` check on the current commit. The host opens a comment when someone needs to act or Babysitter pushes a repair. An approval request names the commit a maintainer needs to approve. When the blocker changes or the PR closes, the host edits the same comment. It skips edits that would leave the text unchanged.

Expand **Last repair** to see what changed on this commit, what the worker verified and a link to the session when available. Both the check and the comment use the same durable outbox, so a failed write retries.

| Babysitter state | Check run |
| --- | --- |
| Queued | `queued` |
| Running | `in_progress` |
| Waiting | `completed`, `neutral` |
| Done | `completed`, `success` |
| Failed | `completed`, `failure` |

A waiting PR ends its run as neutral because the wait can last days, and a spinning check would claim work that is not happening. The title starts with the state and the first line of the result, and **Details** opens the Console session when there is one. Work on a head whose run completed starts a new run.

The check run needs the App's `checks: write` permission. When GitHub answers 403, the host logs `babysitter.status.check_run.forbidden` once and stops writing check runs to that repository until it restarts. The comment still posts. Set `status: { checkRun: false }` to turn the check off, or `status: { comment: false }` to keep only the check.

The host leaves its own `babysitter` check out of every CI and merge decision, so it never waits on itself. Don't make `babysitter` a required check.

## Deploy

Deploy the long-running Babysitter with the Node host on a host with a persistent disk, Git, and the provider CLI. The build fails with `AGENT_B0022` on the Cloudflare, Vercel, and Netlify hosts and with `agent.runtime: 'deno'`, and with `AGENT_B0023` without SQL Agent State. A config check fails first: `agent.runtime: 'deno'` on the Deno host fails with `VITE_HUB_R0087`, and otherwise the default Invocation journal fails with `VITE_HUB_R0132` on the Netlify host or with `agent.runtime: 'deno'`.

It starts with the server. A development server starts it only with `VITEHUB_AGENT_PROCESS_HOSTS=1`, so it does not repair real pull requests by accident.

| Route | Purpose |
| --- | --- |
| `GET /_vitehub/host/health` | Health and the pull request queue: working, ready, waiting, and `parked` (parked by a budget, with the reason). `agents[agentName].scheduler` shows the reconcile that runs and the step it waits on. |
| `GET /_vitehub/host/drain` | Drain status: `accepting`, `draining`, or `drained`. |

The host runs one reconcile at a time. A reconcile that waits longer than 15 minutes stops, logs `babysitter.reconcile.stalled` with the step it waited on, and the next reconcile starts. Until a reconcile finishes again, health reports `degraded` with a `Scheduler` diagnostic and `agents[agentName].scheduler.status` set to `"stalled"`. When no reconcile finishes for 16 minutes while the host accepts work, health also reports `degraded` and sets that field to `"silent"`.

Health still reports the scheduler state when a supplemental read fails or takes more than one second. It omits the unavailable data and adds a `Health data` diagnostic.

To replace the process, send SIGUSR2, wait for the drain route to report `drained`, then restart. Running passes finish first.

SIGTERM, such as `systemctl restart`, does not wait for running passes. It stops new claims and gives the passes the shared [`agent.shutdown.drainMs`](/docs/agents/process-hosts#drain-agent-work-on-stop-signals) budget (default `0`) plus 15 seconds, then the process exits and the passes stop. Commits that a pass already pushed stay. The next process releases the stopped claims, removes their workspaces, and claims those pull requests again from their current head.

## How it works

1. Signed webhooks update a durable pull request inbox in Agent State. GitHub does not retry a delivery that failed or took more than 10 seconds, so every 5 minutes the host asks GitHub to send each failed App delivery again, at most 3 times per event. Results (`*.completed` and `status`) go first, then pull request and push events. It skips progress events, such as `check_run.created`, that a later event of the same run replaces. A one-minute GraphQL listing, with up to 10 repositories of one owner in each request, also finds changes without a webhook. The host reads PRs whose checks stopped running or that closed first, up to 10 per pass, then 3 PRs whose checks still run. With more than 40 repositories, the listing runs every 1.5 seconds per repository instead, to stay within the GraphQL rate limit.
2. When a pull request needs work, the host clones its head and starts one repair pass.
3. After a repair push, the pass ends within 3 minutes and the pull request waits on the pushed head.
4. Known check results, pending checks, and its own push events keep it waiting. New feedback, a new failing check, a conflict, or an unresolved review thread wake it.
5. With `merge: 'direct'`, passing required checks also wake it. The host merges when every check passed, every review thread is resolved, and GitHub reports the pull request clean on the default branch. The only other branch it merges into is the branch of an open parent pull request ([Stacked pull requests](#stacked-pull-requests)).

A draft never merges. With `merge.markDraftsReady`, the host marks a listed author's reviewed draft ready for review; the `ready_for_review` event wakes it and starts workflows that skip drafts. Other drafts wait for a person.

Assessed feedback stays assessed on later heads, so a pull request whose push fixed every finding merges without another pass. Right before a merge, the host rereads the comments, reviews and review threads from GitHub, so feedback whose webhook is late or lost still gets a pass first. Bot issue comments count by identity, so a bot that edits its status comment causes no pass. When the base branch has no required checks, the newest run of every check on the current head must finish before a merge, and a failing GitHub Actions check outside `reviewChecks` blocks it; earlier runs of a rerun check are ignored, and so is a cancelled run beside a finished run of the same check. GitHub creates the checks of a push some seconds after the push, so a head that has no check yet waits up to one minute for its first one, and the host reads the head's checks from GitHub again right before it merges. A repository without CI merges after that minute. When a pass assessed the current head and every feedback item, failing `reviewChecks` alone no longer block the merge.

For a pull request that conflicts with its base, the host merges the base and installs dependencies before a model pass starts, once the same memory and pressure sampling that admits a model pass leaves room for it. It resolves the conflicts that need no judgment itself: independent `package.json` changes, a `pnpm-lock.yaml` regenerated for the merged manifests, and lines that both sides added to the same place in a docs page or package README. When it resolved every conflicted file, the frozen install verifies the merge, and nothing else needs a pass (no failing check from the pull request, no unassessed feedback, no open review thread, no unfinished pass), the host commits the merge and pushes it without a model pass. That push counts toward `dailyPushBudget`, which also caps how often the host pushes this way, but not toward `dailyPassBudget`. Otherwise placement picks where the model runs, the model continues in the prepared tree on this host, and its prompt lists the files the host resolved.

A wait is bound to the head that the pass saw: a new head clears it, and closing the pull request stops work. Wake conditions come from structured evidence about checks, reviews, the base, and mergeability, never the model's text. A wait does not allow a merge. The inbox is private; read it through the health route.

The worker gets `npm_config_verify_deps_before_run=false`, so pnpm does not try to reinstall before each script over the host install, which ran without repository hooks. `driver.env` can override it. A pnpm lockfile that records a `pnpmfileChecksum` installs as is: the host drops the checksum only in its private install copy, because the hook does not run there.

The install in each pass workspace gets only the `PATH`, `HOME`, locale, package manager, and `NODE_OPTIONS` variables, never provider or GitHub credentials. Detected installs run without lifecycle scripts. Custom install commands are trusted host configuration. The model finds the result in `.git/vitehub-install.json`.

Two pull requests that change the same file can both pass checks and still break the base together. Before a direct merge, the host compares the changed files with files changed on the base since the checks ran. On overlap, or when the tested base is unknown, it updates the branch through GitHub and waits for checks on the new head instead. A head that already contains the base tip needs no update. A base that requires up-to-date branches gets the same update when the pull request is only behind it. When GitHub refuses the update, as it does for some stacked pull requests, the host merges the base into a head branch in the same repository through the merges API, after checking that the head did not move. While GitHub Actions has 20 or more queued runs in the repository, the host holds these updates and looks again every 10 minutes, so new runs do not delay the checks of pull requests that are ready.

Failed checks from an older base get up to two retests every six hours, when the base recovered from one of them: the check failed on one of the last 50 base commits, passes on a newer one, and none of the failed checks still fails on the base. A check that is unfinished, cancelled, or never runs on the base proves nothing, so the pull request gets a model pass instead. Neither an update nor a retest starts a model pass.

The queue claims, in order: pull requests whose head branch starts with `mainRepairBranchPrefix`, pull requests with one of `priorityLabels`, pull requests that close issues when `issuePriorityOwner` is set, a pull request with a stored review on its current head, pull requests whose current-head checks all passed, stack parents, then the oldest work.

With `repositoryPriorityMinutes: { "org/core": 10 }`, the queue counts a PR from `org/core` as ten minutes older for that last comparison. A PR from another repository that has waited eleven minutes still comes before a new one from `org/core`. This setting does not add repositories to the filter or change when a retry becomes eligible.

### Stacked pull requests

A stacked pull request has the branch of another open pull request as its base. With `merge.foldStacks`, on by default, the host merges a ready child into its parent's branch. The child is ready by the same rules as a merge into the default branch: the default branch's required checks passed, all feedback is assessed, every review thread is resolved, the `ready` gate allows it, and it is not a draft. GitHub marks the child merged, the parent carries its commits, and the whole stack lands on the default branch with one CI run of the parent. The host emits `babysitter.stack.folded` with the child, the parent, the branch and the head.

- The fold uses a merge commit, so a grandchild keeps its own diff when it moves onto the parent's branch. The parent's merge into the default branch still uses `merge.method`. When the repository does not allow merge commits, the fold uses `merge.method`.
- Only a child and a parent with branches in the repository itself fold. A fork's pull request waits for its parent.
- A repository can run a shorter suite on stacked pull requests, under check names the default branch does not require. `merge.foldChecks`, such as `{ 'acme/app': ['stacked / ci'] }`, names the checks that let such a child fold. A child whose head passed the default branch's required checks folds on those.
- The host folds only into a branch that exactly one open pull request owns. A long-lived branch without an open pull request, such as an integration branch, keeps the old behavior: the child waits there.
- A fold and a merge of the parent never run at the same time, and only one child folds into a parent at a time, so a child never lands on a branch that already merged.
- When the repository deletes merged branches, the host first moves the grandchildren onto the parent's branch. When it keeps them, it moves each grandchild to the parent's branch after the fold. When that parent also merged, the grandchild moves up the chain to the first open pull request's branch, or to the default branch.

Without a fold, when the parent of a stacked pull request merges into the default branch, the host retargets the child to the default branch. Until then the child waits for its parent. With `repairStackChildren: true`, the child gets passes for its own checks, conflicts and feedback in parallel, and waits for the parent once its reviewed head has nothing left to repair.

### Failures from the base branch

With `merge: 'direct'`, the host reads the logs of failing GitHub Actions jobs before a model pass. A job fails *the same way on the base* when the same job fails on the base branch tip in the same step, and the pull request's output names no failure that the base's lacks. A missing log proves nothing. When every failing required check fails the same way on the base, or stopped on a runner or network error, the pull request waits without a pass: it looks again every 15 minutes and is retested once the base passes. A runner or network error gets one branch update for a fresh run, once per head and base and at most hourly. A conflict, a person's feedback, a person's open review thread, or a head branch matching `mainRepairBranchPrefix` still starts a pass. A failing optional check still gets the pass that assesses it.

### Repair a red default branch

Pull request checks often run only fast suites, while the full suites run on the default branch. Two pull requests that each pass can then break the default branch together. With `mainRepair`, the host opens a pull request that repairs it:

```ts [server/agents/babysitter/agent.ts] fragment
mainRepairBranchPrefix: 'repair-main-',
mainRepair: { workflows: ['ci'] },
```

Every 10 minutes per repository, and at once when GitHub delivers a failed `workflow_run`, the host reads the GitHub Actions push runs of `workflows` on the default branch:

1. A running job older than `stuckJobMinutes` (default `90`; `false` turns it off) is stuck, and the host force-cancels its run, so later runs can start.
2. A failed run on the tip is red. When the tip has no finished run, the newest finished run of each workflow counts, if it started after the last repair pull request merged. Cancelled and skipped runs do not count.
3. When it finds a failure, and no repair pull request is open, the host pushes an empty commit on the tip to the branch `<mainRepairBranchPrefix><short SHA of the red commit>` and opens a pull request with the failed jobs. The queue claims it first.

One repair pull request is open at a time. A red commit gets one repair pull request. If branch creation succeeds but the pull request request fails, the host checks for an existing pull request before retrying with that branch. Closed and merged repair pull requests are never reopened. For a same-repository repair branch targeting the watched default branch, the host explicitly authorizes the worker to repair inherited base failures, including when the initial tree equals the base tree. `repositories` limits the check to some of the served repositories. The `filter` must select pull requests that the GitHub App opens, and the App needs `contents: write`, `pull_requests: write`, and `actions: write` to cancel runs. Without the workflow run event, the App still finds a red branch on the next 10 minute check. The journal records each check as `babysitter.main_repair.opened`, `.repair_open`, `.already_attempted`, `.waiting`, `.green`, `.cancelled_stuck`, or `.failed`.

### Open counterpart pull requests

Use direct merges or disable merging. The preset rejects `merge: "auto"` with `counterparts` because GitHub cannot enforce dependency holds. A repeated request for a merged counterpart leaves the source free to merge.

With `counterparts`, a pass on a pull request in a source repository may ask the host to open a matching draft pull request in a repository that owns another layer:

```ts [server/agents/babysitter/agent.ts] fragment
counterparts: {
  targets: { 'acme/core': ['acme/ui'] },
  maintainers: ['octocat'],
},
```

The worker gets no credentials and no tool for another repository. It returns `counterpart: { repository, title, brief, wait }` in its result, and the host decides:

1. Before any write, the host reads the source pull request. It must be open, in the source repository rather than a fork, at the exact head of the pass, and not a main repair or counterpart. Its author must be one of `maintainers`, or a reviewer with write access must have approved that exact head. The target must be listed in `targets` for the source and served by the Babysitter, and the title must be a conventional commit with a scope. A failed authorization or quota check stops the request before the first write.
2. The host opens at most one counterpart pull request per destination at a time, and one new counterpart in a rolling 24 hours across all targets. It counts its reservations in the inbox and its own pull requests on GitHub, so a lost inbox still counts.
3. The head branch is `babysitter/counterpart-<source name>-<number>-<hash>`. The host pushes an empty commit on the default branch tip, opens a draft with the brief quoted as untrusted data, links it from the source pull request, and starts a pass on the draft. A repeated request updates the brief and wakes the same open draft. A missing reservation blocks updates and merges. A closed counterpart stays closed.
4. With `wait: true`, the source pull request waits until the counterpart merges. Closing it without merging keeps the source on hold. A refused request with `wait: true` parks the source for a maintainer.

The host trusts a draft only through its same-repository branch, its own GitHub App login, and a matching reservation, never through the pull request body. A pass on a verified draft gets the brief as untrusted data. The host never marks a counterpart ready, requests auto-merge for it, folds it into a stack, or merges it past failing checks, and merges it only after a reviewer with write access approves its current head. The `filter` must select pull requests that the GitHub App opens, and the App needs `contents: write` and `pull_requests: write` in each target. The journal records `babysitter.counterpart.opened`, `.updated`, `.refused`, `.orphan_reused`, and `.link_failed`.

A required check that never reported on a head whose checks finished 10 minutes ago gets a fresh run once per head every six hours: the host updates a branch that is behind its base, or reruns the head's Actions runs.

`bypassInheritedChecks` lets the host merge past such failures. It maps a repository to the required checks it may skip:

```ts [server/agents/babysitter/agent.ts] fragment
merge: { strategy: 'direct', bypassInheritedChecks: { 'acme/app': ['ci'] } },
```

Before the merge, the host rereads the head's checks, the base branch tip, the branch protection and rulesets, the review decision, and the review threads. It merges only when the named checks fail the same way on the tip, every other check passes, and every other branch rule is known and satisfied. The merge bypasses branch rules, so the GitHub App must be a bypass actor of the ruleset, or the classic protection must not apply to admins. The host records the head, base, and skipped checks in its inbox as `inherited-merge-proof:<repository>#<number>`.

While GitHub still computes mergeability, the host rereads the pull request for a few seconds before it waits. A stored queue entry that fails validation is reported once as `babysitter.inbox.invalid_row` and skipped, so it cannot stop other work or the health route.

### Stop review ping-pong

A repair for one bot finding often gets new findings. `reviewPushBudget` (default `3`) ends that loop per pull request:

- A push is review-driven when its pass had no merge conflict and no failing check outside `reviewChecks`, judged from the GitHub state the pass claimed, not the model's report. A pass that pushes counts once.
- After the budget, bot comments, reviews, and review threads, and failures of `reviewChecks`, no longer wake the pull request. A bot finding whose reviewer labeled it P0 or P1, such as a Codex `P1` badge or a `**P1 · ...**` prefix, still wakes it and needs an assessment before a merge, until the pull request made twice `reviewPushBudget` review-driven pushes.
- A person's comment or review, a failing check outside `reviewChecks`, a merge conflict, and a head someone else pushed still start a pass.
- With `merge: 'direct'`, the host merges when required checks pass, every review thread with a person's comment is resolved, and every comment from a person was assessed. Bot feedback and failed `reviewChecks` do not block it. GitHub branch rules still apply.
- A running `reviewChecks` run no longer holds a pass or the merge.
- Otherwise the pull request parks. Its result and GitHub status say why and what resumes it. Health lists it under `queue.parked` with `budget: "review-push-budget"`.

The budget never excuses a valid P0 or P1. `resolveReviewThread` refuses a `declined` outcome whose reason starts with `P0` or `P1`, so the pass fixes the finding or answers it as disproved, pre-existing or duplicate. A pass may still class a reviewer's P0 or P1 lower. Then its declined answer is posted, the thread stays open, and the pull request does not merge until a person resolves the thread or replies in it, or a later pass fixes it. From 2026-11-07 to 11-13, workers declined 40 findings they classed P0 or P1 themselves, most because the budget was spent, and the pull requests merged with those bugs.

The count lasts for the life of the pull request, in its `reviewPushBudget` inbox record `{ count, heads, minorHeads }`, which the inbox summary also returns. `heads` lists heads the worker pushed and heads that had a pass after the budget was spent.

Review bots rarely run out of findings, but after a few rounds they are mostly edge cases. Three opt-in options settle review sooner:

- `minorReviewRounds: 2` asks each pass to report the highest class of valid finding in the automated reviews of its head, from P0 (security hole, data loss, broken main path) to P3 (style). Two heads in a row with nothing above P2 spend the review push budget. A P0 or P1 starts the count again. `minorHeads` lists those heads.
- `reviewConvergencePushes: 2` adds a prompt block from the second review-driven push on. It asks the pass to check whether a new finding is another case of a class an earlier push fixed, and if so to fix the class at its root in one push or decline the remaining P2 cases.
- `ignoreAssessedBotThreads: true` lets a direct merge and a waiting PR ignore an unresolved thread that only bots commented on, once a pass assessed those comments. A new bot comment still needs a pass, and a thread with a person's comment still blocks. Without it, such threads stop blocking only after the budget is spent.

### In-pass code review

`codeReview: {}` replaces a review bot with a review inside the pass. Before the pass pushes, or for a head no earlier pass reviewed, the worker starts a reviewer subagent (`spawn_agent` in Codex, the Task tool in Claude Code). The reviewer reads the diff against the PR's base and returns a JSON verdict with P0, P1 and P2 findings. The worker checks each finding, fixes the valid P0 and P1 ones, and starts another round for the new commits only after a P0 or a large P1 fix, up to `maxRounds` rounds per pass (default `3`).

Set `codeReview.repositories` to an array of owner/repo names to limit review to those repositories. Names ignore case. An empty array disables review. Omit the list to review all repositories.

A native subagent can inherit the worker's write access. For separate permissions, set `codeReview.review` to an async function. The worker calls `reviewCommit` without arguments. The host calls your function with `{ cwd, base, head, instructions, signal }` for the current commit. Run the reviewer with read-only access, stop on abort and return its JSON verdict as a string. The host enforces `maxRounds` for this tool. Each call reviews the full range.

The review never reaches GitHub. The pass reports it in its result as `codeReview: { head, rounds, verdict, findings }`, the host logs `babysitter.code_review.reported`, and a later pass on the same head is told the head already had its review. The reviewer follows `codeReviewInstructions`, exported from `@vite-hub/presets/babysitter` and adapted from Pullfrog's review mode; `instructions` replaces it. A review bot in `reviewChecks` keeps gating merges until you remove it.

With `merge: 'direct'`, a PR in a selected repository merges only after a pass reviewed its current change and left no P0 or P1 finding open. A PR that is ready to merge without such a review gets a pass first. A new head with the same change, such as one that only merged the base branch, keeps the earlier review. A PR that moves to another base branch gets a new one.

### Limit passes per pull request

`dailyPassBudget` (default `16`) limits model passes per pull request in a rolling 24 hours. Each pass counts once, when it starts. Host work, such as direct merges, CI reruns, and recorded waits, does not count.

When the budget is spent, the host parks the pull request before the next pass until the oldest pass is 24 hours old. The result and GitHub status name that time. Health lists it under `queue.parked` with `budget: "daily-pass-budget"` and `resumeAt`. New feedback before then starts no pass, except these, which also count:

- a person's comment or review that no pass saw yet
- the first failing required check on a head
- a merge conflict on a pull request with no failing check and no open review thread, once per head and base commit
- any other merge conflict, once per head
- a head whose required checks pass, once per head, so a failing optional check cannot hold its merge for a day
- with `dailyPushBudget`, a head whose required checks fail, once for each time the push budget allows a push again
- a pull request with one of `priorityLabels`, which the budget never holds

The inbox stores the `dailyPassBudget` record `{ passes, human, exemptions }`, which the inbox summary also returns. `passes` holds the start time of each pass in the last 24 hours.

### Limit pushes per pull request

`dailyPushBudget` (default `false`) limits repair pushes per pull request in a rolling 24 hours, so review loops cannot add dozens of commits to one pull request. When it is spent:

- `pushRepair` refuses the push and tells the model when the next push is allowed. The model then answers the review threads and reports the current head as reviewed.
- A pass that resolves a merge conflict still pushes, and so does a pull request with one of `priorityLabels`.
- A pull request whose required checks fail may still push once every two hours, so a validated CI repair does not wait a day. Between those pushes, the host parks it without a pass. Health lists it under `queue.parked` with `budget: "daily-push-budget"` and `resumeAt`. A person's comment or review or a merge conflict still starts a pass.
- The prompt says whether the pass can push. When required checks fail, it also asks the model to fix them before review findings.
- With `merge: 'direct'`, a reviewed head with failing required checks waits only while the budget refuses its push, and then gets the pass that repairs it.

The inbox keeps the push times in the `repair-pushes:<repository>#<number>` meta entry.

### Dependency installation

Detected installs share `install.concurrency` slots (two by default). A pass waits up to ten minutes for a slot and keeps its checkout meanwhile.

By default, installation is optional. On failure, the pass continues without dependencies, and `.git/vitehub-install.json` records `"status": "failed"` with the reason. The model then repairs the lockfile or manifests when they caused it, or relies on hosted CI and names the failure in its result. After a failed install, `commitRepair` does not check dependencies against the install. An unresolved dependency conflict in a prepared merge still needs `refreshDependencies` before validation.

`install: { refreshes }` limits `refreshDependencies` calls in one pass. A further call returns a tool error that tells the model to commit its dependency fixes and let hosted CI validate them; `commitRepair` then skips the local dependency check. A retryable install failure, such as a network error, does not count. A second call while an install runs waits for that install instead of starting another.

With `install: { required: true }`, a failed install parks the pull request:

- Invalid installation inputs wait durably with no timer retry. Fix them, then push a new head or comment to resume.
- Installer capacity, filesystem, and package-manager failures retry after five minutes.
- A lockfile that the frozen install rejects (such as `ERR_PNPM_OUTDATED_LOCKFILE`) gets one more pass on the same head, on this host without dependencies. The install error comes in a `<dependency-install-failure>` block, so the model can repair the lockfile.

On Linux, a detected pnpm install reuses `node_modules` trees of an earlier pass when the repository identity, lockfile, workspace file, package manifests, `.npmrc` files, patches, and Node version match:

- Trees are copied with independent writable inodes, copy-on-write when supported.
- A frozen offline install checks the copy; on failure, a clean install runs.
- Passes that need the same trees wait for the first install.
- The cache directory is `BABYSITTER_INSTALL_CACHE`, or `vitehub-install-cache` in the temporary directory. It keeps `BABYSITTER_INSTALL_CACHE_ENTRIES` entries, or 8.
- `install: { cache: false }` turns it off.

When the process temporary directory is inside the service working directory, the host removes pass workspaces and pass temporary directories left by an earlier process at startup.

### Warm workspaces

By default, every pass clones the repository's default branch and the PR's base branch, copies the clone into a new provider workspace, and installs dependencies before the model starts. With `warmWorkspaces: true`, each open PR keeps one entry in `<dataDir>/pr-workspaces`: the host clone and the provider workspace, which becomes the Driver's `cwd`.

- A pass keeps the workspace when the previous pass finished without an error, it starts on the head that pass pushed or left, and the tracked tree is clean. `node_modules` and build caches stay, and the install is skipped while `.git/vitehub-install.json` matches the dependency inputs.
- Any other pass empties the workspace and checks the head out again. All entries install from one pnpm store and metadata cache in `<dataDir>/pnpm-store`, so the install copies packages instead of downloading them.
- The provider's `.git` is always a fresh copy of the host clone without credentials or hooks. The host clone is fetched instead of cloned.
- A pass that ends without recording its result, such as after a crash, leaves the workspace marked failed, so the next pass resets it.
- Entries go when the PR closes or leaves the filter, after `idleDays` (default `7`) without a pass, and least recently used first while they use more than `budgetGb` (default `60`) or the disk has less than `minFreePercent` (default `15`) free. The host sweeps at startup and every `sweepMinutes` (default `60`).
- Passes placed in a Sandbox keep using the Sandbox workspace.

`warmWorkspaces: { resumeThreads: true }` continues the previous pass's provider thread instead of starting a new one, so the model does not read the PR and the code again. It needs a kept workspace, a previous pass that pushed or recorded a wait, and the same base commit, release and model. The resumed pass still gets the full current snapshot, with a note that it continues the previous session. The host keeps only the session that the next pass can resume, and deletes it when the PR's workspace goes. Without `resumeThreads`, the host stores no provider session. `babysitter.owner.finished` reports the configured `model`, `workspace`, `workspace_reason`, `workspace_ms`, `resumed`, and `session_reason`.

### Health and prerequisites

Before model admission, the host checks for Git, and Corepack when it installs automatically. A missing tool shows in health with a `host-prerequisite` reason and an install action. Success is cached five minutes; failure retries after thirty seconds. Webhook intake and reconciliation stay available. A wait for installer capacity has the durable reason code `install-capacity` and uses no model repair attempt.

Health shows:

- runnable work in `queue.ready`, separate from retries in `queue.scheduled`
- `queue.oldestReadyAgeMs`, suppressed open PRs, and blocker counts, which can overlap (a timed wait can also wait for installer capacity)
- the application `release` and `framework.buildRevision` (a content fingerprint of the installed Agent build), which identify different code
- `admission.accepting`, the current state. `admission.history.lastSkip` and the compatibility field `admission.lastSkip` describe a past skip.

### Token admission estimates

`admission.inputTokens.hourly` and `admission.inputTokens.daily` are best-effort thresholds over usage kept in the Invocation journal, not hard host budgets or billing caps. Health calls this accounting `best-effort-retained-journal`.

- The host samples at most once per minute and caches each Invocation's largest input-token value at its latest update.
- The journal API includes active observations.
- A scan can miss concurrent writes during pagination until a later scan. Retention and host restarts can lose usage permanently.
- The standalone journal keeps 5,000 terminal records.
- Read errors show in health diagnostics and do not block admission.

For a hard cap, use provider-side spending limits.
