---
title: Forge server API
description: Call a Forge as your GitHub App or with a token, give a token to git or gh, know who the App is, and use the building blocks of @vite-hub/forge.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

Import `useForge()` and `checkForge()` from `vite-hub/forge`. It re-exports `@vite-hub/forge`.

| Call | Returns |
| --- | --- |
| `useForge({ forge, baseUrl, env, fetch, userAgent, conditionalRequests })` | The Forge of this deployment. `forge` defaults to `"github"`. `env` defaults to the active Cloudflare bindings, then `process.env`. `userAgent` defaults to `vitehub` on every host. On Cloudflare Workers, the `forges` library sends no `User-Agent` of its own, and GitHub refuses a request without one. Throws `FORGE_MISSING_ENV` or `FORGE_INVALID_ENV` when the env cannot work. |
| `checkForge({ forge, baseUrl, env })` | Checks the same env and sends no request. Returns `[undefined, { kind, auth, user }]` when local configuration is valid, where `user` says whether `forge.user` is set,, else `[error, undefined]` with `FORGE_MISSING_ENV` or `FORGE_INVALID_ENV`. It checks the base URL and verifies that the inline or file-based GitHub App private key can sign. It does not check that the forge accepts the credentials. |
| `forge.kind`, `forge.auth`, `forge.baseUrl` | The Forge, `"app"` or `"token"`, and the API base. |
| `forge.token({ repository, installation, refresh, minLifetime, signal })` | `[error, { token, expiresAt }]`. With a GitHub App, an installation token for `installation`, such as `installation.id` of a webhook delivery, else for the owner of `repository` (see [Installations](/docs/forge/configure#installations)), or for `VITEHUB_GITHUB_INSTALLATION_ID` without `repository`. |
| `forge.provider({ repository, installation, refresh, minLifetime, signal })` | `[error, provider]`, a `forges` provider that sends `token()`. A GitHub provider has `graphql()`. |
| `forge.app({ signal })` | `[error, { id, slug, login, email }]` of the GitHub App. Throws `FORGE_NOT_APP` with a token. |
| `forge.user` | GitHub App user-to-server tokens, to act as a person who authorized the App. `undefined` unless the Forge is GitHub and `VITEHUB_GITHUB_CLIENT_ID` and `VITEHUB_GITHUB_CLIENT_SECRET` are set. See [Act as a person](#act-as-a-person). |
| `forge.user.authorizeUrl({ redirectUri, state })` | The GitHub page that asks the person to authorize the App. On GitHub Enterprise Server, the web host of the API base. |
| `forge.user.exchange({ code, redirectUri, signal })`, `forge.user.refresh({ refreshToken, signal })` | `[error, { token, expiresAt, refreshToken, refreshTokenExpiresAt, login, id }]`. `login` and `id` come from `GET /user` with the new token. The expiries are `undefined` when the App has user token expiry off. Errors are `FORGE_USER_AUTH_FAILED` and `FORGE_REQUEST_FAILED`. |
| `forge.user.provider({ token })` | A `forges` GitHub provider that sends the user token. |

`baseUrl` is the API base for GitHub Enterprise Server, or the instance root for GitLab, Forgejo, and Gitea. A cancelled call rejects with the abort reason.

## Check the setup

Use `checkForge()` on a Setup page or before a job, so a missing key shows its fix instead of a thrown error.

```ts [server/api/setup.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { checkForge } from 'vite-hub/forge'

export default defineEventHandler(async () => {
  const [error, forge] = await checkForge()
  if (error) return { forge: { configured: false, fix: error.fix } }
  return { forge: { configured: true, auth: forge.auth } }
})
```

## Call the API as the App

`provider()` returns a [`forges`](https://forges.link) client that sends the installation token of the repository:

```ts [server/api/issues.post.ts]
import { defineEventHandler, HTTPError } from 'vite-hub/server'
import { useForge } from 'vite-hub/forge'

export default defineEventHandler(async () => {
  const [error, github] = await useForge().provider({ repository: 'acme/web' })
  if (error) throw new HTTPError({ status: 502, message: error.why })

  const { data } = await github.request<{ html_url: string }>('POST', '/repos/acme/web/issues', {
    body: { title: 'Nightly build failed' },
  })
  return { url: data.html_url }
})
```

A GitHub provider also has `graphql()`. Get a new provider for each job, because an installation token expires. See [Limits](/docs/forge/limits-and-errors#limits).

A GitHub provider sends a repeated `GET` with `If-None-Match` and the ETag of the last response. When nothing changed, GitHub answers `304 Not Modified`, which doesn't count against the rate limit, and the provider returns the body it kept. Each page of a list is kept on its own. The bodies live in memory, up to 32 MiB per process, and are kept per App installation, so they outlast the hourly token rotation. Every read still goes to GitHub, so a kept body is never returned unless GitHub says it is current. Turn it off with `useForge({ conditionalRequests: false })`.

## Give a token to git or gh

`token()` returns the token itself:

```ts [server/utils/github-env.ts]
import { useForge } from 'vite-hub/forge'

export async function githubEnv(repository: string) {
  const [error, token] = await useForge().token({ repository })
  if (error) return error
  return { GH_TOKEN: token.token }
}
```

`expiresAt` is the expiry of an installation token. It is `undefined` for `VITEHUB_GITHUB_TOKEN`. Pass `refresh: true` to mint a new token before the cached one expires. Pass `minLifetime` in milliseconds when the token must stay valid for a long job, such as a `git` clone that keeps it for 55 minutes. The default is one minute.

## Know who the App is

`app()` returns the App ID, its slug, its bot login, such as `acme-bot[bot]`, and the bot's commit email, such as `41898282+acme-bot[bot]@users.noreply.github.com`. GitHub shows commits with that email as the App's. ViteHub caches the identity with the bot user ID. If the bot user lookup fails, `app()` returns the plain noreply email without the user ID and retries on the next call. Use the login to find comments that the App wrote:

```ts [server/utils/github-bot.ts]
import { useForge } from 'vite-hub/forge'

export async function botLogin() {
  const [error, app] = await useForge().app()
  if (error) throw error
  return app.login
}
```

## Act as a person

With the client ID and secret of the GitHub App, `forge.user` gets a token that acts as a person. A review or comment uses their name, not the App's.

Before redirecting to `authorizeUrl()`, generate a random `state` and save it in the current browser session on the server. In the callback, use a session function that reads and deletes the saved state in one operation. It must return `undefined` if the state expired or was already used.

```ts [server/utils/github-callback.ts]
import { getQuery, HTTPError } from 'vite-hub/server'
import { useForge } from 'vite-hub/forge'
import type { H3Event } from 'vite-hub/server'

export async function exchangeGitHubCode(
  event: H3Event,
  takeSessionState: (event: H3Event) => Promise<string | undefined>,
) {
  const user = useForge().user
  if (!user) throw new HTTPError({ status: 404 })
  const { code, state } = getQuery(event)
  if (typeof code !== 'string' || !code || typeof state !== 'string' || !state) {
    throw new HTTPError({ status: 400 })
  }
  const expectedState = await takeSessionState(event)
  if (state !== expectedState) throw new HTTPError({ status: 400 })
  const [error, grant] = await user.exchange({ code, redirectUri: 'https://app.example.com/api/github/callback' })
  if (error) throw new HTTPError({ status: 400, message: error.why })
  return grant
}
```

Use the same redirect URI in `authorizeUrl()` and `exchange()`. Keep the grant on the server. Use the stored user token to call the API as that person:

```ts
import { useForge } from 'vite-hub/forge'

export async function approveReview(token: string) {
  const user = useForge().user
  if (!user) throw new Error('GitHub user authorization is not configured.')
  return user.provider({ token }).request('POST', '/repos/acme/web/pulls/1/reviews', {
    body: { event: 'APPROVE', body: 'Looks good.' },
  })
}
```

A user token expires after 8 hours when the App has user token expiry on. Trade the refresh token for a new one with `refresh({ refreshToken })`. GitHub revokes the old refresh token, so store the new one. GitHub answers a wrong code or refresh token with HTTP 200 and an `error` field, and `forge.user` returns it as `FORGE_USER_AUTH_FAILED`.

## Use GitLab, Forgejo, or Gitea

Pass `forge`: `'gitlab'`, `'forgejo'`, or `'gitea'`. The provider type follows it:

```ts [server/utils/gitlab.ts]
import { useForge } from 'vite-hub/forge'

export async function gitlab() {
  const [error, provider] = await useForge({ forge: 'gitlab' }).provider()
  if (error) throw error
  return provider
}
```

## Name the build of a page

A preview can say which repository and commit it was built from, so a tool on the page can find the pull request. `@vite-hub/forge/build/node` reads the build at build time, and `@vite-hub/forge/build` writes and reads the `<meta name="vitehub:build">` tag. The second import has no Node code, so a browser script or a Worker can use it.

```ts [modules/build-meta.ts]
import { defineNuxtModule } from 'nuxt/kit'
import { buildMetaContent, buildMetaName, readForgeBuild } from '@vite-hub/forge/build/node'

export default defineNuxtModule({
  async setup(_, nuxt) {
    const content = buildMetaContent(await readForgeBuild(nuxt.options.rootDir))
    if (content) nuxt.options.app.head.meta = [...(nuxt.options.app.head.meta ?? []), { name: buildMetaName, content }]
  },
})
```

| Import | Returns |
| --- | --- |
| `readForgeBuild(root, env)` | `{ commit, branch, repository, pullRequest }` from the CI or host, else from Git. `VITEHUB_BUILD_COMMIT`, `VITEHUB_BUILD_BRANCH` and `VITEHUB_BUILD_REPOSITORY` each replace their own field, for builds without CI variables or `.git`, such as a Docker build. From `@vite-hub/forge/build/node`. |
| `buildMetaContent(build)` | `{"repository":"acme/web","commit":"<sha>"}` for the meta tag, or `undefined` without a repository and a full commit SHA. |
| `parseBuildMeta(content)`, `buildIdentity(build)` | `{ repository, commit }`, or `undefined` when the value is missing or malformed. |
| `buildMetaName` | `"vitehub:build"`. |

The tag is a claim from the page. Check it against the Forge before you act on it, for example by finding a deployment of that commit at the page's origin. In GitHub Actions on a `pull_request` event, `readForgeBuild` takes the head commit from the event payload, not `GITHUB_SHA`, which is the test merge commit.

## Read the ticket of a pull request

`@vite-hub/forge/tickets` reads the ticket that a pull request implements, with one shape for every tracker, so a page can show the ticket and its history without tracker code. `githubTickets()` reads GitHub Issues, `linearTickets()` reads Linear issues, and `airtableTickets()` reads records from an Airtable table.

```ts [server/api/pulls/[number]/ticket.get.ts]
import { defineEventHandler, getRouterParam, HTTPError } from 'vite-hub/server'
import { repoRef, useForge } from 'vite-hub/forge'
import { githubTickets } from '@vite-hub/forge/tickets'

export default defineEventHandler(async (event) => {
  const [error, github] = await useForge().provider({ repository: 'acme/web' })
  if (error) throw new HTTPError({ status: 502, message: error.why })

  const tickets = githubTickets(github)
  const [ref] = await tickets.forPullRequest({
    forge: github.forge,
    instance: github.instance,
    repo: repoRef(github, 'acme/web'),
    kind: 'pull_request',
    number: getRouterParam(event, 'number'),
  })
  if (!ref) return { capabilities: tickets.capabilities }

  const [ticket, events] = await Promise.all([tickets.get(ref), tickets.events(ref)])
  return { ticket, events, capabilities: tickets.capabilities }
})
```

| Call | Returns |
| --- | --- |
| `githubTickets(provider)` | A `TicketProvider` for GitHub Issues, from a `forges` provider. Its `source` is `"github"`, and the key of a ticket is `owner/name#number`. |
| `linearTickets({ apiKey })` | A `TicketProvider` for Linear. Pass `accessToken` for an OAuth token, and `fetch` to replace the global one. Its `source` is `"linear"`, and the key of a ticket is the identifier, such as `NOR-142`. |
| `tickets.get(ref)` | The `Ticket`, or `undefined` when the tracker has no such ticket or the credentials cannot see it. On GitHub, the number of a pull request is not a ticket. |
| `tickets.events(ref)` | `TicketEvent[]`, oldest first: `opened`, `state`, `assignment`, `label`, `comment` or `other`, each with `at`, `actor` and a `summary`. |
| `tickets.forPullRequest(pull)` | The `TicketRef` of each ticket that the pull request implements. On GitHub, the issues that the pull request closes. |
| `tickets.setState(ref, state)` | Moves the ticket to one of `ticket.states`, by id, and rejects any other id. On GitHub, `open` reopens the issue and the other ids close it with that reason. |
| `tickets.setChecklistItem(ref, item, done)` | Ticks or clears one item of `ticket.checklist`, by id. On GitHub, it edits the task list in the issue body. |
| `airtableTickets(options)` | A `TicketProvider` for one Airtable table, over plain `fetch`. Its `source` is `"airtable"`. |
| `tickets.capabilities` | `{ events, setState, setChecklistItem }`. A tracker without one of the writes has `false` and no method, so check it before you show the control. |

A `Ticket` has `ref`, `sourceName`, `url`, `title`, `description` (Markdown), `state`, `states`, `assignees`, `priority`, `labels`, `checklist`, `pullRequests`, `createdAt` and `updatedAt`. A state has an `id`, a `name` and a `type`: `backlog`, `unstarted`, `started`, `completed` or `canceled`. Use `type` to style a state, because each tracker has its own names. On GitHub the states are `open`, `completed`, `not_planned` and `duplicate`, the checklist is the task list (`- [ ]`) of the issue body outside code blocks and HTML comments, which `description` also holds, and `priority` is absent.

`airtableTickets({ token, baseId, table, fields, states?, pullRequestUrl?, fetch? })` reads a table through the Airtable REST API. `fields` names the columns: `key` and `title` are required, and `description`, `state`, `assignee`, `priority`, `labels`, `pullRequest` and `updatedAt` are optional, so a ticket has no state or priority without its column. A key that looks like a record id (`rec` and 14 characters) reads the record by id, and any other key is looked up in the key column. The ordered states are the choices of the state column, read with the `schema.bases:read` scope. When the token cannot read the schema, pass `states` (names, or `{ name, type }`), or `setState()` rejects. The id of a state is its name. Airtable keeps no history, so `events()` has only the creation time and, with an `updatedAt` column, the last change. `forPullRequest()` finds the records whose `pullRequest` column equals the URL of the pull request, a github.com URL unless `pullRequestUrl` says otherwise. `setState()` needs a `state` column and `setChecklistItem()` a `description` column, and each is absent without it. A 401 rejects with `TokenRevokedError`, a 403 with `InsufficientScopeError` and a 429 with `RateLimitedError`, and none carries the token.

GitHub lists the pull requests that close an issue only with a token. With an anonymous provider, `pullRequests` is empty and `forPullRequest()` rejects. `events()` reads the issue and its timeline, `get()` reads the issue and the pull requests that close it, and `setState()` reads the issue to check that it is not a pull request, so each call sends two requests. `setChecklistItem()` reads the body and writes it back, so an edit of the body between the two is lost.

### Linear

`linearTickets({ apiKey })` calls Linear's GraphQL API with plain `fetch`. The `states` of a ticket are the states of its team in workflow order, and Linear's triage state has the type `backlog`. `priority` maps Linear's urgent, high, medium and low, and a ticket with no priority has none. The checklist is the task list of the description, as on GitHub. `pullRequests` are the GitHub pull requests attached to the issue, with no `ref`, because Linear stores only their URL and title. `get()` sends one request, and `setState()` sends one without checking the id, so Linear rejects an id that is not a state of the team.

`forPullRequest()` needs the pull request's branch, title and URL, which a `ThreadRef` does not hold. Pass the `forges` provider as `provider`, and it reads the Linear keys in the branch and the title, such as `nor-142-month-range`, and the issues that have the pull request's URL as an attachment. Without `provider` it rejects with `UnsupportedOperationError`. A rejected credential is a `TokenRevokedError`, a refusal is a `ForbiddenError`, and a rate limit is a `RateLimitedError` with `resetAt`. The credential is never in an error.

## Public imports

`useForge()` and `checkForge()` are the app API. The other exports are the building blocks that ViteHub packages use.

| Import | Use |
| --- | --- |
| `forgeEnv` | The [Server Env](/docs/forge/configure#server-env) table. |
| `readForgeEnv(field, env)` | The first value set for one `forgeEnv` field, from an env record or a lookup function. |
| `forgeProvider(connection)` | A `forges` provider for one Forge. Return it from a public API only where that API owns the Forge credentials. A GitHub provider has `graphql()`. |
| `conditionalFetch(fetch, { identity, cache })`, `forgeMemoryCache({ maxSize, maxEntrySize })` | The `fetch` wrapper behind `conditionalRequests`, and its in-memory LRU. The default cache holds up to 32 MiB of bodies per process and skips bodies over 1 MiB. |
| `forgeBranchRules(provider, repo, branch, options)` | Reads branch rules with `provider.repos.branchRules()`. Returns empty rules only as a fallback when GitHub responds with a `403` asking you to upgrade or make the repository public and the branch summary confirms the branch is unprotected. Other `403` responses still reject. |
| `githubBranchRuleDetails(rules)` | GitHub only. Required workflows, ruleset merge methods and the classic protection source from the result of `provider.repos.branchRules()`. |
| `retargetPullRequest(provider, pull, base)` | GitHub only. Change the base branch of a pull request. |
| `forgeMerge(provider, pull, options)` | `threads.merge()` with `bypassRules`. GitHub only with `bypassRules: true`: merge past failing branch rules as an admin or a ruleset bypass actor. Needs `method` and `sha`. |
| `ForgeApiError`, `ForgeTimeoutError`, `MergeBlockedError`, `NotFoundError`, `RateLimitedError`, `repoRef` | The bundled `forges` classes and helper. Import them from here, so that `instanceof` matches errors from `forgeProvider()`. The [`vitehub/forge-error-imports`](/docs/reference/doctor-rules#vhub0026) Doctor rule checks it. |
| `githubAppCredentials(input)` | GitHub App installation tokens, installation lookup and App metadata. Tokens are cached until one minute before they expire. |
| `readGitHubAppPrivateKey(inline, path)` | Read a PEM key from a value or a file. |
| `githubInstallationRouting({ installationId, appOwner, appInstallations })` | Read the [installation routing](/docs/forge/configure#installations) from Server Env values. Throws `FORGE_INVALID_ENV`. |
| `githubInstallationFor(routing, repository)` | The configured installation for `repository`, or `undefined` when GitHub must find it. |
| `provider.contents.resolveRef(repo, ref)` | The full commit sha of a branch, tag or sha. Part of `forges`; use it to turn a branch into a commit. |
| `readForgeArchive(provider, repo, { ref, maxBytes, signal })` | `{ commit, bytes }`: the `tar.gz` of the repository tree at `ref` and the commit it came from. A branch or tag resolves to its commit first. Pass a non-negative safe integer for `maxBytes` (default 64 MiB). A larger archive rejects with `FORGE_ARCHIVE_TOO_LARGE`. GitHub only. |
| `forgeArchive(provider, repo, { ref, signal })` | The repository tree at `ref` as a `tar.gz` stream. GitHub only. Anonymous github.com reads go to `codeload.github.com` and do not use the API limit. |
| `forgeGitCredentials({ forge, baseUrl, token, repository })` | The Git smart HTTP remote and the basic auth pair for one repository. |
| `forgeGitAuthHeader(credentials)` | The `http.<remote>.extraheader` entry for `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`. It keeps the token out of process arguments. |
| `forgeBlob(provider, repo, sha, { signal })` | The bytes of one blob by sha. GitHub only. |
| `forgeCommitFiles(provider, repo, input, options)` | `contents.commitFiles()` that can also set git file modes (`100644`, `100755`, `120000`). Returns the commit sha. |
| `BranchMovedError` | The bundled `forges` error for a branch that moved before a commit. |
| `forgeResponseError(problem)`, `forgeErrorStatus(error)`, `isForgeResponseError(error)` | Build `FORGE_RESPONSE_INVALID` errors and classify Forge request failures. |
| `withSignal(promise, signal)`, `abortError(signal)` | Cancellation helpers for Forge calls. |
