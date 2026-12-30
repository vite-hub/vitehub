# @vite-hub/rate-limit

[![npm version](https://img.shields.io/npm/v/@vite-hub/rate-limit)](https://npmx.dev/package/@vite-hub/rate-limit)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/rate-limit)](https://npmx.dev/package/@vite-hub/rate-limit)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/rate-limit` gives server code one atomic consume-and-decide operation for fixed-window request budgets. It keeps policy separate from the driver that stores and updates each counter.

Install this owner package when you need a direct Rate Limiter or a custom driver. An app that uses `vite-hub` turns Rate Limit on with `vitehub({ rateLimit })` and imports from `vite-hub/rate-limit`. See the [Rate Limit guide](https://vitehub.dev/docs/rate-limit) for that setup.

## Install the owner package

```sh
pnpm add @vite-hub/rate-limit
```

The package requires Node.js 24.15 or newer. Vite is an optional peer dependency and is needed only for the managed guard.

## Get the first decision

Create `rate-limit.mjs`. This example uses only public package imports and needs no provider account.

```js
import { createRateLimiter } from "@vite-hub/rate-limit";
import { memoryRateLimitDriver } from "@vite-hub/rate-limit/drivers/memory";

const limiter = createRateLimiter({
  driver: memoryRateLimitDriver(),
  enforcement: "strict",
  limit: 2,
  name: "image-upload",
  window: "1m",
});

for (let attempt = 1; attempt <= 3; attempt++) {
  const [error] = await limiter.consume({ key: "user-123" });
  console.log(`${attempt}: ${error ? error.code : "allowed"}`);
}
```

Run it:

```sh
node rate-limit.mjs
```

The first two calls consume the budget. The third call returns a limited decision.

The window must resolve to finite milliseconds greater than zero, up to JavaScript's timestamp limit of `8.64e15` milliseconds. Invalid policies fail when you create the limiter.

Reset timestamps must also be positive and at most `8.64e15`. The memory driver rejects a fixed window whose end exceeds that range before it stores a counter. It preserves the configured duration. Custom driver timestamps outside that range throw regardless of the failure policy.

```text
1: allowed
2: allowed
3: RATE_LIMIT_LIMITED
```

Direct Rate Limiters return `[error, decision]`. Your code must stop the operation when `error` is set. The memory driver performs strict atomic consumption inside one process, so use it for development, tests, or a known single-process host. A production build of declared Rate Limits does not accept `enforcement: "strict"` on memory. Its counters do not coordinate across processes, regions, or request-scoped runtimes.

## Choose managed guards or a direct driver

| Need                                                                                   | Use                                        |
| -------------------------------------------------------------------------------------- | ------------------------------------------ |
| Enforce a discovered Rate Limit in an H3 handler and let Nitro generate host bindings  | `requireRateLimit()` with `vitehub({ rateLimit })` |
| The same managed limit outside an HTTP request, with `check()`, `peek()`, `reset()`, and `capabilities` | `useRateLimit(name)` with `vitehub({ rateLimit })` |
| The same managed limit, but answer a limited request yourself, such as with a fallback | `checkRateLimit()` with `vitehub({ rateLimit })` |
| Return a custom response, use another transport, or supply storage yourself            | `createRateLimiter()` with a direct driver |

The managed path selects and configures a driver. The direct path gives your code the decision and leaves deployment integration to the application.

## Let Vite manage an H3 guard

Turn it on in `vitehub()`. Nitro is the only host output:

```ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({ rateLimit: { namespace: "acme-image-service-production" } })],
});
```

In Nuxt, the managed plugin scans the active Nitro server directories in order, including `nitro.scanDirs`. Rate Limit's `scanDirs` adds folders. An explicit `projectRoot` selects a project tree instead. Plain Vite scans the project tree by default.

Then require a budget before expensive work:

```ts fragment
import { requireRateLimit } from "@vite-hub/rate-limit";

export async function handleImageUpload(request: Request, userId: string): Promise<Response> {
  await requireRateLimit(request, "image-upload", {
    key: userId,
    limit: 10,
    window: "1m",
  });

  return new Response("Upload accepted", { status: 202 });
}
```

The stable ID and provider policy must use literals, or a `const` with a literal value in the same file, so the Vite integration can discover them and generate provider configuration. The request, `key`, `message`, and `code` are runtime values. `message` and `code` customize the `429` error of `requireRateLimit()`, and `checkRateLimit()` does not take them. The guard takes a Web `Request` or a request event with Standard Context properties, such as an H3 event in a ViteHub app. If you omit `key`, the guard uses the client address of the event and fails when it cannot find one. A `Request` has no client address, so pass `key`, except on a Cloudflare Worker, where the guard reads `cf-connecting-ip` with every driver. Off a Worker it ignores that header, because a client can set it.

An allowed request continues. An exhausted budget throws an H3 `HTTPError` with status `429` and the message `Rate limit exceeded.`. Pass `message` to set the message of the `429`, and `code` to set its `data.code`, for example `{ code: "errorTooManyTries", message: "Too many tries. Wait a minute and try again." }`. Both can be runtime values. `checkRateLimit()` does not accept them. Pass `keyLimit` to count one key with its own limit, such as a quota that each webhook sets; the static `limit` stays the default and the policy that the build reads. `limiter.consume({ key, limit })` takes the same value. The Cloudflare binding cannot take it. The default `failure: "deny"` turns an expected driver outage into status `503`; `failure: "allow"` lets the request continue. Use fail-open behavior only when the protected operation is safe without enforcement. Invalid configuration, malformed provider results, missing bindings, and driver defects still throw instead of following the failure policy.

Local Vite development uses the process-local memory driver. `driver: "kv"` counts in the default KV store of `@vite-hub/kv` with one atomic `increment` for each request. The Nitro plugin asks KV at boot which driver the store uses: with `redis`, `database`, or `upstash`, every server process shares the counts. An explicit `driver: "kv"` on another driver, such as `fs-lite`, fails the build with `RATE_LIMIT_KV_STORE_UNSUPPORTED`; `vite dev` counts in memory. With ViteHub, a `node` build selects `kv` when KV is on, and `memory` otherwise; when ViteHub selected `kv` and the store cannot share counts, it counts in memory and prints a warning. A build that counts declared Rate Limits in memory prints a warning, and fails with `RATE_LIMIT_MEMORY_STRICT_UNSUPPORTED` for a Rate Limit with `enforcement: "strict"`. A Cloudflare Nitro preset selects the `durable-object` driver. A Vercel build selects `kv`, and ViteHub turns KV on, which uses Upstash Redis there; a Vercel build without a KV store fails with `RATE_LIMIT_KV_STORE_UNSUPPORTED`. ViteHub has no native Rate Limit driver for Netlify or Deno. Automatic driver selection fails for an unknown production host instead of falling back to unsafe per-instance memory. Select memory explicitly only for a known single-process deployment; otherwise supply a direct production driver. Check the [runtime and host support matrix](https://vitehub.dev/docs/hosts/support-matrix) before choosing a deployment target.

On Cloudflare, the default `durable-object` driver counts every Rate Limit in the `ViteHubRateLimit` Durable Object, with no KV store. The counter is exact and global (`enforcement: "strict"`, `scope: "global"`): every Worker isolate and location shares one counter for each Rate Limit ID and key, and every window works. Each check costs one Durable Object request. The build adds the `VITEHUB_RATE_LIMIT` binding, the `vitehub-rate-limit-v1` SQLite migration, and the class export to the Worker entry. It counts fixed windows and exact sliding windows (`algorithm: "sliding-window"`), rejected requests count in `used`, and refund and reset work from any isolate.

Set `driver: "cloudflare-binding"` to count `10s` and `1m` windows in the Workers Rate Limiting binding instead. The binding costs no Durable Object request, but it is best-effort. It checks a local cached count and shares updates asynchronously within each location (`scope: "location"`), so calls can pass its limit. It does not report portable remaining, reset, or retry metadata. A `10s` or `1m` policy that requests strict enforcement fails with `RATE_LIMIT_R0015`, and `vite dev` fails the same way, although the dev server counts in memory. Other windows still count in the Durable Object. Every deployed Worker and environment needs a unique namespace for the binding. `rateLimit: { driver: "kv" }` works on every host, Cloudflare included. The [Cloudflare host guide](https://vitehub.dev/docs/hosts/cloudflare#rate-limit-durable-object) covers the generated config and deployment verification.

## Supply a direct driver

Use `createRateLimiter()` when the application selects the driver and handles the decision. A production driver must implement one atomic `consume()` operation for its backend. A generic KV `get()` followed by `set()` is not safe under concurrent requests. `kvRateLimitDriver({ storage })` uses an atomic `increment` instead, so it works with any KV store that has one, for example `kv.store("limits")` from `vite-hub/kv` on Redis or Postgres. Its counters also count rejected requests in `used`, but admission skips them, so a refund still frees a slot after a rejection.

The KV driver waits at most one second for each individual storage call, so an operation with several calls can take longer. A timed-out call returns `RATE_LIMIT_KV_TIMEOUT`: consume follows the `failure` policy; peek, refund, and reset return `unavailable`. The deadline does not cancel the storage write (including consume, refund, or reset), so `unavailable` does not tell callers whether a write took effect. KV configuration errors still throw.

Drivers return a `Result`: `[undefined, result]` after consuming the counter, and `[error, undefined]` only for an expected operational outage. Return the error of the store when it has one, such as a KV `Result` error, or a `ResultError` from your own `defineErrors()` catalog. The limiter then follows the failure policy, which defaults to deny: it returns a `RATE_LIMIT_UNAVAILABLE` error, or with `failure: "allow"` a decision with the driver error as `cause`. ViteHub-owned configuration errors, malformed provider results, and implementation defects throw Nostics diagnostics with `RATE_LIMIT_B####` or `RATE_LIMIT_R####` codes. Application driver errors keep their identity. See [Errors and diagnostics](https://vitehub.dev/docs/reference/errors-diagnostics).

The limiter exposes its resolved `policy` and the driver's declared `capabilities`, including enforcement, counter scope, rejected-attempt behavior, and supported windows. Inspect them when deciding whether a driver fits a deployment.

## Read, refund, or reset a counter

`limiter.peek({ key })` reads the counter of a key without consuming a token. `decision.refund()` gives back the request of an allowed decision, for example when the work that the request paid for failed. It credits only the counter that allowed the request, so after that window ends or a reset runs it does nothing. A decision refunds once; a second call returns `RATE_LIMIT_OPERATION_UNSUPPORTED`. `limiter.reset({ key })` clears the count. A driver supports them through optional `peek(input)`, `refund(input)`, and `reset(input)` methods. An allowed `consume()` result sets `refundToken` to name its counter, and `refund()` gets it as `input.token`. Like `consume()`, `peek()` returns `[undefined, value]` or `[error, undefined]`. The `refund()` and `reset()` methods return `[undefined, undefined]` or `[error, undefined]`. When the driver omits a method, the limiter method returns a `RATE_LIMIT_OPERATION_UNSUPPORTED` error with `data.reason`, and `limiter.capabilities` has `peek`, `refund`, and `reset` set to `false`.

| Driver     | `peek()`                                                                  | `refund()` | `reset()`             |
| ---------- | ------------------------------------------------------------------------- | ---------- | --------------------- |
| memory     | `used`, `remaining`, and `resetAt` in this process. `used: 0` when no counter exists. | Removes one request from the counter of the token, while that counter is live. | Deletes the counter.  |
| kv         | `used`, `remaining`, and `resetAt` of the current window, shared by every process. | Adds one to a second counter of the token's counter key, which `consume()` subtracts at the limit. | Advances the counter generation so new requests start fresh; previous counters expire by TTL. |
| durable-object | `used`, `remaining`, and `resetAt` of the current window, shared by every Worker isolate. | Removes one request from the window of the token, while that window is live. | Deletes the windows of the key. |
| cloudflare-binding | `unsupported`. The binding exposes only `limit()`, which consumes a token. | `unsupported`. | `unsupported`.        |

For a managed guard, the decision that `requireRateLimit()` or `checkRateLimit()` returns has the same `refund()`.

For managed guards, `peekRateLimit(id, key)` and `resetRateLimit(id, key)` use the counters of `requireRateLimit()` in the current runtime. `vitehub rate-limit peek <id> <key>` and `vitehub rate-limit reset <id> <key>` (which asks on a terminal, or needs `--yes`) run the `rate-limit.peek` and `rate-limit.reset` operations of the running app, on the dev server or with `--url` on a deployed app that enables the Console. The Console **Rate Limits** page runs the same operations.

## Refusals in request logs

With the evlog Nitro module registered, `requireRateLimit()` and `checkRateLimit()` append each refusal or unavailable decision to the `rateLimit` array on the request's wide event: `[{ name, limit, window, driver, keySource, allowed, reason, retryAfter? }]`. `keySource` is `option` or `client-address`; the key value is not on the event, because it can be an IP address or a user id. Without evlog, nothing is set. See [Server API](https://vitehub.dev/docs/rate-limit/server-api#see-refusals-on-each-request).

## Public imports

| Import                                    | Purpose                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------- |
| `@vite-hub/rate-limit`                    | `requireRateLimit()`, `checkRateLimit()`, `useRateLimit()`, `createRateLimiter()`, `peekRateLimit()`, `resetRateLimit()`, and public contract types |
| `@vite-hub/rate-limit/drivers/memory`     | Process-local fixed-window driver                                         |
| `@vite-hub/rate-limit/drivers/kv`         | Fixed-window driver on a KV store with an atomic `increment`              |
| `@vite-hub/rate-limit/drivers/durable-object` | Fixed-window and sliding-window driver on the `ViteHubRateLimit` Durable Object namespace binding |
| `@vite-hub/rate-limit/drivers/cloudflare` | Direct adapter for a request-scoped Cloudflare Rate Limiting binding      |
| `@vite-hub/rate-limit/vite`               | `hubRateLimit()`, the plugin that `vitehub({ rateLimit })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). |

`@vite-hub/rate-limit/runtime` is reserved for framework integrations. Application code should use the guard or a direct Rate Limiter.

## Go deeper

- [Rate Limit guide](https://vitehub.dev/docs/rate-limit)
- [Rate Limit Capability for Agents](https://vitehub.dev/docs/rate-limit/agent-capability)
- [Runtime and host support](https://vitehub.dev/docs/hosts/support-matrix)
- [Public import paths](https://vitehub.dev/docs/reference/import-paths)
