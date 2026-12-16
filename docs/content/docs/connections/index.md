---
title: Connections
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Connect a Google account or an API key once, then call the provider API from your server.
navigation.order: 1
icon: i-lucide-plug
---

::product-hero{install="vitehub add connections" headline="Call third-party APIs without managing tokens." tagline="Store encrypted OAuth grants or API keys and call providers with `useConnection()` from `vite-hub/connections`."}
  :landing-demo{name="connections"}
::

## Use it when

| You need | Use |
| --- | --- |
| Connected OAuth grants or runtime API keys | Connections |
| AWS or Google Cloud APIs without a stored key | [`aws()` and `googleCloud()`](/docs/connections/aws-google-cloud) |
| User sign-in and app sessions | [Auth](/docs/auth) |
| Static deploy settings and server secrets | [Env](/docs/env) |

## Hosts

::support-matrix{rows="connections"}
::

[Configure providers and storage](/docs/connections/configure).

## What you get

- [Encrypted grants and refresh](/docs/connections/limits-and-errors#storage-and-security): store AES-GCM encrypted grants in a Database using `VITEHUB_CONNECTIONS_KEY`. OAuth tokens refresh under a lease.
- [Origin allowlists](/docs/connections/configure#provider-origins): lock each provider to allowed origins. Unlisted origins fail without sending credentials.
- [Per-caller access rules](/docs/connections/configure#access-rules): allow, deny, or require approval per caller. An `access` map denies unlisted callers.
- [Redacted activity log](/docs/connections/server-api#activity): audit calls without storing tokens, headers, or request bodies.
- [Built-in providers](/docs/connections/configure#oauth-provider-objects): call OAuth 2, API key, Google, and Bluesky providers with `useConnection()`.
- [AWS and Google Cloud without stored keys](/docs/connections/aws-google-cloud): a Cloudflare binding or the Vercel OIDC token signs the requests.
- [ChatGPT plan grants](/docs/connections/chatgpt): run Agents through the ChatGPT gateway, not `useConnection()`.

## Limits

- OAuth connect links use PKCE (`S256`) and expire after 10 minutes.
- Activity logs retain 14 days or 10,000 events by default.
- Requires `VITEHUB_CONNECTIONS_KEY` and a Database, hosted on Vercel, Netlify, and Deno. Management routes stay off in production unless configured.

See [Limits and errors](/docs/connections/limits-and-errors).

## Next

- [Connect an account](/docs/connections/get-started)
- [Configure providers](/docs/connections/configure)
- [Read the server API](/docs/connections/server-api)

::agent-only
Use Connections when a person or application must connect a provider account with OAuth 2 or an API key, then call that provider through an explicit access policy.

Turn Connections on with `vitehub add connections`, or add a file in `server/connections/` using `defineConnection()` from `vite-hub/connections`. Connections require `VITEHUB_CONNECTIONS_KEY` and a Database. Keep provider scopes and operation allowlists visible. A connected account is not automatically available to an Agent or route.

Keep the connected account, actor, and operation scope in the request policy. Never expose provider tokens to application responses or Agent prompts.

Prove the connect and callback flow, an authorized operation, and a denied operation. Inspect the stored metadata with `vitehub connections inspect <name> --json` without exposing tokens.
::
