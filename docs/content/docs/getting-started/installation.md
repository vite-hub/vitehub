---
title: Installation
navigation.title: Installation
description: Set up a Nuxt or Vite app with ViteHub and check that it serves a route.
navigation.order: 2
navigation.group: Get started
icon: i-lucide-download
---

Set up an app with ViteHub and check that it answers a request. Every later tutorial starts from this app. You need no account.

## Prerequisites

- Node.js 24.15 or newer. Nuxt 4.7 and Nuxt 5 do not install on Node.js 25, so for Nuxt use 24.15 or newer on 24.x, or 26 or newer.
- pnpm. The examples use pnpm. With npm, use the npm form of each command.
- For Nuxt: Nuxt 4.7 or newer with the `nitro` package, or Nuxt 5. For Vite: Vite 8.

## Create a new app

Run the create command in the folder where the app goes, and answer the questions:

```bash [commands/create]
pnpm create vitehub@latest
```

It asks for the folder, the framework, the host, and the features. Then it shows the files that it writes and asks you to confirm. It runs [`vitehub init`](/docs/cli/project#create-a-project). To start from a full app, pass a template: `pnpm create vitehub@latest my-agent --template agent`.

For the app that the tutorials use, choose Vite and no features. It includes `server/api/health.get.ts`, so go to [Check that it works](#check-that-it-works).

## Set up the app by hand

Use these steps to add ViteHub to an app that you already have. Pick your framework. The docs remember it and show its code on every page.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
**1. Use a Nuxt app on Nitro 3.** On Nuxt 4.7, add the `nitro` package: `pnpm add nuxt@^4.7.0 nitro vue`. Nuxt 5 is only in nightly builds for now: `pnpm add nuxt@npm:nuxt-nightly@5x vue`, with pnpm 11.5 or newer.

Before you run the Nuxt 4.7 install with pnpm 11 or later, set the build policy for `esbuild` in `pnpm-workspace.yaml` at the workspace root. Create the file if it does not exist. Keep any existing build decisions. If there is no decision for `esbuild`, add it under `allowBuilds` to skip its build script and prevent `ERR_PNPM_IGNORED_BUILDS`:

```yaml [pnpm-workspace.yaml]
allowBuilds:
  esbuild: false
```

**2. Install ViteHub**, with H3 and Valibot for the route examples:

```bash pm [commands/install-nuxt]
pnpm add vite-hub@latest h3@^2.0.8 valibot
```

**3. Register the module** in `nuxt.config.ts`. Keep your other options.

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  vitehub: {},
})
```

On Nuxt 4.7 without `nitro`, the module stops with [`VITE_HUB_B0023`](/docs/development/diagnostics/vite_hub_b0023). Read the [Nuxt guide](/docs/frameworks/nuxt) for versions, types, and build output.
:::

:::tabs-item{label="Vite"}
**1. Install ViteHub.** Create a folder and a `package.json`. In an existing app, set `"type": "module"` and add the scripts.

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
pnpm add vite-hub nitro@3.0.261103-rc h3@2.0.8 valibot
pnpm add -D vite@^8 typescript@^6 @types/node@^24
```

**2. Register the plugin** in `vite.config.ts`. `vitehub()` adds Nitro, so do not add `nitro()`. Keep your other plugins.

```ts [vite.config.ts]
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub()],
})
```

**3. Add the types.** Create `tsconfig.json`, or add `vite-hub/tsconfig` to `extends` in yours, then generate the types:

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

If your app already runs `nitro()` with a `nitro.config.ts`, read the [Nitro guide](/docs/frameworks/nitro) instead.

You can also put the options in an optional `vitehub.config.ts`. See [Config file](/docs/reference/config-file).

## Check that it works

Create `server/api/health.get.ts`, if the create command did not write it. The file path sets the route: `GET /api/health`.

```ts [server/api/health.get.ts]
import { defineEventHandler } from "nitro/h3"

export default defineEventHandler(() => ({ ok: true }))
```

Start the dev server:

```bash [commands/dev]
pnpm dev
```

In a second terminal, send a request:

```bash [commands/check]
curl http://localhost:3000/api/health
```

You get:

```json [output/health.json]
{"ok":true}
```

Your server works. On Vite, `/` returns `404` until you add a page, which is expected.

## Next steps

Every feature stays off until you turn it on, such as `kv: true`. If its package is missing, the build stops and prints the install command.

- [First Server Primitive](/docs/getting-started/first-server-primitive): save a setting and read it back.
- [First Agent](/docs/getting-started/first-agent): run an Agent that answers without a model account.
- [Feature packages](/docs/reference/packages): the package of each feature, version checks, and provider SDKs.
- [Update ViteHub](/docs/cli/project#update-vitehub-packages): move every ViteHub package to a new release.
