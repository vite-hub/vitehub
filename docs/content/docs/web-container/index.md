---
title: WebContainer
description: Run a ViteHub app in the reader's browser tab with a StackBlitz WebContainer for docs tutorials and playgrounds.
navigation.title: Overview
navigation.order: 1
icon: i-lucide-app-window
---

`@vite-hub/web-container` runs a ViteHub app inside the reader's browser tab. A WebContainer is a Node.js runtime from [StackBlitz](https://webcontainers.io) that runs in a web page. This package boots one, mounts the app files, runs `npm install` and `npm run dev`, and returns the preview URL. No server of yours runs the app.

It powers the vitehub.dev tutorials and playgrounds. Use it whenever a docs page or demo needs to run a real app without an account or a deploy.

## Install

```bash pm [commands/install]
pnpm add vite-hub @vite-hub/web-container
```

## Entries

| Entry | Runs in | Use it to |
| --- | --- | --- |
| `vite-hub/web-container` | Browser | Boot a container, mount files, run commands, read the preview, and load snapshots. |
| `@vite-hub/web-container/vite` | Vite config | Make pages that boot a container cross-origin isolated. |
| `@vite-hub/web-container/vue` | Browser, Vue | Run an app with `useWebContainer()` and keep its state in Vue refs. |
| `vite-hub/web-container/snapshot` | Node, at build time | Prebuild `node_modules` locally or in CI so the container skips `npm install`. |
| `vite-hub/web-container/env` | Any | Detect code running inside a WebContainer. |
| `vite-hub/web-container/connect` | Any | Describe the accounts a reader can connect and map them to `env`. |
| `vite-hub/web-container/gateway` | Server | Give the app named HTTP and WebSocket connections through your server. See [Backend](/docs/web-container/backend). |

Every `vite-hub/web-container/*` path re-exports the matching path from `@vite-hub/web-container`. The Vite plugin and Vue composable have only the `@vite-hub/web-container/vite` and `@vite-hub/web-container/vue` paths.

## Use without ViteHub

Without `vite-hub`, install `@vite-hub/web-container` alone and import every path from it.

## How it works

1. The page sends two headers that make it cross-origin isolated. A WebContainer needs `SharedArrayBuffer`, and the browser gives it only to such pages.
2. `bootWebContainer()` boots the container, mounts your files, and reports each stage so the page can show a checklist.
3. `container.run("install")` and `container.run("dev")` run the app's npm scripts, or a [snapshot](/docs/web-container/snapshots) replaces the install.
4. `container.preview.ready` resolves with the app server URL, ready to show in an `<iframe>`.

Everything runs in the reader's tab, and any secrets you pass to a process stay in that tab. Read `container.status` for boot stages and step timings.

## Next

- [Get started](/docs/web-container/get-started): make a page cross-origin isolated, boot an app, and show its preview.
- [Configure](/docs/web-container/configure): set isolation headers, pass secrets, and describe accounts.
- [Skip the install](/docs/web-container/snapshots): prebuild `node_modules` once and mount it in every container.
- [API reference](/docs/web-container/reference): every export, option, and return value.
