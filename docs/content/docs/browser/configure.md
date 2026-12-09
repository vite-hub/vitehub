---
title: Browser configuration
description: Set the Browser Run binding, remote local development, and the driver environment variables, and read what each driver can do.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Configuration

A file in `server/browsers/` turns on Browser, so you do not add a `browser` option. The host picks the driver, see [Hosts](/docs/browser/hosts#drivers). The `binding` and `remote` options apply to Cloudflare Browser Run. Pass an object only to change the binding or to use the hosted service locally.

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
| `remote` | `boolean` | `false` | Use hosted Browser Run in local development. The Miniflare runner requires this option; use the Node runner for local Chromium. |

## Environment variables

These variables configure the driver at runtime on Node, Docker, Vercel, and in dev. Cloudflare reads none of them.

| Variable | Hosts | Description |
| --- | --- | --- |
| `BROWSER_CDP_URL` | Node, Vercel, dev | A remote Chromium. Required on Vercel. On Node, it wins over local Chromium. |
| `BROWSER_CDP_TOKEN` | Node, Vercel, dev | A bearer token for the remote Chromium. ViteHub sends it as `Authorization: Bearer` on every request to it. |
| `BROWSER_CDP_PUBLIC_NETWORK` | Node, Vercel, dev | Set it to `requests` to accept `network: 'public'` on the remote Chromium with checks of request URLs only. Without it, `browser.open()` returns `BROWSER_OPERATION_UNSUPPORTED` for such a Definition. See [Network policy](/docs/browser/limits-and-errors#network-policy). |
| `BROWSER_EXECUTABLE_PATH` | Node, dev | The Chromium binary. Without it, ViteHub finds one. |
| `BROWSER_SANDBOX` | Node, dev | `false` runs local Chromium without its sandbox. Use it only on a trusted host. |

`browser: false` disables Browser Provider Output.

## Ask for what a session needs

Browser Run has two engines. Kitesurf is light and opens through the binding for each request. Chromium is a persistent session through `@cloudflare/playwright`. You do not pick the engine. `browser.open()` uses Kitesurf, and Chromium when the session needs something that Kitesurf cannot do:

| The session needs | Open it with |
| --- | --- |
| [Live handoff](/docs/browser/server-api#live-handoff) | `browser.open({ require: ['liveHandoff'] })` |
| A screenshot `scale` other than `1` | `browser.open({ require: ['scale'] })` |
| Pages with heavy scripts, or JPEG and WebP quality `0` | `browser.open({ require: ['fullChromium'] })` |
| An idle timeout | `browser.open({ idleTimeout: '2m' })`, sent to Browser Run as `keep_alive` |
| A viewport larger than 2560 × 1440 pixels | The `viewport` of `defineBrowser()`, or `browser.open({ viewport })` |

A Chromium session needs the `@cloudflare/playwright` and `playwright-core` packages. Actions such as `useBrowser().content()` work without them.

On a driver that cannot give the session what it needs, `open()` returns `BROWSER_OPERATION_UNSUPPORTED` with the reason. For example, the `cdp` driver has no live handoff.

## Read what each driver can do

`useBrowser().capabilities` returns what the driver of this build can do, and `createBrowser({ driver }).capabilities` returns the same for a driver. Each flag that is `false` has a reason:

```bash [Terminal]
npx vitehub inspect capabilities browser
```

| Capability | `cloudflare` | `local` | `cdp` |
| --- | --- | --- | --- |
| `actions` | All nine | All except `json` | All except `json` |
| `fullChromium` | Yes | Yes | Yes |
| `idleTimeout` | Yes | No: the Chromium runs until `session.close()`. | No: the browser service sets its own. |
| `liveHandoff` | Yes | Yes | No: the driver disposes the Browser Context on disconnect. |
| `maxViewport` | 10000 × 10000 | 10000 × 10000 | 10000 × 10000 |
| `scale` | Yes | Yes | Yes |

An action that `capabilities.actions` lacks returns `BROWSER_OPERATION_UNSUPPORTED` in its `[error, data]` tuple.

## What the build writes

With Browser on, the Cloudflare build adds a `browser` binding to the generated Wrangler configuration, turns on `nodeCompat`, and keeps `cloudflare:workers` external. A `browser` binding that you set in `nitro.cloudflare.wrangler` is replaced by the one from these options.

ViteHub finds Browser Definitions in `server/browsers/` and in files that end in `.browser.ts`. It writes their names to `.vitehub/types/browser.d.ts`, so `useBrowser(name).run()` checks the name and the input type of each Definition.

## Develop locally

When `vite dev` or `nuxt dev` runs on Node.js, there is no native Browser Run binding. If a Browser Definition or action needs that binding, it fails with `BROWSER_BINDING_MISSING`. To preview the Worker locally, build the app and start Wrangler from the app root:

```bash [Terminal]
pnpm build
pnpm wrangler dev
```

Use your app's build command (`pnpm nuxt build` for Nuxt if there is no build script). Wrangler follows Nitro's generated config redirect and reads `.dev.vars` or `.env` from the app root.

By default, `wrangler dev` uses local Chrome for both engines. On the first session, Wrangler may need to download Chrome and print `Downloading browser...`. On Kitesurf, that download can outlast the 30-second attachment deadline and cause `BROWSER_ATTACH_TIMEOUT`. If so, send the request again after Wrangler prints `downloaded browser`. On Chromium, the download happens during session acquisition, before the attachment timer starts.

If Wrangler prints `Chrome failed to start` and `No usable sandbox!`, the host does not let Chrome start its sandbox. Wrangler may delete and download Chrome again, but retrying does not fix this failure. Check the Wrangler log even if the error code differs. A stalled `browser.open()` attachment on Kitesurf can raise `BROWSER_ATTACH_TIMEOUT`. On Chromium, a failure to acquire the session raises `BROWSER_PROVIDER_ERROR`. The stateless `browser.content()` action reports `BROWSER_CONTENT_FAILED` instead.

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
| `BROWSER_B0002` | The config sets `engine`, which was removed. | Remove `engine`. Ask for what the session needs with `browser.open({ require })`. |
