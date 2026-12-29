---
title: Browser
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Load and control web pages from server code. ViteHub picks Browser Run or Chromium for each host.
navigation.order: 1
icon: i-lucide-monitor
---

::product-hero{install="vitehub add browser" headline="Open and control web pages from server code." tagline="Define tasks with `defineBrowser()` or call `useBrowser()` from `vite-hub/browser` on Browser Run or Chromium."}
  :landing-demo{name="browser"}
::

## How it works

::how-it-works
### [Write the browser task](/docs/browser/get-started#define-a-browser-operation)

A real browser opens the page and runs its scripts before you get the HTML.

```ts [server/browsers/page-html.ts] {3} fragment
export default defineBrowser({
  run: async (input: { url: string }, { browser }) => {
    const [error, html] = await browser.content(input.url)
    if (error) throw error
    return html
  },
})
```

```html
<!doctype html>…<h1>Example Domain</h1>…
```

### [Run it by name](/docs/browser/get-started#run-it-by-name)

The file name is the task name. A host without a browser returns an error.

```ts [server/api/page-html.post.ts] {1-2} fragment
const [error, html] = await useBrowser('page-html').run(input)
if (error) return toResponse(error)
return html
```

| Build | `POST /api/page-html` |
| --- | --- |
| Cloudflare | `200` and the HTML |
| Node with `browser: false` | `503` `BROWSER_UNAVAILABLE` |
::

## Use it when

| You need | Use |
| --- | --- |
| Rendering JavaScript pages, screenshots, PDFs, or multi-step flows | Browser |
| Static HTML or JSON over HTTP | `fetch()` |
| Isolated shell commands or npm packages | [Sandbox](/docs/sandbox) |

## Hosts

::support-matrix{rows="browser"}
::

[Compare Browser hosts](/docs/browser/hosts).

## Limits

- Default action timeout is 30 seconds (max 6 minutes plus 30 seconds grace). Handoff refs expire after 60 seconds.
- `json()` requires Cloudflare Browser Run. Viewports above 2560 by 1440 pixels or `require: ['fullChromium']` bypass Kitesurf.
- Public policy does not cover one-shot actions like the demo's `browser.content()`. The `network: 'public'` shorthand requires connection checks; Cloudflare and remote CDP require explicit `enforce: 'requests'`.

See [Limits and errors](/docs/browser/limits-and-errors).

## Next

- [Run a browser task](/docs/browser/get-started)
- [Read the server API](/docs/browser/server-api)

::agent-only
Install with `vitehub add browser` (or `pnpm add @vite-hub/browser`). Import `defineBrowser` and `useBrowser` from `vite-hub/browser`. Browser Definitions in `server/browsers/` use Browser Run on Cloudflare, local Chromium on Node and dev, and `BROWSER_CDP_URL` on Vercel. Netlify and Deno are untested.

Use `browser.open()` for portable multi-step sessions and `useBrowser()` for one-shot actions (`content`, `markdown`, `links`, `screenshot`, `pdf`). Only `json()` requires Cloudflare Browser Run; other drivers return `BROWSER_OPERATION_UNSUPPORTED`.

Treat remote pages as untrusted input. For user URLs, use a managed page opened with `browser.open()` in a Definition with `network: 'public'`. On request-only drivers, use `network: { access: 'public', enforce: 'requests' }` only if the browser has no route to your private network. Do not add a public policy to the one-shot demo: it rejects `browser.content()` rather than protecting it. Never log CDP endpoints, cookies, or handoff refs. Prove one complete run with session cleanup and check `vitehub inspect capabilities browser`.
::
