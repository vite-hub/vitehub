# @vite-hub/forge

[![npm version](https://img.shields.io/npm/v/@vite-hub/forge)](https://npmx.dev/package/@vite-hub/forge)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/forge)](https://npmx.dev/package/@vite-hub/forge)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/forge` is the one Forge identity of ViteHub. Apps call `useForge()` to act as their GitHub App, or with their GitLab, Forgejo or Gitea token. Channels, Capabilities, Workspaces and Sources read the same env names. It is built on [`forges`](https://forges.link). User docs: [Forge](https://vitehub.dev/docs/forge).

The GitHub Channel, the `forge()` Capability, and the Workspace GitHub store mint App installation tokens through `useForge()` when using App credentials. The store prefers an explicit `token` over App credentials and falls back to the env token when no App ID is set. GitHub Sources read `VITEHUB_GITHUB_TOKEN` (or `FORGES_GITHUB_TOKEN`) when `auth` is omitted. Channels, Workspaces and Sources list `@vite-hub/forge` as an optional peer and load it only on a Forge path, so an app without a Forge does not install it. Such an app that uses a Forge Channel, the `forge()` Capability, a GitHub Store or a GitHub Source fails with `INTERNAL_FORGE_NOT_INSTALLED` until it runs `pnpm add @vite-hub/forge`.

## Use it in an app

```bash
pnpm add @vite-hub/forge
```

Import it from `vite-hub/forge`, which re-exports this package:

```ts
import { useForge } from "vite-hub/forge"

const forge = useForge()
const [error, github] = await forge.provider({ repository: "acme/web" })
if (error) throw error
await github.request("POST", "/repos/acme/web/issues", { body: { title: "Nightly build failed" } })
```

| Call | Returns |
| --- | --- |
| `useForge({ forge, baseUrl, env, fetch, userAgent, conditionalRequests })` | The Forge of this deployment. `conditionalRequests: false` stops GitHub providers from revalidating repeated GETs with ETags. `forge` defaults to `"github"`. `env` defaults to the active Cloudflare bindings, then `process.env`. Throws `FORGE_MISSING_ENV` or `FORGE_INVALID_ENV` when the env cannot work. |
| `checkForge(options)` | Checks the same env with no request, for a Setup page. Returns `[undefined, { kind, auth, user }]`, where `user` says whether `forge.user` is set, or `[error, undefined]` with `FORGE_MISSING_ENV` or `FORGE_INVALID_ENV`. It checks the base URL and verifies that the inline or file-based GitHub App private key can sign. It does not test whether the forge accepts the credentials. |
| `forge.kind`, `forge.auth`, `forge.baseUrl` | The Forge, `"app"` or `"token"`, and the API base. |
| `forge.token({ repository, installation, refresh, minLifetime, signal })` | `[error, { token, expiresAt }]`. With a GitHub App, an installation token for `installation`, such as `installation.id` of a webhook delivery, else for the owner of `repository` (see [Installations](https://vitehub.dev/docs/forge/configure#installations)), or for `VITEHUB_GITHUB_INSTALLATION_ID` without `repository`. Cached until `minLifetime` milliseconds (default one minute) before it expires. |
| `forge.provider({ repository, installation, refresh, minLifetime, signal })` | `[error, provider]`, a `forges` provider that sends `token()`. A GitHub provider has `graphql()`. |
| `forge.app({ signal })` | `[error, { id, slug, login, email }]` of the GitHub App. Throws `FORGE_NOT_APP` with a token. |
| `githubUser({ clientId, clientSecret, userAgent })` | Create the same user client without an installation key or a service token. |
| `forge.user` | GitHub App user-to-server tokens, to act as a person who authorized the App. `undefined` unless the Forge is GitHub and `VITEHUB_GITHUB_CLIENT_ID` and `VITEHUB_GITHUB_CLIENT_SECRET` are set. See [Act as a person](https://vitehub.dev/docs/forge/server-api#act-as-a-person). |
| `forge.user.authorizeUrl({ redirectUri, state })` | The GitHub page that asks the person to authorize the App. On GitHub Enterprise Server, the web host of the API base. |
| `forge.user.exchange({ code, redirectUri, signal })`, `forge.user.refresh({ refreshToken, signal })` | `[error, { token, expiresAt, refreshToken, refreshTokenExpiresAt, login, id }]`. `login` and `id` come from `GET /user` with the new token. The expiries are `undefined` when the App has user token expiry off. Errors are `FORGE_USER_AUTH_FAILED` and `FORGE_REQUEST_FAILED`. |
| `forge.user.provider({ token })` | A `forges` GitHub provider that sends the user token. |

GitHub uses the App when `VITEHUB_GITHUB_APP_ID` is set, and `VITEHUB_GITHUB_TOKEN` otherwise. Runtime errors are `FORGE_APP_NOT_INSTALLED`, `FORGE_REQUEST_FAILED` and, from `forge.user`, `FORGE_USER_AUTH_FAILED`. A cancelled call rejects with the abort reason. The codes are documented at [Forge limits and errors](https://vitehub.dev/docs/forge/limits-and-errors).

## Server Env

Each field reads its `VITEHUB_` name first, then the `FORGES_` name that the `forges` library reads.

| Field | Names |
| --- | --- |
| `github.token` | `VITEHUB_GITHUB_TOKEN`, `FORGES_GITHUB_TOKEN` |
| `github.appId` | `VITEHUB_GITHUB_APP_ID`, `FORGES_GITHUB_APP_ID` |
| `github.privateKey` | `VITEHUB_GITHUB_PRIVATE_KEY`, `FORGES_GITHUB_PRIVATE_KEY` |
| `github.privateKeyPath` | `VITEHUB_GITHUB_PRIVATE_KEY_PATH` |
| `github.clientId` | `VITEHUB_GITHUB_CLIENT_ID`, `FORGES_GITHUB_CLIENT_ID` |
| `github.clientSecret` | `VITEHUB_GITHUB_CLIENT_SECRET`, `FORGES_GITHUB_CLIENT_SECRET` |
| `github.installationId` | `VITEHUB_GITHUB_INSTALLATION_ID`, `FORGES_GITHUB_INSTALLATION_ID` |
| `github.appOwner` | `VITEHUB_GITHUB_APP_OWNER` |
| `github.appInstallations` | `VITEHUB_GITHUB_APP_INSTALLATIONS` |
| `github.webhookSecret` | `VITEHUB_GITHUB_WEBHOOK_SECRET`, `FORGES_GITHUB_WEBHOOK_SECRET` |
| `gitlab.baseUrl`, `gitlab.token`, `gitlab.webhookSecret` | `VITEHUB_GITLAB_*`, `FORGES_GITLAB_*` |
| `forgejo.baseUrl`, `forgejo.token`, `forgejo.webhookSecret` | `VITEHUB_FORGEJO_*`, `FORGES_FORGEJO_*` |
| `gitea.baseUrl`, `gitea.token`, `gitea.webhookSecret` | `VITEHUB_GITEA_*`, `FORGES_GITEA_*` |

For Gitea, `useForge()` uses `VITEHUB_GITEA_WEBHOOK_SECRET` (or `FORGES_GITEA_WEBHOOK_SECRET`) as the default secret for `provider.webhooks.verify({ headers, body })`. Pass the raw request body so the signature matches.

`GH_TOKEN` and `GITHUB_TOKEN` are not read. In GitHub Actions, set `VITEHUB_GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}`.

## Build identity

`@vite-hub/forge/build/node` exports `readForgeBuild(root, env)`, the commit, branch, repository and pull request of a build, from the CI or host, else Git. `VITEHUB_BUILD_COMMIT`, `VITEHUB_BUILD_BRANCH` and `VITEHUB_BUILD_REPOSITORY` each replace their own field. `@vite-hub/forge/build` has no Node code and exports `buildMetaName`, `buildMetaContent(build)` and `parseBuildMeta(content)` for the `<meta name="vitehub:build">` tag. The tag is a claim; check it against the Forge. See [Name the build of a page](https://vitehub.dev/docs/forge/server-api#name-the-build-of-a-page).

## Tickets

`@vite-hub/forge/tickets` reads the ticket that a pull request implements, with one shape for every tracker. `githubTickets(provider)` reads GitHub Issues, `linearTickets({ apiKey })` reads Linear issues, and `airtableTickets(options)` reads records from an Airtable table. See [Read the ticket of a pull request](https://vitehub.dev/docs/forge/server-api#read-the-ticket-of-a-pull-request).

| Call | Returns |
| --- | --- |
| `githubTickets(provider)` | A `TicketProvider` for GitHub Issues, from a `forges` provider. Its `source` is `"github"`, and the key of a ticket is `owner/name#number`. |
| `linearTickets({ apiKey, provider? })` | A `TicketProvider` for Linear. Pass `accessToken` for an OAuth token. Its `source` is `"linear"`, and the key of a ticket is the identifier, such as `NOR-142`. `forPullRequest()` needs `provider`, a `forges` provider that reads the pull request, and finds the Linear keys in its branch and title, and the issues that attach its URL. |
| `tickets.get(ref)` | The `Ticket`, or `undefined` when the tracker has no such ticket or the credentials cannot see it. On GitHub, the number of a pull request is not a ticket. |
| `tickets.events(ref)` | `TicketEvent[]`, oldest first: `opened`, `state`, `assignment`, `label`, `comment` or `other`, each with `at`, `actor` and a `summary`. |
| `tickets.forPullRequest(pull)` | The `TicketRef` of each ticket that the pull request implements. On GitHub, the issues that the pull request closes. |
| `tickets.setState(ref, state)` | Moves the ticket to one of `ticket.states`, by id, and rejects any other id. On GitHub, `open` reopens the issue and the other ids close it with that reason. |
| `tickets.setChecklistItem(ref, item, done)` | Ticks or clears one item of `ticket.checklist`, by id. On GitHub, it edits the task list in the issue body. |
| `airtableTickets(options)` | A `TicketProvider` for one Airtable table, over plain `fetch`. Its `source` is `"airtable"`. |
| `tickets.capabilities` | `{ events, setState, setChecklistItem }`. A tracker without one of the writes has `false` and no method, so check it before you show the control. |

A `Ticket` has `ref`, `sourceName`, `url`, `title`, `description` (Markdown), `state`, `states`, `assignees`, `priority`, `labels`, `checklist`, `pullRequests`, `createdAt` and `updatedAt`. A state has an `id`, a `name` and a `type`: `backlog`, `unstarted`, `started`, `completed` or `canceled`. Use `type` to style a state, because each tracker has its own names. On GitHub the states are `open`, `completed`, `not_planned` and `duplicate`, the checklist is the task list (`- [ ]`) of the issue body outside code blocks and HTML comments, which `description` also holds, and `priority` is absent.

`airtableTickets({ token, baseId, table, fields, states?, pullRequestUrl?, fetch? })` reads a table through the Airtable REST API. `fields` names the columns: `key` and `title` are required, and `description`, `state`, `assignee`, `priority`, `labels`, `pullRequest` and `updatedAt` are optional, so a ticket has no state or priority without its column. A key that looks like a record id (`rec` and 14 characters) reads the record by id, and any other key is looked up in the key column. The ordered states are the choices of the state column, read with the `schema.bases:read` scope. When the token cannot read the schema, pass `states` (names, or `{ name, type }`), or `setState()` rejects. The id of a state is its name. Airtable keeps no history, so `events()` has only the creation time and, with an `updatedAt` column, the last change. `forPullRequest()` finds the records whose `pullRequest` column equals the URL of the pull request, a github.com URL unless `pullRequestUrl` says otherwise. `setState()` needs a `state` column and `setChecklistItem()` a `description` column, and each is absent without it. A 401 rejects with `TokenRevokedError`, a 403 with `InsufficientScopeError` and a 429 with `RateLimitedError`, and none carries the token.

To add a tracker, return a `TicketProvider`: `source`, `name`, `capabilities`, `get()`, `events()` and `forPullRequest()`, plus `setState()` and `setChecklistItem()` where the tracker can write. Map each state of the tracker to a `type`, and its priority to `urgent`, `high`, `medium` or `low`.

## Public imports

`useForge()` and `checkForge()` are the app API. The other exports are the building blocks that ViteHub packages use.

| Import | Use |
| --- | --- |
| `useForge(options)` | The Forge identity of the app, as above. |
| `checkForge(options)` | Checks the Forge env without a request, as above. |
| `forgeEnv` | The Server Env table above. |
| `readForgeEnv(field, env)` | The first value set for one `forgeEnv` field, from an env record or a lookup function. |
| `forgeProvider(connection)` | A `forges` provider for one Forge. Return it from a public API only where that API owns the Forge credentials. A GitHub provider has `graphql()`. GitHub providers revalidate repeated GETs with `If-None-Match`, so unchanged responses come back as `304`s that GitHub doesn't charge; `conditionalRequests: false` turns it off, and `{ identity, cache }` sets who shares entries and where they live. |
| `conditionalFetch(fetch, { identity, cache })`, `forgeMemoryCache({ maxSize, maxEntrySize })` | The `fetch` wrapper behind `conditionalRequests`, and its in-memory LRU. The default cache is shared by the process, holds up to 32 MiB of bodies, and skips bodies over 1 MiB. |
| `forgeBranchRules(provider, repo, branch, options)` | Reads branch rules with `provider.repos.branchRules()`. Returns empty rules only as a fallback when GitHub responds with a `403` asking you to upgrade or make the repository public and the branch summary confirms the branch is unprotected. Other `403` responses still reject. |
| `githubBranchRuleDetails(rules)` | GitHub only. Required workflows, ruleset merge methods and the classic protection source from the result of `provider.repos.branchRules()`. |
| `retargetPullRequest(provider, pull, base)` | GitHub only. Change the base branch of a pull request. |
| `forgeMerge(provider, pull, options)` | `threads.merge()` with `bypassRules`. GitHub only with `bypassRules: true`: merge past failing branch rules, as an admin or a ruleset bypass actor. It needs `method` and `sha`. |
| `ForgeApiError`, `ForgeTimeoutError`, `MergeBlockedError`, `NotFoundError`, `RateLimitedError`, `repoRef` | The bundled `forges` classes and helper. Import them from here, so that `instanceof` matches errors from `forgeProvider()`. |
| `githubAppCredentials(input)` | GitHub App installation tokens, installation lookup and App metadata. Tokens are cached until one minute before they expire. |
| `readGitHubAppPrivateKey(inline, path)` | Read a PEM key from a value or a file. |
| `githubInstallationRouting({ installationId, appOwner, appInstallations })` | Read the [installation routing](https://vitehub.dev/docs/forge/configure#installations) from Server Env values. Throws `FORGE_INVALID_ENV`. |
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

## Diagnostics

| Code | Cause |
| --- | --- |
| `FORGE_R0001` | The GitHub App installation lookup failed, or the App is not installed on the repository. |
| `FORGE_R0002` | `forgeArchive()` was called for a Forge other than GitHub. |
| `FORGE_R0003` | `forgeGitCredentials()` received a base URL that is not HTTP or a repository that is not `owner/name`. |
| `FORGE_R0004` | `forgeBlob()` was called for a Forge other than GitHub. |
| `FORGE_R0005` | `forgeCommitFiles()` received a file mode for a Forge other than GitHub. |
| `FORGE_R0006` | A GitHub-only helper got a provider for another Forge. |
| `FORGE_R0007` | `githubBranchRuleDetails()` got branch rules that are not complete GitHub rulesets or classic protection. |
| `FORGE_R0009` | A GitHub-only helper got a reference that is not a numbered pull request, or an empty input. |
| `FORGE_ARCHIVE_TOO_LARGE` | `readForgeArchive()` read more than `maxBytes`. It stops the download at the limit. |
| `FORGE_LINEAR_CREDENTIAL_MISSING` | `linearTickets()` received neither `apiKey` nor `accessToken`. |
| `FORGE_RESPONSE_INVALID` | A Forge request returned missing or invalid data. Read the error message for the specific problem. |
| `FORGE_UNSUPPORTED` | The `forge` value of a Forge connection is not `github`, `gitlab`, `forgejo`, or `gitea`. |

## Gaps in `forges`

`src/gaps/` holds small helpers for operations that `forges` does not have yet. Each one has the signature that we propose upstream.

| Helper | Gap |
| --- | --- |
| `forgeArchive()` | No `contents.archive()`. |
| `forgeBlob()` | `contents.getFile()` reads by path, not by blob sha. |
| `forgeCommitFiles()` | `contents.commitFiles()` cannot set a file mode. |
| `forgeGitCredentials()`, `forgeGitAuthHeader()` | `Repo.cloneUrls` has no transport credential. |
| `forgeBranchRules()` | `repos.branchRules()` rejects on GitHub's plan-limit `403` even when the branch is unprotected. |
| `githubBranchRuleDetails()` | `BranchRules` has no required workflows, ruleset merge methods or classic protection source. |
| `retargetPullRequest()` | No pull request base change. |
| `forgeMerge()` | `threads.merge()` cannot bypass branch rules. |
