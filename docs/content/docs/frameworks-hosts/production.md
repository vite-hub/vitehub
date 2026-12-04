---
title: Prepare a production deployment
description: Choose durable providers, protect entry points, and verify recovery before serving application traffic.
navigation.title: Production deployment
navigation.order: 48
navigation.group: Deployment hosts
icon: i-lucide-clipboard-check
---

A successful build only proves that ViteHub can generate the host's output. Before you serve traffic, check that the deployed app protects its data and recovers from failures with your providers.

ViteHub is under active development. Pin deployed versions, keep the lockfile, and test upgrades against your app before rollout. The [security policy](https://github.com/vite-hub/vitehub/blob/main/SECURITY.md) lists supported versions and private reporting.

## Choose the contract your application needs

Primitives give different guarantees. Start with the smallest one that fits.

| Application requirement | Use | Check before deployment |
| --- | --- | --- |
| Store individual objects | [Blob](/docs/blob) | Access, retention, and provider credentials. |
| Edit a file tree with snapshots and Sources | [Workspace](/docs/workspace) | Store durability, file permissions, and concurrent writers. |
| Read external content | [Source](/docs/source) | Upstream access and refresh policy. A Source does not grant write access. |
| Deliver a job after a request returns | [Queue](/docs/queue) | Retry behavior, duplicate delivery, and failed-job handling. |
| Resume and inspect long-running work | [Workflow](/docs/workflows) | Durable provider setup and retry-safe steps. Vercel inline handlers do not survive a function restart. |
| Start work at a time or on a recurring schedule | [Schedule](/docs/schedule) | Who wakes the target, where records persist, and whether two runners can run the same occurrence. |
| Execute commands | [Shell](/docs/shell) | Commands, file access, network access, and timeouts the Shell driver allows. |
| Isolate a process from the application host | [Sandbox](/docs/sandbox) | The provider's isolation and resource limits. Command parsing and Workspace rules do not isolate a host process. |

Check the [test status](/docs/frameworks-hosts/support-matrix#test-status) of each host and primitive. Live tested, Tested locally, and Experimental prove different things. A live test shows what CI checks on the host, not that your deployment works.

## Decide which state must survive

List the data that must survive a process restart, a new container, and a deployment. Configure a store for each: Agent State, run journals, transcripts, Schedule Runs, Workflow state, uploads, and Workspace files, as your app uses them.

- Memory stores lose their data when the process exits.
- Filesystem and file-backed SQLite stores need a persistent volume on a host that supports one.
- Hosted SQLite stores, such as `libsql://…` and Cloudflare D1, persist through their provider without a local volume.
- Replicas with the same configuration do not share local files or memory.
- A remote store gives only the concurrency guarantees that its provider and ViteHub adapter document.

For Agents, [Chat History and sessions](/docs/agents/chat-history-sessions#partition-transcripts) covers Agent State and [Invocation storage](/docs/agents/invocation-storage#store-invocation-history) covers journals. You need both. A saved transcript does not let a model call resume after a crash.

[Schedule stores](/docs/schedule/configure#storage) keep records and run history. A KV store alone does not deduplicate runs across replicas. In the Process Runtime, servers use a Postgres or remote libSQL Default Database to claim occurrences in `vitehub_leases`. Without a shared lease store, run one scheduler. Share the KV store so all servers see the same run history. Make target side effects safe to repeat: another server can run the same occurrence if the lease expires. See [Run on more than one server](/docs/schedule/configure#run-on-more-than-one-server).

Before rollout, write realistic data, replace the process or container, and read the data again. Test backup restore separately. Set retention and deletion rules for customer data, traces, uploads, and provider session files.

## Protect every entry point

Authenticate each request at its trusted entry point, then authorize the operation and resource. [Auth](/docs/auth) does not protect every Agent by itself. Use an [authenticated invoker](/docs/agents/invokers) and [Access policy](/docs/agents/capabilities/access) where needed.

Validate HTTP bodies, webhook payloads, and stored job inputs at runtime. TypeScript types check callers in development, but not JSON from the network or records from an earlier release. Verify webhook signatures before you pass trusted caller metadata. Take tenant, user, and session identity from the authenticated request, not from a client value.

::warning
The [Console](/docs/console) can show stored KV values, prompts, model output, and tool activity. Turn it off when you do not need it.
::

The Console endpoint takes only [signed requests](/docs/console/signed-requests) from the ViteHub Console and the CLI. `console: { auth: false }` is for development; a production build fails with `VITE_HUB_B0022`, even with `authorize` set. You can also set `authorize`, a server file that default-exports `defineConsoleAuthorize()`. Every Console call runs it after the signature check and before it reads data.

Set `vitehub({ sameOriginWrites: true })` when browsers call your API with cookies. It refuses writes with cookies from other origins, sibling subdomains included, before any route runs. Behind a proxy that ends TLS, also set `trustProxy: true`, or `VITEHUB_TRUST_PROXY=1` on the server. See [Run behind a reverse proxy](/docs/frameworks-hosts/node-self-hosted#run-behind-a-reverse-proxy).

### Add security headers and a body limit

Built output sends three safe response headers by default, on every host. Set `security` to change them, add headers such as `X-Frame-Options`, or refuse large request bodies.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    security: {
      headers: { 'X-Frame-Options': 'SAMEORIGIN', 'X-Robots-Tag': 'noindex' },
      maxBodySize: '1mb',
    },
  },
})
```
:::

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      security: {
        headers: { 'X-Frame-Options': 'SAMEORIGIN', 'X-Robots-Tag': 'noindex' },
        maxBodySize: '1mb',
      },
    }),
    nitro(),
  ],
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      security: {
        headers: { 'X-Frame-Options': 'SAMEORIGIN', 'X-Robots-Tag': 'noindex' },
        maxBodySize: '1mb',
      },
    }),
  ],
})
```
:::
::

- By default, built output adds these headers to each response that does not set them itself. `vite dev` does not add them.

  | Header | Value |
  | --- | --- |
  | `Strict-Transport-Security` | `max-age=31536000` |
  | `X-Content-Type-Options` | `nosniff` |
  | `Referrer-Policy` | `strict-origin-when-cross-origin` |

- An object keeps this set and changes one header: a string replaces a value or adds a header, and `false` removes a header. Add `'X-Frame-Options': 'SAMEORIGIN'` to stop other sites from framing your pages, `'Permissions-Policy': 'camera=(), microphone=()'` to turn off browser features, or `'Strict-Transport-Security': 'max-age=31536000; includeSubDomains'` when every subdomain serves HTTPS. When you set `headers`, `vite dev` also sends them, without `Strict-Transport-Security`.
- `headers: false` sends no headers.
- A route that sets one of these headers keeps its own value.
- Static files get the same headers. On Cloudflare and Netlify, ViteHub adds a rule to `_headers`; on Vercel, it adds a route for static files to the Build Output config. A header that `_headers` or `routeRules` already sets for any path is left out of that rule, because the host would join the two values.
- `maxBodySize` takes bytes or a size such as `'500kb'` or `'1mb'` (1kb is 1024 bytes). A larger body gets `413` with `data.code` set to `VITE_HUB_REQUEST_BODY_TOO_LARGE`. The limit applies to every route, so raise it when the app takes file uploads. Default: no limit.
- On Node, native handlers, such as H3's `fromNodeHandler()`, get the same headers and body limit. With a body limit, Node request bodies are buffered up to that limit before middleware runs, and native handlers read the buffered body.
- `security` adds no Content Security Policy. Set a `Content-Security-Policy` header in `headers` or in `routeRules` when your app needs one.

#### Upgrade from `headers: true`

Earlier versions sent no headers unless you set `headers`, and `headers: true` also sent `X-Frame-Options: SAMEORIGIN`, a `Permissions-Policy`, and `includeSubDomains` in `Strict-Transport-Security`. To keep those headers, name them in the `security` options, in `vitehub()` or in the `vitehub` key of `nuxt.config.ts`:

```diff
 security: {
-  headers: true,
+  headers: {
+    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
+    'X-Frame-Options': 'SAMEORIGIN',
+    'Permissions-Policy': 'camera=(), geolocation=(), microphone=()',
+  },
 },
```

An app that must send none of the default headers sets `security: { headers: false }`. Remove the `nosniff`, `Referrer-Policy`, and `Strict-Transport-Security` headers that your app sets by hand in `routeRules` or middleware, unless they use other values.

Give model tools only the operations and scopes they need. Keep provider credentials in [Server Env](/docs/env). Before you turn on content capture, inspect logs and saved run content with realistic data. Tool output from your app can contain secrets even when provider credentials are redacted.

## Verify retries and shutdown

A Queue enqueue result means accepted, not done. A retry can repeat a side effect that the first attempt finished before it failed. For database changes, save a stable operation id and the change in one transaction with a unique constraint. A KV `get()` then `set()` cannot do that check safely.

For external effects, use the service's idempotency support. A welcome-email job can send and then fail before acknowledgement, so the retry must reuse the same idempotency key. If the service cannot deduplicate, decide how your app handles an unknown delivery result before it retries. The same rule applies to retryable Workflow steps and scheduled targets.

Set timeouts and resource limits for model calls, shells, and sandboxes. Test cancellation and shutdown while work runs. Streaming Agent routes need a real [host background lifetime](/docs/runtime/context#background-work-and-cleanup). A promise started after the response is not durable work.

## Open tabs after a deploy

A tab that is open during a deploy still runs the old build. When it loads a lazy page, a lazy component, or an `import()`, it asks for a file of the old build. The host no longer has that file, so the load fails.

ViteHub reloads the page once when this happens, so the tab gets the new build. There is nothing to configure:

- In Nuxt, the page reloads at its current address, like Nuxt's own reload when a page fails to load during a navigation. It also reloads for a missing stylesheet, which Nuxt otherwise skips. With `experimental.restoreState`, it keeps the `useState()` values.
- In a Vite app, ViteHub adds a small inline script to the built `index.html`. A Content Security Policy without `'unsafe-inline'` blocks it.
- When a file is also missing from the new build, the page does not reload again within 10 seconds, so it cannot loop.

To handle the failure yourself, for example to keep a page with unsaved changes, call `preventDefault()` on Vite's `vite:preloadError` event:

```ts [app/plugins/unsaved-changes.client.ts]
import { defineNuxtPlugin } from 'nuxt/app'

export default defineNuxtPlugin(() => {
  window.addEventListener('vite:preloadError', (event) => {
    if (document.querySelector('form[data-unsaved]')) event.preventDefault()
  })
})
```

In Nuxt, ViteHub does nothing when `experimental.emitRouteChunkError` is `'automatic-immediate'`, `'manual'`, or `false`: Nuxt reloads on each failure, or your app does.

## Exercise the deployed application

Run your tests and production build, then deploy to a separate environment with the real provider configuration. The [verification guide](/docs/development/verification) checks generated output and provider execution.

Before rollout, check that:

- An unauthenticated caller and a caller from another tenant cannot read or change protected resources.
- Persistent data survives a restart or instance replacement.
- Duplicate jobs and retried steps do not repeat the business effect.
- Provider outages, quota limits, cancellation, and bad input give useful errors without leaking credentials.
- Operators can find failed work, inspect it, and retry or recover it safely.
- The previous version can run on the changed storage for rollback, or a tested recovery restores compatible state.

Keep the deployment version, provider configuration, and check results together. Check again after a provider, ViteHub version, or schema change.
