---
title: Frameworks
description: Choose how to register ViteHub in Nuxt, Vite, or an existing Nitro app, and see where each framework keeps its options.
navigation.title: Overview
navigation.order: 1
navigation.group: Frameworks
icon: i-lucide-layout-grid
---

ViteHub runs in a Nuxt app, in a Vite app, and in a Vite app that already runs Nitro. All of them use the same `vite-hub/*` imports in server code. They differ in how you register ViteHub and where you set its options.

## Pick your framework

| Framework | Register | Options live in | Server | Needs |
| --- | --- | --- | --- | --- |
| [Nuxt](/docs/frameworks/nuxt) | `vite-hub/nuxt` in `modules` | `vitehub:` in `nuxt.config.ts` | Nuxt's Nitro | Nuxt 4.7 with `nitro` and ViteHub 0.5.1 or newer, or Nuxt 5 |
| [Vite](/docs/frameworks/vite) | `vitehub()` in `plugins` | `vitehub({...})` in `vite.config.ts` | Nitro 3, included | Vite 8 |
| [Nitro](/docs/frameworks/nitro) | `vitehub()` before `nitro()` | `vitehub({...})` in `vite.config.ts` | Your `nitro()` and `nitro.config.ts` | Nitro 3 |

Every framework can also read an optional `vitehub.config.ts`. See [Config file](/docs/reference/config-file).

To pick a deployment host, read [Hosts](/docs/frameworks-hosts).

::card-group
:::card{title="Nuxt" icon="i-simple-icons-nuxt" to="/docs/frameworks/nuxt"}
Register the `vite-hub/nuxt` module and set options in `nuxt.config.ts`.
:::

:::card{title="Nuxt server auto-imports" icon="i-lucide-folder-tree" to="/docs/frameworks/nuxt-server-auto-imports"}
The server folders that the module scans and the helpers it imports.
:::

:::card{title="Vite" icon="i-simple-icons-vite" to="/docs/frameworks/vite"}
Add `vitehub()` to `vite.config.ts`. It includes Nitro 3.
:::

:::card{title="Nitro" icon="i-lucide-server" to="/docs/frameworks/nitro"}
Keep `nitro()` and `nitro.config.ts`, and add `vitehub()` before `nitro()`.
:::
::
