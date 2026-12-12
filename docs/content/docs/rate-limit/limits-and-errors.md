---
title: Rate Limit limits and errors
description: Rate Limit enforcement, identity, and driver limits to know before production.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Limitations

- Memory counts live in one process. Do not use them in production on scaled-out or per-request hosts. On several Node instances, turn on KV so the `kv` driver shares the counts. See [Share counts on Node](/docs/rate-limit/hosts#share-counts-on-node).
- A production build for an unknown host must set a driver or use a direct Rate Limiter.
- The request identity defaults to the client address in the event's Standard Context, and explicit user or tenant identities remain application policy.
- Managed policies must be static, so ViteHub can create the driver resources.
- The package has only atomic consume. Providers cannot all check without consuming.
- `decision.refund()` gives back the request to the counter that allowed it. When that window ended or a reset ran before the refund, the request no longer counts, so the refund does nothing.

## Cloudflare limits

On Cloudflare, the default `durable-object` driver counts every window in one exact, global counter, so it accepts every valid policy. Each check is one Durable Object request. See [Deploy to Cloudflare](/docs/rate-limit/hosts#deploy-to-cloudflare).

With `rateLimit: { driver: 'cloudflare-binding' }`, `10s` and `1m` windows use the best-effort [Cloudflare Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), which checks a local cached count and syncs asynchronously per location so bursts can exceed the limit. Other windows count in the Durable Object. Pairing `enforcement: 'strict'` with `10s` or `1m` fails the build with `RATE_LIMIT_R0015`. `vite dev` counts in memory but checks policies for the production binding: it fails to start with the same code and logs the error if you save an unsupported policy.

## Memory limits

A production build that counts in memory fails with `RATE_LIMIT_MEMORY_STRICT_UNSUPPORTED` when a Rate Limit sets `enforcement: 'strict'`, because each server process allows the full limit. `vite dev` and app tests run one process, so they accept strict Rate Limits in memory.

The memory driver keeps at most 100,000 counters in one process. It removes counters whose window has ended before it adds a new one. When every counter is still active, the next new key fails with `RATE_LIMIT_R0008`. Pass `maxEntries` to `memoryRateLimitDriver()` to change the cap. Counters are lost when the process restarts, and two processes count separately.

## Errors

A request over the limit returns `RATE_LIMIT_LIMITED` from `checkRateLimit()`, and a check that cannot run returns `RATE_LIMIT_UNAVAILABLE`. `requireRateLimit()` answers `429` or `503`, and an Agent Invocation fails with `RATE_LIMIT_REJECTED`. The numbered codes below are defects in a policy, a call, or a driver. Each one is a Nostics diagnostic with a fix.

### Policies

The build reads the policy of each `checkRateLimit()` and `requireRateLimit()` call. A policy that it cannot read or accept stops `vite dev` and `vite build` with `RATE_LIMIT_R0001`, before a request arrives. `createRateLimiter()` checks its policy when you call it and throws `RATE_LIMIT_R0031` to `RATE_LIMIT_R0036`.

| Code | Cause |
| --- | --- |
| `RATE_LIMIT_R0001` | A policy is not a static object literal, or one of its values is wrong. The message names the file, line, and column. |
| `RATE_LIMIT_R0002` | A source file does not parse while ViteHub collects policies. |
| `RATE_LIMIT_R0003` | Two calls use the same ID with different policies. The message lists both locations. |
| `RATE_LIMIT_R0031`, `RATE_LIMIT_R0032` | `window` is not a string, or it is not greater than zero. A string that is not a duration, such as `10s`, `1m`, `1h`, or `1d`, fails with [`RUNTIME_DURATION_INVALID`](/docs/development/runtime-diagnostics/runtime_duration_invalid). |
| `RATE_LIMIT_R0033`, `RATE_LIMIT_R0034` | The policy is not an object, or `limit` is not a positive integer. |
| `RATE_LIMIT_R0035`, `RATE_LIMIT_R0036` | `enforcement` is not `'best-effort'` or `'strict'`, or `failure` is not `'allow'` or `'deny'`. |

### Calls

| Code | Cause |
| --- | --- |
| `RATE_LIMIT_R0010` | `checkRateLimit()` or `requireRateLimit()` has an empty ID. |
| `RATE_LIMIT_R0011`, `RATE_LIMIT_R0012` | The call has an unknown option, or `key` is an empty string. |
| `RATE_LIMIT_R0030`, `RATE_LIMIT_R0038` | A direct Rate Limiter call has an empty key. |

### Drivers

| Code | Cause |
| --- | --- |
| `RATE_LIMIT_R0027` | The policy asks for `enforcement: 'strict'`, and the driver is best-effort. |
| `RATE_LIMIT_R0028` | The driver does not support the window of the policy. The message lists the windows it supports. |
| `RATE_LIMIT_R0029` | `createRateLimiter()` has no driver, or its options cannot be read. |
| `RATE_LIMIT_R0004` to `RATE_LIMIT_R0006` | The `cloudflare-binding` driver has no binding, the binding failed, or it returned an invalid result. A failed binding follows the `failure` of the policy. |

## KV limits

The `kv` driver reads the current counter generation and uses one atomic `increment` for each request. Counter keys include the policy ID, window length, client key, and window start. On Cloudflare, the keys include the deployment namespace. A reset advances the generation so in-flight refunds cannot credit the new counter. Previous counters expire by TTL.

- Rejected requests increment both the counter (`rejectedAttempts: "counted"`) and `<counter key>:rejected`, so `used` can exceed `limit`. Admission and `remaining` subtract rejected and refunded counts. A concurrent request can still count a rejection before the `:rejected` write finishes. If that write fails, the rejection holds the slot until the window ends.
- Each instance derives window starts from its own clock. Keep server clocks synchronized so boundary requests count in the same window.
- Each KV call has a 1-second timeout; operations with several calls can take longer. On failure or timeout, `consume` follows the `failure` policy (`deny` returns `503`, `allow` permits the request), and `peek`, `refund`, and `reset` return `unavailable`. Timeouts do not cancel KV writes, so `unavailable` doesn't tell you whether a write took effect. KV configuration errors, such as a missing `REDIS_URL` for an explicit `redis` store, throw.
- `decision.refund()` increments `<counter key>:refunds` for the original counter because KV has no atomic decrement. A refund never credits a new window or a counter created by a reset, and rejected decisions refund nothing. `consume()` reads `:refunds` and `:rejected` before incrementing. A refund after that read can't prevent a rejection or raise the reported `remaining` for that request. `used` and `peek()` subtract refunds but still count rejections.
- KV admission assumes the stored count does not expire or get evicted while requests still use its key. If the count is lost, a refund credit at the same key can apply to a new count.
- `peekRateLimit()` and `resetRateLimit()` read the window from the policies that this process used. In a process that has not used the Rate Limit yet, `peek` returns `unused` and `reset` returns `unsupported`.
- An explicit `driver: 'kv'` on a KV store without a shared atomic increment, such as `fs-lite`, fails the build with `RATE_LIMIT_KV_STORE_UNSUPPORTED`. A runtime that `setRateLimitRuntimeConfig({ driver: 'kv' })` configures fails with `RATE_LIMIT_KV_RUNTIME_STORE_UNSUPPORTED` on such a store, unless it also sets `memoryFallback: true`.
- Without a KV store, the `kv` driver fails with `RATE_LIMIT_R0047`. `kvRateLimitDriver()` without `increment` and `get` fails with `RATE_LIMIT_R0046`.
