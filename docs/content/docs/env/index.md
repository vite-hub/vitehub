---
title: Env
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Declare your settings and secrets once, then read them as typed values in browser and server code.
navigation.order: 1
icon: i-lucide-key-round
---

::product-hero{install="vitehub add env" headline="Declare typed settings and secrets once." tagline="Read typed values with `usePublicEnv()` from `#vitehub/env/public` in the browser and `useServerEnv()` from `vite-hub/env` on the server."}
  :landing-demo{name="env"}
::

## How it works

::how-it-works
### [Declare each value](/docs/env/configure#env-config-sections)

Say who can read the value, where it comes from, and its type.

```ts [vite.config.ts] {6} fragment
public: {
  appName: env({ default: 'Acme' }),
},
server: {
  github: {
    token: env({ secret: true, source: env.source('GITHUB_TOKEN') }),
  },
  dryRun: env.boolean({ default: true }),
},
```

| Value | Type | Who can read it |
| --- | --- | --- |
| `appName` | string | Browser and server |
| `github.token` | secret string | Server |
| `dryRun` | boolean | Server |

### [Unseal a secret](/docs/env/server-api#use-it-at-runtime)

A secret prints as hidden text until your code calls `unseal()`.

```ts [server/api/issues.get.ts] {4} fragment
const { github } = useServerEnv()

// A secret stays hidden until you unseal it
const token = github.token.unseal()
```

| Code | Result |
| --- | --- |
| `console.log(github.token)` | `<redacted>` |
| `github.token.unseal()` | `"ghp_…"` |

### [Stop a wrong value](/docs/env/configure#typed-values)

Env parses the text value from the host and rejects a wrong type.

```ts [server/api/publish.post.ts] {1} fragment
const { dryRun } = useServerEnv()
if (dryRun) return { published: false }
```

| `DRY_RUN` | `dryRun` |
| --- | --- |
| `true` | `true` |
| `0` | `false` |
| `yes` | `ENV_RUNTIME_VALUE_INVALID` |
::

## Use it when

| You need | Use |
| --- | --- |
| Typed deploy settings, secrets, and sealed tokens | Env |
| User OAuth grants or runtime API keys | [Connections](/docs/connections) |
| Small values that change at runtime | [KV](/docs/kv) |

## Hosts

::support-matrix{rows="env"}
::

[See Env provider output](/docs/env/configure#provider-output).

## Limits

- Public Env is fixed at build time and readable in client bundles. Put secrets only in Server Env.
- `seal()` and `unseal()` require a secret of at least 32 characters. `seal()` rejects a zero `ttl`.
- Accessors throw `ENV_NOT_GENERATED` outside a Vite build. On Cloudflare, Server Env checks run on the first request of each isolate.

See [Limits and errors](/docs/env/limits-and-errors).

## Next

- [Read your first value](/docs/env/get-started)
- [Configure Env sections](/docs/env/configure)
- [Read the server API](/docs/env/server-api)

::agent-only
Use Env to declare public, build-time, server runtime, and secret values with typed accessors. Keep secret values out of source and client bundles.

Import `useServerEnv()` and `usePublicEnv()` from `vite-hub/env` in server code, and `usePublicEnv()` from `#vitehub/env/public` in browser code. Provider-backed Env values are read through the declared provider and do not become public automatically.

For a token that the client carries but must not read or change, such as an upload ticket, a signed link, or OAuth state, use `seal()` and `unseal()` from `vite-hub/env`. Do not write your own AES-GCM or HMAC code.

Run `vitehub env check --stage production` before deploy. Prove missing, valid, and invalid values in the same host mode you will deploy. Inspect declaration metadata, never secret contents.
::
