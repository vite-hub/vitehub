---
title: Browser configuration
description: Set the Browser Run binding, the session engine, remote local development, and the driver environment variables.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Configuration

A file in `server/browsers/` turns on Browser, so you do not add a `browser` option. The host picks the driver, see [Hosts](/docs/browser/hosts#drivers). The `binding`, `engine`, and `remote` options apply to Cloudflare Browser Run. Pass an object only to change the binding or engine, or to use the hosted service locally.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    browser: {
      binding: 'RENDER_BROWSER',
      remote: true,
    },
  },
})
```
:::

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'cloudflare',
      browser: {
        binding: 'RENDER_BROWSER',
        remote: true,
      },
    }),
    nitro(),
  ],
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'cloudflare',
      browser: {
        binding: 'RENDER_BROWSER',
        remote: true,
      },
    }),
  ],
})
```
:::
::

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `binding` | `string` | `'BROWSER'` | Browser Run binding name. Must be a valid binding identifier. |
| `engine` | `'kitesurf' \| 'chromium'` | `'kitesurf'` | Session engine for `browser.open()`. `'chromium'` uses a persistent Chromium session. |
| `remote` | `boolean` | `false` | Use hosted Browser Run in local development. The Miniflare runner requires this option; use the Node runner for local Chromium. |

## Environment variables

These variables configure the driver at runtime on Node, Docker, Vercel, and in dev. Cloudflare reads none of them.

| Variable | Hosts | Description |
| --- | --- | --- |
| `BROWSER_CDP_URL` | Node, Vercel, dev | A remote Chromium. Required on Vercel. On Node, it wins over local Chromium. |
| `BROWSER_EXECUTABLE_PATH` | Node, dev | The Chromium binary. Without it, ViteHub finds one. |
| `BROWSER_SANDBOX` | Node, dev | `false` runs local Chromium without its sandbox. Use it only on a trusted host. |

`browser: false` disables Browser Provider Output. Without `vite-hub`, pass the same options to `hubBrowser()` from `@vite-hub/browser/vite`.

## Choose a session engine

`engine` decides how `browser.open()` gets a session from Browser Run. Stateless actions such as `runBrowserContent()` work with both engines.

| | `'kitesurf'` | `'chromium'` |
| --- | --- | --- |
| Session | Opens through the binding for each request. | Acquires a persistent Chromium session through `@cloudflare/playwright`. |
| `idleTimeoutMs` | Rejected. | Sent to Browser Run as `keep_alive`. |
| [Live handoff](/docs/browser/server-api#live-handoff) | Not supported. | Supported. |
| Extra packages | None. | `@cloudflare/playwright` and `playwright-core`. |

Keep the default `'kitesurf'` unless an Agent or a route must keep one page open across requests or hand a session to another process.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    browser: { engine: 'chromium' },
  },
})
```
:::

:::tabs-item{label="Nitro"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { nitro } from 'nitro/vite'

export default defineConfig({
  plugins: [vitehub({
    host: 'cloudflare',
    browser: { engine: 'chromium' },
  }), nitro()],
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({
    host: 'cloudflare',
    browser: { engine: 'chromium' },
  })],
})
```
:::
::

## What the build writes

With Browser on, the Cloudflare build adds a `browser` binding to the generated Wrangler configuration, turns on `nodeCompat`, and keeps `cloudflare:workers` external. A `browser` binding that you set in `nitro.cloudflare.wrangler` is replaced by the one from these options.

ViteHub finds Browser Definitions in `server/browsers/` and in files that end in `.browser.ts`. It writes their names to `.vitehub/types/browser.d.ts`, so `runBrowser()` checks the name and the input type of each Definition.

## Develop locally

When `vite dev` or `nuxt dev` runs on Node.js, there is no native Browser Run binding. If a Browser Definition or action needs that binding, it fails with `BROWSER_BINDING_MISSING`. To preview the Worker locally, build the app and start Wrangler from the app root:

```bash [Terminal]
pnpm build
pnpm wrangler dev
```

Use your app's build command (`pnpm nuxt build` for Nuxt if there is no build script). Wrangler follows Nitro's generated config redirect and reads `.dev.vars` or `.env` from the app root.

By default, `wrangler dev` uses local Chrome for both engines. On the first session, Wrangler may need to download Chrome and print `Downloading browser...`. With the default `kitesurf` engine, that download can outlast the 30-second attachment deadline and cause `BROWSER_ATTACH_TIMEOUT`. If so, send the request again after Wrangler prints `downloaded browser`. With `engine: 'chromium'`, the download happens during session acquisition, before the attachment timer starts.

If Wrangler prints `Chrome failed to start` and `No usable sandbox!`, the host does not let Chrome start its sandbox. Wrangler may delete and download Chrome again, but retrying does not fix this failure. Check the Wrangler log even if the error code differs. A stalled `browser.open()` attachment with `kitesurf` can raise `BROWSER_ATTACH_TIMEOUT`. With `chromium`, a failure to acquire the session raises `BROWSER_PROVIDER_ERROR`. The stateless `browser.content()` action reports `BROWSER_CONTENT_FAILED` instead.

Set `browser: { remote: true }` to use hosted Browser Run for untrusted pages, including URLs supplied by callers. For trusted test pages in a trusted local setup only, you can start Wrangler as shown below. This disables Chrome's sandbox with `--no-sandbox`:

```bash [Terminal]
CI=1 pnpm wrangler dev
```

## Develop against hosted Browser Run

`remote: true` writes `remote: true` on the Wrangler `browser` binding. Local Wrangler development then uses Browser Run in your Cloudflare account, so local requests open hosted sessions and count toward your Browser Run usage. Sign in with `wrangler login` first.

## Turn Browser off

`browser: false` removes the binding from the generated configuration. Code that imports Browser still builds. Calls fail with `BROWSER_UNAVAILABLE`, and `isBrowserAvailable()` returns `false`. See [Builds without Browser](/docs/browser/hosts#builds-without-browser).

## Configuration errors

The plugin checks the options when Vite resolves its config, before the build starts.

| Code | Cause | Fix |
| --- | --- | --- |
| `BROWSER_B0001` | `binding` is not a valid Cloudflare binding name. | Use letters, digits, and `_`, and do not start with a digit. |
| `BROWSER_B0002` | `engine` is not `'kitesurf'` or `'chromium'`. | Remove `engine`, or set one of the two values. |
