---
title: Forge
layout: landing
navigation.title: Overview
description: Act as your GitHub App, or with a GitLab, Forgejo, or Gitea token, from server code. One set of env names for routes, Channels, and Agents.
navigation.order: 1
icon: i-lucide-git-pull-request
---

::product-hero{headline="Call GitHub, GitLab, Forgejo, or Gitea as your app." tagline="Mint GitHub App tokens or use GitLab, Forgejo, and Gitea tokens with typed `forges` clients."}
  :landing-demo{name="forge"}
::

::code-tree
```sh [.env]
# Local development: the private PEM file must exist at runtime
VITEHUB_GITHUB_APP_ID=123456
VITEHUB_GITHUB_PRIVATE_KEY_PATH=./github-app.pem
```

```ts [server/api/issues.post.ts]
import { defineEventHandler, HTTPError } from 'vite-hub/server'
import { useForge } from 'vite-hub/forge'

// Sends the installation token of acme/web
export default defineEventHandler(async () => {
  const [error, github] = await useForge().provider({ repository: 'acme/web' })
  if (error) throw new HTTPError({ status: 502, message: error.why })

  const { data } = await github.request<{ html_url: string }>('POST', '/repos/acme/web/issues', {
    body: { title: 'Nightly build failed' },
  })
  return { url: data.html_url }
})
```

```ts [server/utils/github-env.ts]
import { useForge } from 'vite-hub/forge'

// Give the token to git or gh
export async function githubEnv(repository: string) {
  const [error, token] = await useForge().token({ repository })
  if (error) return error
  return { GH_TOKEN: token.token }
}
```
::

For production, [provide credentials for your host](/docs/forge/get-started#in-production).

## Pick it when

Pick Forge to call code hosts as your app. Pick Connections for user OAuth accounts, or Channels for webhooks.

::product-features
  :::product-feature-item{title="Mint GitHub App tokens" icon="i-lucide-badge-check" to="/docs/forge/get-started"}
  Signs JWTs, finds installations, and caches 1-hour tokens. Cloudflare requires `VITEHUB_GITHUB_PRIVATE_KEY`, not a key path.
  :::

  :::product-feature-item{title="Call four code hosts" icon="i-lucide-git-branch" to="/docs/forge/server-api#use-gitlab-forgejo-or-gitea"}
  Pass `forge` to `useForge()` for typed GitHub, GitLab, Forgejo, or Gitea clients. GitHub includes `graphql()`.
  :::

  :::product-feature-item{title="Share one env setup" icon="i-lucide-key-round" to="/docs/forge/configure#who-reads-the-same-names"}
  Routes, Channels, and Agent tools share `VITEHUB_*` vars. Gitea works in server code for now.
  :::

  :::product-feature-item{title="Split runtime and config errors" icon="i-lucide-circle-alert" to="/docs/forge/limits-and-errors"}
  `token()`, `provider()`, and `app()` return `[error, data]`. Missing or invalid credentials throw at first call.
  :::
::

## Next

- [Get started with Forge](/docs/forge/get-started)
- [Configure Forge env](/docs/forge/configure)
- [Read the Forge server API](/docs/forge/server-api)

::agent-only
Use Forge when server code calls GitHub, GitLab, Forgejo, or Gitea as the app. Install `@vite-hub/forge` and import `useForge()` from `vite-hub/forge`. Do not write JWT or installation token code, and do not read `GH_TOKEN` or `GITHUB_TOKEN`.

Get a new provider for each job. Pass `repository` so a GitHub App finds the right installation. Import Forge error classes, such as `NotFoundError`, from `@vite-hub/forge`, not from `forges`.

Prove it with a real App or token against a test repository. Without credentials, show that `useForge()` throws `FORGE_MISSING_ENV` with the variables to set.
::
