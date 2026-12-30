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

## How it works

::how-it-works
### [Connect the account once](/docs/connections/get-started#connect-the-account)

You sign in from the terminal. The tokens stay encrypted in your Database.

```ts [server/connections/google.ts] {3} fragment
export default defineConnection({
  provider: google(),
  scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
  api: { gmail: ['users.labels.list'] },
})
```

| Command | Status of `google` |
| --- | --- |
| Before | `disconnected` |
| `vitehub connections connect google` | `connected` |

### [Call the provider](/docs/connections/get-started#call-the-provider)

Your code never sees the token. ViteHub refreshes it before it expires.

```ts [server/api/labels.get.ts] {2} fragment
const connection = useConnection('google')
const [error, data] = await connection.gmail.users.labels.list({ userId: 'me' })
if (error) throw error
return data
```

```json
{ "labels": [{ "id": "INBOX" }] }
```

### [Limit each caller](/docs/connections/configure#access-rules)

ViteHub checks the rule first. A denied call never reaches Google.

```ts [server/connections/google.ts] {2} fragment
access: {
  server: { read: true },
},
```

| Caller | Call | Result |
| --- | --- | --- |
| Server | Read labels | Runs |
| Server | Write | `CONNECTIONS_DENIED` |
| Agent with no rule | Read labels | `CONNECTIONS_DENIED` |
::

## Use it when

| You need | Use |
| --- | --- |
| Connected OAuth grants or runtime API keys | Connections |
| AWS or Google Cloud APIs without a stored key | [`aws()` and `googleCloud()`](/docs/connections/aws-google-cloud) |
| Azure APIs without a stored key | [`azure()`](/docs/connections/azure) |
| User sign-in and app sessions | [Auth](/docs/auth) |
| Static deploy settings and server secrets | [Env](/docs/env) |

## Hosts

::support-matrix{rows="connections"}
::

[Configure providers and storage](/docs/connections/configure).

## Limits

- OAuth connect links use PKCE (`S256`) and expire after 10 minutes.
- Activity logs retain 14 days or 10,000 events by default.
- Stored credentials, approvals, and activity logs require `VITEHUB_CONNECTIONS_KEY` and a Database. Management routes stay off in production unless configured.

See [Limits and errors](/docs/connections/limits-and-errors).

## Next

- [Connect an account](/docs/connections/get-started)
- [Configure providers](/docs/connections/configure)
- [Read the server API](/docs/connections/server-api)

::agent-only
Use Connections when a person or application must connect a provider account with OAuth 2 or an API key, then call that provider through an explicit access policy.

Turn Connections on with `vitehub add connections`, or add a file in `server/connections/` using `defineConnection()` from `vite-hub/connections`. Federated AWS and Google Cloud calls can run without `VITEHUB_CONNECTIONS_KEY`, but approvals and activity logs need it. Keep provider scopes and operation allowlists visible. A connected account is not automatically available to an Agent or route.

Keep the connected account, actor, and operation scope in the request policy. Never expose provider tokens to application responses or Agent prompts.

Prove the connect and callback flow, an authorized operation, and a denied operation. Inspect the stored metadata with `vitehub connections inspect <name> --json` without exposing tokens.
::
