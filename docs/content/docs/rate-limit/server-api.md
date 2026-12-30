---
title: Rate Limit server API
description: Guard routes with managed Rate Limits, read limiter decisions, and build direct limiters around drivers.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Require a managed rate limit

`requireRateLimit(event, id, options)` returns the decision when the request is allowed. At build time, ViteHub finds these calls and writes their IDs and policies to Provider Output, the generated host config.

If your middleware used to return `requireRateLimit()` directly, await the guard without returning its result. Returning the decision sends it as the response instead of letting the request continue.

```ts fragment
await requireRateLimit(event, 'image-upload', {
  enforcement: 'best-effort',
  failure: 'deny',
  key: authenticatedUser.id,
  limit: 10,
  window: '1m',
})
```

The ID, `limit`, `window`, `enforcement`, and `failure` must be literals, or a `const` with a literal value in the same file, because ViteHub writes the provider config before runtime. `event`, `key`, `message`, and `code` are runtime values, so the identity can change per request.

```ts [server/utils/publish-burst.ts]
import type { H3Event } from 'vite-hub/server'
import { checkRateLimit } from 'vite-hub/rate-limit'

/** The quota page shows the same number. */
export const PUBLISH_BURST = 30

export async function publishBurst(event: H3Event, ownerId: string) {
  return await checkRateLimit(event, 'file-upload', { key: ownerId, limit: PUBLISH_BURST, window: '1m' })
}
```

- `event` is any request event with [Standard Context](/docs/reference/context#standard-context) properties: an H3 2 event in a ViteHub app, or a Web `Request`, such as the one `withAuth()` passes.
- Without `key`, the guard counts by `event['~standard'].runtime.clientAddress`. On Cloudflare, the `cf-connecting-ip` header comes first.
- A `Request` has no client address, so pass `key`. On Cloudflare, the guard reads `cf-connecting-ip` and the current request's bindings instead.
- The same ID with the same normalized policy shares one budget. Conflicting policies fail the build and show both source locations.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `limit` | positive integer | required | Allowed requests per fixed window. |
| `window` | duration string | required | Fixed window such as `10s`, `1m`, `1 hour`, or `1d`. Must be more than zero and at most `8.64e15` milliseconds. |
| `enforcement` | `"best-effort" \| "strict"` | `"best-effort"` | Lowest guarantee the driver must give. |
| `failure` | `"deny" \| "allow"` | `"deny"` | Whether an unavailable driver denies or allows the request. |
| `key` | `string` | request client address | Identity of a user, tenant, account, or API client. |
| `message` | `string` | `"Rate limit exceeded."` | Message of the `429` error. |
| `code` | `string` | none | `data.code` of the `429` error. |

## Set the message of the 429

The default `429` says `Rate limit exceeded.`. Pass `message` to tell the user what to do, and `code` when the client translates errors by code:

```ts [server/api/demo/session.post.ts]
import { defineHandler } from 'vite-hub/server'
import { requireRateLimit } from 'vite-hub/rate-limit'

export default defineHandler(async (event) => {
  await requireRateLimit(event, 'demo-session', {
    code: 'errorTooManyTries',
    limit: 10,
    message: 'Too many tries. Wait a minute and try again.',
    window: '1m',
  })
  return { started: true }
})
```

The client gets `{ status: 429, message: 'Too many tries. Wait a minute and try again.', data: { code: 'errorTooManyTries' } }` and the `Retry-After` header. A refusal from the Cloudflare Rate Limiting binding of the `cloudflare-binding` driver has no `Retry-After` header because the binding does not report when the window ends. `message` and `code` can be runtime values, such as a translated text. They change only the `429`. The `503` of an unavailable limiter keeps its message. For a different status or body, use `checkRateLimit()`.

An app error handler that builds its own response must copy `error.headers`, or the client gets no `Retry-After`. The evlog Nitro module (`evlog/nitro/v3`, up to 2.35.1) builds a new response for `/api` routes and drops the header.

## Check without throwing

`checkRateLimit(event, id, options)` takes the same arguments, without `message` and `code`, and consumes the same counters as `requireRateLimit()`, but it returns an `[error, decision]` Result instead of throwing. Use it when a limited request still gets an answer, such as a cached or cheaper result.

```ts [server/api/og.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { checkRateLimit } from 'vite-hub/rate-limit'
import { toResponse } from 'vite-hub/runtime'

export default defineEventHandler(async (event) => {
  const [error] = await checkRateLimit(event, 'og-image', { limit: 20, window: '1m' })
  // Over the limit, answer with the generic card instead of rendering one
  if (error?.code === 'RATE_LIMIT_LIMITED') return { image: '/og/generic.png' }
  if (error) return toResponse(error)
  return { image: `/og/render.png?path=${encodeURIComponent(event.url.pathname)}` }
})
```

`error` is set when the request must not pass:

- `RATE_LIMIT_LIMITED`, status 429, when the budget is used up. `error.data` has `limit`, `windowMs`, and, when the driver reports them, `remaining`, `used`, `resetAt`, and `retryAfter` in seconds.
- `RATE_LIMIT_UNAVAILABLE`, status 503, when the check cannot run: the driver failed and `failure` is `deny`, the request has no client address and the call has no `key`, or the Cloudflare Durable Object or Rate Limiting binding is missing. `error.cause` has the driver error.

With `failure: 'allow'`, an unavailable driver returns a decision with `cause` set to the driver error. Use `toResponse(error)` to send a Result error with its HTTP status, including for requests that accept HTML. `requireRateLimit()` throws H3 HTTP errors. Invalid options throw. ViteHub discovers `checkRateLimit()` and `useRateLimit()` calls like `requireRateLimit()` calls, so the ID and policy must be static, and both share one budget per ID.

## Weigh a request and pick an algorithm

`cost` sets how many requests one call uses. Use it when a call does more work than the rest, such as an export of 20 pages. A call with a cost above `limit` is always refused. `cost` is a runtime value, so it can change for each call. The Cloudflare binding decides with the count before the call, so a call can pass the limit by up to its cost.

```ts fragment
const [error] = await checkRateLimit(event, 'export', { cost: pages, limit: 100, window: '1h' })
```

`keyLimit` sets the limit of the key for one call, such as a quota that each tenant or webhook sets. The static `limit` stays the default for calls without it, and the build reads only the static policy, so `keyLimit` can be a runtime value. Calls with another `keyLimit` share the counter of the key. `useRateLimit(name).check(key, { limit })` and `limiter.consume({ key, limit })` take the same value as `limit`. The Cloudflare binding holds its limit in the Wrangler config, so a call with another limit throws `RATE_LIMIT_KEY_LIMIT_UNSUPPORTED` there.

```ts fragment
await requireRateLimit(event, 'webhook', { key: hook.id, keyLimit: hook.maxPerHour, limit: 60, window: '1h' })
```

`algorithm` sets how the Rate Limit counts: `fixed-window` (default), `sliding-window` (stops edge bursts across windows), or `token-bucket` (burst up to `limit`, then `limit` per `window`). See [Compare the drivers](/docs/rate-limit/hosts#compare-the-drivers) for driver support.

```ts fragment
const [error] = await checkRateLimit(event, 'search', { algorithm: 'sliding-window', limit: 30, window: '1m' })
```

## Use a handle

`useRateLimit(name)` returns the handle of a Rate Limit. Use it outside an HTTP request, such as in a job, a queue consumer, or a socket message, or when you read the counter of a key in code. The build reads the policy of the name from the `checkRateLimit()` or `requireRateLimit()` call that declares it, so the handle needs no options. If no guard declares the name, the build fails with `RATE_LIMIT_POLICY_MISSING`. Pass the static policy of `checkRateLimit()`, without `key` and `cost`, as a second argument to declare a Rate Limit that no guard declares, such as one for a job. `checkRateLimit()` and `requireRateLimit()` are the HTTP guards of the same handle: they find the key from the request, and one name with one policy shares one counter.

```ts [server/api/sync.post.ts]
import { defineHandler } from 'vite-hub/server'
import { requireRateLimit } from 'vite-hub/rate-limit'

export default defineHandler(async (event) => {
  await requireRateLimit(event, 'sync', { limit: 10, window: '1m' })
})
```

```ts [server/jobs/sync.ts]
import { useRateLimit } from 'vite-hub/rate-limit'

const sync = useRateLimit('sync')

export async function runSync(accountId: string) {
  const [error, decision] = await sync.check(accountId, { cost: 2 })
  if (error) return { retryAfter: error.code === 'RATE_LIMIT_LIMITED' ? error.data.retryAfter : undefined }
  console.log(decision.remaining, decision.resetAt)
}
```

| Member | Use |
| --- | --- |
| `check(key, { cost, limit })` | Consume the request, with the limit of the call when you pass `limit`. Returns `[error, decision]` like `checkRateLimit()`. |
| `peek(key)` | Read the counter without a token. Returns `[error, counter]`. |
| `reset(key)` | Delete the counter. Returns `[error, undefined]`. |
| `capabilities` | What the driver supports. It never throws. |

`peek` and `reset` return `RATE_LIMIT_OPERATION_UNSUPPORTED` when the driver cannot run them, and `capabilities.peek` and `capabilities.reset` tell you first. Before the `kv` driver learns which store it uses, every flag is `false` with a reason. See [the drivers](/docs/rate-limit/hosts#compare-the-drivers).

## Give back a request

`requireRateLimit()` returns the decision of an allowed request, and `checkRateLimit()` returns it in its Result. `decision.refund()` gives back that request, for example when the work that the request paid for failed:

```ts [server/api/tutor.post.ts]
import { defineHandler, HTTPError } from 'vite-hub/server'
import { requireRateLimit } from 'vite-hub/rate-limit'

export default defineHandler(async (event) => {
  const body = await event.req.json()
  if (!body || typeof body !== 'object' || !('learnerId' in body) || typeof body.learnerId !== 'string'
    || !('question' in body) || typeof body.question !== 'string') {
    throw new HTTPError({ message: 'Expected a learner ID and a question.', status: 400 })
  }
  const { learnerId, question } = body
  const decision = await requireRateLimit(event, 'tutor', { key: learnerId, limit: 5, window: '1d' })
  const answer = await fetch('https://tutor.example.com/answer', { body: JSON.stringify({ question }), method: 'POST' })
  if (!answer.ok) {
    // The model failed, so this question does not count
    await decision.refund()
    throw new HTTPError({ message: 'The tutor is unavailable. Try again.', status: 502 })
  }
  return await answer.json()
})
```

`refund()` returns `[error]`. `error` is `RATE_LIMIT_OPERATION_UNSUPPORTED`, status 501, with `error.data.reason`, when the request cannot be given back, or `RATE_LIMIT_UNAVAILABLE` when the driver failed.

- The refund credits only the counter that allowed the request. When that window ended or a reset ran before the refund, the request no longer counts, so the refund does nothing.
- A decision gives back its request once. A second call, a fail-open decision, and a prerendered request return `RATE_LIMIT_OPERATION_UNSUPPORTED`. A refused request has no decision, so it has nothing to give back.
- The memory, `kv`, and `durable-object` drivers support it. The Rate Limiting binding of the `cloudflare-binding` driver, for `10s` and `1m` windows, does not. See [Deploy to Cloudflare](/docs/rate-limit/hosts#deploy-to-cloudflare).
- The decision of `limiter.consume({ key })` from a direct limiter has the same `refund()`.

## Public imports

| Import | Use |
| --- | --- |
| `requireRateLimit` from `vite-hub/rate-limit` | Enforce a managed Rate Limit in an H3 handler. |
| `checkRateLimit` from `vite-hub/rate-limit` | Consume a managed Rate Limit and return its decision. |
| `useRateLimit` from `vite-hub/rate-limit` | Get the handle of a Rate Limit with `check()`, `peek()`, `reset()`, and `capabilities`. |
| `peekRateLimit`, `resetRateLimit` from `vite-hub/rate-limit` | Read or reset the counter of a managed Rate Limit in the current runtime. |
| `createRateLimiter` from `vite-hub/rate-limit` | Build a direct limiter around a custom driver. |
| `memoryRateLimitDriver` from `vite-hub/rate-limit/drivers/memory` | Fixed windows in one process. |
| `kvRateLimitDriver` from `vite-hub/rate-limit/drivers/kv` | Fixed windows in a KV store that every process shares, with `kv` from `vite-hub/kv`. |
| `durableObjectRateLimitDriver` from `@vite-hub/rate-limit/drivers/durable-object` | Fixed and sliding windows in the `ViteHubRateLimit` Durable Object, one exact counter that every Worker isolate shares. |
| `cloudflareRateLimitDriver` from `vite-hub/rate-limit/drivers/cloudflare` | Use a Cloudflare Rate Limiting binding directly. |
| `hubRateLimit` from `@vite-hub/rate-limit/vite` | The plugin that `vitehub({ rateLimit })` adds, for `vitehub()` and library authors. It adds call discovery, runtime setup, and Provider Output. |

`@vite-hub/rate-limit/runtime` is for framework integrations only. Apps call `requireRateLimit()` or build a direct limiter.

## Understand the decision

A check returns `[error, decision]`. `decision` is set when the request may pass, and `error` is set when it may not. Quota metadata is optional, because native providers return different fields.

`resetAt` is a `Date`, the end of the window. `retryAfter` is a whole number of seconds, because it is the value of the HTTP `Retry-After` header. A custom driver returns `resetAt` as a Unix timestamp in milliseconds, positive and at most `8.64e15`, and ViteHub turns it into a `Date`. The memory driver rejects a window that ends past that limit before it stores a counter, and keeps the configured duration. Invalid custom driver timestamps always throw, whatever the failure policy.

```ts
import type { Result } from 'vite-hub/runtime'
import type { RateLimitLimitedError, RateLimitOperationErrorCode, RateLimitUnavailableError } from 'vite-hub/rate-limit'

type RateLimitResult =
  | [RateLimitLimitedError | RateLimitUnavailableError, undefined]
  | [undefined, RateLimitDecision]

interface RateLimitDecision {
  cause?: unknown
  limit: number
  refund: () => Promise<Result<void, RateLimitOperationErrorCode>>
  remaining?: number
  resetAt?: Date
  retryAfter?: number
  used?: number
  windowMs: number
}
```

`cause` is set only when the driver failed and the policy has `failure: 'allow'`.

Use `createRateLimiter()` when you need the decision for a custom response, logging, or another transport.

- An unavailable provider follows the failure policy and keeps its original `cause`.
- Config and provider-contract defects use `RATE_LIMIT_B####` or `RATE_LIMIT_R####` Nostics codes.
- A diagnostic thrown while ViteHub reads options passes through only when it comes from the same `nostics` package as this module. ViteHub cannot verify diagnostics from other packages or realms, so it reports them as `RATE_LIMIT_R0029`. This stops user values from slipping past the invalid-options check.
- The managed guard throws H3 `HTTPError`: `429` when limited, and `503` when fail-closed enforcement is unavailable. It adds `retry-after` only when the driver gives `retryAfter`. Do not base billing or authorization on optional best-effort metadata.

## See refusals on each request

With the evlog Nitro module, added through `vitehub({ observability })` or by hand, `requireRateLimit()` and `checkRateLimit()` append each refusal or unavailable decision to the `rateLimit` array on the request's wide event:

```json
{ "path": "/api/uploads", "status": 429, "rateLimit": [{ "name": "image-upload", "limit": 10, "window": "1m", "driver": "kv", "keySource": "option", "allowed": false, "reason": "limited", "retryAfter": 42 }] }
```

| Field | Meaning |
| --- | --- |
| `name`, `limit`, `window` | The stable ID and the policy of the Rate Limit. |
| `driver` | The driver that counted: `memory`, `kv`, `durable-object`, or `cloudflare-binding`. |
| `keySource` | Where the key came from: `option` for the `key` of the call, `client-address` for the client address. The key itself is not on the event, because it can be an IP address or a user id. |
| `allowed` | `false` when the guard refused the request. `true` when the limiter was unavailable and the policy has `failure: "allow"`. |
| `reason` | `limited` or `unavailable`. |
| `retryAfter` | Seconds until the window resets, when the driver gives it. |

A request with only successful limiter checks gets no `rateLimit` field. Without evlog, nothing is set.

## Track refusal reports

With [Analytics](/docs/analytics) on, `requireRateLimit()` and `checkRateLimit()` record a `vitehub.rate_limited` event when they refuse a client. The property `name` is the ID of the Rate Limit. In the Console, each Rate Limit shows these events for the last 30 days. You can read them in the app too:

```ts
import { analytics } from "vite-hub/analytics"

const [error, days] = await analytics.query({
  event: "vitehub.rate_limited",
  where: { "props.name": "image-upload" },
  every: "day",
  since: "7d",
})
```

Each server process reports at most 120 refusals per minute. It remembers the last 10,000 reported pairs of limit and client key and skips repeats until the reset time returned by the driver. If the driver gives no reset time, it skips repeats for one window from the first report.

The chart counts these sampled reports. A client can count again on another process, after a restart or after its entry leaves the cache. The cap can also leave out clients. The event never contains the key.

## Use a direct driver

Use `createRateLimiter()` when you choose the policy or driver yourself, outside managed Provider Output. With `vite-hub` installed, import from `vite-hub/rate-limit` as below. For standalone use without `vite-hub`, install `@vite-hub/rate-limit` (and `@vite-hub/kv` for `kvRateLimitDriver`) and import from `@vite-hub/rate-limit/*` and `@vite-hub/kv`:

```ts
import { createRateLimiter } from 'vite-hub/rate-limit'
import { memoryRateLimitDriver } from 'vite-hub/rate-limit/drivers/memory'

const limiter = createRateLimiter({
  driver: memoryRateLimitDriver(),
  enforcement: 'strict',
  limit: 2,
  window: '1m',
})

const [error, decision] = await limiter.consume({ key: 'demo' })
```

Every direct limiter exposes its resolved `policy` and the provider features that affect enforcement and deployment. The memory driver lives in one process. Use it for development, tests, and hosts you know run one process.

`kvRateLimitDriver()` counts in a KV store instead, so every process that uses the store shares the counts. The store needs an atomic `increment`: the `redis`, `database`, and `upstash` KV drivers have one.

```ts
import { createRateLimiter } from 'vite-hub/rate-limit'
import { kvRateLimitDriver } from 'vite-hub/rate-limit/drivers/kv'
import { kv } from 'vite-hub/kv'

const limiter = createRateLimiter({
  driver: kvRateLimitDriver({ storage: kv.store('limits') }),
  enforcement: 'strict',
  limit: 10,
  window: '1m',
})
```

A custom driver returns a `Result` like other ViteHub operations: `[undefined, result]` after it consumes the counter, and `[error, undefined]` only for expected outages that the failure policy handles. Config, provider-contract, and code defects must throw.
