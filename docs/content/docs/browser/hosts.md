---
title: Browser hosts
description: "One browser config for every host: Cloudflare Browser Run on Workers, a remote Chromium from BROWSER_CDP_URL, or a local Chromium from BROWSER_EXECUTABLE_PATH."
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

## Providers

Set `browser: true` once. The server picks the provider when a Browser Definition opens a page, so the app does not read the host or `NITRO_PRESET`:

| Host | Provider for Browser Definitions | Quick actions |
| --- | --- | --- |
| Cloudflare | The Browser Run binding that `vitehub()` writes. | Yes |
| Node, Docker | The remote Chromium of `BROWSER_CDP_URL`, else the local Chromium of `BROWSER_EXECUTABLE_PATH`. | No |
| Vercel | The remote Chromium of `BROWSER_CDP_URL`. | No |
| Deno, Netlify | The remote Chromium of `BROWSER_CDP_URL`. Not tested on these hosts yet. | No |

`BROWSER_CDP_URL` is the DevTools WebSocket URL of a Chromium that the server can reach, such as a hosted browser service. Each `browser.open()` call on remote Chromium opens a page in a separate browser context. Chromium disposes of that context when the connection closes. `BROWSER_EXECUTABLE_PATH` is an installed Chromium, such as `/usr/bin/chromium` in a Docker image. When both are set, `BROWSER_CDP_URL` wins. Workers ignore both and use only the binding.

On a host without a built-in provider, the build continues with the `VITE_HUB_BROWSER_PROVIDER_FROM_ENV` warning. It does not warn when one of the variables is set at build time.

Quick actions, `runBrowserContent()` and `runBrowserAction()`, call Cloudflare Browser Run. So do `browser.content()` and `browser.run()` inside a Browser Definition. On other hosts, use `browser.open()` in a Browser Definition instead.

For code that manages its own sessions, `createBrowser()` takes `cloudflareBrowser()` in Workers or `localBrowser()` on a trusted Node host.

The Cloudflare host writes the Browser Run binding, a default `compatibility_date`, and the `nodejs_compat` flag to the generated `wrangler.json`. `vitehub()` and `hubBrowser()` keep your other Wrangler fields.

The Cloudflare Worker `quickAction()` needs remote mode in local development. Set `remote: true` so local Wrangler can call Browser Run. This needs a Cloudflare account and network access.

With `engine: 'chromium'`, install `@cloudflare/playwright` and `playwright-core`. Stateless actions and the default Kitesurf engine do not need them.

## Builds without Browser

An app that deploys to several hosts can import Browser on all of them. When the build turns Browser off, or the server finds no provider, calls fail with `BROWSER_UNAVAILABLE`. The message names the host, the reason, and the fix. Call `isBrowserAvailable()` first to branch:

```ts [server/browsers/check-example-domain.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser(async (_input, { browser }) => {
  const { page } = await browser.open()
  await page.goto('https://example.com')
  return { found: (await page.locator('h1', { hasText: 'Example Domain' }).count()) > 0 }
})
```

```ts [server/api/check-example-domain.get.ts]
import { defineEventHandler } from 'h3'
import { isBrowserAvailable, runBrowser } from 'vite-hub/browser'

export default defineEventHandler(async () => {
  if (!isBrowserAvailable()) return { found: null }
  const [error, result] = await runBrowser('check-example-domain')
  if (error) throw error
  return result
})
```

`isBrowserAvailable()` checks the build and the provider. It returns `true` only when the build has `browser: true` and the server has a Browser binding, `BROWSER_CDP_URL`, or `BROWSER_EXECUTABLE_PATH`.

## Related guides

Read [Cloudflare Browser Run](/docs/guides/cloudflare-browser) for binding setup and a rendered HTML check.
