---
title: Frameworks and hosts
description: Choose a framework integration and a host, and see what ViteHub builds for each host.
navigation.title: Overview
navigation.order: 40
navigation.group: Choose a target
icon: i-lucide-network
---

Pick one framework integration and one deployment host. A host is a named target, such as `node` or `cloudflare`. At build time, ViteHub finds your Definitions and writes the files and bindings that the host needs. Your code keeps ViteHub imports, not generated paths or provider SDKs.

## Choose a framework

| Framework | Register | Guide |
| --- | --- | --- |
| Vite | `vitehub()` from `vite-hub`. It includes Nitro's Vite plugin. | [Installation](/docs/getting-started/installation) |
| Nuxt | The `vite-hub/nuxt` module, on Nuxt 4.7 with `nitro` and ViteHub 0.5.1 or newer, or on Nuxt 5 | [Nuxt](/docs/frameworks-hosts/nuxt) |

Both build the server output with Nitro.
[Nitro and UnJS](/docs/frameworks-hosts/nitro-unjs) explains where ViteHub
packages register Nitro handlers. To move a Nuxt app off NuxtHub, read
[Migrate from NuxtHub](/docs/compare/nuxthub#migrate-from-nuxthub).

## Choose a host

::copy-prompt
Set `host` in this app's ViteHub config to a deployment host that supports the features the app uses. Follow https://vitehub.dev/docs/frameworks-hosts#choose-a-host
::

`host` sets the target host, the Nitro preset, and each feature's default provider. Without it, ViteHub detects the host in this order:

1. `VITEHUB_HOST`
2. The `preset` in `nitro.config.ts`, such as `cloudflare-module`
3. `NITRO_PRESET`, then `SERVER_PRESET`
4. Build variables that the host sets and Nitro reads: `WORKERS_CI` on Cloudflare Workers Builds, `NETLIFY`, `NOW_BUILDER`, `VERCEL` or `VERCEL_ENV`, then `DENO_DEPLOY` or `DENO_DEPLOYMENT_ID`
5. `node` when none is set

ViteHub reads `nitro.config.ts` from the Vite root. It uses Nitro's development config on `vite dev`, its production config on `vite build`, and the dotenv files for the Vite mode. If `host` and the preset name different hosts, ViteHub stops with [`VITE_HUB_HOST_PRESET_CONFLICT`](/docs/development/diagnostics/vite_hub_host_preset_conflict). Remove one of them, or make them name the same host. `vitehub deploy --host` overrides both values.

If you set `host` and a variable from step 4 names a different host, the production build fails with [`VITE_HUB_HOST_PROVIDER_CONFLICT`](/docs/development/diagnostics/vite_hub_host_provider_conflict), and dev prints a warning once. Remove `host`, or set `VITEHUB_HOST` to build for another host on purpose.

ViteHub does not detect Cloudflare Pages because the `cloudflare` host builds a Worker. To set host-specific options, call `detectHost()` from `vite-hub`:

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

`detectHost()` returns `undefined` when no variable names a host, so your config can fall back to `"node"`.

| Host | Guide | Production output | Default providers | Rejected when enabled with `true` |
| --- | --- | --- | --- | --- |
| `node` | [Node and self-hosted](/docs/frameworks-hosts/node-self-hosted) | `.output/server/index.mjs` | Blob `fs`, KV `database` with Postgres or `fs-lite`, Queue `postgres` with Postgres or `local`, Rate Limit `kv` with shared KV or `memory`, Schedule `process` | Sandbox |
| `cloudflare` | [Cloudflare](/docs/frameworks-hosts/cloudflare) | `.output/server/wrangler.json` | Blob R2, KV Workers KV, Queue, Rate Limit, and Sandbox on Cloudflare | None |
| `vercel` | [Vercel](/docs/frameworks-hosts/vercel) | `.vercel/output/**` | Blob Vercel Blob, KV Upstash Redis, Realtime on Redis or Postgres, Vercel Queues, Rate Limit `kv` on Upstash Redis, Vercel Sandbox | None |
| `netlify` | [Netlify](/docs/frameworks-hosts/netlify) | `.netlify/**` | Blob Netlify Blobs | Agent, Queue, Rate Limit, Realtime, Sandbox |
| `deno` | [Deno](/docs/frameworks-hosts/deno) | `.output/main.ts` with static Schedules, otherwise `.output/server/index.mjs` | KV Deno KV, Schedule `Deno.cron` | Blob, Queue, Rate Limit, Realtime, Sandbox |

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

The [support matrix](/docs/frameworks-hosts/support-matrix) lists every primitive on every host, with explicit provider choices.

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

Development checks discovery and local generation. A production build writes the output for the host. List the generated host files with the CLI:

```bash [Terminal]
pnpm build
pnpm vitehub inspect output
```

## Next steps

- Read [Production deployment](/docs/frameworks-hosts/production) before you serve traffic.
- Use [Provider output](/docs/reference/provider-output) for generated host artifacts.
- Use [File conventions](/docs/reference/file-conventions) for discovery paths.
- Use [Local development](/docs/development) for local checks.
