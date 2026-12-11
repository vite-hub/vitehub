---
title: Rate Limit
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Add an API rate limiter to your server routes. Limit requests per client or user, and reject the extra ones with HTTP 429 on Node or Cloudflare.
seo.title: API rate limiter for Vite apps with ViteHub
navigation.order: 1
icon: i-lucide-gauge
---

::product-hero{install="vitehub add rate-limit" headline="Cap requests per client and return 429." tagline="Call `requireRateLimit()` or `checkRateLimit()` from `vite-hub/rate-limit` to enforce request budgets per IP or key."}
  :landing-demo{name="rate-limit"}
::

## Use it when

| You need | Use |
| --- | --- |
| Atomic request caps per IP, user, or Agent tool | Rate Limit |
| Small values or locks addressed by key | [KV](/docs/kv) |
| Relational tables and SQL queries | [Database](/docs/database) |

## Hosts

::support-matrix{rows="rate-limit"}
::

[Compare Rate Limit hosts](/docs/rate-limit/hosts).

## What you get

- [Route guards or decisions](/docs/rate-limit/server-api#require-a-managed-rate-limit): `requireRateLimit()` stops extra calls with 429. Call `checkRateLimit()` for `[error, decision]` without throwing.
- [Host-backed counters](/docs/rate-limit/hosts#deploy-to-cloudflare): Cloudflare uses a Durable Object, Vercel uses Upstash KV, and Node uses memory or shared KV.
- [Build-time manifest](/docs/rate-limit/hosts#inspect-generated-guarantees): builds write `.vitehub/rate-limit/manifest.json` with each limit, provider, window, and guarantee.
- [Slot refunds](/docs/rate-limit/limits-and-errors#limitations): call `decision.refund()` to give back a slot inside the active window.
- [Agent Capability](/docs/rate-limit/agent-capability): attach the same atomic rate limiters to Agent tool calls.

## Limits

- The memory driver holds at most 100,000 counters per process, resets on restart, and rejects `enforcement: 'strict'` in production builds.
- Each `kv` driver storage call times out after 1 second.
- Cloudflare `cloudflare-binding` supports only `10s` and `1m` windows as best-effort. Netlify and Deno are unsupported.

See [Limits and errors](/docs/rate-limit/limits-and-errors).

## Next

- [Add a rate limit](/docs/rate-limit/get-started)
- [Read the server API](/docs/rate-limit/server-api)

::agent-only
Use Rate Limit to guard an action with an atomic counter and a defined window. Turn Rate Limit on with `vitehub add rate-limit`. Put identity derivation in the caller or Agent Capability.

Choose a driver whose guarantees match the action. Memory is local to one process. On Node, the `kv` driver shares counts when KV uses Redis or Postgres; read the boot line that names the driver. Inspect `.vitehub/rate-limit/manifest.json` before a production deploy. Do not replace a Rate Limit with a KV read followed by a write.

Prove allowed, rejected, reset, and provider failure behavior. Check the resolved window and enforcement mode in generated inspection state.
::
