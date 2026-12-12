---
title: Choices
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Turn what people type into choices from your options, for filters, search facets, and command palettes.
seo.title: Text to filters and choices for Vite apps with ViteHub
navigation.order: 1
icon: i-lucide-list-checks
---

::product-hero{install="pnpm add @vite-hub/choices" headline="Turn user text into your declared options." tagline="Define options with `defineChoices()` from `vite-hub/choices` and bind Vue inputs with `useChoices()` from `vite-hub/choices/vue`."}
  :landing-demo{name="choices"}
::

## Use it when

| You need | Use |
| --- | --- |
| Turning typed text into fixed filter, facet, or command picks | Choices |
| Single-call JSON extraction or free-form text | [AI Gateways](/docs/gateways) |
| Multi-turn chat or tool calls | [Agents](/docs/agents) |

## Hosts

| Host | Choices coverage |
| --- | --- |
| Node.js | Tested in Nuxt dev and build |
| Cloudflare | Tested in Nuxt dev and build |

No Vite plugin required. See [Nuxt test coverage](/docs/frameworks-hosts/support-matrix#nuxt).

## What you get

- [Closed option sets](/docs/choices/concepts#the-model-never-invents-a-value): returns `include`, `exclude`, or ranked picks only from your declared option values.
- [Server routes you own](/docs/choices/server-api#resolve-text): call `resolve()` in your route so auth, rate limits, and keys stay server-side.
- [Vue input binding](/docs/choices/client): `useChoices()` tracks typing, cancels stale requests, and writes selections to your state.
- [Keyless dev mode](/docs/choices/server-api#run-with-no-api-key): `wordGateway()` and dev fallback match option words locally without an API key.
- [Pre-flight inspection](/docs/choices/server-api#inspect): `inspect()` checks option limits and previews questions without calling the gateway.

## Limits

- Defaults cap 40 groups, 100 options per group, 100 total options, and 300 text characters.
- Default thresholds are `option: 0.5` and `supported: 0.6`. Multi-select asks 1 question per option plus 1 `supported` check.
- Models cannot compare numbers or invent values.

See [Limits and errors](/docs/choices/limits-and-errors).

## Next

- [Build a filter box](/docs/choices/get-started)
- [Read the server API](/docs/choices/server-api)

::agent-only
Use Choices to turn free text into a typed selection over options that the app declares. Install `@vite-hub/choices` (plus `@vite-hub/gateways` and `advocaat` for TypeSafe). Import `defineChoices` and `toOptions` from `vite-hub/choices`, `useChoices` from `vite-hub/choices/vue`, and `wordGateway` from `vite-hub/choices/testing`.

Choices has no routes, no UI, and no store. Write the two bridges: data to options, and selection to state. Call `resolve()` only on the server, inside a route that you own. Never import the choices value in browser code; import its type with `import type`. A decision model cannot compare numbers or invent a value, so keep numeric filters in normal controls.

Prove it with `inspect()` first, then with `wordGateway()` or a test gateway that has `ask()`. Do not claim live model behavior without a key.
::
