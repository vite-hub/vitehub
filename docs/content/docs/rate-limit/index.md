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

## How it works

::how-it-works
### [Guard a route](/docs/rate-limit/server-api#require-a-managed-rate-limit)

Each client address has its own count. Pass `key` to count each user.

```ts [server/api/upload.post.ts] {2-3} fragment
await requireRateLimit(event, 'image-upload', {
  limit: 2,
  window: '1m',
})
return { ok: true }
```

| Client | Request this minute | Answer |
| --- | --- | --- |
| `203.0.113.7` | 1 and 2 | `200` |
| `203.0.113.7` | 3 | `429`, `Rate limit exceeded.` |
| `198.51.100.4` | 1 | `200` |

### [Check without throwing](/docs/rate-limit/server-api#check-without-throwing)

A client over the limit can still get a cheaper answer.

```ts [server/api/og.get.ts] {2} fragment
const [error] = await checkRateLimit(event, 'og-image', { limit: 20, window: '1m' })
if (error?.code === 'RATE_LIMIT_LIMITED') return { image: '/og/generic.png' }
if (error) return toResponse(error)
```

| Request | Answer |
| --- | --- |
| 1 to 20 | A rendered image |
| 21 | `/og/generic.png` |
| The check cannot run | `503`, `RATE_LIMIT_UNAVAILABLE` |

### [Give back a request](/docs/rate-limit/server-api#give-back-a-request)

When your work fails, the request does not have to count.

```ts [server/api/tutor.post.ts] {4} fragment
const decision = await requireRateLimit(event, 'tutor', { key: learnerId, limit: 5, window: '1d' })
const answer = await fetch('https://tutor.example.com/answer', { body: JSON.stringify({ question }), method: 'POST' })
if (!answer.ok) {
  await decision.refund()
  throw new HTTPError({ message: 'The tutor is unavailable. Try again.', status: 502 })
}
```

| Question | Answer | Used today |
| --- | --- | --- |
| First | `200` | 1 of 5 |
| Second, the tutor fails | `502` | 1 of 5 |
| Third | `200` | 2 of 5 |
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

## Limits

- The memory driver holds at most 100,000 counters per process, resets on restart, and rejects `enforcement: 'strict'` in production builds.
- Each `kv` driver storage call times out after 1 second.
- `cloudflare-binding` is best-effort on `10s` and `1m` windows. Netlify and Deno have no default driver. Set `driver: 'kv'` with shared KV.

See [Limits and errors](/docs/rate-limit/limits-and-errors).

## Next

- [Add a rate limit](/docs/rate-limit/get-started)
- [Read the server API](/docs/rate-limit/server-api)

::agent-only
Use Rate Limit to guard an action with an atomic counter and a defined window. Turn Rate Limit on with `vitehub add rate-limit`. Put identity derivation in the caller or Agent Capability.

Choose a driver whose guarantees match the action. Memory is local to one process. On Node, the `kv` driver shares counts when KV uses Redis or Postgres; read the boot line that names the driver. Inspect `.vitehub/rate-limit/manifest.json` before a production deploy. Do not replace a Rate Limit with a KV read followed by a write.

Test allowed and rejected requests, window expiry, and provider failures. Check the enforcement mode in the manifest.
::
