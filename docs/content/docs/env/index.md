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

## What you get

- [Public and server split](/docs/env/configure#env-config-sections): public values bundle into client code through `#vitehub/env/public`. Server values stay on the server.
- [Typed parsers and schemas](/docs/env/configure#typed-values): parse booleans, numbers, enums, or schemas. A missing required server value fails `useServerEnv()`.
- [Redacted secrets](/docs/env/server-api#use-it-at-runtime): values with `secret: true` print redacted until you call `.unseal()`.
- [Sealed client tokens](/docs/env/seal): sign and encrypt cursors, cookies, or OAuth state with `seal()` and `unseal()`.
- [External stores and rotation](/docs/env/bridge#replace-a-credential): load remote stores with `loadServerEnv()`, and rotate credentials at runtime with Env Bridge.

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
