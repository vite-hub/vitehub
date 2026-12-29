---
title: Forge
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Act as your GitHub App, or with a GitLab, Forgejo, or Gitea token, from server code. One set of env names for routes, Channels, and Agents.
navigation.order: 1
icon: i-lucide-git-pull-request
---

::product-hero{install="pnpm add @vite-hub/forge" headline="Call GitHub, GitLab, Forgejo, or Gitea." tagline="Mint GitHub App tokens or use GitLab, Forgejo, and Gitea tokens with `useForge()` from `vite-hub/forge`."}
  :landing-demo{name="forge"}
::

## How it works

::how-it-works
### [Set the App](/docs/forge/configure#set-the-env)

ViteHub gets a token for each repository and renews it.

```sh [.env] {1-2} fragment
VITEHUB_GITHUB_APP_ID=123456
VITEHUB_GITHUB_PRIVATE_KEY_PATH=./github-app.pem
```

| Env | First call |
| --- | --- |
| App ID and key | Installation token, valid for 1 hour |
| App ID only | `FORGE_MISSING_ENV` |

### [Open an issue](/docs/forge/server-api#call-the-api-as-the-app)

The author is the bot of your App, such as `acme-bot[bot]`.

```ts [server/api/issues.post.ts] {1} fragment
const [error, github] = await useForge().provider({ repository: 'acme/web' })
if (error) throw new HTTPError({ status: 502, message: error.why })
const { data } = await github.request<{ html_url: string }>('POST', '/repos/acme/web/issues', {
  body: { title: 'Nightly build failed' },
})
return { url: data.html_url }
```

| App on `acme/web` | Answer |
| --- | --- |
| Installed | `200` `{ "url": "https://github.com/acme/web/issues/41" }` |
| Not installed | `502`, from `FORGE_APP_NOT_INSTALLED` |
::

## Use it when

| You need | Use |
| --- | --- |
| App-level calls to GitHub, GitLab, Forgejo, or Gitea | Forge |
| User OAuth grants and stored API keys | [Connections](/docs/connections) |
| Incoming forge webhooks and Agent replies | [Channels](/docs/channels) |

## Hosts

| Host | GitHub App key |
| --- | --- |
| Node.js / Docker | Set the PEM or mount the key file. |
| Cloudflare Workers | Set `VITEHUB_GITHUB_PRIVATE_KEY` as a secret binding; don't use a file path. |
| Vercel (Node.js) | Store the PEM in `VITEHUB_GITHUB_PRIVATE_KEY`. |

[Production setup](/docs/forge/get-started#in-production).

## Limits

- GitHub App installation tokens expire after 1 hour and cache until 1 minute before expiry.
- GitHub App user tokens expire after 8 hours, and refresh tokens after 6 months, when expiry is on.
- Token-based forges set no `expiresAt`.

See [Limits and errors](/docs/forge/limits-and-errors).

## Next

- [Open an issue as your App](/docs/forge/get-started)
- [Configure Forge env](/docs/forge/configure)
- [Read the server API](/docs/forge/server-api)
- [Give a token to git or gh](/docs/forge/server-api#give-a-token-to-git-or-gh)

::agent-only
Use Forge when server code calls GitHub, GitLab, Forgejo, or Gitea as the app. Install `@vite-hub/forge` and import `useForge()` from `vite-hub/forge`. Do not write JWT or installation token code, and do not read `GH_TOKEN` or `GITHUB_TOKEN`.

Get a new provider for each job. Pass `repository` so a GitHub App finds the right installation. Import Forge error classes, such as `NotFoundError`, from `vite-hub/forge`, not from `forges`.

Prove it with a real App or token against a test repository. Without credentials, show that `useForge()` throws `FORGE_MISSING_ENV` with the variables to set.
::
