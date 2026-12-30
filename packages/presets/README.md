# @vite-hub/presets

[![npm version](https://img.shields.io/npm/v/@vite-hub/presets)](https://npmx.dev/package/@vite-hub/presets)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/presets)](https://npmx.dev/package/@vite-hub/presets)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/presets` contains ready-made Agents that are built from ViteHub
primitives. Each preset is a subpath. The package depends on
[`@vite-hub/agent`](../agent/README.md); the Agent package does not know these presets.

Most applications use the `vite-hub/presets/*` imports of the `vite-hub` framework distribution. User docs: [Agent presets](https://vitehub.dev/docs/presets).

| Import | Preset |
| --- | --- |
| `@vite-hub/presets/babysitter` | Repairs selected pull requests and merges them when the policy allows it. |
| `@vite-hub/presets/babysitter/server` | The Babysitter runtime for a custom process host. |
| `@vite-hub/presets/labeller` | Labels Gmail messages with ordered rules, then a constrained Jev choice. |
| `@vite-hub/presets/workspace` | Reads mounted Sources and cites files at their verified GitHub revision. |

## Primitives that the presets use

- `@vite-hub/agent/process`: `withAgentProcessHost()` attaches the Babysitter host.
  The `vitehub.agent` field of this package.json tells the Vite plugin which subpaths
  attach a process host or select a provider Driver.
- `@vite-hub/channels/server`: `channelEnv()` and `channelEnvValue()` read the Server Env of a
  built-in Channel.
- `@vite-hub/agent/channels`: `channelMessageContextKey` reads the Channel message in `intercept`.
- `@vite-hub/agent`: the Babysitter worker builds its Agent from the configured one with
  `agentSettings()`, removes the host GitHub token with `withoutForgeAccess()`, and reaches the
  provider Sandbox with `activeProviderSandbox()`.

## Labeller

```ts
import { labeller } from "@vite-hub/presets/labeller"
```

See the [Labeller docs](https://vitehub.dev/docs/presets/labeller).

## Workspace preset

```ts
import workspace from "@vite-hub/presets/workspace"
```

See the [workspace preset docs](https://vitehub.dev/docs/presets/workspace).

## Babysitter

Import `babysitter` from `@vite-hub/presets/babysitter`, or
`vite-hub/presets/babysitter` in an application. It repairs selected pull
requests, addresses human and bot review feedback, and parks while checks run.
Its workflow options are the GitHub Channel `filter`, lifecycle labels, the provider
`driver`, and the `merge` policy:

```ts
import { defineAgent } from "@vite-hub/agent"
import { babysitter } from "@vite-hub/presets/babysitter"

export default defineAgent({
  extends: babysitter,
  options: {
    filter: { repository: { allow: ["acme/app"] } },
    lifecycle: {
      labels: { require: ["agent:repair"], deny: ["agent:paused"] },
    },
    driver: "codex",
    merge: false,
    concurrency: 2,
  },
  driver: { model: "your-codex-model" },
})
```

See the [Babysitter docs](https://vitehub.dev/docs/presets/babysitter) for filters, labels, merge policies, budgets, stacked pull requests, base failures, warm workspaces, GitHub App setup, status comments, and deployment. The sections below record behavior and contributor invariants not covered there.

`lifecycle.approval: true` also selects a pull request that the author allow
lists leave out, such as an outside contributor's, once a reviewer with write
access approves its current head. Approving is then the only step: the
Babysitter repairs the PR and merges it. The approval carries over to heads the
Babysitter builds on the approved commit, so its own repairs need no new
review. A push by anyone else drops the PR until the next approval. The
Babysitter pushes to a fork's branch with its base repository's App
installation, which GitHub allows when the author lets maintainers edit the PR.
`ready: "approved-if-outside"` also accepts a head that the Babysitter built on
the approved commit.

### Host install and repair invariants

Set `codeReview: {}` to ask a reviewer subagent to check the commit
each pass leaves. The worker fixes valid P0 and P1 findings and keeps the review
off GitHub. Review is off by default. Set `maxRounds` to change the limit of
three rounds per pass and `instructions` to replace the exported
`codeReviewInstructions`.

Set `codeReview.repositories` to a list of owner/repo names to limit review.
An empty list disables it. By default the subagent can inherit the worker's
permissions. Set `codeReview.review` to run a reviewer with separate permissions.
The host supplies the checkout path, base, current head, instructions and abort
signal. The callback must enforce read-only access and return the review as a
JSON string. The worker calls `reviewCommit` with no arguments for each round.

`install` defaults to `true` and requires Git and Corepack in the trusted host
PATH (install Corepack separately on Node 25 and newer). Installers run one at a
time per host process, disable lifecycle scripts, repository package-manager
hooks, plugins, and binary delegation, require an official package-manager
version (npm 7 or newer, or a pinned default when omitted), use the trusted npm
registry, and ignore checkout environment files.

Dependency manifests and lockfiles are checked for local sources that escape the checkout, including encoded paths and symlinks. Project `.npmrc` and pnpm workspace configuration accept dependency declarations, peer and hoisting settings, and build allowlists. Other settings, including filesystem locations and package-manager extensions, are rejected before host installation. Supported configuration is fingerprinted so changes require a dependency refresh. npm accepts either `package-lock.json` or `npm-shrinkwrap.json`, and the boolean lockfile-shaping settings `legacy-peer-deps` and `install-links`.
Validation follows configured workspace patterns and referenced local packages; unrelated nested projects are excluded. pnpm workspaces without a root manifest use the pinned pnpm default. Executable fetch protocols such as Yarn `exec:`, Git dependencies that prepare remote projects, and unsupported source protocols are rejected before Corepack runs. Use registry packages or HTTPS archives instead, or set `install: false` when dependencies must be prepared in the provider sandbox.
Local package source files, archives, and patch files contribute their contents and executable mode to the dependency fingerprint. Local package source trees require regular files and directories; installed modules and Git metadata are excluded. Host installation reads a validated snapshot inside protected Git metadata, so provider writes cannot alter package-manager configuration or dependency sources after validation. The package-manager cache has its own CommonJS scope even in an ESM checkout. The host reconciles generated dependency outputs and rejects a refresh if the live dependency inputs changed. Workspace links continue to point to the live checkout.
Validation refreshes generated linked commands in reused input snapshots. A changed or deleted command requires a dependency refresh; tracked commands retain their commit snapshot.
Refresh reconciles all managed outputs. Switching to Yarn PnP removes obsolete root and workspace `node_modules`; switching away removes generated `.pnp.*` and Yarn cache state while preserving Yarn source configuration.
Yarn `~/` patch selectors resolve from the project root after decoding. Other local patch selectors are rejected because Yarn can resolve them inside a parent package filesystem. Each grouped lockfile
descriptor is checked. Workspace glob matches must stay inside the checkout after
symlink resolution. Trusted GitHub release archives use the HTTPS archive path.
Workers call `commitRepair` with a message and explicit repair paths, then
`pushRepair`. The host commits because the provider sandbox protects Git metadata. For a
conflicting PR, the host first prepares a merge against the exact base commit.
Installation runs after merge preparation. The worker resolves dependency conflicts and calls `refreshDependencies` before validation, then commits through the same tool. Changing dependency inputs requires another refresh and validation before committing. `commitRepair` rejects a base merge whose result undoes changes the base made since the PR branched: lines the base added that the result lacks, or lines the base removed that it brings back. Lockfiles are exempt because the host regenerates them. When the PR deliberately replaces such a change, the worker passes the file in `baseOverrides` with a reason, and the merge commit message lists it. The same check runs for the PR's side: a result that lacks lines the PR added, or brings back lines the PR removed, is rejected unless the worker passes the file in `prOverrides` with a reason. The PR-side check skips a host resolution only if its staged entry is unchanged.
Unattended Codex runs preauthorize only the assigned host tools. Capability checks
still run on the host, and the native shell keeps its edit sandbox.

A direct merge request pins the head SHA, so a concurrent push makes GitHub reject it. Direct merges use GitHub's asynchronous API, including native stacks. The inbox
records the request UUID and waits for GitHub to confirm a merge. Finished owners
release their queue lease while preserving any unresolved merge attempt. Expired
GitHub request results re-enter the current head's normal merge gates. An enqueued request retains its fence until the PR closes, merges, or changes head, because queue absence and removal timeline commits do not identify the accepted request safely. The one exception is a removal by GitHub's queue itself, for failed checks, a conflict, a timeout, or another failed PR of its stack: two hours later, if that is still the last queue event, the head passes the normal merge gates again before a new request. After the third such removal of a head, or a removal by a person, the Babysitter does not request that head again, and its status asks a maintainer to add the PR to the queue or push a commit. Any other removal, including one with a reason the Babysitter does not know, counts as unexplained and gets the same status 30 minutes after the removal. Without a removal on record, the 30 minutes count from the request.

### Fork PRs, waits, and recovery

GitHub refuses App pushes to a fork, so a fork PR whose base changed its files, or that needs a retest on the current base, is closed and reopened instead, at most hourly. Its `pull_request` workflows then run again on the merge with the current base. GitHub lists no pull request on a fork's Actions runs, so the host matches the workflow run to the fork branch and head, then uses base branch activity before the run was created. Push runs do not count. The host records the close first and recovers an interrupted reopen only when its own GitHub identity closed the PR.

`forkHeadBranches` (off by default), such as
`{ "acme/app": "preview/pr-{number}" }`, is for required checks that run only on
pushes to the repository, like pkg.pr.new. Such a check never reports on a fork
PR's head. When it is missing, the host pushes the head to that branch, once per
head. A push runs the workflow files of the pushed commit with the repository's
permissions, so the host first rereads GitHub and pushes only when a reviewer with
write access approved that exact head, no change request stands, and any local
action, reusable workflow, or workflow triggered by pushing or creating that
branch still matches the live base. It moves and deletes only a
branch it created, and deletes it once the PR closes.

An external wait without a dependency retries after two hours, or after the
three-hour cooldown if the head spent its no-progress budget. A service can
recover without a GitHub event. Only set `wait.requiresHuman: true` when a
person must act. Omit `wait.wake` and `reviewedHead` in that case. Once checks
have settled without failures or conflicts, the host waits for feedback, a
change to the head or base, or a new failure. A human action never records a
review. A head already reviewed can still merge when its gates open.

With `ciRecovery: false`, the host can also retain a diagnosis after a pass
parks on a failed GitHub Actions job. This applies to a single failure showing
an npm 404 for an unscoped public tarball. The repository must be public, the PR
must leave dependency files unchanged, and the base pnpm catalog must list that
version or allow the patch update. Every three hours the host checks the same
tarball with an unauthenticated HEAD request to the npm registry. A 200 updates
the PR status once to suggest a manual rerun. The check remains failed until
GitHub reports otherwise. New job evidence or feedback reopens the work.

### Host coordination, status delivery, and claims

Use `{ mode: "replace", value: "..." }` on `driver.instructions` to replace the complete instruction document. With a ViteHub Database, one server at a time runs the process host, and another server takes over about 30 seconds after it stops. PR leases in the inbox end on the clock of the Agent State database, not on the server clock. Without `filter.repository.allow`, discovery skips archived repositories and `filter.repository.deny`.

With `warmWorkspaces: { resumeThreads: true }`, the host stores the provider session in `provider-sessions.sqlite`. It deletes the session of every pass that cannot be resumed, and the last one when the PR's workspace goes. Without `resumeThreads`, it stores no provider session.

Pass results and their GitHub status deliveries commit in one inbox transaction.
The host publishes the saved result through its verified GitHub identity, retries
failed delivery after restart, and compares delivery versions before clearing an
entry. Delivery claims are atomic across hosts and expire after five minutes if
a host stops. Active writers renew their leases until publication settles, even
when the twenty-second deadline requests cancellation. Up to five publications
run outside queue reconciliation and remain tracked during process drain.
Deferred repair heads yield the bounded batch to other PRs. Saved results use
separate activity run IDs so completed invocations can publish their wait reason.
The inbox identifies its own activity by the host's immutable GitHub App ID.
An App rename cannot turn status updates into new repair feedback. Stored and
hydrated snapshots exclude those activity comments while retaining ordinary feedback.
New same-head feedback discards obsolete saved results. Confirmed repair-head and
closure transitions retain their result. If a writer settles after another host
replaces its expired lease, the latest settled result is requeued with a fresh
activity identity. A late saved-status write during an active worker queues a
running projection bound to that worker's claim. Its correction can publish
before the pass finishes, while an obsolete claim cannot authorize it.
GitHub comment writes cannot be fenced: a lease cannot
revoke an HTTP write already accepted by GitHub. A crashed writer's marker
expires fifteen minutes after its last delivery lease. Corrective replay stops
at that deadline. If an expired writer later settles in a live process, the host
queues the latest status again. An unobserved remote write after the deadline
can still overwrite the comment. Channels serialize activity publication by PR target before resolving credentials.
Separate token callbacks and token rotation cannot split that queue. Credential
resolution and read stages have thirty-second bounds. Caller cancellation can
shorten them, and a stalled credential or lookup callback releases the local queue
even when it ignores cancellation. An already-started write requests cancellation
at the deadline but retains target ordering and its durable delivery lease until
the actual transport settles. A custom transport that never settles after
cancellation can hold that target queue. Waiting comments
include the blocker reason. A confirmed repair result waits for its head webhook
if that webhook arrives after the pass finishes.

Known worker setup failures receive one recovery attempt per Agent `version` and
PR head. Bump an explicit version with each deployed Agent release. An Agent without
a version uses the installed package build identity, which changes with package
source and dependency updates even when preview builds reuse a manifest version.
Hosts that run package sources compute the same fingerprint at startup. The wake and release marker
commit together, so restarting the same release cannot repeat the wake. Timed
retries, check dependencies, and maintainer credential blockers keep their existing
wake conditions. Health can reuse admission accounting for at most two minutes
and reports its observation time; dispatch shares a fresh accounting read.

Each pass uses a disposable provider workspace with unattended edit permission; native permission escalation is denied without prompting, and the provider does not run in full-access mode. With `merge: "auto"`, the worker may call `requestAutoMerge`, which requests GitHub native auto-merge. Otherwise the worker has no merge tool and the host rejects auto-merge operations. Workers never merge directly or delete branches.

Before a repair push, the host durably associates the exact candidate commit with
its active claim. Check and status webhooks for that commit are retained even when
they arrive before the source-push and synchronize webhooks. This association does
not count as a successful push and expires with the claim. A wait after several
repair pushes retains every verified push receipt, including when host admission
closes during a provider retry.
When a candidate becomes the PR head, earlier unpublished candidates stop accepting
CI evidence. Later pending candidates and separately verified push receipts remain valid.

On interruption, `babysitter.owner.cancelled` reports `repair_pushed` and lists
changed evidence in `evidence_changes` when available. After a verified push,
both this event and `babysitter.owner.finished` include the last `pushed_head`.
A review that arrives during the push remains pending on that head.

A pass can resolve several addressed review threads without cancelling itself
when its own resolution webhooks arrive. New comments and external thread reopens
still revoke further repair operations.

## Babysitter GitHub host

`createGitHubHost()` from `@vite-hub/presets/babysitter/server` is the GitHub host that `createBabysitterRuntime()` takes. Use it to resolve GitHub App or fallback credentials, call GitHub through `@vite-hub/forge`, and run against an exact pull-request head in a temporary checkout. With App credentials, the host commits and comments as the App's bot, such as `my-app[bot]` with its noreply email. The host resolves the identity from the credentials it uses for that repository. Set `identity: { login, email, appId }` only for a token without an App. `withPullRequestCheckout()` uses Git over HTTPS, fetches the source branch directly, verifies the requested head, and removes the checkout contents after success, failure, cancellation, or timeout. Cleanup is best effort and preserves the callback result or error if filesystem discovery or deletion fails. Cleanup retains an empty temporary directory because removing its pathname could delete a concurrent replacement. Checkout and push operations need Git but do not need the GitHub CLI. Include `headRepository` and `headRef` to make an ordinary `git push` target the pull request's source branch. The callback keeps base repository access for reads from `origin`; use its `push()` after long-running work so the host resolves fresh source repository credentials before pushing. Push checks that the repair descends from the last verified head and uses a lease to reject a changed source branch. It returns the pushed SHA and advances the lease for later pushes in the same callback. Pass the Agent Invocation's abort signal and use the callback signal for work inside the checkout:

```ts fragment
await github.withPullRequestCheckout(pullRequest, async ({ env, path, push, signal }) => {
  await runAgent({ cwd: path, env, signal })
  await push()
}, { signal: invocation.abortSignal, timeout: 60_000 })
```

For a provider that materializes a separate working directory, call `checkout.prepareWorkspace(cwd)` from the provider launch hook, then `checkout.push(cwd)` from the host after reviewing the result. The host imports the exact commit without credentials and pushes it from the original trusted clone, so provider Git configuration cannot control the authenticated push. Preparation copies the independent PR clone's Git history and push destination, removes old target metadata and saved credential/header configuration, and leaves the original clone unchanged. These helpers apply only to prepared GitHub PR checkouts; other workspace types do not receive Git metadata. Keep host credentials out of the provider environment when push authority belongs to the host.

`access()` and `forge()` accept the same `signal` and `timeout` controls. Pass them whenever the operation belongs to an Agent Invocation so credential resolution and token refresh stop on cancellation. `forge({ repository })` returns a `forges` GitHub provider with that repository's credentials, with every Forge verb and `graphql()`. Create one for each operation, because installation tokens expire after one hour. Import `forges` errors such as `RateLimitedError` from `@vite-hub/forge`, so that `instanceof` matches the bundled classes. `rateLimit()` returns the most constrained GitHub rate limit that recent Forge responses reported, or undefined before the first response. Set `timeout` on `createGitHubHost()` to change the 60-second Forge request limit. Providers from `forge()` revalidate repeated GETs with `If-None-Match`; an unchanged response comes back as a `304` that GitHub does not count against the rate limit. Entries are kept per App installation, so they outlast token rotation. Set `conditionalRequests: false` on `createGitHubHost()` to turn this off. The `credentials` callback receives the target `repository` and scoped `signal`. Select that repository's App installation in the callback and pass the signal to secret-manager or network requests. `host.channel()` also resolves credentials for each activity or delivery target repository. Unscoped `access()` calls omit `repository`, so the callback should supply its default credentials. `access({ minLifetime })` mints a new App installation token when the cached one expires within that many milliseconds. `host.channel()` passes it for Provider Driver runs. `access({ repository })` returns Git credentials for that repository only, in `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`. An unscoped `env` has `GH_TOKEN` but no Git credentials.

`host.channel({ activity: true })` is a github() Channel whose `app.token` comes from `host.access({ repository })`. It shares the host's credentials, login, and immutable App ID, and it gives its Agent forge access. App-owned activity keeps the original managed comment across App renames and process restarts. Babysitter skips edits that leave the visible text unchanged. Historical duplicates are left alone.
A provider `env` resolver can call `host.environment()` inside
`withPullRequestCheckout()`. The environment binds to that callback's checkout,
including concurrent callbacks. Await the entire agent run before returning.
Use `defineAgent({ extends: agent, name, workspace })` to bind the workspace
without rebuilding driver configuration.
