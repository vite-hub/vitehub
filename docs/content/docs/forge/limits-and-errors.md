---
title: Forge limits and errors
description: Know how long a Forge installation token lives, and find the cause and the fix of each FORGE error code.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Limits

- GitHub App installation tokens expire after 1 hour; `useForge()` caches them until 1 minute before expiry. Pass `refresh: true` to mint a fresh one.
- GitHub App user tokens expire after 8 hours and refresh tokens after 6 months when user token expiry is enabled. Use `forge.user.refresh()` to exchange the refresh token for new tokens.
- `useForge()` doesn't track expiry for `VITEHUB_GITHUB_TOKEN`, GitLab, Forgejo, or Gitea tokens, so `expiresAt` is `undefined`.

## Errors

Operations return `[error, data]`. A configuration that cannot work throws, so you find it at the first call.

### Runtime errors

### FORGE_APP_NOT_INSTALLED

The GitHub App is not installed on the repository. Install the App on it, or map its owner to an installation that can reach it in `VITEHUB_GITHUB_APP_INSTALLATIONS`.

### FORGE_REQUEST_FAILED

A GitHub request failed. `error.cause` has the Forge error. A 401 means that the App ID, the private key, or the token is wrong. Retry after a 5xx or a network error.

### Configuration errors

### FORGE_MISSING_ENV

The env has no credentials for the Forge, or it has only a part of the App credentials. The error names the variables to set.

### FORGE_INVALID_ENV

A variable has a value that cannot work, such as an installation ID that is not a number, or a key path that names a file that does not exist.

### FORGE_MISSING_INSTALLATION

The App has no fixed installation, and the call has no `repository`. Pass `{ repository: 'owner/name' }`, or set `VITEHUB_GITHUB_INSTALLATION_ID` with `VITEHUB_GITHUB_APP_OWNER`.

### FORGE_NOT_APP

`app()` needs a GitHub App, and the Forge uses a token. Check `forge.auth` before you call `app()`.

### Building block errors

The [building blocks](/docs/forge/server-api#public-imports) that ViteHub packages use throw these codes.

### FORGE_R0001

The GitHub App installation lookup failed, or the App is not installed on the repository.

### FORGE_R0002

You called `forgeArchive()` for a Forge other than GitHub.

### FORGE_R0003

`forgeGitCredentials()` received a non-HTTP base URL or a repository not formatted as `owner/name`.

### FORGE_R0004

You called `forgeBlob()` for a Forge other than GitHub.

### FORGE_R0005

`forgeCommitFiles()` received a file mode for a Forge other than GitHub.

### FORGE_R0006

A GitHub-only helper got a provider for another Forge.

### FORGE_R0007

`githubBranchRuleDetails()` got branch rules that are not complete GitHub rulesets or classic protection.

### FORGE_R0009

A GitHub-only helper got a reference that is not a numbered pull request, or an empty input.

See the dedicated pages for [`FORGE_ARCHIVE_LIMIT_INVALID`](/docs/forge/diagnostics/forge_archive_limit_invalid), [`FORGE_ARCHIVE_TOO_LARGE`](/docs/forge/diagnostics/forge_archive_too_large), [`FORGE_RESPONSE_INVALID`](/docs/forge/diagnostics/forge_response_invalid), [`FORGE_UNSUPPORTED`](/docs/forge/diagnostics/forge_unsupported), and [`FORGE_USER_AUTH_FAILED`](/docs/forge/diagnostics/forge_user_auth_failed).
