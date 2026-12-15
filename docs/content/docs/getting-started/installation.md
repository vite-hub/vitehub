---
title: Installation
navigation.title: Installation
description: Set up a Nuxt or Vite app with ViteHub and check that it serves a route.
navigation.order: 2
icon: i-lucide-download
---

Set up a Vite or Nuxt app with ViteHub and verify `GET /api/health`. Every tutorial continues in this app. You need no account.

| Path | Use when |
| --- | --- |
| [Create a new app](#create-a-new-app) | Starting fresh, or adopting an existing Vite or Nuxt folder interactively |
| [Set up the app by hand](#set-up-the-app-by-hand) | Editing an existing Vite or Nuxt app manually |
| [Nitro guide](/docs/frameworks/nitro) | Keeping an existing `nitro()` plugin and `nitro.config.ts` |

Choose **Vite** for a server or a frontend built with Vite. Choose **Nuxt** if your app uses Nuxt pages and modules. Both run the same server routes.

## Prerequisites

- Node.js 24.15 or newer. Nuxt 4.7 and Nuxt 5 do not install on Node.js 25, so Nuxt needs 24.15+ on 24.x, or 26+.
- pnpm. With npm, use the npm form and add `--` before flags in `npm create vitehub@latest`.
- Nuxt 4.7 or newer with `nitro` (and ViteHub 0.5.1 or newer), or Nuxt 5. Vite requires Vite 8.

## Create a new app

Run the create command and answer the prompts.

```bash [commands/create]
pnpm create vitehub@latest
```

This runs [`vitehub init`](/docs/cli/project#create-a-project). It asks for the folder, framework, host, and features, then shows the changes for you to confirm. In an existing Vite or Nuxt app, it updates your config to register ViteHub. For a full starter app, pass a template such as `pnpm create vitehub@latest my-agent --template agent`.

- **New app:** Choose **Vite**, the **Node.js** host (`node`), and no features. Open the new folder in your terminal, for example `cd my-app`. The Vite starter includes `server/api/health.get.ts`.
- **Existing app:** Open your app folder. The CLI keeps your dev server settings and doesn't add a health route. If the route is missing, create it using the example below.

For either path, go to [Check that it works](#check-that-it-works).

## Set up the app by hand

Pick your framework below. The docs remember your choice across pages.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
**1. Use Nuxt on Nitro 3.** On Nuxt 4.7, install `pnpm add nuxt@^4.7.0 nitro vue`. Nuxt 5 is currently in nightly builds via `pnpm add nuxt@npm:nuxt-nightly@5x vue` with pnpm 11.5 or newer.

On pnpm 11 or later, add `esbuild` to `pnpm-workspace.yaml` at your workspace root before installing Nuxt 4.7 to prevent `ERR_PNPM_IGNORED_BUILDS`. Keep existing entries.

```yaml [pnpm-workspace.yaml]
allowBuilds:
  esbuild: false
```

**2. Install ViteHub** and Valibot for the route examples.

```bash pm [commands/install-nuxt]
pnpm add vite-hub@latest valibot
```

**3. Register the module** in `nuxt.config.ts` and keep your other options.

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  vitehub: {},
})
```

On Nuxt 4.7 without `nitro`, setup stops with [`VITE_HUB_B0023`](/docs/development/diagnostics/vite_hub_b0023). Read the [Nuxt guide](/docs/frameworks/nuxt) for versions, types, and build output.
:::

:::tabs-item{label="Vite"}
**1. Install ViteHub.** Create a folder and `package.json`, or set `"type": "module"` and add the scripts in an existing app.

```bash [commands/create-vite-app]
mkdir vitehub-app
cd vitehub-app
```

```json [package.json]
{
  "name": "vitehub-app",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite --port 3000 --strictPort",
    "build": "vite build",
    "start": "node .output/server/index.mjs"
  }
}
```

```bash pm [commands/install-vite]
pnpm add vite-hub nitro@3.0.261103-rc valibot
pnpm add -D vite@^8 typescript@^6 @types/node@^24
```

**2. Register the plugin** in `vite.config.ts`. `vitehub()` adds Nitro, so omit `nitro()`. Keep your other plugins.

```ts [vite.config.ts]
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub()],
})
```

**3. Add the types.** Create `tsconfig.json`, or add `vite-hub/tsconfig` to `extends`, then generate types.

```json [tsconfig.json]
{
  "extends": ["vite-hub/tsconfig"],
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["server/**/*.ts", "vite.config.ts"]
}
```

```bash [commands/prepare-types]
pnpm vitehub types prepare
```

Read the [Vite guide](/docs/frameworks/vite) for options, types, and hosts.
:::
::

You can also move options into an optional `vitehub.config.ts`. See [Config file](/docs/reference/config-file).

## Check that it works

Create `server/api/health.get.ts` if needed. Its path maps to `GET /api/health`.

```ts [server/api/health.get.ts]
import { defineEventHandler } from "vite-hub/server"

export default defineEventHandler(() => ({ ok: true }))
```

Start the dev server with your app's usual command. The Vite starter uses:

```bash [commands/dev]
pnpm dev
```

In a second terminal, request the route. Replace `http://localhost:3000` here and in later tutorials with the URL your dev server prints. For example, if your app uses port `4000`, request `http://localhost:4000/api/health`.

```bash [commands/check]
curl http://localhost:3000/api/health
```

The route should return this JSON.

```json [output/health.json]
{"ok":true}
```

Your server works. On Vite, `/` returns `404` until you add a page.

### If the check fails

- **If port `3000` is busy in the Vite starter**, `--strictPort` stops Vite. Use another port in both the `dev` script and the `curl` command.
- **If Vite loads your config as CommonJS**, check for `"type": "module"` in `package.json` or rename the file to `vite.config.mts`.
- **[`VITE_HUB_B0023`](/docs/development/diagnostics/vite_hub_b0023) in Nuxt** means Nitro 3 is missing. Add `nitro` on Nuxt 4.7 or use Nuxt 5, and remove `server.builder` if set.
- **`ERR_PNPM_IGNORED_BUILDS`** stops pnpm 11+. Add `esbuild: false` under `allowBuilds` in `pnpm-workspace.yaml` and reinstall.
- See [Troubleshooting](/docs/development/troubleshooting) for other failures.

## Next steps

Features stay off until enabled, such as `kv: true`. When a package is missing, the build stops and prints its install command.

- [First Server Primitive](/docs/getting-started/first-server-primitive) saves a setting in local KV and reads it back.
- [First Agent](/docs/getting-started/first-agent) runs an offline Agent without a model account.
- [Server Primitives](/docs/getting-started/server-primitives) lists every primitive by intent.
- [How ViteHub works](/docs/getting-started/how-vitehub-works) explains how KV, Definitions, and Agents connect.
- [Feature packages](/docs/reference/packages) lists packages, version checks, and provider SDKs.
- [Update ViteHub](/docs/cli/project#update-vitehub-packages) moves every ViteHub package to a new release.
