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

## What you get

- [GitHub App token minting](/docs/forge/get-started): sign App JWTs, find repository installations, and cache installation tokens.
- [Typed clients](/docs/forge/server-api#use-gitlab-forgejo-or-gitea) for all four code hosts. GitHub includes `graphql()`.
- [Shared credentials](/docs/forge/configure#who-reads-the-same-names) across routes, Channels, and Agent tools. Gitea works in server code.
- [Errors](/docs/forge/limits-and-errors): `token()`, `provider()`, and `app()` return `[error, data]`. Invalid or missing credentials throw.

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
