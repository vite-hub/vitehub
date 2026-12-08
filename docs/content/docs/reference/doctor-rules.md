---
title: Doctor rules
description: Find ViteHub mistakes in your code with Vite Doctor, and learn what each VHUB rule reports.
navigation.order: 59
navigation.group: Runtime and output
icon: i-lucide-stethoscope
---

[Vite Doctor](https://github.com/onmax/vite-doctor) checks your code and reports problems with a stable code. ViteHub ships a Doctor Extension, `vite-hub/doctor`. Its rules find ViteHub mistakes and code that a ViteHub built-in already does.

## Run the ViteHub rules

The standalone `vite-doctor` CLI, which most projects run in CI, does not load `vite.config.ts` or `nuxt.config.ts`. Register the extension and select its rules in a Doctor config file:

```ts [doctor.config.ts]
import { defineDoctorConfig } from 'vite-doctor/config'
import vitehub from 'vite-hub/doctor'

export default defineDoctorConfig({
  extends: ['vitehub/recommended'],
  extensions: [vitehub],
})
```

```bash
pnpm vite-doctor . --config doctor.config.ts
```

The config needs both lines:

- `extensions` loads the ViteHub rules.
- `extends` selects the rules that run. Without `extends`, Doctor uses `'auto'`, which selects the recommended rules of each loaded Rule Pack. A list such as `extends: ['nuxt/strict']` replaces `'auto'`, so add `'vitehub/recommended'` to it. Without it, Doctor loads the ViteHub rules, runs none of them, and reports 0 problems.

With Vite, you can run Doctor from the dev server instead. Add the `doctor()` plugin after `vitehub()`, which passes its Doctor Extension to `doctor()`:

```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { doctor } from 'vite-doctor'

export default defineConfig({
  plugins: [vitehub(), doctor()],
})
```

With Nuxt, add `vite-doctor/nuxt` after `vite-hub/nuxt`, prepare the app, and run the Nuxt Doctor command:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt', 'vite-doctor/nuxt'],
})
```

```bash
pnpm nuxt prepare
pnpm nuxt doctor
```

In a Nuxt app, `pnpm vite-doctor . --host-extensions` also loads the extension that `vite-hub/nuxt` registers. In each case, a Doctor config with its own `extends` list must include `'vitehub/recommended'`.

Some rules read the whole project:

- [`VHUB0013`](#vhub0013), [`VHUB0014`](#vhub0014), [`VHUB0015`](#vhub0015), [`VHUB0020`](#vhub0020), and [`VHUB0022`](#vhub0022) read the Definitions that each package discovers, with the build's discovery code. They use the server directories of the Nuxt layers that Doctor resolves, including `serverDir` and `extends`. Run `nuxt prepare` first. Without it, they use `server/` or a literal `serverDir` in `nuxt.config`, plus, in Nuxt, the `server/` folder of each layer under `layers/`.
- [`VHUB0004`](#vhub0004) and [`VHUB0007`](#vhub0007) read the generated `.vitehub/env/description.mjs` to find secret and provider values. Run the dev server or a build once to create it. Until then, these rules report nothing.

| Code | Rule | Severity |
| --- | --- | --- |
| [`VHUB0001`](#vhub0001) | `vitehub/no-internal-imports` | Warning |
| [`VHUB0002`](#vhub0002) | `vitehub/no-server-imports-in-client` | Error |
| [`VHUB0003`](#vhub0003) | `vitehub/destructure-result-tuples` | Warning |
| [`VHUB0004`](#vhub0004) | `vitehub/unseal-secret-env` | Error |
| [`VHUB0005`](#vhub0005) | `vitehub/no-literal-credentials` | Error |
| [`VHUB0006`](#vhub0006) | `vitehub/await-async-helpers` | Error |
| [`VHUB0007`](#vhub0007) | `vitehub/load-provider-env` | Error |
| [`VHUB0008`](#vhub0008) | `vitehub/check-rate-limit-decision` | Error |
| [`VHUB0009`](#vhub0009) | `vitehub/rate-limiter-at-module-scope` | Error |
| [`VHUB0010`](#vhub0010) | `vitehub/auth-runtime-options` | Error |
| [`VHUB0011`](#vhub0011) | `vitehub/no-agent-connection-actor` | Error |
| [`VHUB0012`](#vhub0012) | `vitehub/no-nested-blob-reference-schema` | Error |
| [`VHUB0013`](#vhub0013) | `vitehub/known-definition-names` | Error |
| [`VHUB0014`](#vhub0014) | `vitehub/definition-default-export` | Error |
| [`VHUB0015`](#vhub0015) | `vitehub/definition-location` | Error |
| [`VHUB0016`](#vhub0016) | `vitehub/queue-payload-options` | Warning |
| [`VHUB0017`](#vhub0017) | `vitehub/no-module-scope-dispatch` | Warning |
| [`VHUB0018`](#vhub0018) | `vitehub/no-destructure-non-tuples` | Error |
| [`VHUB0020`](#vhub0020) | `vitehub/workflow-step-files` | Error |
| [`VHUB0021`](#vhub0021) | `vitehub/valid-schedule-cron` | Error |
| [`VHUB0022`](#vhub0022) | `vitehub/manual-schedule-run` | Error |
| [`VHUB0023`](#vhub0023) | `vitehub/valid-channel` | Error |
| [`VHUB0024`](#vhub0024) | `vitehub/realtime-carets` | Warning |
| [`VHUB0025`](#vhub0025) | `vitehub/realtime-persistence` | Error |
| [`VHUB0026`](#vhub0026) | `vitehub/forge-error-imports` | Warning |
| [`VHUB0027`](#vhub0027) | `vitehub/sandbox-runtime-options` | Error |
| [`VHUB0029`](#vhub0029) | `vitehub/rate-limit-capability-limiter` | Error |
| [`VHUB0030`](#vhub0030) | `vitehub/no-vitehub-plugin-in-nuxt` | Warning |
| [`VHUB0031`](#vhub0031) | `vitehub/valid-vitehub-options` | Warning |
| [`VHUB0032`](#vhub0032) | `vitehub/no-nuxthub-leftovers` | Warning |
| [`VHUB0033`](#vhub0033) | `vitehub/no-removed-apis` | Error |
| [`VHUB0034`](#vhub0034) | `vitehub/markdown-file-path` | Warning |
| [`VHUB0035`](#vhub0035) | `vitehub/comments-entry` | Error |
| [`VHUB0036`](#vhub0036) | `vitehub/prefer-vite-hub-imports` | Warning |
| [`VHUB0037`](#vhub0037) | `vitehub/prefer-built-ins` | Warning |
| [`VHUB0038`](#vhub0038) | `vitehub/prefer-built-in-commands` | Warning |
| [`VHUB0039`](#vhub0039) | `vitehub/no-owned-table-writes` | Warning |
| [`VHUB0040`](#vhub0040) | `vitehub/no-owner-plugins` | Error |

## Use Doctor output in an Agent or CI

Add `--format` to choose who reads the report. Each command reports the ViteHub rules when the `doctor.config.ts` above is loaded.

```bash
pnpm vite-doctor . --config doctor.config.ts --format agent
pnpm vite-doctor . --config doctor.config.ts --format json
pnpm vite-doctor . --config doctor.config.ts --format sarif > doctor.sarif
```

- `agent`: a coding Agent reads it. It is one line of JSON with the schema `vite-doctor.agent/v3`. Its `commands` field has the `explain`, `verify`, and `rerun` commands to run next.
- `json`: scripts read the full report, with `summary`, `diagnostics`, and `score`.
- `sarif`: GitHub code scanning reads it. Upload the file with `github/codeql-action/upload-sarif`.

The `agent` format keeps the report short: the default limit is 8000 characters. Add `--full` to print all of it, or `--max-chars <count>` to set another limit. When Doctor finds errors, the command exits with a nonzero code, so a CI job fails. Add `--max-warnings <count>` to fail on warnings too.

To list the rules and explain one, use the same `--format` flag. These two commands support `text`, `json`, and `agent`, not `sarif`:

```bash
pnpm vite-doctor rules --config doctor.config.ts --format agent
pnpm vite-doctor explain VHUB0001 --config doctor.config.ts --format agent
```

`explain` takes a Diagnostic code or a rule id. Its result says why the rule exists.

## VHUB0001

**Import ViteHub through its public paths.** Rule `vitehub/no-internal-imports`.

Code imports an internal ViteHub path or a generated file. These change without notice:

- `vite-hub/_internal/*` no longer exists. Generated code imports ViteHub runtime files by path.
- `@vite-hub/*/_internal/*` paths no longer resolve.
- `@vite-hub/internal/*` and `@vite-hub/*/internal/*` are package implementation paths.
- `.vitehub/**` and `.nuxt/vitehub/**` files are build output. ViteHub writes them again on each build.
- `#vitehub/*` aliases other than `#vitehub/env/public`, `#vitehub/auth/server`, `#vitehub/emails/<name>`, and `#vitehub/schedule/registry` are generated modules for ViteHub runtime code, for example `#vitehub/agent/registry`.

```ts [server/api/settings.get.ts] fragment
// Invalid
import { useServerEnv } from '../../.vitehub/env/server'

// Valid
import { kv } from 'vite-hub/kv'
import { useServerEnv } from 'vite-hub/env'
```

[Import paths](/docs/reference/import-paths) lists every public path.

## VHUB0002

**Keep server-only ViteHub imports out of client code.** Rule `vitehub/no-server-imports-in-client`.

Client code imports a server-only path. ViteHub does not block this, so the browser bundle can include server code, provider bindings, and Server Env values.

The rule checks Vue components and, in Nuxt, files in `app/components`, `app/composables`, `app/layouts`, `app/middleware`, `app/pages`, `app/plugins`, `app/stores`, and `app/utils`. It skips `import type`, files under `server/`, and `*.server.*` files. It reports:

- `#vitehub/env/server` and `#vitehub/auth/server`
- every `vite-hub` or `@vite-hub/*` path with a `server` segment, for example `vite-hub/env/server` and `vite-hub/agent/server/github`
- package entries that load server runtime code, such as generated registries, Node.js built-ins, or `process.env`: `agent`, `agent/capabilities`, `agent/channels`, `agent/mcp`, `blob`, `browser` and its subpaths, `channels`, `comments`, `content`, `database`, `email`, `env` and its server subpaths, `forge`, `gateways`, `kv`, `markdown-template/file`, `queue`, `rate-limit`, `sandbox`, `sandbox/ssh`, `sandbox/task`, `schedule`, `schedule/os`, `workflow`, `workspace`, and `workspace/runtime`

Each name follows `vite-hub/` or `@vite-hub/`. Browser entries such as `vite-hub/agent/vue`, `vite-hub/blob/vue`, `vite-hub/blob/client`, and `vite-hub/realtime/vue` are allowed.

```vue [app/components/Issues.vue]
<!-- Invalid -->
<script setup lang="ts">
import { useServerEnv } from 'vite-hub/env'

const { github } = useServerEnv()
</script>
```

Read server values in a server route, and browser-safe values from Public Env:

```vue [app/components/AppName.vue]
<!-- Valid -->
<script setup lang="ts">
import { usePublicEnv } from '#vitehub/env/public'

const { appName } = usePublicEnv()
</script>
```

## VHUB0003

**Read `[error, value]` results.** Rule `vitehub/destructure-result-tuples`.

Some Runtime Helpers return an `[error, value]` tuple and do not throw on failures. Code that drops the tuple, or uses it as the value, loses the error. A statement such as `await useQueue('sync').send(input)` turns a failed send into silence. A tuple is always truthy, so checks such as `if (await kv.has(key))` always pass.

The rule checks these calls:

- every async method of the `kv` and `blob` Runtime Helpers, of stores from `.store(name)`, and of `blob.media`
- `email.send()` from `vite-hub/email`
- `send()` and `sendBatch()` of a handle from `useQueue()`, also when the code awaits the handle
- The methods of `useWorkflow()` from `vite-hub/workflow` except `defer()`, such as `start()`, `get()`, and `sendEvent()`
- The methods of `useSchedule()` from `vite-hub/schedule`, such as `run()` and `start()`
- `send()` of a Channel from `useChannel()` or `createChannel()`
- `callMcpTool()` from `vite-hub/agent/mcp`
- `enqueueChannelTask()` and `cancelChannelTask()` from `vite-hub/agent/server`
- `runAgent()` and `streamAgent()` from `vite-hub/agent`
- `runBrowser()` and `runBrowserContent()` from `vite-hub/browser`
- `run()` and `check()` of `useSandboxTask()` from `vite-hub/sandbox/task`
- `listAuthEvents()` and `aggregateAuthEvents()` from `vite-hub/auth/server`
- `save()`, `list()`, and `missing()` of `useTranslations()` from `vite-hub/i18n/server`
- `ask()` of `typesafe()`, `vercel()`, `cloudflare()`, and `askWithModel(model)` from `vite-hub/gateways`

It follows imports from `vite-hub/*` and `@vite-hub/*`, local aliases, and Nuxt auto-imports in `server/` when the Nuxt config sets `experimental.nitroAutoImports` or `nitroLegacy`. It reports a result that code:

- drops, as in a statement such as `await kv.set(key, value)` or `email.send(message)`
- assigns to a name
- tests in a condition, negates, or compares
- reads a property from, iterates with `for...of`, spreads, or puts in a template literal or object property
- returns from a route handler, so the client gets the tuple with status 200. A route handler is a function passed to `defineEventHandler()`, or the default export of a file under `api/`, `routes/`, or `middleware/` in `server/` or the Nuxt `serverDir` of the app and its layers

```ts [server/api/settings.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { kv } from 'vite-hub/kv'

export default defineEventHandler(async () => {
  // Invalid: `settings` is `[error, value]`.
  const settings = await kv.get('settings')
  return { settings }
})
```

```ts [server/api/settings.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { kv } from 'vite-hub/kv'

export default defineEventHandler(async () => {
  // Valid
  const [error, settings] = await kv.get('settings')
  if (error) throw error
  return { settings }
})
```

These excerpts use the app's `sync` Queue Definition.

```ts [server/utils/dispatch.ts] fragment
import { useQueue } from 'vite-hub/queue'

export async function dispatchSync(connectionId: string) {
  // Invalid: a failed send is silent.
  await useQueue('sync').send({ connectionId })
}
```

```ts [server/utils/dispatch.ts] fragment
import { useQueue } from 'vite-hub/queue'

export async function dispatchSync(connectionId: string) {
  // Valid
  const [error] = await useQueue('sync').send({ connectionId })
  if (error) throw error
}
```

To ignore a failure on purpose, such as a best-effort cache write, write `void await kv.set(key, value)`. The rule accepts `void`, a pattern such as `const [error] = await kv.delete(key)`, a name that code later indexes or destructures, an index such as `(await blob.head(path))[0]`, and a tuple that a helper function returns to its caller. It does not check tuples inside `Promise.all()`. It also checks `runAgent()` and `streamAgent()`, including calls with `runtimeContext`. Read [KV server API](/docs/kv/server-api) and [Blob server API](/docs/blob/server-api) for each method.

## VHUB0004

**Call `.unseal()` before using a secret Server Env value.** Rule `vitehub/unseal-secret-env`.

A secret Server Env value is a `SecretEnv`. As a string it is `<redacted>`, so a request sends `Bearer <redacted>` and a comparison is always false. ViteHub does not report this at runtime.

The rule reads secret paths from `.vitehub/env/description.mjs`, which ViteHub writes when Vite resolves the config (`vite dev`, `vite build`, `nuxt dev`, `nuxt build`). It does not run before that file exists. It checks values from `useServerEnv()` and `await loadServerEnv()` of `vite-hub/env`, and names destructured from them. It follows bindings, so a parameter or `catch` variable with the same name is not a secret. It reports a secret:

- in a template literal, or with `+`, `==`, or `!=`
- compared with `===` or `!==` to a value
- passed to `String()`, `JSON.stringify()`, `Buffer.from()`, `encodeURIComponent()`, `btoa()`, or `encode()`
- as a value in a `headers` object

It skips a secret passed to `console.*()` or a logger call such as `logger.info()`, where `<redacted>` is wanted. It still reports a secret that another call uses first, as in `logger.info(await fetch(url, { headers }))`.

The examples read this secret:

```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      server: {
        github: { token: env({ secret: true, source: env.source('GITHUB_TOKEN') }) },
      },
    },
  })],
})
```

```ts [server/api/issues.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useServerEnv } from 'vite-hub/env'

export default defineEventHandler(async (event) => {
  const { github } = useServerEnv(event)
  // Invalid: sends `Bearer <redacted>`.
  return await fetch('https://api.github.com/issues', {
    headers: { Authorization: `Bearer ${github.token}` },
  })
})
```

```ts [server/api/issues.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useServerEnv } from 'vite-hub/env'

export default defineEventHandler(async (event) => {
  const { github } = useServerEnv(event)
  // Valid
  return await fetch('https://api.github.com/issues', {
    headers: { Authorization: `Bearer ${github.token.unseal()}` },
  })
})
```

The rule accepts a `SecretEnv` passed to a function, which can call `.unseal()`. Read [Server Env](/docs/env/server-api).

## VHUB0005

**Keep credentials out of source and build output.** Rule `vitehub/no-literal-credentials`.

A credential is written in source, or a config file reads it when Vite loads. ViteHub writes the `env.server` registry and Email options into the generated server module, so these values end up in the build output.

In `vite.config.*` and `nuxt.config.*`, the rule reports these items in `env.server` of `vitehub()` and of the `vitehub` key in Nuxt, and in the `server` option of `hubEnv()`:

- a value or a `default` that reads `process.env` or `import.meta.env`
- a `default` on a declaration with `secret: true`
- a string literal for a key whose name ends in `secret`, `token`, `password`, `apiKey`, or `privateKey`

It also reports credential options of `hubEmail()` and the `email` option that are string literals or `process.env` reads. In server code, it reports string literals for credential keys in `defineAuth()`, `google()` and `apiKey()` from `vite-hub/connections`, and the `vite-hub/gateways` Gateway presets, including their `headers`.

```ts [vite.config.ts] fragment
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      server: {
        // Invalid: the token is in the build output.
        slackToken: env({ secret: true, default: 'xoxb-123' }),
        airtableToken: process.env.AIRTABLE_TOKEN,
      },
    },
  })],
})
```

```ts [vite.config.ts] fragment
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      server: {
        // Valid
        slackToken: env({ secret: true, source: env.source('SLACK_TOKEN') }),
        airtableToken: env({ secret: true, source: env.source('AIRTABLE_TOKEN') }),
      },
    },
  })],
})
```

It accepts literals for other keys, such as `logLevel: 'info'`, and runtime reads in server code, such as `apiKey: () => tenant.key`. Read [Configure Env](/docs/env/configure).

## VHUB0006

**Await ViteHub guards and async Server Env helpers.** Rule `vitehub/await-async-helpers`.

`requireRateLimit()` and `checkRateLimit()` from `vite-hub/rate-limit` are async. Without `await`, the handler goes on before the check, and a request over the limit is not stopped. `deriveSecret()` and `loadServerEnv()` from `vite-hub/env` return promises. Without `await`, code reads the promise, such as `[object Promise]` in a string.

The rule reports a guard used as a statement or condition without `await`. It reports `deriveSecret()` and `loadServerEnv()` in a string, a comparison, an object value, a destructuring pattern, or a property read, also through a variable that holds the promise. Returning the promise or passing it to `Promise.all()` or `.then()` is fine.

```ts [server/api/upload.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { requireRateLimit } from 'vite-hub/rate-limit'

export default defineEventHandler(async (event) => {
  // Invalid: the handler does not wait for the check.
  requireRateLimit(event, 'upload', { limit: 10, window: '1m' })
})
```

```ts [server/api/upload.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { requireRateLimit } from 'vite-hub/rate-limit'

export default defineEventHandler(async (event) => {
  // Valid
  await requireRateLimit(event, 'upload', { limit: 10, window: '1m' })
})
```

The rule accepts a promise that code returns, passes to a function, chains with `.then()`, or awaits later.

## VHUB0007

**Read provider-backed Server Env with `loadServerEnv()`.** Rule `vitehub/load-provider-env`.

A Server Env value with `source: env.provider(...)` comes from an Env provider, which reads it async. `useServerEnv()` is sync, so reading that value with it throws `ENV_ASYNC_REQUIRED` at request time.

The rule reads provider-backed paths from `.vitehub/env/description.mjs`, and does not run before that file exists. It reports property reads and destructuring of those paths from `useServerEnv()`.

The examples read this key from a `crm` Env provider:

```ts [server/env/crm.ts]
import type { EnvProvider } from 'vite-hub/env'

export default {
  read: async () => ({ 'api-key': process.env.CRM_API_KEY }),
} satisfies EnvProvider
```

```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      providers: { crm: './server/env/crm.ts' },
      server: {
        crm: { key: env({ secret: true, source: env.provider('crm', 'api-key') }) },
      },
    },
  })],
})
```

```ts [server/api/crm.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useServerEnv } from 'vite-hub/env'

export default defineEventHandler((event) => {
  // Invalid: `crm.key` comes from a provider.
  const { crm } = useServerEnv(event)
  return crm.key
})
```

```ts [server/api/crm.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { loadServerEnv } from 'vite-hub/env'

export default defineEventHandler(async (event) => {
  // Valid
  const { crm } = await loadServerEnv(event)
  return crm.key
})
```

`useServerEnv()` is still right for host and literal values. Read [Env providers](/docs/env/server-api).

## VHUB0008

**Check `decision.allowed` from a Rate Limit.** Rule `vitehub/check-rate-limit-decision`.

`checkRateLimit()` uses a token and returns an `[error, decision]` Result. The `consume()` method of a limiter from `createRateLimiter()` returns a decision object. They do not stop the request. A Result and a decision object are always truthy, so `if (await checkRateLimit(...))` never sees a reached limit. A Result that the code ignores lets the operation run.

```ts [server/api/og.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { checkRateLimit } from 'vite-hub/rate-limit'

export default defineEventHandler(async (event) => {
  // Invalid: the Result is always truthy.
  if (!(await checkRateLimit(event, 'og', { limit: 10, window: '1m' }))) return
})
```

```ts [server/api/og.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { checkRateLimit } from 'vite-hub/rate-limit'

export default defineEventHandler(async (event) => {
  // Valid
  const [error, decision] = await checkRateLimit(event, 'og', { limit: 10, window: '1m' })
  if (error || !decision.allowed) return
})
```

Use `requireRateLimit()` when the request must fail with status 429. Read [Rate Limit server API](/docs/rate-limit/server-api).

## VHUB0009

**Create memory Rate Limiters once per module.** Rule `vitehub/rate-limiter-at-module-scope`.

`memoryRateLimitDriver()` keeps its counters in the driver object. A driver created in a route handler gets new counters on each request, so the limit is never reached.

The rule reports `memoryRateLimitDriver()` from `vite-hub/rate-limit/drivers/memory` inside a route handler (see [VHUB0003](#vhub0003)). It skips a driver that the handler assigns to a name outside the handler, as in `limiter ??= createRateLimiter(...)`, and test files.

```ts [server/api/search.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { createRateLimiter } from 'vite-hub/rate-limit'
import { memoryRateLimitDriver } from 'vite-hub/rate-limit/drivers/memory'

export default defineEventHandler(async () => {
  // Invalid: every request gets new counters.
  const limiter = createRateLimiter({ driver: memoryRateLimitDriver(), limit: 10, window: '1m' })
  return await limiter.consume({ key: 'search' })
})
```

```ts [server/api/search.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { createRateLimiter } from 'vite-hub/rate-limit'
import { memoryRateLimitDriver } from 'vite-hub/rate-limit/drivers/memory'

// Valid
const limiter = createRateLimiter({ driver: memoryRateLimitDriver(), limit: 10, window: '1m' })

export default defineEventHandler(async () => await limiter.consume({ key: 'search' }))
```

## VHUB0010

**Resolve Auth runtime options in the `defineAuth()` callback.** Rule `vitehub/auth-runtime-options`.

`defineAuth()` resolves `baseURL`, `secret`, and `secrets` at runtime. The build accepts them in the static options, then `defineAuth()` throws `AUTH_C0037` when the server loads the Auth Definition.

```ts [server/auth.ts] fails=TS2769
import { defineAuth } from 'vite-hub/auth'

// Invalid
export default defineAuth({ baseURL: 'https://example.com', emailAndPassword: { enabled: true } })
```

```ts [server/auth.ts]
import { defineAuth } from 'vite-hub/auth'

// Valid
export default defineAuth(({ requestOrigin }) => ({
  baseURL: requestOrigin,
  emailAndPassword: { enabled: true },
}))
```

Read [Configure Auth](/docs/auth/configure).

## VHUB0011

**Do not claim an Agent actor in `useConnection()`.** Rule `vitehub/no-agent-connection-actor`.

Only the Agent runtime can act as an Agent. `useConnection(name, { actor: 'agent:…' })` throws `CONNECTIONS_INVALID_ACTOR` on its first call. The examples use this `google` Connection:

```ts [server/connections/google.ts]
import { defineConnection } from 'vite-hub/connections'
import { google } from 'vite-hub/connections/google'

export default defineConnection({
  provider: google({ clientId: 'gmail-client-id', clientSecret: () => process.env.GOOGLE_CLIENT_SECRET! }),
  scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
})
```

```ts [server/api/labels.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useConnection } from 'vite-hub/connections'

// Invalid
export default defineEventHandler(() => useConnection('google', { actor: 'agent:labeller' }))
```

```ts [server/api/labels.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useConnection } from 'vite-hub/connections'

// Valid
export default defineEventHandler(() => useConnection('google', { actor: 'schedule:gmail' }))
```

Give the Agent the Connection through its Connection Capability. Read [Connections server API](/docs/connections/server-api).

## VHUB0012

**Do not nest Blob reference schemas in Valibot objects.** Rule `vitehub/no-nested-blob-reference-schema`.

`image()` and `file()` from `vite-hub/blob` are Standard Schemas, not Valibot schemas. A Valibot object accepts them, then fails when it parses a value.

The rule reports them as entries of `object()`, `looseObject()`, `strictObject()`, and `objectWithRest()` from `valibot`. It skips Zod, because `z.object()` already throws.

```ts [server/schemas.ts] fails=TS2322
import * as v from 'valibot'
import { image } from 'vite-hub/blob'

// Invalid
export const post = v.object({ title: v.string(), cover: image() })
```

```ts [server/schemas.ts]
import { image } from 'vite-hub/blob'

// Valid
export const cover = image()
export const checkCover = (value: unknown) => cover['~standard'].validate(value)
```

Read [Blob server API](/docs/blob/server-api#use-with-other-schema-libraries).

## VHUB0013

**Use the name of a discovered Definition.** Rule `vitehub/known-definition-names`.

A Runtime Helper gets a literal name that matches no discovered Definition. The call fails only when it runs, for example with `QUEUE_DEFINITION_NOT_FOUND`.

The rule checks the first argument of `useQueue()`, `useWorkflow()`, `useDatabase()`, `useChannel()`, `runBrowser()`, `useSandboxTask()`, `useSchedule()`, `useConnection()`, and `useAgent()` from `vite-hub/agent/vue`. Workflow names include Agents that run as Workflows, such as an Agent with `runtime: agentWorkflow(name)` in the same file. `useDatabase('default')` always passes.

```ts [server/utils/signup.ts] fails=TS2345
import { useQueue } from 'vite-hub/queue'

export async function signUp(email: string) {
  // Invalid: the file is server/queues/welcome-email.ts
  await useQueue('welcom-email').send({ email })
}
```

```ts [server/utils/signup.ts]
import { useQueue } from 'vite-hub/queue'

export async function signUp(email: string) {
  // Valid
  const [error] = await useQueue('welcome-email').send({ email })
  if (error) throw error
}
```

Doctor runs each package's discovery. It skips a kind with no Definition files, because plugins can add Definitions that Doctor cannot see. It skips names that are not string literals.

## VHUB0014

**Default-export each discovered Definition.** Rule `vitehub/definition-default-export`.

ViteHub discovers every source file in a Definition folder, such as `server/queues/`, `server/workflows/`, `server/schedules/`, `server/agents/`, or `server/connections/`, except test, spec, and declaration files. A file without a default export still becomes a Definition, and fails when used.

```ts [server/queues/utils.ts]
// Invalid: ViteHub discovers this helper as the `utils` Queue.
export function formatEmail(email: string) {
  return email.trim()
}
```

Move helpers out, for example to `server/utils/`, and default-export each Definition:

```ts [server/queues/welcome-email.ts]
// Valid
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ email: string }>({
  run: async ({ payload }) => {
    console.log(`Welcome ${payload.email}`)
  },
})
```

## VHUB0015

**Put each Definition where ViteHub discovers it.** Rule `vitehub/definition-location`.

A file default-exports `defineQueue()`, `defineWorkflow()`, `defineSchedule()`, `defineBrowser()`, `defineRealtime()`, `defineChannel()`, `defineAgent()`, `defineConnection()`, or `defineSandboxTask()`, but ViteHub does not discover the file. The Definition is never registered: a Schedule never runs, and calls by name fail.

The rule does not report a module that a discovered file re-exports, as in `export { default } from '../utils/email-queue'`.

```ts [server/utils/report.ts] fragment
// Invalid: ViteHub does not scan server/utils/.
import { defineSchedule } from 'vite-hub/schedule'

export default defineSchedule({ cron: '0 8 * * *', run })
```

```ts [server/schedules/report.ts] fragment
// Valid
import { defineSchedule } from 'vite-hub/schedule'

export default defineSchedule({ cron: '0 8 * * *', run })
```

An Agent can extend an Agent from any file, so the rule checks `defineAgent()` only under `agents/` or in `.agent.ts` files. [Definition discovery](/docs/development/definition-discovery) lists each convention.

## VHUB0016

**Pass Queue options as the second argument.** Rule `vitehub/queue-payload-options`.

`useQueue(name).send()` and `useQueue(name).defer()` take the payload and the options as separate arguments. If you wrap the payload with `delay`, `idempotencyKey`, `retention`, or `contentType`, the whole object is sent as the payload and the options do nothing.

```ts [server/utils/signup.ts] fails=TS2353
import { useQueue } from 'vite-hub/queue'

export async function signUp(email: string) {
  // Invalid
  await useQueue('welcome-email').send({ payload: { email }, delay: '1m' })
}
```

```ts [server/utils/signup.ts]
import { useQueue } from 'vite-hub/queue'

export async function signUp(email: string) {
  // Valid
  const [error] = await useQueue('welcome-email').send({ email }, { delay: '1m' })
  if (error) throw error
}
```

The rule accepts a `payload` field with no option keys, because that is app data.

## VHUB0017

**Dispatch jobs inside a request.** Rule `vitehub/no-module-scope-dispatch`.

`useQueue(name).send()`, `useQueue(name).sendBatch()`, `useQueue(name).defer()`, `useWorkflow().start()`, `useWorkflow().defer()`, `useSandboxTask().run()`, or `runBrowser()` runs at module scope, once, outside a request. ViteHub reads host bindings and `waitUntil` from the active request, so on Cloudflare and Vercel the call can fail or the job can be dropped. The examples enqueue this `warmup` Queue:

```ts [server/queues/warmup.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue({
  run: async () => {
    console.log('Warming the cache')
  },
})
```

```ts [server/plugins/warmup.ts]
import { useQueue } from 'vite-hub/queue'

// Invalid
await useQueue('warmup').send({})
```

```ts [server/api/warmup.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useQueue } from 'vite-hub/queue'

// Valid
export default defineEventHandler(async () => {
  const [error] = await useQueue('warmup').send({})
  if (error) throw error
})
```

The rule does not check test files.

## VHUB0018

**Do not destructure results that are not tuples.** Rule `vitehub/no-destructure-non-tuples`.

Code destructures `[error, value]` from an API that returns no tuple:

- `useQueue()` returns a Queue handle. Its `send()` returns the tuple.
- `useWorkflow()` returns a Workflow client. Its `start()` returns the tuple.
- `useSandboxTask()` returns a Sandbox Task handle. Its `run()` returns the tuple.

```ts [server/api/welcome.post.ts] fragment
import { useQueue } from 'vite-hub/queue'

// Invalid
const [error, queue] = useQueue('welcome-email')

// Valid
const queue = useQueue('welcome-email')
const [sendError] = await queue.send({ email: 'ada@example.com' })
```

The rule skips the calls that return `[error, value]`, such as `useWorkflow().start()`, `useSchedule().run()`, `runBrowser()`, `useSandboxTask().run()`, `runAgent()`, and `streamAgent()`.

## VHUB0020

**Replace numbered Workflow step files with `step.do()`.** Rule `vitehub/workflow-step-files`.

A folder Workflow once ran each numbered file, such as `01.create-user.ts`, as a step. ViteHub no longer does this, and discovery stops with `WORKFLOW_STEP_FILES_REMOVED`. The rule reports each numbered file in `server/workflows/<name>/`. Write each step inline with `step.do()` in the `run(event, step)` function of `index.ts`, then delete the file.

```ts [server/workflows/onboard-user/index.ts] fragment
import { defineWorkflow } from 'vite-hub/workflow'

export default defineWorkflow<{ email: string }>({
  async run(event, step) {
    // Invalid: server/workflows/onboard-user/01.create-user.ts
    // Valid
    const user = await step.do('create user', async () => createUser(event.payload))
    return await step.do('send welcome', async () => sendWelcome(user))
  },
})
```

## VHUB0021

**Use a valid portable cron expression.** Rule `vitehub/valid-schedule-cron`.

This portability rule checks literal crons in `defineSchedule({ cron })`. Its checks overlap with, but do not match, the parser used by the Process Runtime:

- each value is in its range: minute 0-59, hour 0-23, day of month 1-31, month 1-12, day of week 0-7
- ranges do not run backwards, and steps are positive numbers

It does not report names such as `MON`, or a cron that sets both day fields. The process runtime accepts them. The Cloudflare, Vercel, and Netlify builds reject them with `SCHEDULE_R0003`.

```ts [server/schedules/digest.ts] fragment
import { defineSchedule } from 'vite-hub/schedule'

// Invalid: the hour 24 is outside 0-23.
export default defineSchedule({ cron: '0 24 * * 1', run })

// Valid
export default defineSchedule({ cron: '0 8 * * 1', run })
```

## VHUB0022

**Run by name only Schedules that allow manual runs.** Rule `vitehub/manual-schedule-run`.

`useSchedule(name).run()` from `vite-hub/schedule` runs a Schedule Definition now. A Schedule with `manual: false` returns `SCHEDULE_MANUAL_RUN_DISABLED`.

```ts [server/api/report.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useSchedule } from 'vite-hub/schedule'

// Invalid: server/schedules/report.ts sets manual: false.
export default defineEventHandler(async () => {
  const [error, run] = await useSchedule('report').run()
  if (error) throw error
  return run
})
```

```ts [server/schedules/report.ts] fragment
// Valid
import { defineSchedule } from 'vite-hub/schedule'

export default defineSchedule({ cron: '0 8 * * *', run })
```

## VHUB0023

**Give each Channel an adapter with a kind.** Rule `vitehub/valid-channel`.

`defineChannel()` throws when its module loads if it has no `adapter` or the adapter has no `kind` (`CHANNELS_C0007`). The registry loads the module on the first `send()`, so the error appears as a returned error at that moment. The rule reports these mistakes in object literals. A Channel can use `on` functions with `receive()`. An Agent host also runs `on.mention` for mentions and direct messages on built-in chat Channels.

```ts [server/channels/alerts.ts] fails=TS2741
import { defineChannel } from 'vite-hub/channels'

// Invalid
export default defineChannel({
  adapter: { send: async () => ({}) },
})
```

```ts [server/channels/alerts.ts] fragment
import { defineChannel } from 'vite-hub/channels'

// Valid
export default defineChannel({
  adapter: { kind: 'slack', send: async text => sendToSlack(text) },
})
```

The rule does not check adapters that a variable or a spread creates.

## VHUB0024

**Use the Realtime carets option instead of CollaborationCaret.** Rule `vitehub/realtime-carets`.

A file imports `@tiptap/extension-collaboration-caret` in an app that uses ViteHub Realtime. That extension has its own y-tiptap copy, cannot find the Realtime sync plugin, and draws nothing. `realtime.extensions` already draws other people's carets.

```vue [app/components/Editor.vue]
<!-- Invalid -->
<script setup lang="ts">
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import { useRealtimeTiptap } from 'vite-hub/realtime/vue'
</script>
```

```vue [app/components/Editor.vue]
<!-- Valid -->
<script setup lang="ts">
import { useRealtimeTiptap } from 'vite-hub/realtime/vue'

const realtime = useRealtimeTiptap('notes', id, {
  carets: { render: user => renderCaret(user) },
})
</script>
```

The rule checks only files that import a `vite-hub/realtime` path at runtime, not only types. An editor that Realtime does not sync can keep the extension. Read [Carets](/docs/realtime/server-api#carets).

## VHUB0025

**Give Realtime persistence valid timings.** Rule `vitehub/realtime-persistence`.

`defineRealtime({ persistence })` has a `maxWait` less than `debounce`, or a timing that is not 0 or more milliseconds. Realtime throws `REALTIME_INVALID_PERSISTENCE` when the first room opens. Unset values use the defaults, `debounce` 2000 ms and `maxWait` 10000 ms, so `debounce: 20000` alone is also invalid.

```ts [server/realtime/notes.ts]
import { defineRealtime } from 'vite-hub/realtime'

// Invalid
export default defineRealtime({
  authorize: true,
  document: { workspace: 'docs' },
  persistence: { debounce: 5000, maxWait: 1000 },
})
```

```ts [server/realtime/notes.ts]
import { defineRealtime } from 'vite-hub/realtime'

// Valid
export default defineRealtime({
  authorize: true,
  document: { workspace: 'docs' },
  persistence: { debounce: 500, maxWait: 5000 },
})
```

The rule reads only number literals, not variables or spreads.

## VHUB0026

**Import Forge error classes from `@vite-hub/forge`.** Rule `vitehub/forge-error-imports`.

An app that depends on [`@vite-hub/forge`](/docs/forge) imports `NotFoundError`, `ForgeApiError`, `ForgeTimeoutError`, `MergeBlockedError`, `RateLimitedError`, or `BranchMovedError` from `forges`. `forgeProvider()` throws the copy that `@vite-hub/forge` bundles, so `instanceof` against the `forges` class is always false.

```ts [server/utils/pull-request.ts] fragment
// Invalid
import { NotFoundError } from 'forges'

// Valid
import { NotFoundError } from '@vite-hub/forge'
```

It skips `import type`.

## VHUB0027

**Give Sandbox definitions a valid runtime.** Rule `vitehub/sandbox-runtime-options`.

A literal `driver` in `useSandbox()`, or a literal `runtime` in the `sandbox` option of `defineAgent()` fails on each call:

- A `driver` name other than `cloudflare`, `container`, `crabbox`, `trusted-host`, or `vercel` (`SANDBOX_R0031`).
- `runtime: 'cloudflare'` as a string in `defineAgent()`. Cloudflare needs its Durable Objects namespace there, so only the tagged form works. Other unknown runtime names fail too (`SANDBOX_R0031`).
- `{ kind }` with a kind other than `crabbox`, `trusted-host`, `cloudflare`, `container`, or `vercel` (`SANDBOX_R0033`).
- Both `cwd` and `checkout` (`SANDBOX_R0035`).
- The `crabbox` runtime without `cwd` or `checkout` (`SANDBOX_R0091`).

```ts [server/utils/sandbox.ts] fragment
// Invalid
const sandbox = useSandbox('build', { driver: 'docker' })

// Valid
const sandbox = useSandbox('build', { driver: 'cloudflare' })
```

It skips definitions with a spread, and runtimes from variables. Read [Sandbox](/docs/sandbox).

## VHUB0029

**Give the `rateLimit` Capability a limiter.** Rule `vitehub/rate-limit-capability-limiter`.

`rateLimit()` from `vite-hub/agent/capabilities` has no `limiter`. The inline `limit`, `window`, and `store` options are gone. The Capability throws `AGENT_R0162` on the first Invocation.

```ts [server/agents/support.ts] fragment
// Invalid
capabilities: [rateLimit({ limit: 20, window: '1m' })]
```

```ts [server/agents/support.ts]
import { rateLimit } from 'vite-hub/agent/capabilities'

// Valid
import { createRateLimiter } from 'vite-hub/rate-limit'
import { memoryRateLimitDriver } from 'vite-hub/rate-limit/drivers/memory'

const limiter = createRateLimiter({ driver: memoryRateLimitDriver(), limit: 20, window: '1m' })

capabilities: [rateLimit({ limiter })]
```

It skips options from a variable or a spread.

## VHUB0030

**Configure ViteHub in Nuxt through the module only.** Rule `vitehub/no-vitehub-plugin-in-nuxt`.

`nuxt.config.ts` lists `vite-hub/nuxt` in `modules` and also calls `vitehub()` in `vite.plugins`. The module installs the `vitehub()` plugins itself, but keeps a same-named plugin from `vite.plugins` instead of its own. That call's options then silently replace the module options.

```ts [nuxt.config.ts] fragment
// Invalid
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vite: { plugins: [vitehub()] },
})

// Valid
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {},
})
```

## VHUB0031

**Use ViteHub options that take effect.** Rule `vitehub/valid-vitehub-options`.

The `vitehub()` options in `vite.config.ts`, the `vitehub` key and inline `vite-hub/nuxt` options in `nuxt.config.ts`, or the default export of `vitehub.config.ts`, have a key that ViteHub does not read:

- A top-level key is not a ViteHub option, such as `rate-limit` or `kvv`. The build fails with `VITE_HUB_UNKNOWN_OPTION`, and the fix names the closest option, such as `rateLimit` or `kv`. Without it, the feature would stay off with no message.
- A key inside `logs`, `observability`, or `cloudflare` is not a ViteHub option. The build fails with `VITE_HUB_UNKNOWN_OPTION` and names the full key, such as `logs.evlog`.
- In Vite, a top-level `env` key, or a top-level feature key such as `kv` or `blob`, does nothing. Only `vitehub()` reads feature options.

Move such a key into `vitehub()`, or remove it.

```ts [vite.config.ts] fails=TS2769
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

// Invalid
export default defineConfig({
  env: { server: { token: env({ secret: true }) } },
  plugins: [vitehub({ host: 'vercel' })],
})
```

```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

// Valid
export default defineConfig({
  plugins: [vitehub({ host: 'vercel', env: { server: { token: env({ secret: true }) } } })],
})
```

Read [Config options](/docs/reference/config-options).

## VHUB0032

**Finish the move from NuxtHub.** Rule `vitehub/no-nuxthub-leftovers`.

An app that uses ViteHub still has NuxtHub parts:

- `@nuxthub/core` in `modules` of `nuxt.config.ts`. Both register `kv`, `blob`, and database helpers.
- A `hub` key in `nuxt.config.ts`. `vite-hub/nuxt` does not read it, so these features stay off.
- `hub:db`, `hub:db:schema`, `hub:kv`, `hub:blob`, or `@nuxthub/*` imports.
- Calls to NuxtHub's auto-imported `hubBlob()`, `hubKV()`, `hubDatabase()`, or `hubAI()`. ViteHub registers none of them, so the call fails at runtime. The rule does not report `hubKV()` or `hubDatabase()` that you import from a ViteHub package.
- A dependency in `package.json` whose installed `package.json` lists `@nuxthub/core` in `peerDependencies` or `dependencies`, such as `@evlog/nuxthub`. The package manager then installs NuxtHub, and the module can start it next to ViteHub. ViteHub does not emulate NuxtHub's module APIs. The rule reports it on the `modules` entry of `nuxt.config.ts`. See [Modules that expect NuxtHub](/docs/compare/nuxthub#modules-that-expect-nuxthub).

```ts [nuxt.config.ts] fails=TS2353
// Invalid
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  hub: { kv: true },
})
```

```ts [nuxt.config.ts]
// Valid
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { kv: true },
})
```

The rule runs when `package.json` lists `vite-hub` or `nuxt.config.ts` lists `vite-hub/nuxt`. Read [Migrate from NuxtHub](/docs/compare/nuxthub#migrate-from-nuxthub).

## VHUB0033

**Replace removed ViteHub APIs.** Rule `vitehub/no-removed-apis`.

Code uses a ViteHub API that a release removed or renamed:

| Removed | Use |
| --- | --- |
| `vite-hub/box` | `vite-hub/sandbox` |
| `vite-hub/sandbox-task`, `@vite-hub/sandbox-task` | `vite-hub/sandbox/task`, `@vite-hub/sandbox/task` |
| `vite-hub/content/presets/cms`, `@vite-hub/content/presets/cms`, `vite-hub/cms`, `@vite-hub/cms` | `defineContent({ collections })` from `vite-hub/content`, and `authorize: cmsContentAuthorize` from `vite-hub/cms/access` for the CMS roles |
| `vite-hub/schedule/runtime/driver` | `defineSchedule()` in `server/schedules/` |
| `vite-hub/schedule/runtime`, `/kv`, `/process`, and `@vite-hub/schedule/runtime`, `/kv`, `/process`, `/static` | `useSchedule(name)` from `vite-hub/schedule` |
| `vite-hub/database/drizzle`, `@vite-hub/database/drizzle` | `vite-hub/database`, `@vite-hub/database`. |
| `vite-hub/email/server`, `@vite-hub/email/server` | `vite-hub/email`, `@vite-hub/email`. |
| `#vitehub/env/server` | `vite-hub/env`. |
| `cost()` from `vite-hub/agent/capabilities` | `usage()` |
| `gmail({ mode })` | `gmail({ operations })` |
| `documents({ route })` | `documents({ url })` |
| `AgentChat`, `AgentChatMessage`, `AgentChatPrompt`, `AgentSession`, `AgentMarkdown` from `@vite-hub/ui` | `Chat`, `ChatMessage`, `PromptInput`, `ChatSession`, `Markdown` |
| `AgentCodeView`, `AgentFile`, `AgentFileDiff`, `AgentMultiFileDiff`, `AgentPatchDiff`, `AgentUnresolvedFile` | `CodeView`, `FileView`, `FileDiff`, `MultiFileDiff`, `PatchDiff`, `UnresolvedFile` |
| `startWorkflow()`, `getWorkflowRun()`, `cancelWorkflow()` | `useWorkflow(name).start()`, `.get()`, `.cancel()` |
| `resumeWorkflow()`, `deferWorkflow()` | `useWorkflow(name).resume()` or `.sendEvent()`, `.defer()` |
| `createWorkflow()`, `createSignal()` | `defineWorkflow()` in `server/workflows/`, `step.waitForEvent()` |
| `defineWorkflow({ handler })`, `native`, `rootStep`, `context.sleep()` | `defineWorkflow({ run(event, step) })`, no `native` or `rootStep`, `step.sleep()` |
| `defineQueue({ handler })`, a number for `delay` or `retention` in seconds | `defineQueue({ run })`, a duration such as `"30s"` |
| `defineSandboxTask({ handler })`, a number for `timeout` in milliseconds | `defineSandboxTask({ run })`, a duration such as `"30s"` |
| `AgentFileTree`, `useAgentFileTree`, `useAgentFileTreeSelection`, `AgentToolList`, `AgentTrace` | `FileTree`, `useFileTree`, `useFileTreeSelection`, `ToolList`, `TraceRun` |

A removed import fails the build. The `mode` and `route` options fail silently: `gmail()` keeps only the `search` and `read` tools, and document URLs fall back to the document id. The `handler`, `native`, and `rootStep` keys of `defineWorkflow()` fail when ViteHub loads the Workflow, with `WORKFLOW_C0015`, and Doctor reports them before that. The `handler` key of `defineQueue()` fails the same way, with `QUEUE_INVALID_DEFINITION`.

```ts [server/agents/inbox.ts] fragment
// Invalid
capabilities: [gmail({ mode: 'draft' })]

// Valid
capabilities: [gmail({ operations: ['search', 'read', 'draft'] })]
```

The rule checks script imports, not component tags in templates.

## VHUB0034

**Pass `renderMarkdownFile()` a path that does not depend on the working directory.** Rule `vitehub/markdown-file-path`.

`renderMarkdownFile()` gets a relative string path such as `'./reply.md'`. Node resolves it from the process working directory, not from the calling file. If the server starts in another directory, the call reads another file or none. Deployed bundles do not include the Markdown file.

```ts [server/agents/review/agent.ts] fragment
// Invalid
const prompt = await renderMarkdownFile('./reply.md')

// Valid
import renderReply from './reply.template.md'

const prompt = await renderReply({ pullRequest })
```

To read the file at runtime, pass `new URL('./reply.md', import.meta.url)`. Read [Markdown templates](/docs/markdown-template).

## VHUB0035

**Export the live Comments API as `comments`.** Rule `vitehub/comments-entry`.

ViteHub reads `server/comments.ts` without running it. A default export selects Comment operations. Only a named `comments` export installs the live-site API. The rule reports:

- A default export next to `export const comments`. ViteHub never installs the live API.
- `defineComments()` exported under another name, with no default export. The entry selects Comment operations.
- In the live-site form, a `database` option that is not a string literal. The build then fails with `COMMENTS_B0004`.

```ts [server/comments.ts] fragment
// Invalid
export const threads = defineComments({ database: DATABASE_NAME })

// Valid
export const comments = defineComments({ database: 'analytics' })
```

Read [Comments server API](/docs/comments/server-api).

## VHUB0036

**Import ViteHub features from `vite-hub/*`.** Rule `vitehub/prefer-vite-hub-imports`.

An app that depends on `vite-hub` imports an owner package path, such as `@vite-hub/blob`, and `vite-hub` has the same path, such as `vite-hub/blob`. Each `vite-hub/*` path re-exports its owner path. Apps use one import family, so the docs, the types, and the code show the same paths.

```ts [server/api/upload.post.ts] fragment
// Invalid
import { blob } from '@vite-hub/blob'
import { memoryRateLimitDriver } from '@vite-hub/rate-limit/drivers/memory'

// Valid
import { blob } from 'vite-hub/blob'
import { memoryRateLimitDriver } from 'vite-hub/rate-limit/drivers/memory'
```

The rule also reports imports from `h3` and `nitro/h3`, including type-only imports. `vite-hub/server` re-exports `nitro/h3`, so switching from `nitro/h3` only changes the import path. If you import from `h3` directly, check the APIs you use against Nitro 3's H3 API first and migrate any incompatible APIs (such as H3 1's `isStream`) before switching. Remove the direct `h3` dependency once nothing else uses it.

```ts [server/api/notes/[id].get.ts] fragment
// Invalid
import { defineHandler, HTTPError } from 'nitro/h3'

// Valid
import { defineHandler, HTTPError } from 'vite-hub/server'
```

The fix names the `vite-hub/*` path. The rule reads the dependencies in the project `package.json`. It does not report:

- an owner path that `vite-hub` does not export, such as `@vite-hub/blob/vite` or `@vite-hub/database/connect`
- an app that installs owner packages without `vite-hub`, such as a docs site on `@vite-hub/docs` or Comments alone
- the source of `vite-hub` and of the `@vite-hub/*` packages
- generated files under `.vitehub/`

[Import paths](/docs/reference/import-paths) lists every `vite-hub/*` path.

## VHUB0037

**Use the ViteHub built-in instead of code that does its job.** Rule `vitehub/prefer-built-ins`.

App code does work that a ViteHub built-in already does. The hand-written copy misses the checks of the built-in, and nobody updates it when ViteHub changes. Each diagnostic names the built-in and links its docs. The rule reports:

| Code | Built-in |
| --- | --- |
| A `drizzle.config.*` file whose `out` or `schema` points into `databases/` of a server directory, where Database Definitions live | [`vitehub database generate` and `vitehub database migrate`](/docs/database/migrations#apply-migrations) |
| SQL that reads or writes `d1_migrations`, the ledger of a hand-written D1 migrator | [`database.migrateOnDeploy`](/docs/database/migrations#migrate-when-you-deploy), or `vitehub database migrate` for D1 over HTTP |
| SQL with `VACUUM INTO`, which copies a SQLite file | [`database.migrateOnStart: { backup: true }`](/docs/database/migrations#back-up-sqlite-before-migrations), or [`vitehub database export`](/docs/database/manage-data#export-a-database) |
| A sign-in proxy header, such as `x-auth-request-access-token`, `x-forwarded-email`, `cf-access-jwt-assertion`, or `tailscale-user-login` | [`forwardAuth()`](/docs/auth/configure#sign-in-through-a-trusted-proxy) |
| A `const` that hard-codes the bound parameter limit, such as `const D1_MAX_BINDINGS = 100` | [`chunkParameters()`](/docs/database/server-api#stay-under-the-bound-parameter-limit) |
| `--secrets-file` in a file that runs `wrangler deploy --config .output/server/wrangler.json`, the build's Worker | [`vitehub deploy`](/docs/cli/project#check-env-before-a-deploy), which sends only the declared env |
| `if (await storage.getItem(key)) return` followed by `await storage.setItem(key, <literal>)` | [`kv.setIfAbsent()`](/docs/kv/server-api#use-it-at-runtime), or [`withIdempotency()`](/docs/database/server-api#run-work-once-for-a-key) where KV has no atomic write |
| A value import of `identifyUser`, `createAuthMiddleware`, or `createAuthIdentifier` from `evlog/better-auth`, in a project with an Auth Definition and no explicit `auth: false` | [The user on the Auth wide event](/docs/auth/server-api#see-auth-outcomes-on-each-request): Auth already sets `user.id`, `user.role`, and `session.impersonatedBy` when a guard reads the session |

`identifyUser` uses a session the app already read. The other two helpers look up the session. Remove a helper only if Auth supplies all the fields and behavior the app needs on those routes. Keep the helper where the app needs extra fields such as `userId`, callbacks, or user logging on routes where no guard reads the session.

```ts [server/utils/uploads.ts] fragment
// Invalid
const storage = useStorage('cache')
if (await storage.getItem(`uploads:${id}`)) return false
await storage.setItem(`uploads:${id}`, 1, { ttl: 900 })

// Valid
import { kv } from 'vite-hub/kv'

const [claimError, claimed] = await kv.setIfAbsent(`uploads:${id}`, 1, { ttl: '15m' })
if (claimError) throw claimError
if (!claimed) return false
```

The rule reports each kind once per file. It does not report:

- a Drizzle Kit config for a database outside `databases/` of a server directory
- `d1_migrations` alone, such as the `cloudflare.migrationsTable` option
- a proxy header inside a file that imports `forwardAuth()` from `vite-hub/auth/forward`
- `--secrets-file` for another Worker config, or with `--env`
- a cache that stores a computed value, or a check on a `Map`, which has no `await`
- an `evlog/better-auth` import in a project without an Auth Definition or with explicit `auth: false` in its Vite or Nuxt config, or a type-only import
- test files, generated files under `.vitehub/`, the source of ViteHub, and packages that do not depend on `vite-hub`. In a workspace, the rule reads the `package.json` of the package that owns the file.

## VHUB0038

**Use the ViteHub command instead of a script that does its job.** Rule `vitehub/prefer-built-in-commands`.

A `package.json` script runs a tool that a ViteHub command wraps. The rule reads the `scripts` of each workspace package that depends on `vite-hub`, and reports:

| Script | Command |
| --- | --- |
| `drizzle-kit generate`, `migrate`, or `up`, when its config points into `databases/` of a server directory | [`vitehub database generate`, `migrate`, or `up`](/docs/database/migrations#apply-migrations), which run Drizzle Kit on each Database Definition |
| `wrangler d1 migrations apply DB --remote --config .output/server/wrangler.json` | [`database.migrateOnDeploy`](/docs/database/migrations#migrate-when-you-deploy) with `vitehub deploy` |
| `wrangler deploy --config .output/server/wrangler.json --secrets-file ...` | [`vitehub deploy`](/docs/cli/project#check-env-before-a-deploy) |
| `vitehub types prepare` in a Nuxt app whose `nuxt.config` registers `vite-hub/nuxt` | `nuxt prepare`, where [the Nuxt module writes the types](/docs/development/generated-files#include-generated-types) |

```json [package.json]
{
  "scripts": {
    "db:generate": "drizzle-kit generate",
    "db:migrate:remote": "wrangler d1 migrations apply DB --remote --config .output/server/wrangler.json",
    "postinstall": "nuxt prepare && vitehub types prepare"
  }
}
```

It does not report `wrangler d1 migrations apply --local`, which has no ViteHub command, `drizzle-kit studio`, or `vitehub types prepare` in a Vite app. It skips Wrangler commands for another Worker config or with `--env`, `--name`, or `--cwd`. It also skips Drizzle Kit configs for another database or when the ViteHub Database is explicitly disabled. Doctor skips commands after a directory change in a script because their relative paths may point outside the app.

## VHUB0039

**Change ViteHub feature tables through the feature.** Rule `vitehub/no-owned-table-writes`.

Server code calls `insert()`, `update()`, or `delete()` on a table that a ViteHub feature exports, such as `commentThreads` from `vite-hub/comments/database` or `webhookEndpoints` from `vite-hub/webhooks/database`. SQL that changes a `vitehub_*` table counts too, including a schema-qualified name and a Drizzle `sql` template that interpolates a feature table. Text in SQL strings and comments does not count. The write skips the checks of the feature, such as permissions and counters, and breaks when ViteHub changes the table.

```ts [server/api/send/endpoint.delete.ts] fragment
// Invalid
import { webhookEndpoints } from 'vite-hub/webhooks/database'

await db.delete(webhookEndpoints).where(eq(webhookEndpoints.owner, userId))
```

Use the server API of the feature. When it has no operation for the write, ask for one in [vite-hub/vitehub](https://github.com/vite-hub/vitehub). The rule does not report:

- reads, such as `db.select().from(commentThreads)`
- Auth tables from `vite-hub/auth/schema`, which Better Auth and the app share
- files outside the server directory (`server/`, or the Nuxt `serverDir`), such as scripts that write migration files, and its `databases/` folder, which holds migrations and seeds

## VHUB0040

**Turn features on through `vitehub()` only.** Rule `vitehub/no-owner-plugins`.

The Vite config, or `vite.plugins` in `nuxt.config.ts`, of an app that depends on `vite-hub` calls an owner plugin, such as `hubKV()` from `@vite-hub/kv/vite`. `vitehub()` composes these plugins. An owner plugin in the app is a second config place: `vitehub()` does not read its options, so the host checks, the Console, the CLI, and the features that depend on it do not see them.

```ts [vite.config.ts] fragment
// Invalid
import { hubKV } from '@vite-hub/kv/vite'

export default defineConfig({
  plugins: [vitehub(), hubKV({ driver: 'redis' })],
})

// Valid
export default defineConfig({
  plugins: [vitehub({ kv: { driver: 'redis' } })],
})
```

The fix names the `vitehub()` key. When [`vitehub.config.ts`](/docs/reference/config-file) already sets that key, the fix names the key in that file. Run `npx @vite-hub/codemods owner-plugins` to move the plugins for you. Content, CMS, Forms, Sync, Webhooks, Source, and Markdown Template have no key: `vitehub()` adds them when the package is installed. A library without `vite-hub` can still use the owner plugins.

## Related

- [Import paths](/docs/reference/import-paths)
- [Errors and diagnostics](/docs/reference/errors-diagnostics)
- [Generated files](/docs/development/generated-files)
