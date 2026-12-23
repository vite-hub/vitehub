---
title: Hosts
description: Choose a deployment host, and see what ViteHub builds and deploys for each host.
navigation.title: Overview
navigation.order: 40
navigation.group: Learn
icon: i-lucide-network
---

Pick one deployment host. A host is a named target, such as `node` or `cloudflare`. At build time, ViteHub finds your Definitions and writes the files and bindings that the host needs. Your code keeps ViteHub imports, not generated paths or provider SDKs.

Frameworks register ViteHub and build the server with Nitro. See the [Frameworks overview](/docs/frameworks) to choose one. [How ViteHub uses Nitro](/docs/frameworks/nitro#how-vitehub-uses-nitro) explains where ViteHub packages register Nitro handlers. To move a Nuxt app off NuxtHub, read [Migrate from NuxtHub](/docs/compare/nuxthub#migrate-from-nuxthub).

## Choose a host

::copy-prompt
Set `host` in this app's ViteHub config to a deployment host that supports the features the app uses. Follow https://vitehub.dev/docs/hosts#choose-a-host
::

`host` sets the target host, the Nitro preset, and each feature's default provider. Without it, ViteHub detects the host in this order:

1. The `preset` in `nitro.config.ts`, such as `cloudflare-module`
2. `VITEHUB_HOST`, `NITRO_PRESET`, then `SERVER_PRESET`
3. Build variables that the host sets and Nitro reads: `WORKERS_CI` on Cloudflare Workers Builds, `NETLIFY`, `NOW_BUILDER`, `VERCEL` or `VERCEL_ENV`, then `DENO_DEPLOY` or `DENO_DEPLOYMENT_ID`
4. `node` when none is set

ViteHub reads `nitro.config.ts` from the Vite root. It uses Nitro's development config on `vite dev`, its production config on `vite build`, and the dotenv files for the Vite mode. If `host` and the preset name different hosts, ViteHub stops with [`VITE_HUB_HOST_PRESET_CONFLICT`](/docs/development/diagnostics/vite_hub_host_preset_conflict). Remove one of them, or make them name the same host. `vitehub deploy --host` overrides both values.

If you set `host` and a variable from step 3 names a different host, the production build fails with [`VITE_HUB_HOST_PROVIDER_CONFLICT`](/docs/development/diagnostics/vite_hub_host_provider_conflict), and dev prints a warning once. Remove `host`, or set `VITEHUB_HOST` to build for another host on purpose.

ViteHub does not detect Cloudflare Pages because the `cloudflare` host builds a Worker. Call `detectHost()` from `vite-hub` to set host-specific options; it returns `undefined` when no variable names a host so you can fall back to `"node"`:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { detectHost } from "vite-hub";

const host = detectHost() ?? "node";

export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  vitehub: { host, schedule: true },
});
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { detectHost, vitehub } from "vite-hub";
import { defineConfig } from "vite";

const host = detectHost() ?? "node";

export default defineConfig({
  plugins: [vitehub({ host, schedule: true })],
});
```
:::
::

| Host | Guide | Production output | Default providers | Rejected when enabled with `true` |
| --- | --- | --- | --- | --- |
| `node` | [Node and self-hosted](/docs/hosts/node-self-hosted) | `.output/server/index.mjs` | Blob `fs`, KV `database` with Postgres or `fs-lite`, Queue `postgres` with Postgres or `local`, Rate Limit `kv` with shared KV or `memory`, Schedule `process` | Sandbox |
| `cloudflare` | [Cloudflare](/docs/hosts/cloudflare) | `.output/server/wrangler.json` | Blob R2, KV Workers KV, Queue, Rate Limit, and Sandbox on Cloudflare | None |
| `vercel` | [Vercel](/docs/hosts/vercel) | `.vercel/output/**` | Blob Vercel Blob, KV Upstash Redis, Realtime on Redis or Postgres, Vercel Queues, Rate Limit `kv` on Upstash Redis, Vercel Sandbox | None |
| `netlify` | [Netlify](/docs/hosts/netlify) | `.netlify/**` | Blob Netlify Blobs, Queue Async Workloads | Agent, Rate Limit, Realtime, Sandbox |
| `deno` | [Deno](/docs/hosts/deno) | `.output/main.ts` with static Schedules, otherwise `.output/server/index.mjs` | KV Deno KV, Schedule `Deno.cron` | Blob, Queue, Rate Limit, Realtime, Sandbox |

- ViteHub supports `node`, `cloudflare`, and `vercel` for production. `netlify` and `deno` are experimental: CI tests little on them, so check the [test status](/docs/hosts/support-matrix#test-status) and try your app there first.
- A rejected feature fails the build instead of falling back to another provider.
- On `node`, `schedule: true` runs Schedules in the server process. Set
  `schedule: { providerOutput: false }` to wake them yourself.
  On `netlify`, Agent needs `agent: { invocations: false }`.
- Realtime fails on `netlify` and `deno` only when the app has Realtime Definitions.
- Browser requires the `cloudflare` host.
- `email: true` uses Cloudflare Email on `cloudflare`. On other hosts, `vite dev` logs each message and production builds fail until you set `email.driver`.
- Blob without an explicit store requires a host with a Blob provider.
- KV without an explicit driver uses Upstash Redis on every host except `deno` when `KV_REST_API_URL` and `KV_REST_API_TOKEN` are set at build time.
- ViteHub sets the Nitro preset. The build fails if `nitro.preset`, `NITRO_PRESET`, or `SERVER_PRESET` names a different one.

The [support matrix](/docs/hosts/support-matrix) lists every primitive on every host, with explicit provider choices.

## Keep runtime imports stable

Import server APIs from documented ViteHub paths so the same code runs on every host. Do not import framework virtual modules or generated files unless a reference page marks the path public.

```ts [server/settings.ts]
import { kv } from 'vite-hub/kv'

export async function saveSettings(settings: Record<string, unknown>) {
  const [error] = await kv.set('settings', settings)
  if (error) throw error
}
```

## Inspect the output

Development checks discovery and local generation; a production build writes host output. Run `pnpm build` and `pnpm vitehub inspect output` to list generated files, as shown in [CLI inspect](/docs/cli/inspect#inspect-definitions-and-provider-output).

Read [Production deployment](/docs/hosts/production), [Provider output](/docs/reference/provider-output), [File conventions](/docs/reference/file-conventions), and [Local development](/docs/development), or see [vitehub.fyi](https://github.com/vite-hub/vitehub-fyi) for one Nuxt app running on Cloudflare Workers, Vercel, and Docker.
