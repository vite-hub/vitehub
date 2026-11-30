---
title: Connections
layout: landing
navigation.title: Overview
description: Connect a Google account or an API key once, then call the provider API from your server.
navigation.order: 1
icon: i-lucide-plug
---

::product-hero{headline="Call third-party APIs without managing tokens in code." tagline="Store encrypted OAuth grants or API keys. Call APIs with `useConnection()`. `google()` adds typed Gmail calls." hosts="Node, Docker, Cloudflare, Vercel, Netlify, Deno"}
  :landing-demo{name="connections"}
::

## Pick it when

Pick Connections for OAuth grants or runtime API keys. Pick Auth for sign-in, or Env for static secrets.

::product-features
  :::product-feature-item{title="Encrypt and refresh tokens" icon="i-lucide-key-round" to="/docs/connections/limits-and-errors#storage-and-security"}
  Needs `VITEHUB_CONNECTIONS_KEY` and a database. Vercel, Netlify, and Deno need hosted databases. OAuth refreshes; `apiKey()` never does.
  :::

  :::product-feature-item{title="Lock tokens to origins" icon="i-lucide-shield-check" to="/docs/connections/configure#provider-origins"}
  Unlisted origins fail with `CONNECTIONS_ORIGIN_NOT_ALLOWED` and receive no credential. Describe other providers.
  :::

  :::product-feature-item{title="Enforce access per caller" icon="i-lucide-lock" to="/docs/connections/configure#access-rules"}
  Allow, deny, or require approval per caller; only Agents ask a person. An `access` map denies unlisted callers.
  :::

  :::product-feature-item{title="Audit activity without tokens" icon="i-lucide-history" to="/docs/connections/server-api#activity"}
  Logs 14 days or 10,000 events, never tokens, headers, or bodies. Production management needs `actor`.
  :::
::

## Next

- [Connect an account](/docs/connections/get-started)
- [Configure providers](/docs/connections/configure)
- [Read the server API](/docs/connections/server-api)

::agent-only{skill="connections"}
Use Connections when a person or application must connect a provider account with OAuth 2 or an API key, then call that provider through an explicit access policy.

Connections require a Database and encryption key policy. Keep provider scopes and operation allowlists visible. A connected account is not automatically available to an Agent or route.

Keep the connected account, actor, and operation scope in the request policy.
Never expose provider tokens to application responses or Agent prompts.

Prove the connect and callback flow, an authorized operation, and a denied operation. Inspect the stored metadata without exposing tokens.
::
