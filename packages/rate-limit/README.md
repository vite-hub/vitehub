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

## User reference

- [Rate Limit server API](https://vitehub.dev/docs/rate-limit/server-api) for `requireRateLimit()`, `checkRateLimit()`, `useRateLimit()`, `decision.refund()`, `createRateLimiter()`, [public imports](https://vitehub.dev/docs/rate-limit/server-api#public-imports), and [refusals in evlog](https://vitehub.dev/docs/rate-limit/server-api#see-refusals-on-each-request).
- [Rate Limit hosts](https://vitehub.dev/docs/rate-limit/hosts) for driver comparison, Node/Vercel/Cloudflare driver selection, `durable-object`, `cloudflare-binding`, and `kv`.
- [Rate Limit limits and errors](https://vitehub.dev/docs/rate-limit/limits-and-errors) for memory, Cloudflare, and KV limits, and `RATE_LIMIT_*` error codes.
- [Rate Limit Capability for Agents](https://vitehub.dev/docs/rate-limit/agent-capability) and [Runtime and host support](https://vitehub.dev/docs/hosts/support-matrix).

## Contributor contracts and host invariants

- **Nuxt and Vite discovery**: In Nuxt, `hubRateLimit()` scans the active Nitro server directories in order, including `nitro.scanDirs`. `rateLimit.scanDirs` adds folders; an explicit `projectRoot` selects a project tree instead. Plain Vite scans the project tree by default. Nitro is the only host output.
- **Client address header**: Off a Cloudflare Worker, the managed guard ignores `cf-connecting-ip`, because a client can set it.
- **Custom driver contract**: Drivers implement atomic `consume()` returning `[undefined, result]` or `[error, undefined]` only for expected operational outages (return the store's error, such as a KV `Result` error, or a `ResultError` from `defineErrors()`; application driver errors keep their identity). Optional `peek(input)`, `refund(input)`, and `reset(input)` methods enable counter inspection, refund, and reset: an allowed `consume()` result sets `refundToken` to name its counter and `refund()` receives it as `input.token`; `peek()` returns `[undefined, value]` or `[error, undefined]`; `refund()` and `reset()` return `[undefined, undefined]` or `[error, undefined]`. Omitted methods return `RATE_LIMIT_OPERATION_UNSUPPORTED` with `data.reason` and set the matching `limiter.capabilities` flags to `false`. A timed-out KV storage call returns `RATE_LIMIT_KV_TIMEOUT`; the deadline does not cancel the storage write (consume, refund, or reset), so `unavailable` does not tell callers whether a write took effect. A malformed outcome or result, such as a `resetAt` that is not a positive timestamp up to `8.64e15`, throws a `RATE_LIMIT_R####` diagnostic whatever the `failure` policy; only `[error, undefined]` follows `failure`.
- **CLI and Console operations**: `vitehub rate-limit peek <id> <key>` and `vitehub rate-limit reset <id> <key>` (which prompts on a terminal or takes `--yes`) run `rate-limit.peek` and `rate-limit.reset` on the dev server or with `--url` on a deployed app with Console enabled, matching the Console **Rate Limits** page.
- **Vite and internal subpaths**: `@vite-hub/rate-limit/vite` exports `hubRateLimit()`, the plugin that `vitehub({ rateLimit })` adds; it is for `vitehub()` and library authors, and an app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). `@vite-hub/rate-limit/runtime` is reserved for framework integrations.

Read the [Rate Limit guide](https://vitehub.dev/docs/rate-limit) and [public import paths](https://vitehub.dev/docs/reference/import-paths).
