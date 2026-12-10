---
title: Nitro
description: Add ViteHub to an app that already runs Nitro 3 with nitro() and nitro.config.ts, and see what ViteHub changes in the Nitro build.
navigation.order: 30
navigation.group: Frameworks
icon: i-lucide-server
---

Use this guide for an app that already has `nitro()` in `vite.config.ts` and a `nitro.config.ts`. You keep both. `vitehub()` goes before `nitro()` and uses your Nitro plugin, so the app does not get a second Nitro. For a new app, read [Vite](/docs/frameworks/vite): there `vitehub()` adds Nitro for you.

## Quick start

::copy-prompt
Add ViteHub to this Nitro app with `vitehub()` before `nitro()` in `vite.config.ts`, keep `nitro.config.ts`, and check that `GET /api/health` answers. Follow https://vitehub.dev/docs/frameworks/nitro#quick-start
::

The app must run Nitro 3 with Vite. ViteHub supports `nitro` `3.0.261102-rc` and `^3.0.261103-rc`.

### 1. Install

```bash pm [Terminal]
pnpm add vite-hub
```

### 2. Register the plugin

Add `vitehub()` before `nitro()` in `vite.config.ts`. Keep your other plugins.

```ts [vite.config.ts]
import { defineConfig } from "vite"
import { nitro } from "nitro/vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub(), nitro()],
})
```

Keep `nitro.config.ts` as it is. ViteHub reads your Nitro options and adds its own.

### 3. Check that it works

Create `health.get.ts` in an `api/` directory that Nitro scans. Use `server/api/` for the default ViteHub layout, or `custom-server/api/` if your Nitro config sets `serverDir: "custom-server"`. The file path sets the route: `GET /api/health`.

```ts [server/api/health.get.ts]
import { defineEventHandler } from "nitro/h3"

export default defineEventHandler(() => ({ ok: true }))
```

Start the dev server with your `dev` script. Vite prints the URL, `http://localhost:5173` by default. In a second terminal, send a request:

```bash [Terminal]
pnpm dev
curl http://localhost:5173/api/health
```

You get `{"ok":true}`. Your existing routes answer as before.

## Match your Nitro preset

ViteHub sets the Nitro preset of each build from its `host`. If you omit `host`, ViteHub checks `preset` in `nitro.config.ts` before it checks the build environment. If neither names a host, it uses `node`.

If you set both `preset` and `host`, they must name the same target:

| `preset` in `nitro.config.ts` | `host` in `vitehub()` |
| --- | --- |
| `node-server` | `node` |
| `cloudflare-module` | `cloudflare` |
| `vercel` | `vercel` |
| `netlify` | `netlify` |
| `deno-server` or `deno-deploy` | `deno` |

For example, for an app with `preset: "cloudflare-module"`, set `host: "cloudflare"` if you want to name the host in both configs. Set it explicitly if your ViteHub version does not detect the host from `nitro.config.ts`.

```ts [vite.config.ts]
import { defineConfig } from "vite"
import { nitro } from "nitro/vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub({ host: "cloudflare" }), nitro()],
})
```

A preset that names a different host stops the build with [`VITE_HUB_HOST_PRESET_CONFLICT`](/docs/development/diagnostics/vite_hub_host_preset_conflict). See [Choose a host](/docs/frameworks-hosts#choose-a-host) for the full detection order.

## What ViteHub changes

| ViteHub changes | ViteHub keeps |
| --- | --- |
| The Nitro preset of `vite build`, from `host` | Your `nitro.config.ts` options |
| Adds `server/` to the Nitro scan folders, unless `nitro.config.ts` sets `serverDir` or `srcDir` | Your routes, middleware, and plugins |
| Adds generated handlers and plugins for the features that you turn on | Your imports from `nitro` and `nitro/h3` |
| Runs the config hooks of `nitro()` after its own, so Nitro sees the ViteHub options | The `nitro` version of your app. ViteHub uses it as a peer |
| On Cloudflare, sets the compatibility date, the deploy command, and the `wrangler.json` checks | Your other Vite plugins |

ViteHub writes its generated files to `.vitehub/`. Run `pnpm vitehub inspect output` after a build to list the host files.

## Options

To turn on KV, run `pnpm add @vite-hub/kv valibot`, then set `kv: true`. The route below uses Valibot to check the stored count.

```ts [vite.config.ts]
import { defineConfig } from "vite"
import { nitro } from "nitro/vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub({ kv: true }), nitro()],
})
```

Put ViteHub options in `vitehub()`, not in `nitro.config.ts`. You can also put them in an optional `vitehub.config.ts`. See [Config file](/docs/reference/config-file).

## Server code and imports

Your routes keep their imports. These examples use H3 helpers from `nitro/h3` and ViteHub features from their `vite-hub/*` paths. Add `visits.get.ts` to the same `api/` directory as `health.get.ts`.

```ts [server/api/visits.get.ts]
import { defineEventHandler } from "nitro/h3"
import { number } from "valibot"
import { kv } from "vite-hub/kv"

const visitCount = number()

export default defineEventHandler(async () => {
  const [readError, visits] = await kv.get("visits", { schema: visitCount })
  if (readError) throw readError
  const next = (visits ?? 0) + 1
  const [writeError] = await kv.set("visits", next)
  if (writeError) throw writeError
  return { visits: next }
})
```

Each request to `GET /api/visits` writes the new count and returns it. Definitions, such as Agents in `server/agents/`, go in `server/` too. See [File conventions](/docs/reference/file-conventions).

## Types

Add `vite-hub/tsconfig` to `extends` in `tsconfig.json`, after `nitro/tsconfig`, and list your source files in `include`:

```json [tsconfig.json]
{
  "extends": ["nitro/tsconfig", "vite-hub/tsconfig"],
  "include": ["server", "vite.config.ts", "nitro.config.ts"]
}
```

`vite-hub/tsconfig` sets `files`. Without `include`, TypeScript then checks only `.vitehub/types.d.ts` and not your app files. If you use a different server directory, replace `server` with that directory. Add other source folders, such as `app`, to `include`.

Generate the types:

```bash [Terminal]
pnpm vitehub types prepare
```

`vite dev` and `vite build` refresh `.vitehub/types.d.ts`. If your `tsconfig.json` sets `files`, add `.vitehub/types.d.ts` to that list.

## Hosts

The hosts and their defaults are the same as in a Vite app. Set `host` in `vitehub()`, or let ViteHub detect it. Read [Hosts](/docs/frameworks-hosts) for each host guide.

## How ViteHub uses Nitro

Nitro builds the server output for every host, in Vite and Nuxt apps. ViteHub is not a Nitro module system. Vite integrations are the public layer, and packages add Nitro handlers or plugins only where a host needs them.

### Where Nitro comes from

| Framework | Nitro integration | ViteHub sets |
| --- | --- | --- |
| Vite | Included in `vitehub()`. If the app also adds `nitro()`, ViteHub uses that one. | The Nitro preset that matches the ViteHub host |
| Nuxt | Nuxt's own Nitro build | The Nitro preset, through the `vite-hub/nuxt` module |

### Boundary

| Layer | ViteHub expectation |
| --- | --- |
| Vite | Public layer for discovery, generated files, the CLI Agent Dev Loop, and Provider Output (generated host files). |
| Nitro | Host runtime bridge when a package must register generated handlers, middleware, or hooks. |
| UnJS libraries | Dependencies behind server primitives, not part of the public ViteHub API. |
| Application server code | Calls Runtime Helpers and stable handlers, never generated Nitro internals. |

### Internal server kit

ViteHub packages register generated Nitro handlers and plugins through a private Server Kit in `@vite-hub/internal`. The kit owns registration, duplicate checks, and order. The package owns the generated file and its runtime behavior.

The kit is internal, not a public Nitro module API. It has one implementation, for Nitro 3. A second adapter comes only when a supported host needs different registration rules.

### Nitro handoffs

| Bridge | Owner | Purpose |
| --- | --- | --- |
| Schedule Provider Wake | Schedule Package | Registers Cloudflare scheduled hooks and cron output for Nitro hosts. |
| Workspace hosted runtime setup | Workspace Package | Moves generated Workspace runtime setup into Nuxt's top-level Nitro config when hosted stores need it. |
| Database Nuxt D1 host wiring | Database Package | Keeps one D1 Database Host Resource in sync with Nuxt Content and Cloudflare output. |
| Auth route handler | Auth Package | Exposes the configured Auth route through a generated Nitro handler. |
| Agent chat and webhook routes | Agent Package | Dispatches generated Agent routes without making Nitro route files the app API. |

::warning
Generated Nitro handlers are Provider Output. They are not a general Nitro integration or a public `@vite-hub/*/nitro` API.
::

Your code uses the Runtime Helpers or the stable server handler of each package, not generated Nitro route files. For example, [Auth](/docs/auth) generates its route from the Auth Definition and also exports `createAuthHandler()` for frameworks that mount the handler themselves. [Node and self-hosted](/docs/frameworks-hosts/node-self-hosted#mount-a-server-handler) shows it.

## Next steps

- Use [Nuxt](/docs/frameworks/nuxt) for the Nuxt module.
- Save and read a value in [First Server Primitive](/docs/getting-started/first-server-primitive).
- Use [Runtime and host support](/docs/frameworks-hosts/support-matrix) for the complete matrix.
- Use [Provider output](/docs/reference/provider-output) for generated Nitro and host files.
- Use [Import paths](/docs/reference/import-paths) for public imports.
- Read [ViteHub and Nitro](/docs/compare/nitro) to decide what stays in Nitro.
