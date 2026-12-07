---
title: Frameworks
description: Choose how to register ViteHub in Nuxt or Vite, and see where each framework keeps its options.
navigation.title: Overview
navigation.order: 1
navigation.group: Frameworks
icon: i-lucide-layout-grid
---

ViteHub runs in a Nuxt app and in a Vite app. The two use the same `vite-hub/*` imports in server code. They differ in how you register ViteHub and where you set its options.

## Pick your framework

| Framework | Register | Options live in | Server | Needs |
| --- | --- | --- | --- | --- |
| [Nuxt](/docs/frameworks/nuxt) | `vite-hub/nuxt` in `modules` | `vitehub:` in `nuxt.config.ts` | Nuxt's Nitro | Nuxt 4.7 with `nitro` and ViteHub 0.5.1 or newer, or Nuxt 5 |
| Vite | `vitehub()` in `plugins` | `vitehub({...})` in `vite.config.ts` | Nitro 3, included | Vite 8 |

Every framework can also read an optional `vitehub.config.ts`. See [Config file](/docs/reference/config-file).

For the Vite steps, read [Installation](/docs/getting-started/installation). To pick a deployment host, read [Hosts](/docs/frameworks-hosts).

::card-group
:::card{title="Nuxt" icon="i-simple-icons-nuxt" to="/docs/frameworks/nuxt"}
Register the `vite-hub/nuxt` module and set options in `nuxt.config.ts`.
:::

:::card{title="Nuxt server auto-imports" icon="i-lucide-folder-tree" to="/docs/frameworks/nuxt-server-auto-imports"}
The server folders that the module scans and the helpers it imports.
:::
::
