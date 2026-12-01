---
title: Browser
layout: landing
navigation.title: Overview
description: Load and control web pages from server code. ViteHub picks Browser Run or Chromium for each host.
navigation.order: 1
icon: i-lucide-monitor
---

::product-hero{headline="Open and control web pages from server code." tagline="Get HTML with Browser Run or Chromium. Use Browser Run for one-call screenshots and PDFs." hosts="Cloudflare, Node, Docker, Vercel"}
  :landing-demo{name="browser"}
::

::code-tree
```ts [server/browsers/page-html.ts]
import { defineBrowser } from 'vite-hub/browser'

// Returns the HTML of a page after it renders
export default defineBrowser(async (
  input: { url: string },
  { browser },
) => {
  return await browser.content(input.url)
})
```

```ts [server/browsers/headings.ts]
import { defineBrowser } from 'vite-hub/browser'

// Keep one page open for several steps
export default defineBrowser(async (
  input: { url: string },
  { browser },
) => {
  const session = await browser.open()
  await session.page.goto(input.url)
  await session.page.locator('main').waitFor()
  return await session.page.locator('h1').count()
})
```

```ts [server/api/page-html.post.ts]
import { defineEventHandler, readValidatedBody } from 'h3'
import * as v from 'valibot'
import { runBrowser } from 'vite-hub/browser'
import { toResponse } from 'vite-hub/runtime'

// Run the page-html file by its name
export default defineEventHandler(async (event) => {
  const input = await readValidatedBody(event, body => v.parse(v.object({ url: v.string() }), body))
  const [error, html] = await runBrowser('page-html', input)
  if (error) return toResponse(error)
  return html
})
```

```ts [server/api/screenshot.get.ts]
import { defineEventHandler } from 'h3'
import {
  runBrowserAction,
} from 'vite-hub/browser'

// One call, no browser file needed
export default defineEventHandler(() => {
  return runBrowserAction(
    'screenshot',
    'https://example.com',
  )
})
```

:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
// Adds the Cloudflare browser setting for you

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'cloudflare', browser: true },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'
import { vitehub } from 'vite-hub'

// Adds the Cloudflare browser setting for you
export default defineConfig({
  plugins: [
    vitehub({ host: 'cloudflare', browser: true }),
    nitro(),
  ],
})
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

// Adds the Cloudflare browser setting for you
export default defineConfig({
  plugins: [
    vitehub({ host: 'cloudflare', browser: true }),
  ],
})
```
:::
::

## Pick it when

Pick Browser to render JavaScript pages or take screenshots. Pick Sandbox to run code, or `fetch()` for static HTML.

::product-features
  :::product-feature-item{title="Run multi-step page tasks" icon="i-lucide-mouse-pointer-click" to="/docs/browser/server-api#keep-a-page-session-open"}
  Define tasks in `server/browsers` and call `runBrowser()`. Use `browser.open()` to click and fill forms, or use Playwright for low-level control.
  :::

  :::product-feature-item{title="Run one-shot page actions" icon="i-lucide-image" to="/docs/browser/server-api#browser-actions"}
  Call `runBrowserAction()` for HTML on any driver. Markdown, links, screenshots, and PDFs need Browser Run.
  :::

  :::product-feature-item{title="Choose a Browser provider" icon="i-lucide-cloud-cog" to="/docs/browser/hosts#drivers"}
  Set `browser: true` for Browser Run on Cloudflare, local Chromium on Node and Docker, or `BROWSER_CDP_URL` on Vercel.
  :::

  :::product-feature-item{title="Check URLs and availability" icon="i-lucide-shield-alert" to="/docs/browser/limits-and-errors#production-checks"}
  Treat pages as untrusted. Check URLs, redirects, and subresources. Check the runtime provider with `isBrowserAvailable()`.
  :::
::

## Next

- [Run a browser task](/docs/browser/get-started)
- [Read the server API](/docs/browser/server-api)
- [Compare hosts](/docs/browser/hosts)

::agent-only{skill="browser"}
Use Browser for provider-backed browser actions that need a remote session. Browser Definitions keep provider setup out of application code and make each run explicit.

Check [Hosts](https://vitehub.dev/raw/docs/browser/hosts.md) before choosing a provider.

Browser Definitions use Browser Run on Cloudflare, local Chromium on Node and in dev, and the Chromium at `BROWSER_CDP_URL` on Vercel. Use `browser.open()` for portable sessions. `browser.content(url)` works on all drivers; other quick actions need Browser Run. Keep credentials and session authority in the host configuration. Do not treat a browser screenshot or page as trusted application data without validation.

Remote pages are untrusted input and may leave the allowed origin or change
between runs. Validate URLs, extracted data, and side effects in application
code.

Prove one complete run, including session cleanup. For Cloudflare, inspect the provider binding in generated output.
::
